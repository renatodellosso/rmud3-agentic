/** @jest-environment node */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { commandGuard, type GameState, type Intent, type Mutation } from "@rmud3/sdk/protocol";
import { createClient, CommandOutcomeUnknown, Difficulty as ClientDifficulty } from "@rmud3/sdk";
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
import type { PlayerSave } from "@rmud3/core/types/types";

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
    auth: { protocol: 2 },
    autoConnect: false,
    reconnection: false,
    forceNew: true,
    transports: ["websocket"],
    timeout,
  });
  clients.add(socket);
  socket.on("snapshot", state => views.set(socket, state));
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
const views = new WeakMap<Client, GameState>();

async function findAbility(socket: Client, name: string, sourceName: string) {
  const state = await snapshot(socket);
  const entry = state.self.abilities.find(a => a.ability.name === name && a.source.name === sourceName);
  assert.ok(entry);
  return entry.ability.id;
}

// Raw packets intentionally bypass SDK validation to exercise the network boundary.
function packet(socket: Client, event: Mutation, args: unknown[]) {
  const state = views.get(socket);
  const expiresAt = Date.now() + 5000;
  const intent = { event, args } as Intent;
  return {
    commandId: expiresAt + ":" + randomUUID().replaceAll("-", ""), expiresAt, intent,
    selectionId: state?.selectionId ?? "", observedRevision: state?.revision ?? 1,
    worldRunId: state?.worldRunId ?? "", origin: state?.location.id ?? "",
    dungeonEpoch: state?.dungeonEpoch ?? 0, guard: state ? commandGuard(state.guards, intent) : "",
  };
}

function execute(socket: Client, event: Mutation, ...args: unknown[]) {
  return socket.timeout(timeout).emitWithAck("execute", packet(socket, event, args));
}

function nextState(socket: Client, matches: (state: GameState) => boolean = () => true): Promise<GameState> {
  return new Promise((resolve, reject) => {
    function receive(state: GameState) {
      if (!matches(state)) return;
      clearTimeout(timer);
      socket.off("snapshot", receive);
      resolve(state);
    }
    const timer = setTimeout(() => {
      socket.off("snapshot", receive);
      reject(new Error("Missing matching snapshot"));
    }, timeout);
    socket.on("snapshot", receive);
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
  const player = world.run(() => getPlayerManager().getPlayerByInstanceId(new ObjectId(state.self._id)));
  if (!player) throw new Error("Player did not enter the game");
  return { socket, session, instance: player.instance };
}

async function listSaves(socket: Client): Promise<PlayerSave[]> {
  const response = await socket.timeout(timeout).emitWithAck("getSaveSelectPageData");
  return JSON.parse(response) as PlayerSave[];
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
  expect(a.self._id === alice.instance._id.toString()).toBe(true);
  expect(b.self._id === bob.instance._id.toString()).toBe(true);
  expect(a.progress.playerInstanceId === a.self._id).toBe(true);
  expect(b.progress.playerInstanceId === b.self._id).toBe(true);
  expect(a.location.entities.map((entity) => entity.name)).toEqual(expect.arrayContaining(["Alice", "Bob"]));
  expect(a.location.id).toBe("docks");
  expect(a.self.equipment.items[0].canActAt).toBe(alice.instance.equipment.items[0].canActAt.getTime());
});

test("chat reaches both players exactly once and blank and oversized messages are ignored", async () => {
  const alice = await play("Alice");
  const bob = await play("Bob");
  const message = "x".repeat(400);
  const received: string[] = [];
  bob.socket.on("addMessage", (line) => received.push(line));
  await rejects(execute(alice.socket, "chat", "   "), "INVALID_MESSAGE");
  await rejects(execute(alice.socket, "chat", "x".repeat(401)), "INVALID_MESSAGE");
  await succeeds(execute(alice.socket, "chat", message));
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
  await rejects(execute(socket, "move", "town-square"), "DEAD");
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
  await succeeds(execute(alice.socket, "move", "town-square"));
  const state = await snapshot(bob.socket);
  expect(state.location.entities.some((entity) => entity._id === alice.instance._id.toString())).toBe(false);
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
  expect(state.self._id === instance._id.toString()).toBe(true);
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
  await snapshot(socket);
  await succeeds(execute(socket, "quickLoot"));
  await rejects(execute(socket, "quickLoot"), "NOTHING_TO_LOOT");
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
  const abilityId = await findAbility(socket, ability.name, getAbilitySourceName(source));
  const max = instance.getMaxHealth();
  instance.health = max - 10;
  await rejects(execute(socket, "activateAbility", "forged", [target]), "UNKNOWN_ABILITY");
  expect(instance.health).toBe(max - 10);
  expect(instance.inventory.getCountById("healthPotion5")).toBe(3);
  await succeeds(execute(socket, "activateAbility", abilityId, [target]));
  await rejects(execute(socket, "activateAbility", abilityId, [target]), "COOLDOWN");
  expect(instance.inventory.getCountById("healthPotion5")).toBe(2);
  expect(instance.health).toBe(max - 5);
  world.advance(100);
  await execute(socket, "activateAbility", abilityId, [target]);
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
  expect(saves[0].instance._id).toMatch(/^[a-f0-9]{24}$/);
  expect(saves[0].progress._id).toMatch(/^[a-f0-9]{24}$/);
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
  expect(state.self._id === owner.instance._id.toString()).toBe(true);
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
    expect(await collections.getCollection(CollectionId.PlayerProgresses).get(new ObjectId(save.progress._id))).toBeNull();
  });
});

