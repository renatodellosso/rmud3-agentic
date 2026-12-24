/** @jest-environment node */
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

function nextState(socket: Client): Promise<GameState> {
  return new Promise((resolve, reject) => {
    function receive(payload: string) {
      clearTimeout(timer);
      resolve(EJSON.parse(payload) as GameState);
    }
    const timer = setTimeout(() => {
      socket.off("setGameState", receive);
      reject(new Error("Missing setGameState"));
    }, timeout);
    socket.once("setGameState", receive);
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
