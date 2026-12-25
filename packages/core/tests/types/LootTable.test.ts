import { jest } from "@jest/globals";
import { getGameRng, setGameSeed } from "../../src/gameRandom";
import items, { ItemId } from "../../src/gamedata/items";
import { DirectInventory } from "../../src/types/Inventory";
import { ItemInstance } from "../../src/types/item";
import { LootTable } from "../../src/types/LootTable";
import { creatures } from "../../src/gamedata/entities";
import { WeightedTable } from "../../src/types/WeightedTable";

beforeEach(() => setGameSeed("drops"));
afterEach(() => {
  jest.restoreAllMocks();
  setGameSeed(undefined);
});

test("empty tables report configuration errors", () => {
  expect(() => new WeightedTable([]).roll()).toThrow(/empty weighted table/i);
  expect(() => new LootTable([]).roll()).toThrow(/empty loot table/i);
});

test("adding entries extends the table and exact boundaries select the next positive weight", () => {
  const table = new WeightedTable([{ item: "first", amount: 1, weight: 1 }]);
  table.add(
    { item: "disabled", amount: 1, weight: 0 },
    { item: "second", amount: 2, weight: 3 }
  );
  jest.spyOn(getGameRng(), "next")
    .mockReturnValueOnce(0)
    .mockReturnValueOnce(0.24999)
    .mockReturnValueOnce(0.25)
    .mockReturnValueOnce(0.99999);

  expect(table.roll()).toEqual({ item: "first", amount: 1 });
  expect(table.roll()).toEqual({ item: "first", amount: 1 });
  expect(table.roll()).toEqual({ item: "second", amount: 2 });
  expect(table.roll()).toEqual({ item: "second", amount: 2 });
});

test("ranged quantities include both endpoints", () => {
  const table = new WeightedTable([{ item: "ore", amount: [2, 5], weight: 1 }]);
  jest.spyOn(getGameRng(), "next")
    .mockReturnValueOnce(0.5).mockReturnValueOnce(0)
    .mockReturnValueOnce(0.5).mockReturnValueOnce(0.99999);
  expect(table.roll().amount).toBe(2);
  expect(table.roll().amount).toBe(5);
});

test("each chance is evaluated independently, and a miss consumes no item roll", () => {
  const drops = new WeightedTable<ItemId>([
    { item: "coal", amount: 3, weight: 1 },
    { item: "ironOre", amount: 2, weight: 1 },
  ]);
  const loot = new LootTable([{ item: drops, amount: 3, chance: 0.5 }]);
  const random = jest.spyOn(getGameRng(), "next")
    .mockReturnValueOnce(0.75)
    .mockReturnValueOnce(0.4).mockReturnValueOnce(0.8)
    .mockReturnValueOnce(0.2).mockReturnValueOnce(0.1);

  const rolled = loot.roll();
  expect(rolled).toMatchObject([
    { definitionId: "ironOre", amount: 2 },
    { definitionId: "coal", amount: 3 },
  ]);
  expect(rolled[0]).toBeInstanceOf(ItemInstance);
  expect(random).toHaveBeenCalledTimes(5);
  const bag = new DirectInventory();
  rolled.forEach((item) => bag.add(item));
  expect(bag.getCountById("coal")).toBe(3);
  expect(bag.getCountById("ironOre")).toBe(2);
});

test("guaranteed drops create independent item instances for each attempt", () => {
  const table = new WeightedTable<ItemId>([{ item: "coal", amount: 2, weight: 1 }]);
  const loot = new LootTable([{ item: table, amount: 2, chance: 1 }]);
  const rolled = loot.roll();
  expect(rolled).toHaveLength(2);
  rolled[0].amount = 0;
  expect(rolled[1].amount).toBe(2);
  expect(loot.roll().map((item) => item.amount)).toEqual([2, 2]);
});

describe("creature loot definitions", () => {
  test.each(Object.entries(creatures))("%s has valid drop entries", (id, creature) => {
    if (id === "player") {
      // Players use difficulty-specific inventory handling on death.
      expect(creature.lootTable).toBeUndefined();
      return;
    }
    const table = creature.lootTable;
    if (table.entries.length === 0) {
      expect(creature.xpValue).toBe(0);
      return;
    }
    for (const entry of table.entries) {
      expect(entry.chance).toBeGreaterThanOrEqual(0);
      expect(entry.chance).toBeLessThanOrEqual(1);
      expect(Number.isSafeInteger(entry.amount)).toBe(true);
      expect(entry.amount).toBeGreaterThan(0);
      expect(entry.item.totalWeight).toBeGreaterThan(0);
      for (const drop of entry.item.items) {
        expect(items[drop.item]).toBeDefined();
        expect(Number.isFinite(drop.weight)).toBe(true);
        expect(drop.weight).toBeGreaterThanOrEqual(0);
        const [low, high] = typeof drop.amount === "number"
          ? [drop.amount, drop.amount]
          : drop.amount;
        expect(Number.isSafeInteger(low)).toBe(true);
        expect(Number.isSafeInteger(high)).toBe(true);
        // Some drops (e.g. zombie eyeballs) intentionally allow zero.
        expect(low).toBeGreaterThanOrEqual(0);
        expect(high).toBeGreaterThan(0);
        expect(high).toBeGreaterThanOrEqual(low);
      }
    }
  });
});
