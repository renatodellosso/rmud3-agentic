/** @jest-environment node */
import Guild from "lib/types/Guild";
import { regenerateDungeon } from "lib/dungeongeneration/regenerateDungeon";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import { EJSON, ObjectId } from "bson";
import { io, type Socket } from "socket.io-client";
import { createGameWorld } from "lib/GameWorld";
import registerListeners from "lib/socketlisteners/registerListeners";
import { Io, TypedServer } from "lib/types/socketioserverutils";
import type { ClientToServerEvents, ServerToClientEvents } from "lib/types/socketiotypes";
import { getAbilitySourceName } from "lib/types/Ability";
import { ItemInstance } from "lib/types/item";
import { ContainerInstance } from "lib/types/entities/container";
import getCollectionManager from "lib/getCollectionManager";
import { getWorldDb } from "lib/getMongoClient";
import CollectionId from "lib/types/CollectionId";
import { drainPlayerSaves, setSingleton } from "lib/utils";
import getLocations from "lib/locations";
import getSessionManager from "lib/SessionManager";
import getPlayerManager from "lib/PlayerManager";
import Difficulty from "lib/types/Difficulty";
import type { GameState, PlayerSave } from "lib/types/types";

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

function snapshot(socket: Client) {
  const result = nextState(socket);
  socket.emit("requestGameState");
  return result;
}

async function register(name: string) {
  const socket = await connect();
  const id = await socket.timeout(timeout).emitWithAck(
    "signUp", name.toLowerCase() + "@example.com", name, password
  );
  if (!id) throw new Error("Registration failed for " + name);
  const session = world.run(() => getSessionManager().getSession(new ObjectId(id)));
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
  expect(ObjectId.isValid(id!)).toBe(true);
  const second = await connect();
  expect(await second.timeout(timeout).emitWithAck("setSessionId", id!)).toBe(true);
});

test("sign-in rejects the wrong password and returns a fresh session for the same account", async () => {
  const first = await connect();
  const registered = await first.timeout(timeout).emitWithAck("signUp", email, "Alice", password);
  const client = await connect();
  expect(await client.timeout(timeout).emitWithAck("signIn", email, "incorrect")).toBeFalsy();
  const id = await client.timeout(timeout).emitWithAck("signIn", email, password);
  expect(ObjectId.isValid(id!)).toBe(true);
  expect(id).not.toBe(registered);
  world.run(() => {
    const sessions = getSessionManager();
    const account = sessions.getSession(new ObjectId(registered))!.accountId;
    expect(sessions.getSession(new ObjectId(id))!.accountId.equals(account)).toBe(true);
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
  alice.socket.emit("chat", "   ");
  alice.socket.emit("chat", "x".repeat(401));
  alice.socket.emit("chat", message);
  // A state request following the messages is an ordered round trip.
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
  socket.emit("move", "town-square");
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
  alice.socket.emit("move", "town-square");
  await alice.socket.timeout(timeout).emitWithAck("ping");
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
  socket.emit("quickLoot");
  socket.emit("quickLoot");
  await socket.timeout(timeout).emitWithAck("ping");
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
  socket.emit("activateAbility", ability.name, "forged", [target]);
  await socket.timeout(timeout).emitWithAck("ping");
  expect(instance.health).toBe(max - 10);
  expect(instance.inventory.getCountById("healthPotion5")).toBe(3);
  socket.emit("activateAbility", ability.name, sourceName, [target]);
  socket.emit("activateAbility", ability.name, sourceName, [target]);
  await socket.timeout(timeout).emitWithAck("ping");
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
  socket.emit("dropItem", payload);
  await socket.timeout(timeout).emitWithAck("ping");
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
  const original = await snapshot(socket);
  const weapon = original.self.equipment.items[0];
  expect(weapon.definitionId).toBe("rustySword");
  expect(instance.inventory.getCountById("rustySword")).toBe(0);

  const unequipped = nextState(socket);
  socket.emit("unequip", weapon);
  const bag = await unequipped;
  expect(bag.self.equipment.items).toHaveLength(0);
  const sword = bag.self.inventory.items.find((item) => item.definitionId === "rustySword")!;
  expect(sword.amount).toBe(1);

  const equipped = nextState(socket);
  socket.emit("equip", sword);
  const state = await equipped;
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
    socket.emit("activateAbility", ability.name, name, targets);
    await socket.timeout(timeout).emitWithAck("ping");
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
  socket.emit("startInteraction", id);
  const state = await started;
  expect(state.interactions).toHaveLength(1);
  const recipe = state.interactions[0].recipes![0];
  expect(recipe.input).toEqual({ ironBar: 1 });
  socket.emit("pinRecipe", id, -1);
  socket.emit("pinRecipe", id, 0.5);
  await socket.timeout(timeout).emitWithAck("ping");
  expect(instance.pinnedRecipe).toBeUndefined();
  socket.emit("pinRecipe", id, 0);
  await socket.timeout(timeout).emitWithAck("ping");
  expect(instance.pinnedRecipe?.input).toEqual(recipe.input);
  socket.emit("interact", id, 9999);
  await socket.timeout(timeout).emitWithAck("ping");
  expect(instance.vault.inventory.getCountById("ironBar")).toBe(1);
  socket.emit("interact", id, 0);
  await socket.timeout(timeout).emitWithAck("ping");
  expect(instance.vault.inventory.getCountById("ironBar")).toBe(0);
  expect(instance.inventory.getCountById("rustySword")).toBe(1);
  instance.inventory.add(new ItemInstance("ironBar", 1), true);
  socket.emit("move", "north-road-1");
  socket.emit("interact", id, 0);
  await socket.timeout(timeout).emitWithAck("ping");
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
  bob.socket.emit("kickGuildMember", guildId, alice.instance._id.toString());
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
  alice.socket.emit("kickGuildMember", guildId, bob.instance._id.toString());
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
