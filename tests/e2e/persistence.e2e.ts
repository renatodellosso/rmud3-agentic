import { test, expect } from "./fixtures";
import assert from "node:assert/strict";
import { MongoClient, ObjectId } from "mongodb";
import { createClient, Difficulty, type GameClient, type ItemReference, type PlayerSave } from "@rmud3/sdk";

const password = "test-only-password";
const email = "restart@example.com";

function client(url: string) {
  return createClient({ url });
}

async function changeEquipment(socket: GameClient, action: "equip" | "unequip", item: ItemReference) {
  assert.deepEqual(await socket.command(action, { ref: item.ref }), { success: true });
  return socket.observe();
}

test("save data survives a process restart and restored inventory methods work", async ({ game }) => {
  const verifier = new MongoClient(game.uri);
  try {
    await verifier.connect();
    const first = client(game.url);
    let save: PlayerSave;
    try {
      const session = (await first.signUp(email, "Restart", password)).sessionId;
      assert.ok(session);
      const initial = await first.createSave("Stored", Difficulty.Normal);
      save = { instance: initial.self, progress: initial.progress };
      const sword = initial.self.equipment.items[0];
      const updated = await changeEquipment(first, "unequip", sword);
      assert.equal(updated.self.equipment.items.length, 0);
      assert.ok(updated.self.inventory.items.some((item) => item.definitionId === sword.definitionId));
    } finally {
      first.disconnect();

    }

    await game.restart();
    const raw = await verifier.db(game.dbName).collection("PlayerInstances").findOne({
      _id: new ObjectId(save.instance._id),
    });
    assert.ok(raw);
    assert.equal(raw.equipment.items.length, 0);
    assert.equal(raw.inventory.items[0].definitionId, "rustySword");
    assert.ok(raw.inventory.items[0].canActAt instanceof Date);

    const next = client(game.url);
    try {
      assert.ok(await next.signIn(email, password));
      const list = (await next.listSaves()).saves;
      assert.equal(list.length, 1);
      assert.ok(list[0].progress._id === save.progress._id);
      const restored = await next.selectSave(save.progress._id.toString());
      assert.ok(restored.self._id === save.instance._id);
      const sword = restored.self.inventory.items[0];
      assert.ok(Number.isFinite(sword.canActAt));
      const equipped = await changeEquipment(next, "equip", sword);
      assert.equal(equipped.self.equipment.items[0].definitionId, "rustySword");
      assert.equal(equipped.self.inventory.items.length, 0);
    } finally {
      next.disconnect();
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
      assert.ok((await socket.signUp(name + "@example.com", name, password)).sessionId);
      return (await socket.createSave(name, Difficulty.Normal)).self;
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
      const results = await Promise.all(sockets.map(socket => socket.command("chat", message)));
      for (const result of results) assert.deepEqual(result, { success: true });
      expected.push(...names.map(name => name + ": " + message));
      expected.sort();
      await expect.poll(() => received.map(lines => [...lines].sort())).toEqual(sockets.map(() => expected));
    }
    await Promise.all(sockets.map(async (socket, index) => {
      const state = await changeEquipment(socket, "unequip", saves[index].equipment.items[0]);
      assert.equal(state.self.name, saves[index].name);
      assert.equal(state.self.equipment.items.length, 0);
      socket.disconnect();
    }));
    await game.restart();
    const collection = verifier.db(game.dbName).collection("PlayerInstances");
    const stored = await collection.find({ _id: { $in: saves.map(player => new ObjectId(player._id)) } }).toArray();
    assert.deepEqual(stored.map(player => player.name).sort(), names);
    for (const player of stored) {
      assert.equal(player.equipment.items.length, 0);
      assert.deepEqual(player.inventory.items.map((item: { definitionId: string }) => item.definitionId), ["rustySword"]);
    }
  } finally {
    sockets.forEach(socket => socket.disconnect());
    await verifier.close();
  }
});


test("a committed equipment change survives an abrupt process exit with the player online", async ({ game }) => {
  const socket = client(game.url);
  const mongo = new MongoClient(game.uri);
  try {
    assert.ok((await socket.signUp(email, "Survivor", password)).sessionId);
    const initial = await socket.createSave("Recovery", Difficulty.Normal);
    const sword = initial.self.equipment.items[0];
    const changed = await changeEquipment(socket, "unequip", sword);
    assert.equal(changed.self.equipment.items.length, 0);
    const players = mongo.db(game.dbName).collection("PlayerInstances");
    const filter = { _id: new ObjectId(initial.self._id) };
    await expect.poll(async () => (await players.findOne(filter))?.inventory.items[0]?.definitionId)
      .toBe(sword.definitionId);
    assert.ok(socket.connected);
    await game.restart("crash");
    const fresh = client(game.url);
    try {
      assert.ok(await fresh.signIn(email, password));
      const restored = await fresh.selectSave(initial.progress._id.toString());
      assert.equal(restored.self.equipment.items.length, 0);
      assert.deepEqual(restored.self.inventory.items.map(item => item.definitionId), [sword.definitionId]);
    } finally {
      fresh.disconnect();
    }
  } finally {
    socket.disconnect();
    await mongo.close();
  }
});

test("two sign-ins creating saves concurrently keep both characters on the account", async ({ game }) => {
  const first = client(game.url);
  const second = client(game.url);
  const menu = client(game.url);
  try {
    assert.ok((await first.signUp(email, "Twins", password)).sessionId);
    const signIn = async (socket: GameClient) => {
      assert.ok(await socket.signIn(email, password));
    };
    await signIn(second);
    const created = await Promise.all([first, second].map((socket, index) =>
      socket.createSave("Twin " + index, Difficulty.Normal)
    ));
    await signIn(menu);
    const saves = (await menu.listSaves()).saves;
    assert.equal(saves.length, 2);
    for (const { self, progress } of created) {
      const save = saves.find(entry => entry.progress._id === progress._id);
      assert.ok(save);
      assert.ok(save.instance._id === self._id);
      assert.equal(save.instance.saveName, self.saveName);
    }
  } finally {
    first.disconnect();
    second.disconnect();
    menu.disconnect();
  }
});
