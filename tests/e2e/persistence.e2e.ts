import { test } from "./fixtures";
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
