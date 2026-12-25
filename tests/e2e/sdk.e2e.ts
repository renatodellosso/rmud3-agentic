import assert from "node:assert/strict";
import { createClient, Difficulty, type GameClient } from "@rmud3/sdk";
import { test, expect } from "./fixtures";

const email = "headless@example.com";
const password = "test-only-password";

async function moveTo(client: GameClient, id: string) {
  const before = await client.observe();
  const exit = before.location.exits.find(candidate => candidate.id === id);
  assert.ok(exit, "Missing exit to " + id);
  expect(await client.command("move", exit.id)).toEqual({ success: true });
  const after = await client.observe();
  expect(after.revision).toBeGreaterThan(before.revision);
  expect(after.location.id).toBe(exit.id);
  expect(after.self.location).toBe(exit.id);
  expect(after.map.visited[exit.id]).toBe(true);
  return after;
}

test("a fresh Node client signs in, selects a save and recovers from an invalid move", async ({ game }) => {
  const setup = createClient({ url: game.url });
  const client = createClient({ url: game.url, autoConnect: false });
  try {
    assert.ok((await setup.signUp(email, "Walker", password)).sessionId);
    const initial = await setup.createSave("Journey", Difficulty.Normal);
    setup.disconnect();

    client.connect();
    assert.ok(await client.signIn(email, password));
    const { saves } = await client.listSaves();
    expect(saves).toHaveLength(1);
    expect(saves[0].progress._id).toBe(initial.progress._id);
    const selected = await client.selectSave(saves[0].progress._id);
    expect(selected.self._id).toBe(initial.self._id);
    expect(selected.location.name).toBe("Docks");

    expect(await client.command("move", "training-ground")).toMatchObject({
      success: false, code: "INVALID_EXIT",
    });
    const unchanged = await client.observe();
    expect(unchanged.location.id).toBe(selected.location.id);
    expect(unchanged.map.visited).toEqual(selected.map.visited);
    const moved = await moveTo(client, "town-square");
    expect(moved.location.name).toBe("Town Square");
    expect(client.state).toEqual(moved);
  } finally {
    setup.disconnect();
    client.disconnect();
  }
});

test("a headless player targets a training dummy using the SDK's ability and target IDs", async ({ game }) => {
  const client = createClient({ url: game.url });
  try {
    assert.ok((await client.signUp(email, "Fighter", password)).sessionId);
    await client.createSave("Training", Difficulty.Normal);
    await moveTo(client, "town-square");
    await moveTo(client, "dungeon-entrance");
    const room = await moveTo(client, "training-ground");
    const dummy = room.location.entities.find(entity => entity.name === "Training Dummy");
    const slash = room.self.abilities.find(entry => entry.ability.name === "Rusty Slash");
    assert.ok(dummy && slash);
    expect(slash.ability.targetIds).toContain(dummy._id);
    expect(await client.command("activateAbility", slash.ability.id, [dummy._id])).toEqual({ success: true });
    const after = await client.observe();
    expect(after.messages.some(line => /Fighter hit Training Dummy using Rusty Slash for [1-9]/.test(line))).toBe(true);
  } finally {
    client.disconnect();
  }
});

test("reconnect recovers a move receipt and old commands cannot move the player again", async ({ game }) => {
  const client = createClient({ url: game.url });
  const resumed = createClient({ url: game.url });
  try {
    const { sessionId } = await client.signUp(email, "Scout", password);
    assert.ok(sessionId);
    const initial = await client.createSave("Scouting", Difficulty.Normal);
    const move = client.prepare(initial, "move", "town-square");
    const oldDecision = client.prepare(initial, "move", "town-square");
    expect(await client.outcome(move)).toEqual({ status: "unknown" });
    // The caller only sees the move broadcast. Deliberately discard the ACK.
    const arrived = new Promise<void>(resolve => {
      const off = client.on("snapshot", state => {
        if (state.location.id !== "town-square") return;
        off();
        resolve();
      });
    });
    void client.submit(move).catch(() => undefined);
    await arrived;
    client.disconnect();
    expect(await resumed.resume(sessionId)).toBe(true);
    const after = await resumed.observe();
    expect(after.location.id).toBe("town-square");
    expect(after.selectionId).not.toBe(initial.selectionId);
    await expect.poll(() => resumed.outcome(move)).toEqual({
      status: "applied", result: { success: true },
    });
    await moveTo(resumed, "docks");
    // The exit is valid again. Neither a duplicate nor a fenced decision
    // from the old connection may apply it.
    expect(await resumed.submit(move)).toEqual({ success: true });
    expect(await resumed.submit(oldDecision)).toMatchObject({ success: false, code: "STALE_STATE" });
    expect((await resumed.observe()).location.id).toBe("docks");
    await game.restart();
    const restarted = createClient({ url: game.url });
    try {
      assert.ok(await restarted.signIn(email, password));
      const restored = await restarted.selectSave(initial.progress._id);
      expect(restored.worldRunId).not.toBe(move.worldRunId);
      expect(await restarted.outcome(move)).toEqual({ status: "unknown" });
      expect(await restarted.submit(move)).toMatchObject({ success: false, code: "STALE_STATE" });
      expect((await restarted.observe()).location.id).toBe("docks");
    } finally {
      restarted.disconnect();
    }
  } finally {
    client.disconnect();
    resumed.disconnect();
  }
});

test("a repeated equipment decision has one effect and a changed payload conflicts", async ({ game }) => {
  const client = createClient({ url: game.url });
  try {
    assert.ok((await client.signUp(email, "Keeper", password)).sessionId);
    const initial = await client.createSave("Equipment", Difficulty.Normal);
    const sword = initial.self.equipment.items[0];
    const action = client.prepare(initial, "unequip", { ref: sword.ref });
    const stale = client.prepare(initial, "unequip", { ref: sword.ref });
    expect(await Promise.all([client.submit(action), client.submit(action)]))
      .toEqual([{ success: true }, { success: true }]);
    const bag = await client.observe();
    expect(bag.self.equipment.items).toHaveLength(0);
    expect(bag.self.inventory.items.filter(item => item.ref === sword.ref).map(item => item.amount)).toEqual([1]);
    expect(await client.submit(stale)).toMatchObject({ success: false, code: "STALE_STATE" });
    expect(await client.outcome(stale)).toMatchObject({ status: "rejected", result: { code: "STALE_STATE" } });
    expect(await client.submit({ ...action, intent: { event: "equip", args: [{ ref: sword.ref }] } }))
      .toMatchObject({ success: false, code: "ID_CONFLICT" });
    expect((await client.observe()).self.equipment.items).toHaveLength(0);
  } finally {
    client.disconnect();
  }
});
