import { createClient, Difficulty as ClientDifficulty } from "@rmud3/sdk";
/** @jest-environment node */
import type { GameCommandResult, GameCommandFailure } from "@rmud3/core/types/gameCommand";
import Guild from "@rmud3/core/types/Guild";
import { regenerateDungeon } from "@rmud3/core/dungeongeneration/regenerateDungeon";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import { EJSON, ObjectId } from "bson";
import { io, type Socket } from "socket.io-client";
import { createGameWorld } from "../src/world";
import registerListeners from "../src/socketlisteners/registerListeners";
import { Io, TypedServer } from "../src/types/socketioserverutils";
import type { ClientToServerEvents, ServerToClientEvents } from "../src/types/socketiotypes";
import { getAbilitySourceName } from "@rmud3/core/types/Ability";
import { ItemInstance } from "@rmud3/core/types/item";
import { ContainerInstance } from "@rmud3/core/types/entities/container";
import getCollectionManager from "../src/getCollectionManager";
import { getWorldDb } from "../src/getMongoClient";
import CollectionId from "../src/types/CollectionId";
import { drainPlayerSaves, setSingleton } from "@rmud3/core/utils";
import getLocations from "@rmud3/core/locations";
import getSessionManager from "../src/SessionManager";
import getPlayerManager from "@rmud3/core/PlayerManager";
import Difficulty from "@rmud3/core/types/Difficulty";
import type { GameState, PlayerSave } from "@rmud3/core/types/types";

type Client = Socket<ServerToClientEvents, ClientToServerEvents>;
const timeout = 3000;
const password = "socket-test-password";
const email = "alice@example.com";

let world: ReturnType<typeof createGameWorld>;
let server: TypedServer;
let url: string;
const clients = new Set<Client>();

beforeEach(async () => {
  world = createGameWorld({ seed: "socket", startTime: Date.UTC(2026, 11, 24), io: new Io() });
  world.initialize();
  await world.run(async () => {
    const http = createServer();
    server = new TypedServer(http);
    setSingleton("io", server);
    registerListeners(server);
    const listening = once(http, "listening");
    http.listen(0, "127.0.0.1");
    await listening;
    url = "http://127.0.0.1:" + (http.address() as AddressInfo).port;
  });
});

afterEach(async () => {
  try {
    await world.run(() => server.close());
  } finally {
    clients.forEach((socket) => socket.close());
    clients.clear();
    await world.close();
  }
});

async function succeeds(ack: Promise<GameCommandResult>) {
  expect(await ack).toEqual({ success: true });
}

async function rejects(ack: Promise<GameCommandResult>, code: GameCommandFailure["code"]) {
  expect(await ack).toEqual({ success: false, code, message: expect.any(String) });
}

async function connect(): Promise<Client> {
  const socket: Client = io(url, {
    autoConnect: false,
    reconnection: false,
    forceNew: true,
    transports: ["websocket"],
    timeout,
  });
  clients.add(socket);
  const ready = new Promise<void>((resolve, reject) => {
    function onError(error: Error) {
      socket.off("connect", onConnect);
      reject(error);
    }
    function onConnect() {
      socket.off("connect_error", onError);
      resolve();
    }
    socket.once("connect_error", onError);
    socket.once("connect", onConnect);
  });
  socket.connect();
  await ready;
  return socket;
}

// A single action can broadcast several states. Ignore earlier packets until
// the expected transition has actually reached this client.
function nextState(socket: Client, matches: (state: GameState) => boolean = () => true): Promise<GameState> {
  return new Promise((resolve, reject) => {
    function receive(payload: string) {
      const state = EJSON.parse(payload) as GameState;
      if (!matches(state)) return;
      clearTimeout(timer);
      socket.off("setGameState", receive);
      resolve(state);
    }
    const timer = setTimeout(() => {
      socket.off("setGameState", receive);
      reject(new Error("Missing matching setGameState"));
    }, timeout);
    socket.on("setGameState", receive);
  });
}

async function snapshot(socket: Client) {
  const result = nextState(socket);
  await succeeds(socket.timeout(timeout).emitWithAck("requestGameState"));
  return result;
}

async function register(name: string) {
  const socket = await connect();
  const id = await socket.timeout(timeout).emitWithAck(
    "signUp", name.toLowerCase() + "@example.com", name, password
  );
  if (!id) throw new Error("Registration failed for " + name);
  const session = world.run(() => getSessionManager().getSession(id!));
  if (!session) throw new Error("Registration did not create a session");
  return { socket, session };
}

async function play(name: string) {
  const { socket, session } = await register(name);
  const ready = nextState(socket);
  socket.emit("createNewSave", "First Save", Difficulty.Normal);
  const state = await ready;
  const player = world.run(() => getPlayerManager().getPlayerByInstanceId(state.self._id));
  if (!player) throw new Error("Player did not enter the game");
  return { socket, session, instance: player.instance };
}

async function listSaves(socket: Client): Promise<PlayerSave[]> {
  const response = await socket.timeout(timeout).emitWithAck("getSaveSelectPageData");
  return EJSON.parse(response) as PlayerSave[];
}

test("sign-up rejects an invalid username and issues a usable session for a valid account", async () => {
  const socket = await connect();
  // Sign-up returns two acknowledgement arguments. emitWithAck only returns the first.
  function signup(name: string) {
    return new Promise<[string | undefined, string | undefined]>((resolve, reject) => {
      socket.timeout(timeout).emit("signUp", email, name, password, (error, id, message) => {
        if (error) reject(error);
        else resolve([id, message]);
      });
    });
  }
  const [invalidId, error] = await signup("invalid name");
  expect(invalidId).toBeFalsy();
  expect(error).toMatch(/username/i);
  const [id, failure] = await signup("Alice");
  expect(failure).toBeFalsy();
  expect(id).toMatch(/^[a-f0-9]{64}$/);
  const second = await connect();
  expect(await second.timeout(timeout).emitWithAck("setSessionId", id!)).toBe(true);
});