test("dropping more than the stack holds cannot create extra items", async () => {
  const { socket, instance } = await play("Alice");
  instance.inventory.add(new ItemInstance("coal", 4));
  const room = world.run(getLocations).docks;
  const coal = instance.inventory.getById("coal")!;
  await snapshot(socket);
  const payload = { ref: views.get(socket)!.self.inventory.items.find(item => item.definitionId === coal.definitionId)!.ref };
  await succeeds(execute(socket, "dropItem", payload, 100));
  const containers = Array.from(room.entities).filter(
    (entity): entity is ContainerInstance => entity instanceof ContainerInstance
  );
  expect(containers).toHaveLength(1);
  expect(containers[0].inventory.getCountById("coal")).toBe(4);
  expect(instance.inventory.getCountById("coal")).toBe(0);
  await execute(socket, "quickLoot");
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
  weapon.canActAt = 0;
  await succeeds(execute(socket, "unequip", { ref: weapon.ref }));
  const bag = await unequipped;
  expect(bag.self.equipment.items).toHaveLength(0);
  const sword = bag.self.inventory.items.find((item) => item.definitionId === "rustySword")!;
  expect(sword.amount).toBe(1);
  expect(sword.canActAt).toEqual(deadline.getTime());

  const equipped = nextState(socket);
  sword.canActAt = 0;
  await succeeds(execute(socket, "equip", { ref: sword.ref }));
  const state = await equipped;
  expect(state.self.equipment.items[0].canActAt).toEqual(deadline.getTime());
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
  socket.emit("execute", packet(socket, "chat", ["stale"]));
  await snapshot(next);
  const delivered = new Promise<string>((resolve) => next.once("addMessage", resolve));
  await execute(next, "chat", "current");
  expect(await delivered).toBe("Alice: current");
  expect((await snapshot(next)).chatMessages).toEqual([{ user: "Alice", message: "current" }]);
});

test("malformed session IDs do not crash a socket or authorize anonymous play", async () => {
  const socket = await connect();
  expect(await socket.timeout(timeout).emitWithAck("setSessionId", "bad-id")).toBe(false);
  await execute(socket, "move", "town-square");
  socket.emit("requestGameState");
  await execute(socket, "chat", "anonymous");
  socket.emit("selectSave", "bad-id");
  expect(await listSaves(socket)).toEqual([]);
  const player = await play("Alice");
  expect((await snapshot(player.socket)).chatMessages).toEqual([]);
});

