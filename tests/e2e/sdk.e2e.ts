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