test("sign-in rejects the wrong password and returns a fresh session for the same account", async () => {
  const first = await connect();
  const registered = await first.timeout(timeout).emitWithAck("signUp", email, "Alice", password);
  const client = await connect();
  expect(await client.timeout(timeout).emitWithAck("signIn", email, "incorrect")).toBeFalsy();
  const id = await client.timeout(timeout).emitWithAck("signIn", email, password);
  expect(id).toMatch(/^[a-f0-9]{64}$/);
  expect(id).not.toBe(registered);
  world.run(() => {
    const sessions = getSessionManager();
    const account = sessions.getSession(registered!)!.accountId;
    expect(sessions.getSession(id!)!.accountId.equals(account)).toBe(true);
  });
});

test("an anonymous socket receives no saves and cannot resume an unknown session", async () => {
  const client = await connect();
  expect(await client.timeout(timeout).emitWithAck("setSessionId", new ObjectId().toString())).toBe(false);
  const saves = await client.timeout(timeout).emitWithAck("getSaveSelectPageData");
  expect(EJSON.parse(saves)).toEqual([]);
});

test("each client receives its own state and sees the other player in the shared room", async () => {
  const alice = await play("Alice");
  const bob = await play("Bob");
  const [a, b] = await Promise.all([snapshot(alice.socket), snapshot(bob.socket)]);
  expect(a.self._id.equals(alice.instance._id)).toBe(true);
  expect(b.self._id.equals(bob.instance._id)).toBe(true);
  expect(a.progress.playerInstanceId.equals(a.self._id)).toBe(true);
  expect(b.progress.playerInstanceId.equals(b.self._id)).toBe(true);
  expect(a.location.entities.map((entity) => entity.name)).toEqual(expect.arrayContaining(["Alice", "Bob"]));
  expect(a.location.id).toBe("docks");
  expect(a.self.canActAt).toBeInstanceOf(Date);
});

test("chat reaches both players exactly once and blank and oversized messages are ignored", async () => {
  const alice = await play("Alice");
  const bob = await play("Bob");
  const message = "x".repeat(400);
  const received: string[] = [];
  bob.socket.on("addMessage", (line) => received.push(line));
  await rejects(alice.socket.timeout(timeout).emitWithAck("chat", "   "), "INVALID_MESSAGE");
  await rejects(alice.socket.timeout(timeout).emitWithAck("chat", "x".repeat(401)), "INVALID_MESSAGE");
  await succeeds(alice.socket.timeout(timeout).emitWithAck("chat", message));
  const a = await snapshot(alice.socket);
  const b = await snapshot(bob.socket);
  expect(received).toEqual(["Alice: " + message]);
  expect(a.chatMessages).toEqual([{ user: "Alice", message }]);
  expect(b.chatMessages).toEqual(a.chatMessages);
});

test("dead players cannot move or change their map", async () => {
  const { socket, instance, session } = await play("Alice");
  instance.health = 0;
  session.map.visited["town-square"] = false;
  await rejects(socket.timeout(timeout).emitWithAck("move", "town-square"), "DEAD");
  const state = await snapshot(socket);
  expect(state.self.location).toBe("docks");
  expect(state.map.visited["town-square"]).toBe(false);
  expect(world.run(getLocations).docks.entities.has(instance)).toBe(true);
});

test("moving changes room membership and room notifications for both clients", async () => {
  const alice = await play("Alice");
  const bob = await play("Bob");
  const messages: string[] = [];
  bob.socket.on("addMessage", (line) => messages.push(line));
  await succeeds(alice.socket.timeout(timeout).emitWithAck("move", "town-square"));
  const state = await snapshot(bob.socket);
  expect(state.location.entities.some((entity) => entity._id.equals(alice.instance._id))).toBe(false);
  const moved = await snapshot(alice.socket);
  expect(moved.self.location).toBe("town-square");
  expect(moved.location.id).toBe("town-square");
  expect(moved.map.visited["town-square"]).toBe(true);
  expect(alice.instance.location).toBe("town-square");
  expect(messages).toContain("Alice has left Docks.");
  expect(world.run(getLocations)["town-square"].entities.has(alice.instance)).toBe(true);
  expect(server.sockets.adapter.rooms.get("town-square")?.has(alice.socket.id!)).toBe(true);
  expect(server.sockets.adapter.rooms.get("docks")?.has(alice.socket.id!)).toBe(false);
});

async function disconnect(socket: Client) {
  const peer = server.sockets.sockets.get(socket.id!);
  if (!peer) throw new Error("Expected a connected server-side socket");
  const closed = new Promise<void>((resolve) => peer.once("disconnect", () => resolve()));
  socket.disconnect();
  await closed;
}

test("disconnect saves the current player and removes it after the full grace period", async () => {
  const { socket, instance } = await play("Alice");
  await socket.timeout(timeout).emitWithAck("ping");
  const id = instance._id.toString();
  const manager = world.run(getPlayerManager);
  const room = world.run(getLocations).docks;
  expect(manager.isOnline.get(id)).toBe(true);
  instance.xp = 37;
  await disconnect(socket);
  expect(manager.isOnline.get(id)).toBe(false);
  await world.run(drainPlayerSaves);
  const saved = await world.run(async () => {
    const collections = getCollectionManager(await getWorldDb());
    return collections.getCollection(CollectionId.PlayerInstances).get(instance._id);
  });
  expect(saved?.xp).toBe(37);
  expect(saved?.name).toBe("Alice");
  world.advance(14999);
  expect(room.entities.has(instance)).toBe(true);
  world.advance(1);
  expect(room.entities.has(instance)).toBe(false);
});

test("resuming a disconnected session rejoins the current room and cancels removal", async () => {
  const { socket, instance, session } = await play("Alice");
  await disconnect(socket);
  world.advance(14000);
  const resumed = await connect();
  expect(await resumed.timeout(timeout).emitWithAck("setSessionId", session._id.toString())).toBe(true);
  const state = await snapshot(resumed);
  expect(state.self._id.equals(instance._id)).toBe(true);
  expect(server.sockets.adapter.rooms.get("docks")?.has(resumed.id!)).toBe(true);
  world.advance(1000);
  expect(world.run(getLocations).docks.entities.has(instance)).toBe(true);
  expect(world.run(getPlayerManager).isOnline.get(instance._id.toString())).toBe(true);
});

