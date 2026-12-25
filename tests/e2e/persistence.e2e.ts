import { test, expect } from "./fixtures";
import assert from "node:assert/strict";
import { MongoClient } from "mongodb";
import { EJSON } from "bson";
import { io, type Socket } from "socket.io-client";
import type { GameState, PlayerSave } from "../../lib/types/types";

const password = "test-only-password";
const email = "restart@example.com";

function client(url: string) {
  return io(url, { transports: ["websocket"], reconnection: false, forceNew: true, ackTimeout: 5000 });
}

function stateAfter(socket: Socket, event: string, ...args: unknown[]): Promise<GameState> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Missing state after " + event)), 5000);
    socket.once("setGameState", (data) => {
      clearTimeout(timer);
      resolve(EJSON.parse(data) as GameState);
    });
    socket.emit(event, ...args);
  });
}

test("save data survives a process restart and restored inventory methods work", async ({ game }) => {
  const verifier = new MongoClient(game.uri);
  try {
    await verifier.connect();
    const first = client(game.url);
    let save: PlayerSave;
    try {
      const session = await first.emitWithAck("signUp", email, "Restart", password);
      assert.ok(session);
      const initial = await stateAfter(first, "createNewSave", "Stored", "Normal");
      save = { instance: initial.self, progress: initial.progress };
      const sword = initial.self.equipment.items[0];
      const updated = await stateAfter(first, "unequip", sword);
      assert.equal(updated.self.equipment.items.length, 0);
      assert.ok(updated.self.inventory.items.some((item) => item.definitionId === sword.definitionId));
    } finally {
      first.close();

    }

    await game.restart();
    const raw = await verifier.db(game.dbName).collection("PlayerInstances").findOne({
      _id: save.instance._id,
    });
    assert.ok(raw);
    assert.equal(raw.equipment.items.length, 0);
    assert.equal(raw.inventory.items[0].definitionId, "rustySword");
    assert.ok(raw.inventory.items[0].canActAt instanceof Date);

    const next = client(game.url);
    try {
      const id = await next.emitWithAck("signIn", email, password);
      assert.equal(await next.emitWithAck("setSessionId", id), true);
      const list = EJSON.parse(await next.emitWithAck("getSaveSelectPageData")) as PlayerSave[];
      assert.equal(list.length, 1);
      assert.ok(list[0].progress._id.equals(save.progress._id));
      const restored = await stateAfter(next, "selectSave", save.progress._id.toString());
      assert.ok(restored.self._id.equals(save.instance._id));
      const sword = restored.self.inventory.items[0];
      assert.ok(sword.canActAt instanceof Date);
      const equipped = await stateAfter(next, "equip", sword);
      assert.equal(equipped.self.equipment.items[0].definitionId, "rustySword");
      assert.equal(equipped.self.inventory.items.length, 0);
    } finally {
      next.close();
    }

  } finally {
    await verifier.close();
  }
});

test("eight concurrent players receive each message once and persist distinct saves", async ({ game }) => {
  const sockets = Array.from({ length: 8 }, () => client(game.url));
  const verifier = new MongoClient(game.uri);
  try {
    const saves = await Promise.all(sockets.map(async (socket, index) => {
      const name = "Runner" + index;
      assert.ok(await socket.emitWithAck("signUp", name + "@example.com", name, password));
      return (await stateAfter(socket, "createNewSave", name, "Normal")).self;
    }));
    const names = saves.map(player => player.name).sort();
    assert.equal(new Set(names).size, sockets.length);
    const received = sockets.map(() => [] as string[]);
    sockets.forEach((socket, index) => {
      socket.on("addMessage", (line: string) => {
        if (line.includes(": burst-")) received[index].push(line);
      });
    });
    const expected: string[] = [];
    for (let round = 0; round < 5; round++) {
      const message = "burst-" + round;
      const results = await Promise.all(sockets.map(socket => socket.emitWithAck("chat", message)));
      for (const result of results) assert.deepEqual(result, { success: true });
      expected.push(...names.map(name => name + ": " + message));
      expected.sort();
      await expect.poll(() => received.map(lines => [...lines].sort())).toEqual(sockets.map(() => expected));
    }
    await Promise.all(sockets.map(async (socket, index) => {
      const state = await stateAfter(socket, "unequip", saves[index].equipment.items[0]);
      assert.equal(state.self.name, saves[index].name);
      assert.equal(state.self.equipment.items.length, 0);
      socket.close();
    }));
    await game.restart();
    const collection = verifier.db(game.dbName).collection("PlayerInstances");
    const stored = await collection.find({ _id: { $in: saves.map(player => player._id) } }).toArray();
    assert.deepEqual(stored.map(player => player.name).sort(), names);
    for (const player of stored) {
      assert.equal(player.equipment.items.length, 0);
      assert.deepEqual(player.inventory.items.map((item: { definitionId: string }) => item.definitionId), ["rustySword"]);
    }
  } finally {
    sockets.forEach(socket => socket.close());
    await verifier.close();
  }
});


test("a committed equipment change survives an abrupt process exit with the player online", async ({ game }) => {
  const socket = client(game.url);
  const mongo = new MongoClient(game.uri);
  try {
    assert.ok(await socket.emitWithAck("signUp", email, "Survivor", password));
    const initial = await stateAfter(socket, "createNewSave", "Recovery", "Normal");
    const sword = initial.self.equipment.items[0];
    const changed = await stateAfter(socket, "unequip", sword);
    assert.equal(changed.self.equipment.items.length, 0);
    const players = mongo.db(game.dbName).collection("PlayerInstances");
    const filter = { _id: initial.self._id };
    await expect.poll(async () => (await players.findOne(filter))?.inventory.items[0]?.definitionId)
      .toBe(sword.definitionId);
    assert.ok(socket.connected);
    await game.restart("crash");
    const fresh = client(game.url);
    try {
      const session = await fresh.emitWithAck("signIn", email, password);
      assert.equal(await fresh.emitWithAck("setSessionId", session), true);
      const restored = await stateAfter(fresh, "selectSave", initial.progress._id.toString());
      assert.equal(restored.self.equipment.items.length, 0);
      assert.deepEqual(restored.self.inventory.items.map(item => item.definitionId), [sword.definitionId]);
    } finally {
      fresh.close();
    }
  } finally {
    socket.close();
    await mongo.close();
  }
});

test("two sign-ins creating saves concurrently keep both characters on the account", async ({ game }) => {
  const first = client(game.url);
  const second = client(game.url);
  const menu = client(game.url);
  try {
    assert.ok(await first.emitWithAck("signUp", email, "Twins", password));
    const signIn = async (socket: Socket) => {
      const token = await socket.emitWithAck("signIn", email, password);
      assert.equal(await socket.emitWithAck("setSessionId", token), true);
    };
    await signIn(second);
    const created = await Promise.all([first, second].map((socket, index) =>
      stateAfter(socket, "createNewSave", "Twin " + index, "Normal")
    ));
    await signIn(menu);
    const saves = EJSON.parse(await menu.emitWithAck("getSaveSelectPageData")) as PlayerSave[];
    assert.equal(saves.length, 2);
    for (const { self, progress } of created) {
      const save = saves.find(entry => entry.progress._id.equals(progress._id));
      assert.ok(save);
      assert.ok(save.instance._id.equals(self._id));
      assert.equal(save.instance.saveName, self.saveName);
    }
  } finally {
    first.close();
    second.close();
    menu.close();
  }
});