test("invalid packets do not change the player or prevent subsequent valid actions", async () => {
  const { socket, instance } = await play("Alice");
  const original = await snapshot(socket);
  await execute(socket, "move", "tavern");
  await execute(socket, "move", "dungeon-unknown");
  await execute(socket, "startInteraction", new ObjectId().toString());
  await execute(socket, "equip", new ItemInstance("ironHelmet", 1));
  await execute(socket, "dropItem", "{invalid");
  const raw = socket;
  await execute(raw, "chat", { text: "bad" });
  await execute(raw, "activateAbility", null, 1, {});
  await execute(raw, "equip", null);
  const unchanged = await snapshot(socket);
  expect(unchanged.self.location).toBe("docks");
  expect(unchanged.self.inventory).toEqual(original.self.inventory);
  expect(unchanged.self.equipment).toEqual(original.self.equipment);
  expect(unchanged.chatMessages).toEqual([]);
  expect(unchanged.interactions).toEqual([]);
  await execute(socket, "move", "town-square");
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
  const abilityId = await findAbility(socket, ability.name, getAbilitySourceName(source));
  const health = instance.getMaxHealth() - 5;
  instance.health = health;
  for (const targets of [[], [id, id], [id, new ObjectId().toString()], ["docks"], ["missing"]]) {
    await rejects(execute(socket, "activateAbility", abilityId, targets), "INVALID_TARGET");
    expect(instance.health).toBe(health);
    expect(instance.inventory.getCountById("healthPotion5")).toBe(2);
  }
  await execute(socket, "activateAbility", abilityId, [id]);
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
    await execute(socket, "move", exit);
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
  await succeeds(execute(socket, "startInteraction", id));
  await rejects(execute(socket, "startInteraction", id), "ALREADY_OPEN");
  const state = await started;
  expect(state.interactions).toHaveLength(1);
  const recipe = state.interactions[0].recipes![0];
  const oldMenu = packet(socket, "interact", [id, 0]);
  const previous = session.interactions[0];
  session.interactions[0] = { ...previous };
  await rejects(socket.timeout(timeout).emitWithAck("execute", oldMenu), "STALE_STATE");
  expect(instance.vault.inventory.getCountById("ironBar")).toBe(1);
  expect(instance.inventory.getCountById("rustySword")).toBe(0);
  await snapshot(socket);
  expect(recipe.input).toEqual({ ironBar: 1 });
  await rejects(execute(socket, "pinRecipe", id, -1), "INVALID_ARGUMENT");
  await rejects(execute(socket, "pinRecipe", id, 0.5), "INVALID_ARGUMENT");
  expect(instance.pinnedRecipe).toBeUndefined();
  await succeeds(execute(socket, "pinRecipe", id, 0));
  expect(instance.pinnedRecipe?.input).toEqual(recipe.input);
  await rejects(execute(socket, "interact", id, 9999), "INVALID_ACTION");
  expect(instance.vault.inventory.getCountById("ironBar")).toBe(1);
  await succeeds(execute(socket, "interact", id, 0));
  await rejects(execute(socket, "interact", id, 0), "MISSING_INPUT");
  expect(session.interactions).toHaveLength(1);
  expect(instance.vault.inventory.getCountById("ironBar")).toBe(0);
  expect(instance.inventory.getCountById("rustySword")).toBe(1);
  instance.inventory.add(new ItemInstance("ironBar", 1), true);
  await succeeds(execute(socket, "move", "north-road-1"));
  await rejects(execute(socket, "interact", id, 0), "NOT_FOUND");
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
  const beforeReset = await snapshot(socket);
  const oldExit = beforeReset.location.exits[0].id;
  const oldMove = packet(socket, "move", [oldExit]);
  world.run(regenerateDungeon);
  await rejects(socket.timeout(timeout).emitWithAck("execute", oldMove), "STALE_STATE");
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
  await Promise.all([snapshot(alice.socket), snapshot(bob.socket)]);
  const guildId = guild._id.toString();
  await rejects(execute(bob.socket, "kickGuildMember", guildId, alice.instance._id.toString()), "FORBIDDEN");
  await execute(alice.socket, "kickGuildMember", guildId, other.instance._id.toString());
  await Promise.all([snapshot(bob.socket), snapshot(alice.socket)]);
  expect(alice.instance.guildId?.equals(guild._id)).toBe(true);
  expect(other.instance.guildId?.equals(otherGuild._id)).toBe(true);
  expect(bob.instance.guildId?.equals(guild._id)).toBe(true);

  const removed = new Promise<string>((resolve) => {
    bob.socket.on("addMessage", (message) => {
      if (message.includes("You have been kicked")) resolve(message);
    });
  });
  await succeeds(execute(alice.socket, "kickGuildMember", guildId, bob.instance._id.toString()));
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
  await execute(bob.socket, "move", "town-square");
  await bob.socket.timeout(timeout).emitWithAck("ping");
  const health = bob.instance.getMaxHealth() - 5;
  bob.instance.health = health;
  const abilityId = await findAbility(socket, ability.name, getAbilitySourceName(source));
  await execute(socket, "activateAbility", abilityId, [bob.instance._id.toString()]);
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
  expect((await snapshot(client)).self._id === instance._id.toString()).toBe(true);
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
  expect((await snapshot(next)).self._id === owner.instance._id.toString()).toBe(true);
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
  await snapshot(socket);
  await succeeds(execute(socket, "dropItem", { ref: views.get(socket)!.self.inventory.items.find(item => item.definitionId === "coal")!.ref }, 2));
  await socket.timeout(timeout).emitWithAck("ping");
  expect(instance.inventory.getCountById("coal")).toBe(0);
  instance.health = 0;
  await rejects(execute(socket, "quickLoot"), "DEAD");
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
  await execute(socket, "startInteraction", id);
  await socket.timeout(timeout).emitWithAck("ping");
  expect(session.interactions).toHaveLength(0);
  instance.guildId = guild._id;
  const opened = nextState(socket, state =>
    state.interactions.some(interaction => interaction.entityId.toString() === id)
  );
  await execute(socket, "startInteraction", id);
  await opened;
  instance.guildId = undefined;
  const stack = new ItemInstance("coal", 2);
  instance.inventory.add(stack, true);
  await snapshot(socket);
  await execute(socket, "interact", id, { item: views.get(socket)!.self.inventory.items.find(item => item.definitionId === "coal")!, amount: 2, insert: true });
  await socket.timeout(timeout).emitWithAck("ping");
  expect(instance.inventory.getCountById("coal")).toBe(2);
  expect((await world.run(() => Guild.fromId(guild._id)))!.storage.getCountById("coal")).toBe(0);
});