test("quick loot transfers local stacks once and never loots another room", async () => {
  const { socket, instance } = await play("Alice");
  const nearby = new ContainerInstance("docks", "Nearby", [new ItemInstance("coal", 3)]);
  const remote = new ContainerInstance("town-square", "Remote", [new ItemInstance("coal", 7)]);
  const rooms = world.run(getLocations);
  rooms.docks.entities.add(nearby);
  rooms["town-square"].entities.add(remote);
  await succeeds(socket.timeout(timeout).emitWithAck("quickLoot"));
  await rejects(socket.timeout(timeout).emitWithAck("quickLoot"), "NOTHING_TO_LOOT");
  expect(instance.inventory.getCountById("coal")).toBe(3);
  expect(nearby.inventory.getCountById("coal")).toBe(0);
  expect(remote.inventory.getCountById("coal")).toBe(7);
});

test("a real healing ability respects the source cooldown and rejects a forged source", async () => {
  const { socket, instance } = await play("Alice");
  const target = instance._id.toString();
  const { ability, source } = world.run(() => {
    instance.inventory.add(new ItemInstance("healthPotion5", 3));
    const potion = instance.inventory.getById("healthPotion5")!;
    return instance.getAbilities().find((entry) => entry.source === potion)!;
  });
  const sourceName = getAbilitySourceName(source);
  const max = instance.getMaxHealth();
  instance.health = max - 10;
  await rejects(socket.timeout(timeout).emitWithAck("activateAbility", ability.name, "forged", [target]), "UNKNOWN_ABILITY");
  expect(instance.health).toBe(max - 10);
  expect(instance.inventory.getCountById("healthPotion5")).toBe(3);
  await succeeds(socket.timeout(timeout).emitWithAck("activateAbility", ability.name, sourceName, [target]));
  await rejects(socket.timeout(timeout).emitWithAck("activateAbility", ability.name, sourceName, [target]), "COOLDOWN");
  expect(instance.inventory.getCountById("healthPotion5")).toBe(2);
  expect(instance.health).toBe(max - 5);
  world.advance(100);
  socket.emit("activateAbility", ability.name, sourceName, [target]);
  await socket.timeout(timeout).emitWithAck("ping");
  expect(instance.inventory.getCountById("healthPotion5")).toBe(1);
  expect(instance.health).toBe(max);
});

test("a new account can create a save over the socket and see it on the save screen", async () => {
  const { socket } = await play("Alice");
  const saves = await listSaves(socket);
  expect(saves).toHaveLength(1);
  expect(saves[0].instance.saveName).toBe("First Save");
  expect(saves[0].instance.name).toBe("Alice");
  expect(saves[0].progress.playerInstanceId.equals(saves[0].instance._id)).toBe(true);
});

test("a second account cannot select or delete someone else's save", async () => {
  const owner = await play("Alice");
  const other = await register("Bob");
  const [save] = await listSaves(owner.socket);
  const progressId = save.progress._id.toString();
  const original = owner.instance._id.toString();
  expect(await listSaves(other.socket)).toEqual([]);

  other.socket.emit("selectSave", progressId);
  other.socket.emit("deleteSave", progressId);
  await other.socket.timeout(timeout).emitWithAck("ping");
  expect(other.session.playerInstanceId).toBeUndefined();
  expect(other.session.playerProgressId).toBeUndefined();
  expect(await listSaves(other.socket)).toEqual([]);
  const remaining = await listSaves(owner.socket);
  expect(remaining).toHaveLength(1);
  expect(remaining[0].instance._id.toString()).toBe(original);
  expect(remaining[0].progress._id.toString()).toBe(progressId);
  expect((await snapshot(owner.socket)).self.name).toBe("Alice");
});

test("the owner can select a save on a fresh sign-in and delete it by progress ID", async () => {
  const owner = await play("Alice");
  const [save] = await listSaves(owner.socket);
  const progressId = save.progress._id.toString();
  await disconnect(owner.socket);
  await world.run(drainPlayerSaves);
  const client = await connect();
  const id = await client.timeout(timeout).emitWithAck("signIn", email, password);
  expect(await client.timeout(timeout).emitWithAck("setSessionId", id!)).toBe(true);
  client.emit("selectSave", progressId);
  await client.timeout(timeout).emitWithAck("ping");
  const state = await snapshot(client);
  expect(state.self._id.equals(owner.instance._id)).toBe(true);
  expect(state.progress._id.toString()).toBe(progressId);
  await disconnect(client);
  await world.run(drainPlayerSaves);
  const menu = await connect();
  const menuId = await menu.timeout(timeout).emitWithAck("signIn", email, password);
  expect(await menu.timeout(timeout).emitWithAck("setSessionId", menuId!)).toBe(true);
  menu.emit("deleteSave", progressId);
  await menu.timeout(timeout).emitWithAck("ping");
  expect(await listSaves(menu)).toEqual([]);
  await world.run(async () => {
    const collections = getCollectionManager(await getWorldDb());
    expect(await collections.getCollection(CollectionId.PlayerInstances).get(owner.instance._id)).toBeNull();
    expect(await collections.getCollection(CollectionId.PlayerProgresses).get(save.progress._id)).toBeNull();
  });
});

test("dropping more than the stack holds cannot create extra items", async () => {
  const { socket, instance } = await play("Alice");
  instance.inventory.add(new ItemInstance("coal", 4));
  const room = world.run(getLocations).docks;
  const coal = instance.inventory.getById("coal")!;
  const payload = EJSON.stringify({ ...coal, amount: 100 });
  await succeeds(socket.timeout(timeout).emitWithAck("dropItem", payload));
  const containers = Array.from(room.entities).filter(
    (entity): entity is ContainerInstance => entity instanceof ContainerInstance
  );
  expect(containers).toHaveLength(1);
  expect(containers[0].inventory.getCountById("coal")).toBe(4);
  expect(instance.inventory.getCountById("coal")).toBe(0);
  socket.emit("quickLoot");
  await socket.timeout(timeout).emitWithAck("ping");
  expect(instance.inventory.getCountById("coal")).toBe(4);
  expect(containers[0].inventory.getCountById("coal")).toBe(0);
});

test("an unequip and equip round trip preserves the item across the wire", async () => {
  const { socket, instance } = await play("Alice");
  const deadline = new Date(Date.UTC(2027, 0, 1));
  instance.equipment.items[0].canActAt = deadline;
  const original = await snapshot(socket);
  const weapon = original.self.equipment.items[0];
  expect(weapon.definitionId).toBe("rustySword");
  expect(instance.inventory.getCountById("rustySword")).toBe(0);

  const unequipped = nextState(socket);
  weapon.canActAt = new Date(0);
  await succeeds(socket.timeout(timeout).emitWithAck("unequip", weapon));
  const bag = await unequipped;
  expect(bag.self.equipment.items).toHaveLength(0);
  const sword = bag.self.inventory.items.find((item) => item.definitionId === "rustySword")!;
  expect(sword.amount).toBe(1);
  expect(sword.canActAt).toEqual(deadline);

  const equipped = nextState(socket);
  sword.canActAt = new Date(0);
  await succeeds(socket.timeout(timeout).emitWithAck("equip", sword));
  const state = await equipped;
  expect(state.self.equipment.items[0].canActAt).toEqual(deadline);
  expect(state.self.equipment.items).toMatchObject([{ definitionId: "rustySword", amount: 1 }]);
  expect(instance.inventory.getCountById("rustySword")).toBe(0);
  expect(instance.equipment.items).toHaveLength(1);
});

test("a live session takeover disconnects the old client and keeps the new one online", async () => {
  const { socket, instance, session } = await play("Alice");
  const next = await connect();
  const disconnected = new Promise<string>((resolve) => {
    socket.once("disconnect", resolve);
  });
  const bound = await next.timeout(timeout).emitWithAck("setSessionId", session._id.toString());
  expect(bound).toBe(true);
  expect(await disconnected).toBe("io server disconnect");
  world.advance(15000);
  expect(world.run(getPlayerManager).isOnline.get(instance._id.toString())).toBe(true);
  expect(world.run(getLocations).docks.entities.has(instance)).toBe(true);
  socket.emit("chat", "stale");
  const delivered = new Promise<string>((resolve) => next.once("addMessage", resolve));
  next.emit("chat", "current");
  expect(await delivered).toBe("Alice: current");
  expect((await snapshot(next)).chatMessages).toEqual([{ user: "Alice", message: "current" }]);
});

test("malformed session IDs do not crash a socket or authorize anonymous play", async () => {
  const socket = await connect();
  expect(await socket.timeout(timeout).emitWithAck("setSessionId", "bad-id")).toBe(false);
  socket.emit("move", "town-square");
  socket.emit("requestGameState");
  socket.emit("chat", "anonymous");
  socket.emit("selectSave", "bad-id");
  expect(await listSaves(socket)).toEqual([]);
  const player = await play("Alice");
  expect((await snapshot(player.socket)).chatMessages).toEqual([]);
});

test("invalid packets do not change the player or prevent subsequent valid actions", async () => {
  const { socket, instance } = await play("Alice");
  const original = await snapshot(socket);
  socket.emit("move", "tavern");
  socket.emit("move", "dungeon-unknown");
  socket.emit("startInteraction", new ObjectId().toString());
  socket.emit("equip", new ItemInstance("ironHelmet", 1));
  socket.emit("dropItem", "{invalid");
  const raw: Socket = socket;
  raw.emit("chat", { text: "bad" });
  raw.emit("activateAbility", null, 1, {});
  raw.emit("equip", null);
  const unchanged = await snapshot(socket);
  expect(unchanged.self.location).toBe("docks");
  expect(unchanged.self.inventory).toEqual(original.self.inventory);
  expect(unchanged.self.equipment).toEqual(original.self.equipment);
  expect(unchanged.chatMessages).toEqual([]);
  expect(unchanged.interactions).toEqual([]);
  socket.emit("move", "town-square");
  await socket.timeout(timeout).emitWithAck("ping");
  expect(instance.location).toBe("town-square");
});

test("invalid target count, IDs and predicates cannot consume a healing potion", async () => {
  const { socket, instance } = await play("Alice");
  const id = instance._id.toString();
  const { ability, source } = world.run(() => {
    instance.inventory.add(new ItemInstance("healthPotion5", 2));
    const potion = instance.inventory.getById("healthPotion5")!;
    return instance.getAbilities().find((entry) => entry.source === potion)!;
  });
  const name = getAbilitySourceName(source);
  const health = instance.getMaxHealth() - 5;
  instance.health = health;
  for (const targets of [[], [id, id], [id, new ObjectId().toString()], ["docks"], ["missing"]]) {
    await rejects(socket.timeout(timeout).emitWithAck("activateAbility", ability.name, name, targets), "INVALID_TARGET");
    expect(instance.health).toBe(health);
    expect(instance.inventory.getCountById("healthPotion5")).toBe(2);
  }
  socket.emit("activateAbility", ability.name, name, [id]);
  await socket.timeout(timeout).emitWithAck("ping");
  expect(instance.health).toBe(health + 5);
});

test("only an owned instance can be set as the account's primary save", async () => {
  const alice = await play("Alice");
  const bob = await play("Bob");
  const id = alice.instance._id.toString();
  async function primary() {
    return new Promise<string | undefined>((resolve, reject) => {
      alice.socket.timeout(timeout).emit("getSaveSelectPageData", (err, saves, code, linked, selected) => {
        if (err) reject(err);
        else resolve(selected);
      });
    });
  }
  alice.socket.emit("setPrimarySave", id);
  await alice.socket.timeout(timeout).emitWithAck("ping");
  expect(await primary()).toBe(id);
  alice.socket.emit("setPrimarySave", bob.instance._id.toString());
  await alice.socket.timeout(timeout).emitWithAck("ping");
  expect(await primary()).toBe(id);
});