test("gameplay acknowledgments distinguish missing credentials, character selection and malformed packets", async () => {
  const guest = await connect();
  await rejects(guest.timeout(timeout).emitWithAck("requestGameState"), "UNAUTHENTICATED");
  const menu = await register("Alice");
  await rejects(execute(menu.socket, "quickLoot"), "NO_PLAYER");
  const { socket, instance } = await play("Bob");
  // Deliberately bypass the typed payloads as a third-party client can.
  const raw = socket;
  await rejects(execute(raw, "move"), "INVALID_ARGUMENT");
  await rejects(execute(raw, "quickLoot", "extra"), "INVALID_ARGUMENT");
  await rejects(execute(raw, "activateAbility", "hit", "sword", [null]), "INVALID_ARGUMENT");
  await rejects(execute(raw, "equip", null), "INVALID_ARGUMENT");
  await rejects(execute(raw, "kickGuildMember", "bad", "bad"), "INVALID_ARGUMENT");
  await rejects(execute(socket, "dropItem", "{bad"), "INVALID_ARGUMENT");
  await rejects(execute(socket, "move", "workshop"), "INVALID_EXIT");
  await rejects(execute(socket, "startInteraction", new ObjectId().toString()), "NOT_FOUND");
  await rejects(execute(socket, "pinRecipe", new ObjectId().toString(), 0), "NOT_OPEN");
  const absent = { ref: "missing" };
  await rejects(execute(socket, "unequip", absent), "INVALID_ARGUMENT");
  expect(instance.location).toBe("docks");
  await succeeds(execute(socket, "chat", "still playing"));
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
  const abilityId = await findAbility(socket, ability.name, getAbilitySourceName(source));
  const rejected = jest.spyOn(ability, "activate").mockReturnValueOnce(false);
  const lookup = jest.spyOn(instance, "getAbilities").mockReturnValue([{ ability, source }]);
  try {
    await rejects(execute(socket, "activateAbility", abilityId, [instance._id.toString()]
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
      socket.emit("execute", packet(socket, "kickGuildMember", [new ObjectId().toString(), member]), result => {
        clearTimeout(deadline);
        replies.push(result);
        resolve();
      });
    });
    await succeeds(execute(socket, "chat", "online"));
    expect(replies).toEqual([{ success: false, code: "OUTCOME_UNKNOWN", message: expect.any(String) }]);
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
    expect(initial.version).toBe(2);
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

test("a lost move ACK can be reconciled after a takeover without moving twice", async () => {
  const { socket, instance, session } = await play("Walker");
  const { jest } = await import("@jest/globals");
  const moves = jest.spyOn(instance, "move");
  const move = packet(socket, "move", ["town-square"]);
  const waiting = nextState(socket, state => state.location.id === "town-square");
  // Close the transport after the effect is visible, without using its ACK.
  socket.emit("execute", move, () => {});
  await waiting;
  await disconnect(socket);
  const next = await connect();
  expect(await next.timeout(timeout).emitWithAck("setSessionId", session._id)).toBe(true);
  const view = await snapshot(next);
  expect(view.location.id).toBe("town-square");
  expect(view.selectionId).not.toBe(move.selectionId);
  const key = { commandId: move.commandId, worldRunId: move.worldRunId };
  await expect(next.timeout(timeout).emitWithAck("receipt", key))
    .resolves.toEqual({ status: "applied", result: { success: true } });
  await succeeds(next.timeout(timeout).emitWithAck("execute", move));
  expect(moves).toHaveBeenCalledTimes(1);
  const stranger = await play("Other");
  expect(await stranger.socket.timeout(timeout).emitWithAck("receipt", key)).toEqual({ status: "unknown" });
  await rejects(next.timeout(timeout).emitWithAck("execute", packet(socket, "move", ["town-square"])), "STALE_STATE");
  moves.mockRestore();
});

test("pending and completed duplicates share one effect and conflicting IDs are rejected", async () => {
  const { socket, session } = await play("Alice");
  const action = packet(socket, "chat", ["single"]);
  const emit = () => socket.timeout(timeout).emitWithAck("execute", action);
  await Promise.all([succeeds(emit()), succeeds(emit())]);
  await succeeds(emit());
  const forged = { ...action, intent: { event: "chat", args: ["different"] } as Intent };
  await rejects(socket.timeout(timeout).emitWithAck("execute", forged), "ID_CONFLICT");
  expect(session.chatMessages).toEqual([{ user: "Alice", message: "single" }]);
});

test("unversioned, expired and stale intents cannot move the character", async () => {
  const { socket, instance } = await play("Alice");
  const move = packet(socket, "move", ["town-square"]);
  const expired = Date.now() - 1;
  await rejects(socket.timeout(timeout).emitWithAck("move", "town-square"), "INVALID_ARGUMENT");
  await rejects(socket.timeout(timeout).emitWithAck("execute", {
    ...move, commandId: expired + move.commandId.slice(13), expiresAt: expired,
  }), "EXPIRED");
  await rejects(socket.timeout(timeout).emitWithAck("execute", { ...move, worldRunId: randomUUID() }), "STALE_STATE");
  expect(instance.location).toBe("docks");
  await succeeds(execute(socket, "chat", "unrelated"));
  await snapshot(socket);
  await succeeds(socket.timeout(timeout).emitWithAck("execute", move));
  await snapshot(socket);
  const stale = packet(socket, "move", ["docks"]);
  await succeeds(execute(socket, "move", "tavern"));
  await rejects(socket.timeout(timeout).emitWithAck("execute", stale), "STALE_STATE");
  expect(instance.location).toBe("tavern");
});

test("a replacement stack with the same definition cannot be dropped using an old decision", async () => {
  const { socket, instance } = await play("Alice");
  instance.inventory.add(new ItemInstance("coal", 3), true);
  const state = await snapshot(socket);
  const coal = state.self.inventory.items.find(item => item.definitionId === "coal")!;
  const drop = packet(socket, "dropItem", [{ ref: coal.ref }, 1]);
  instance.inventory.remove(new ItemInstance("coal", 3));
  instance.inventory.add(new ItemInstance("coal", 3), true);
  await rejects(socket.timeout(timeout).emitWithAck("execute", drop), "STALE_STATE");
  expect(instance.inventory.getCountById("coal")).toBe(3);
});

test("two looters cannot both take the last stack", async () => {
  const a = await play("Alice");
  const b = await play("Bob");
  const chest = new ContainerInstance("docks", "Last", [new ItemInstance("coal", 1)]);
  world.run(getLocations).docks.entities.add(chest);
  await Promise.all([snapshot(a.socket), snapshot(b.socket)]);
  const results = await Promise.all([execute(a.socket, "quickLoot"), execute(b.socket, "quickLoot")]);
  expect(results.filter(result => result.success)).toHaveLength(1);
  expect(results).toContainEqual(expect.objectContaining({ code: "STALE_STATE" }));
  expect(chest.inventory.getCountById("coal")).toBe(0);
  expect(a.instance.inventory.getCountById("coal") + b.instance.inventory.getCountById("coal")).toBe(1);
});

test("a deliberately dropped SDK acknowledgment exposes a recoverable key and never repeats the effect", async () => {
  const client = createClient({ url, timeoutMs: 750 });
  try {
    assert.ok((await client.signUp(email, "Probe", password)).sessionId);
    const initial = await client.createSave("Receipt", ClientDifficulty.Normal);
    const peer = Array.from(server.sockets.sockets.values())[0];
    let requests = 0;
    peer.use((args, next) => {
      if (args[0] === "execute") {
        requests++;
        // Drop the actual transport ACK while leaving all gameplay handlers intact.
        args[args.length - 1] = () => {};
      }
      next();
    });
    const action = client.prepare(initial, "move", "town-square");
    const lost = await client.submit(action).catch(error => error);
    assert.ok(lost instanceof CommandOutcomeUnknown);
    expect(lost.key.commandId).toBe(action.commandId);
    expect(await client.outcome(lost.key)).toEqual({ status: "applied", result: { success: true } });
    expect((await client.observe()).location.id).toBe("town-square");
    expect(requests).toBe(1);
  } finally {
    client.disconnect();
  }
});

test("a player losing ownership during a guild read cannot commit, and the replacement cannot overlap it", async () => {
  const { socket, instance, session } = await play("Alice");
  const other = await play("Bob");
  const guild = new Guild(instance._id, [instance._id, other.instance._id]);
  instance.guildId = other.instance.guildId = guild._id;
  await world.run(() => Guild.upsert(guild));
  await snapshot(socket);
  const { jest } = await import("@jest/globals");
  let release!: () => void;
  let entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const original = Guild.fromId;
  const read = jest.spyOn(Guild, "fromId").mockImplementationOnce(async id => {
    entered();
    await blocked;
    return original(id);
  });
  const action = packet(socket, "kickGuildMember", [guild._id.toString(), other.instance._id.toString()]);
  try {
    socket.emit("execute", action, () => {});
    await waiting;
    const replacement = await connect();
    expect(await replacement.timeout(timeout).emitWithAck("setSessionId", session._id)).toBe(true);
    await snapshot(replacement);
    expect(await replacement.timeout(timeout).emitWithAck("receipt", action)).toEqual({ status: "pending" });
    await rejects(execute(replacement, "move", "town-square"), "BUSY");
    await succeeds(execute(replacement, "chat", "still here"));
    release();
    const receipt = await replacement.timeout(timeout).emitWithAck("receipt", action);
    expect(receipt).toMatchObject({ status: "rejected", result: { success: false, code: "NOT_OWNER" } });
    expect(other.instance.guildId?.equals(guild._id)).toBe(true);
    expect((await world.run(() => Guild.fromId(guild._id)))!.members).toHaveLength(2);
  } finally {
    release();
    read.mockRestore();
  }
});


test("two guild members cannot both withdraw the last stored item", async () => {
  const alice = await play("Alice");
  const bob = await play("Bob");
  const peers = [alice, bob];
  const guild = new Guild(alice.instance._id, peers.map(peer => peer.instance._id));
  const id = await world.run(async () => {
    guild.storage.add(new ItemInstance("coal", 1), true);
    await Guild.upsert(guild);
    const room = getLocations().clearing;
    for (const { instance } of peers) {
      getLocations()[instance.location].exit(instance);
      instance.guildId = guild._id;
      room.enter(instance);
    }
    return Array.from(room.entities).find(entity => entity.definitionId === "guildStorage")!._id.toString();
  });
  const actions = await Promise.all(peers.map(async ({ socket }) => {
    await snapshot(socket);
    await succeeds(execute(socket, "startInteraction", id));
    const state = await snapshot(socket);
    const coal = state.interactions.find(menu => menu.entityId === id)!.inventory!.items[0];
    expect(coal.amount).toBe(1);
    return packet(socket, "interact", [id, { item: { ref: coal.ref }, amount: 1, insert: false }]);
  }));
  const results = await Promise.all(peers.map(({ socket }, i) =>
    socket.timeout(timeout).emitWithAck("execute", actions[i])));
  expect(results).toContainEqual({ success: true });
  expect(results).toContainEqual(expect.objectContaining({ success: false, code: "STALE_STATE" }));
  const stored = await world.run(() => Guild.fromId(guild._id));
  expect(stored!.storage.getCountById("coal")).toBe(0);
  expect(peers.reduce((total, { instance }) => total + instance.inventory.getCountById("coal"), 0)).toBe(1);
});

test("dungeon regeneration invalidates even a movement decision made at the same gate", async () => {
  const { socket, instance } = await play("Alice");
  world.run(() => {
    const rooms = getLocations();
    rooms.docks.exit(instance);
    rooms["dungeon-entrance"].enter(instance);
  });
  const view = await snapshot(socket);
  const destination = view.location.exits.find(exit => exit.id.startsWith("dungeon-"))!;
  const old = packet(socket, "move", [destination.id]);
  world.run(regenerateDungeon);
  await rejects(socket.timeout(timeout).emitWithAck("execute", old), "STALE_STATE");
  expect(instance.location).toBe("dungeon-entrance");
  const current = await snapshot(socket);
  expect(current.dungeonEpoch).toBeGreaterThan(view.dungeonEpoch);
});

test("expired receipts disappear without reopening the replay window", async () => {
  const { socket } = await play("Alice");
  const wrong = packet(socket, "move", ["town-square"]);
  const { CommandLedger } = await import("../src/protocol/ledger");
  let time = Date.now();
  const ledger = new CommandLedger(() => time);
  let effects = 0;
  const apply = async () => {
    effects++;
    return { success: true } as const;
  };
  await succeeds(Promise.resolve(ledger.run("Alice", wrong, apply)));
  expect(ledger.lookup("Alice", wrong.commandId).status).toBe("applied");
  time += 65_000;
  expect(ledger.lookup("Alice", wrong.commandId)).toEqual({ status: "unknown" });
  await rejects(Promise.resolve(ledger.run("Alice", wrong, apply)), "EXPIRED");
  const renewed = { ...wrong, expiresAt: time + 1000 };
  await rejects(Promise.resolve(ledger.run("Alice", renewed, apply)), "EXPIRED");
  expect(effects).toBe(1);
});


test("chat throttling preserves action and receipt capacity", async () => {
  const { socket, session } = await play("Alice");
  const chat = packet(socket, "chat", ["one"]);
  const attempts = await Promise.all(Array.from({ length: 15 }, () =>
    socket.timeout(timeout).emitWithAck("execute", chat)));
  expect(attempts).toContainEqual(expect.objectContaining({ code: "RATE_LIMITED" }));
  expect(await socket.timeout(timeout).emitWithAck("receipt", chat)).toMatchObject({ status: "applied" });
  await succeeds(execute(socket, "move", "town-square"));
  expect(session.chatMessages).toHaveLength(1);
});

test("a forged revision or extended deadline cannot substitute for a server observation", async () => {
  const { socket, instance } = await play("Alice");
  const move = packet(socket, "move", ["town-square"]);
  await rejects(socket.timeout(timeout).emitWithAck("execute", {
    ...move, observedRevision: move.observedRevision + 1000,
  }), "STALE_STATE");
  const refreshed = packet(socket, "move", ["town-square"]);
  const later = Date.now() + 90_000;
  await rejects(socket.timeout(timeout).emitWithAck("execute", {
    ...refreshed, commandId: later + refreshed.commandId.slice(13), expiresAt: later,
  }), "EXPIRED");
  expect(instance.location).toBe("docks");
});

test("save selection and creation acknowledge failures instead of hanging", async () => {
  const anon = await connect();
  expect(await anon.timeout(timeout).emitWithAck("selectSave", new ObjectId().toString()))
    .toMatchObject({ success: false, code: "UNAUTHENTICATED" });
  expect(await anon.timeout(timeout).emitWithAck("createNewSave", "Anon", Difficulty.Normal))
    .toMatchObject({ success: false, code: "UNAUTHENTICATED" });

  const { socket: alice } = await register("Alice");
  expect(await alice.timeout(timeout).emitWithAck("selectSave", "bad-id"))
    .toMatchObject({ success: false, code: "INVALID_ARGUMENT" });
  expect(await alice.timeout(timeout).emitWithAck("createNewSave", "Broken", "unsupported" as Difficulty))
    .toMatchObject({ success: false, code: "INVALID_ARGUMENT" });

  const bob = await play("Bob");
  const [bobSave] = await listSaves(bob.socket);
  expect(await alice.timeout(timeout).emitWithAck("selectSave", bobSave.progress._id.toString()))
    .toMatchObject({ success: false, code: "FORBIDDEN" });
});

test("auth and save events are rate limited per connection", async () => {
  const socket = await connect();
  const attempts = await Promise.all(Array.from({ length: 35 }, () =>
    socket.timeout(timeout).emitWithAck("selectSave", "bad-id")));
  expect(attempts).toContainEqual(expect.objectContaining({ success: false, code: "RATE_LIMITED" }));
});