test("an anvil recipe can be pinned and crafted once; old interactions expire on movement", async () => {
  const { socket, instance, session } = await play("Alice");
  for (const exit of ["town-square", "north-road-1", "workshop"] as const) {
    const arrived = nextState(socket, (state) => state.location.id === exit);
    socket.emit("move", exit);
    expect((await arrived).self.location).toBe(exit);
    expect(instance.location).toBe(exit);
  }
  const anvil = Array.from(world.run(getLocations).workshop.entities)
    .find((entity) => entity.definitionId === "anvil")!;
  const id = anvil._id.toString();
  instance.vault.inventory.add(new ItemInstance("ironBar", 1), true);
  const started = nextState(socket, (state) =>
    state.interactions.some((entry) => entry.entityId.toString() === id)
  );
  await succeeds(socket.timeout(timeout).emitWithAck("startInteraction", id));
  await rejects(socket.timeout(timeout).emitWithAck("startInteraction", id), "ALREADY_OPEN");
  const state = await started;
  expect(state.interactions).toHaveLength(1);
  const recipe = state.interactions[0].recipes![0];
  expect(recipe.input).toEqual({ ironBar: 1 });
  await rejects(socket.timeout(timeout).emitWithAck("pinRecipe", id, -1), "INVALID_ARGUMENT");
  await rejects(socket.timeout(timeout).emitWithAck("pinRecipe", id, 0.5), "INVALID_ARGUMENT");
  expect(instance.pinnedRecipe).toBeUndefined();
  await succeeds(socket.timeout(timeout).emitWithAck("pinRecipe", id, 0));
  expect(instance.pinnedRecipe?.input).toEqual(recipe.input);
  await rejects(socket.timeout(timeout).emitWithAck("interact", id, 9999), "INVALID_ACTION");
  expect(instance.vault.inventory.getCountById("ironBar")).toBe(1);
  await succeeds(socket.timeout(timeout).emitWithAck("interact", id, 0));
  await rejects(socket.timeout(timeout).emitWithAck("interact", id, 0), "MISSING_INPUT");
  expect(session.interactions).toHaveLength(1);
  expect(instance.vault.inventory.getCountById("ironBar")).toBe(0);
  expect(instance.inventory.getCountById("rustySword")).toBe(1);
  instance.inventory.add(new ItemInstance("ironBar", 1), true);
  await succeeds(socket.timeout(timeout).emitWithAck("move", "north-road-1"));
  await rejects(socket.timeout(timeout).emitWithAck("interact", id, 0), "NOT_FOUND");
  expect(session.interactions).toEqual([]);
  expect(instance.inventory.getCountById("ironBar")).toBe(1);
  expect(instance.inventory.getCountById("rustySword")).toBe(1);
});

test("a dungeon reset evacuates players, clears stale maps and replaces the entrance", async () => {
  const { socket, instance, session } = await play("Alice");
  const rooms = world.run(getLocations);
  const gate = rooms["dungeon-entrance"];
  const id = Array.from(gate.exits).find((exit) => exit.startsWith("dungeon-"))!;
  const oldRoom = rooms[id];
  world.run(() => {
    rooms.docks.exit(instance);
    oldRoom.enter(instance);
    session.map.addLocation(id);
    session.map.visited[id] = true;
    session.interactions.push({ entityId: new ObjectId(), type: "logOnly" });
  });
  await socket.timeout(timeout).emitWithAck("ping");
  const previous = session.map;
  world.run(regenerateDungeon);
  const state = await snapshot(socket);
  expect(state.location.id).toBe(gate.id);
  expect(gate.entities.has(instance)).toBe(true);
  expect(oldRoom.entities.has(instance)).toBe(false);
  expect(session.map).not.toBe(previous);
  expect(state.map.visited[id]).toBeUndefined();
  expect(state.interactions).toEqual([]);
  expect(server.sockets.adapter.rooms.get(id)?.has(socket.id!)).toBeFalsy();
  expect(server.sockets.adapter.rooms.get(gate.id)?.has(socket.id!)).toBe(true);
  const exits = Array.from(gate.exits).filter((exit) => exit.startsWith("dungeon-"));
  expect(exits).toHaveLength(1);
  expect(rooms[exits[0]]).not.toBe(oldRoom);
  expect(rooms[exits[0]].exits.has(gate.id)).toBe(true);
});

test("guild membership can only be revoked by the owner for a current member", async () => {
  const alice = await play("Alice");
  const bob = await play("Bob");
  const other = await play("Charlie");
  const guild = new Guild(alice.instance._id, [alice.instance._id, bob.instance._id]);
  const otherGuild = new Guild(other.instance._id, [other.instance._id]);
  alice.instance.guildId = guild._id;
  bob.instance.guildId = guild._id;
  other.instance.guildId = otherGuild._id;
  await world.run(async () => {
    await Guild.upsert(guild);
    await Guild.upsert(otherGuild);
  });
  const guildId = guild._id.toString();
  await rejects(bob.socket.timeout(timeout).emitWithAck("kickGuildMember", guildId, alice.instance._id.toString()), "FORBIDDEN");
  alice.socket.emit("kickGuildMember", guildId, other.instance._id.toString());
  await Promise.all([snapshot(bob.socket), snapshot(alice.socket)]);
  expect(alice.instance.guildId?.equals(guild._id)).toBe(true);
  expect(other.instance.guildId?.equals(otherGuild._id)).toBe(true);
  expect(bob.instance.guildId?.equals(guild._id)).toBe(true);

  const removed = new Promise<string>((resolve) => {
    bob.socket.on("addMessage", (message) => {
      if (message.includes("You have been kicked")) resolve(message);
    });
  });
  await succeeds(alice.socket.timeout(timeout).emitWithAck("kickGuildMember", guildId, bob.instance._id.toString()));
  expect(await removed).toContain(guild.name);
  expect(bob.instance.guildId).toBeUndefined();
  const saved = await world.run(() => Guild.fromId(guild._id));
  expect(saved?.members.map((id) => id.toString())).toEqual([alice.instance._id.toString()]);
});

test("a stale ability command cannot affect an entity in a different room", async () => {
  const { socket, instance } = await play("Alice");
  const bob = await play("Bob");
  const { ability, source } = world.run(() => {
    instance.inventory.add(new ItemInstance("healthPotion5", 2));
    const potion = instance.inventory.getById("healthPotion5")!;
    return instance.getAbilities().find((entry) => entry.source === potion)!;
  });
  bob.socket.emit("move", "town-square");
  await bob.socket.timeout(timeout).emitWithAck("ping");
  const health = bob.instance.getMaxHealth() - 5;
  bob.instance.health = health;
  socket.emit("activateAbility", ability.name, getAbilitySourceName(source), [bob.instance._id.toString()]);
  await socket.timeout(timeout).emitWithAck("ping");
  expect(bob.instance.health).toBe(health);
  expect(instance.inventory.getCountById("healthPotion5")).toBe(2);
});

test("a shop purchase spends the exact marked-up price and cannot be replayed without funds", async () => {
  const { instance } = await play("Buyer");
  await world.run(async () => {
    const { default: shop } = await import("@rmud3/core/gamedata/interactions/shopInteraction");
    instance.level = 10;
    instance.inventory.add(new ItemInstance("money", 3), true);
    const menu = await shop(instance, instance, undefined, undefined);
    if (!menu || "success" in menu) throw new Error("Failed to open menu");
    expect(menu!.recipes![0].input).toEqual({ money: 3 });
    expect(await shop(instance, instance, menu, 0)).toBe(menu);
    expect(await shop(instance, instance, menu, 0)).toMatchObject({ success: false, code: "MISSING_INPUT" });
    expect(instance.getCraftingInventory().getCountById("meat")).toBe(1);
    expect(instance.getCraftingInventory().getCountById("money")).toBe(0);
  });
});

test("reforging charges once across the bag and vault and rejects invalid slots", async () => {
  const { instance } = await play("Smith");
  await world.run(async () => {
    const { default: reforge } = await import("@rmud3/core/gamedata/interactions/reforgeInteraction");
    const menu = reforge(instance, instance, undefined, undefined, "Forge");
    if (!menu || "success" in menu) throw new Error("Failed to open menu");
    const sword = instance.equipment.items[0];
    const inventory = instance.getCraftingInventory();
    instance.inventory.add(new ItemInstance("money", 10), true);
    instance.vault.inventory.add(new ItemInstance("money", 15), true);
    for (const index of [-1, 0.5, 1]) {
      expect(reforge(instance, instance, menu, index, "Forge")).toMatchObject({
        success: false, code: "INVALID_ACTION",
      });
    }
    expect(inventory.getCountById("money")).toBe(25);
    expect(sword.reforge).toBeUndefined();
    reforge(instance, instance, menu, 0, "Forge");
    expect(inventory.getCountById("money")).toBe(0);
    expect(sword.reforge).toBeDefined();
    const rolled = sword.reforge;
    expect(reforge(instance, instance, menu, 0, "Forge")).toMatchObject({
      success: false, code: "MISSING_INPUT",
    });
    expect(sword.reforge).toBe(rolled);
    expect(instance.equipment.items).toEqual([sword]);
  });
});

test("vault transfers respect capacity and reject malformed quantities", async () => {
  const { instance } = await play("Keeper");
  await world.run(async () => {
    const { default: transfer } = await import("@rmud3/core/gamedata/interactions/inventoryInteraction");
    const vault = instance.vault.inventory;
    vault.maxWeight = 1;
    instance.inventory.add(new ItemInstance("coal", 4), true);
    const menu = transfer(instance, instance, undefined, undefined, vault, "Vault");
    if (!menu || "success" in menu) throw new Error("Failed to open menu");
    const move = (amount: number, insert: boolean) => {
      const action = EJSON.stringify({ item: new ItemInstance("coal", amount), insert });
      return transfer(instance, instance, menu, action, vault, "Vault");
    };
    for (const amount of [-1, 0.5, NaN]) {
      expect(move(amount, true)).toMatchObject({ success: false, code: "INVALID_ARGUMENT" });
    }
    expect(instance.inventory.getCountById("coal")).toBe(4);
    expect(vault.getCountById("coal")).toBe(0);
    move(4, true);
    expect(move(2, true)).toMatchObject({ success: false, code: "NO_SPACE" });
    expect(instance.inventory.getCountById("coal")).toBe(2);
    expect(vault.getCountById("coal")).toBe(2);
    move(4, false);
    move(4, false);
    expect(instance.inventory.getCountById("coal")).toBe(4);
    expect(vault.getCountById("coal")).toBe(0);
  });
});

test("repeated hits share XP by total damage and exclude bystanders", async () => {
  const alice = await play("Alice");
  const bob = await play("Bob");
  const observer = await play("Observer");
  world.run(() => {
    const { damagers } = alice.instance;
    damagers.addDamage(alice.instance, 1);
    damagers.addDamage(bob.instance, 6);
    damagers.addDamage(alice.instance, 1);
    damagers.distributeXp(80);
    expect(alice.instance.xp).toBe(20);
    expect(bob.instance.xp).toBe(60);
    expect(observer.instance.xp).toBe(0);
  });
});

test("a founder can invite a player with a guild stone and unlock shared perks", async () => {
  const { instance: owner } = await play("Founder");
  const { instance: member } = await play("Member");
  await world.run(async () => {
    const clearing = getLocations().clearing;
    const menhir = Array.from(clearing.entities).find(entity => entity.definitionId === "menhir")!;
    expect(menhir).toBeDefined();
    function carve(player: typeof owner, stone: ItemInstance) {
      getLocations()[player.location].exit(player);
      clearing.enter(player);
      player.inventory.add(stone, true);
      const stored = player.inventory.getById(stone.definitionId)!;
      const { ability, source } = player.getAbilities().find(entry => entry.source === stored)!;
      player.activateAbility(ability, [menhir], source);
      expect(player.inventory.getCountById(stone.definitionId)).toBe(0);
    }
    carve(owner, new ItemInstance("carvingStone", 1));
    await new Promise<void>(resolve => setImmediate(resolve));
    const guild = (await Guild.fromId(owner.guildId!))!;
    expect(guild.owner).toEqual(owner._id);
    expect(guild.members).toEqual([owner._id]);
    carve(member, new ItemInstance("guildStone", 1, undefined, guild._id, guild.name));
    await new Promise<void>(resolve => setImmediate(resolve));
    const joined = (await Guild.fromId(guild._id))!;
    expect(joined.members).toEqual([owner._id, member._id]);
    expect(member.guildId).toEqual(guild._id);
    expect(joined.getPerks().shopDiscount).toBe(0);
    joined.level = 3;
    expect(joined.getPerks().shopDiscount).toBeCloseTo(0.1);
    expect(joined.getPerks().guildStorageCapacity).toBe(250);
  });
});

test("a failed instance write reaches the save drain and a retry persists the player", async () => {
  const { instance } = await play("Writer");
  await world.run(async () => {
    const { jest } = await import("@jest/globals");
    const { savePlayer } = await import("@rmud3/core/utils");
    await drainPlayerSaves();
    const collections = getCollectionManager(await getWorldDb());
    const players = collections.getCollection(CollectionId.PlayerInstances);
    const failure = new Error("instance write failed");
    const write = jest.spyOn(players, "upsert").mockRejectedValueOnce(failure);
    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      instance.inventory.add(new ItemInstance("coal", 3), true);
      savePlayer(instance);
      await expect(drainPlayerSaves()).rejects.toMatchObject({ errors: [failure] });
      expect(log).toHaveBeenCalledWith(failure);
      savePlayer(instance);
      await drainPlayerSaves();
      expect(write).toHaveBeenCalledTimes(2);
      const stored = await players.get(instance._id);
      expect(stored!.inventory.items.find(item => item.definitionId === "coal")?.amount).toBe(3);
    } finally {
      write.mockRestore();
      log.mockRestore();
    }
  });
});

test("a late resume restores room membership exactly once", async () => {
  const { socket, instance, session } = await play("Alice");
  await disconnect(socket);
  world.advance(15000);
  const room = world.run(getLocations).docks;
  expect(room.entities.has(instance)).toBe(false);
  const client = await connect();
  expect(await client.timeout(timeout).emitWithAck("setSessionId", session._id)).toBe(true);
  expect(room.entities.has(instance)).toBe(true);
  expect((await snapshot(client)).self._id.equals(instance._id)).toBe(true);
});

test("another sign-in taking the same save disconnects the previous owner", async () => {
  const owner = await play("Alice");
  const [save] = await listSaves(owner.socket);
  const next = await connect();
  const token = await next.timeout(timeout).emitWithAck("signIn", email, password);
  expect(await next.timeout(timeout).emitWithAck("setSessionId", token!)).toBe(true);
  const disconnected = new Promise<string>(resolve => owner.socket.once("disconnect", resolve));
  await next.timeout(timeout).emitWithAck("selectSave", save.progress._id.toString());
  await disconnected;
  const stale = await connect();
  expect(await stale.timeout(timeout).emitWithAck("setSessionId", owner.session._id)).toBe(false);
  expect((await snapshot(next)).self._id.equals(owner.instance._id)).toBe(true);
  expect(world.run(getPlayerManager).isOnline.get(owner.instance._id.toString())).toBe(true);
});

test("invalid difficulty is rejected before creating a save", async () => {
  const { socket } = await register("Alice");
  socket.emit("createNewSave", "Broken", "unsupported" as Difficulty);
  expect(await listSaves(socket)).toEqual([]);
});

test("a dead player cannot quick loot", async () => {
  const { socket, instance } = await play("Alice");
  instance.inventory.add(new ItemInstance("coal", 2), true);
  socket.emit("dropItem", EJSON.stringify(instance.inventory.getById("coal")));
  await socket.timeout(timeout).emitWithAck("ping");
  expect(instance.inventory.getCountById("coal")).toBe(0);
  instance.health = 0;
  socket.emit("quickLoot");
  await socket.timeout(timeout).emitWithAck("ping");
  expect(instance.inventory.getCountById("coal")).toBe(0);
});

test("revoking an active session disconnects the player and blocks replay", async () => {
  const { socket, session } = await play("Alice");
  const closed = new Promise<string>(resolve => socket.once("disconnect", resolve));
  expect(world.run(() => getSessionManager().deleteSession(session._id))).toBe(true);
  expect(await closed).toBe("io server disconnect");
  const next = await connect();
  expect(await next.timeout(timeout).emitWithAck("setSessionId", session._id)).toBe(false);
});

test("a slower first write cannot overwrite a newer save", async () => {
  const { instance } = await play("Alice");
  await world.run(async () => {
    const { jest } = await import("@jest/globals");
    const { savePlayer } = await import("@rmud3/core/utils");
    await drainPlayerSaves();
    const players = getCollectionManager(await getWorldDb()).getCollection(CollectionId.PlayerInstances);
    const upsert = players.upsert.bind(players);
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    let signal!: () => void;
    const started = new Promise<void>(resolve => { signal = resolve; });
    const write = jest.spyOn(players, "upsert").mockImplementationOnce(async data => {
      signal();
      await blocked;
      return upsert(data);
    });
    try {
      instance.xp = 11;
      savePlayer(instance);
      await started;
      instance.xp = 22;
      savePlayer(instance);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(write).toHaveBeenCalledTimes(1);
      release();
      await drainPlayerSaves();
      expect(write).toHaveBeenCalledTimes(2);
      expect((await players.get(instance._id))?.xp).toBe(22);
    } finally {
      release();
      write.mockRestore();
    }
  });
});

test("losing guild membership blocks opening and reusing guild storage", async () => {
  const { socket, instance, session } = await play("Alice");
  const { chest, guild } = await world.run(async () => {
    const room = getLocations().clearing;
    getLocations()[instance.location].exit(instance);
    room.enter(instance);
    const chest = Array.from(room.entities).find(entity => entity.definitionId === "guildStorage")!;
    const guild = new Guild(instance._id, [instance._id]);
    await Guild.upsert(guild);
    return { chest, guild };
  });
  const id = chest._id.toString();
  socket.emit("startInteraction", id);
  await socket.timeout(timeout).emitWithAck("ping");
  expect(session.interactions).toHaveLength(0);
  instance.guildId = guild._id;
  const opened = nextState(socket, state =>
    state.interactions.some(interaction => interaction.entityId.toString() === id)
  );
  socket.emit("startInteraction", id);
  await opened;
  instance.guildId = undefined;
  const stack = new ItemInstance("coal", 2);
  instance.inventory.add(stack, true);
  socket.emit("interact", id, EJSON.stringify({ item: stack, insert: true }));
  await socket.timeout(timeout).emitWithAck("ping");
  expect(instance.inventory.getCountById("coal")).toBe(2);
  expect((await world.run(() => Guild.fromId(guild._id)))!.storage.getCountById("coal")).toBe(0);
});

test("gameplay acknowledgments distinguish missing credentials, character selection and malformed packets", async () => {
  const guest = await connect();
  await rejects(guest.timeout(timeout).emitWithAck("requestGameState"), "UNAUTHENTICATED");
  const menu = await register("Alice");
  await rejects(menu.socket.timeout(timeout).emitWithAck("quickLoot"), "NO_PLAYER");
  const { socket, instance } = await play("Bob");
  // Deliberately bypass the typed payloads as a third-party client can.
  const raw: Socket = socket;
  await rejects(raw.timeout(timeout).emitWithAck("move"), "INVALID_ARGUMENT");
  await rejects(raw.timeout(timeout).emitWithAck("quickLoot", "extra"), "INVALID_ARGUMENT");
  await rejects(raw.timeout(timeout).emitWithAck("activateAbility", "hit", "sword", [null]), "INVALID_ARGUMENT");
  await rejects(raw.timeout(timeout).emitWithAck("equip", null), "INVALID_ARGUMENT");
  await rejects(raw.timeout(timeout).emitWithAck("kickGuildMember", "bad", "bad"), "INVALID_ARGUMENT");
  await rejects(socket.timeout(timeout).emitWithAck("dropItem", "{bad"), "INVALID_ARGUMENT");
  await rejects(socket.timeout(timeout).emitWithAck("move", "workshop"), "INVALID_EXIT");
  await rejects(socket.timeout(timeout).emitWithAck("startInteraction", new ObjectId().toString()), "NOT_FOUND");
  await rejects(socket.timeout(timeout).emitWithAck("pinRecipe", new ObjectId().toString(), 0), "NOT_OPEN");
  const absent = new ItemInstance("coal", 1);
  await rejects(socket.timeout(timeout).emitWithAck("unequip", absent), "ITEM_NOT_FOUND");
  expect(instance.location).toBe("docks");
  await succeeds(socket.timeout(timeout).emitWithAck("chat", "still playing"));
  expect((await snapshot(socket)).chatMessages).toEqual([{ user: "Bob", message: "still playing" }]);
});

test("the acknowledgment reports an ability that rejected its effect", async () => {
  const { socket, instance } = await play("Alice");
  const { jest } = await import("@jest/globals");
  const { ability, source } = world.run(() => {
    instance.inventory.add(new ItemInstance("healthPotion5", 1));
    const potion = instance.inventory.getById("healthPotion5")!;
    return instance.getAbilities().find(entry => entry.source === potion)!;
  });
  instance.health = instance.getMaxHealth() - 10;
  // The potion creates a fresh ability on every lookup. Supply the same
  // effect to the socket handler so it exercises the real player rejection path.
  const rejected = jest.spyOn(ability, "activate").mockReturnValueOnce(false);
  const lookup = jest.spyOn(instance, "getAbilities").mockReturnValueOnce([{ ability, source }]);
  try {
    await rejects(socket.timeout(timeout).emitWithAck(
      "activateAbility", ability.name, getAbilitySourceName(source), [instance._id.toString()]
    ), "ABILITY_FAILED");
    expect(rejected).toHaveBeenCalledTimes(1);
    expect(instance.inventory.getCountById("healthPotion5")).toBe(1);
    expect(instance.health).toBe(instance.getMaxHealth() - 10);
  } finally {
    lookup.mockRestore();
    rejected.mockRestore();
  }
});

test("a rejected async command returns one sanitized error and leaves the connection usable", async () => {
  const { socket, instance } = await play("Alice");
  const { jest } = await import("@jest/globals");
  const exception = new Error("private database diagnostic");
  const read = jest.spyOn(Guild, "fromId").mockRejectedValueOnce(exception);
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    const member = instance._id.toString();
    const replies: GameCommandResult[] = [];
    await new Promise<void>((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error("Missing command acknowledgment")), timeout);
      socket.emit("kickGuildMember", new ObjectId().toString(), member, result => {
        clearTimeout(deadline);
        replies.push(result);
        resolve();
      });
    });
    await succeeds(socket.timeout(timeout).emitWithAck("chat", "online"));
    expect(replies).toEqual([{ success: false, code: "INTERNAL_ERROR", message: expect.any(String) }]);
    expect(JSON.stringify(replies)).not.toContain(exception.message);
    expect(log).toHaveBeenCalledWith("Gameplay command failed", "kickGuildMember", exception);
  } finally {
    read.mockRestore();
    log.mockRestore();
  }
});

test("SDK resolves equipment against the active save and rejects stale references", async () => {
  const client = createClient({ url, autoConnect: false });
  try {
    client.connect();
    const account = await client.signUp(email, "Alice", password);
    expect(account.sessionId).toBeTruthy();
    const initial = await client.createSave("Alice", ClientDifficulty.Normal);
    expect(initial.version).toBe(1);
    expect(typeof initial.self._id).toBe("string");
    const sword = initial.self.equipment.items[0];
    await succeeds(client.command("unequip", { ref: sword.ref }));
    const updated = await client.observe();
    expect(updated.revision).toBeGreaterThan(initial.revision);
    expect(updated.self.equipment.items).toHaveLength(0);
    expect(updated.self.inventory.items).toContainEqual(expect.objectContaining({ ref: sword.ref }));
    expect(await client.command("unequip", { ref: sword.ref })).toMatchObject({ success: false });
    await succeeds(client.command("equip", { ref: sword.ref }));
    expect((await client.observe()).self.equipment.items[0].ref).toBe(sword.ref);
  } finally {
    client.disconnect();
  }
});
