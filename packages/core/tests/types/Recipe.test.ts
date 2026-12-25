/** @jest-environment node */
import { DirectInventory, MultipleInventory } from "../../src/types/Inventory";
import { ItemInstance } from "../../src/types/item";
import Recipe, { RecipeGroup } from "../../src/types/Recipe";
import { PlayerInstance } from "../../src/types/entities/player";

describe("crafting", () => {
  const smelt = new Recipe({ coal: 1, ironOre: 2 }, "ironBar");

  test("consumes exact quantities across two inventories and keeps surplus", () => {
    const bag = new DirectInventory([new ItemInstance("ironOre", 1)]);
    const vault = new DirectInventory([
      new ItemInstance("ironOre", 3),
      new ItemInstance("coal", 1),
    ]);
    const inventory = new MultipleInventory([bag, vault]);

    expect(smelt.craft(inventory)).toBe(true);
    expect(bag.getItems()).toMatchObject([{ definitionId: "ironBar", amount: 1 }]);
    expect(vault.getItems()).toMatchObject([{ definitionId: "ironOre", amount: 2 }]);
    expect(smelt.craft(inventory)).toBe(false);
    expect(inventory.getCountById("ironBar")).toBe(1);
    expect(inventory.getCountById("ironOre")).toBe(2);
  });

  test("a missing ingredient leaves all other ingredients intact", () => {
    const bag = new DirectInventory([
      new ItemInstance("coal", 2),
      new ItemInstance("ironOre", 1),
    ]);
    const before = structuredClone(bag.items);
    expect(smelt.craft(bag)).toBe(false);
    expect(bag.items).toEqual(before);
  });

  test("checks the combined weight of all outputs before spending anything", () => {
    const recipe = new Recipe({ coal: 1 }, [
      new ItemInstance("ironBar", 1),
      new ItemInstance("ironOre", 2),
    ]);
    const bag = new DirectInventory([new ItemInstance("coal", 1)], 1.5);
    expect(recipe.craft(bag)).toBe(false);
    expect(bag.items).toMatchObject([{ definitionId: "coal", amount: 1 }]);
  });

  test("repeated crafts do not share mutable stacks with the recipe or another bag", () => {
    const first = new DirectInventory([new ItemInstance("ironOre", 2), new ItemInstance("coal", 1)]);
    const second = new DirectInventory([new ItemInstance("ironOre", 2), new ItemInstance("coal", 1)]);
    expect(smelt.craft(first)).toBe(true);
    first.items[0].amount = 99;
    expect(smelt.craft(second)).toBe(true);
    expect(second.getCountById("ironBar")).toBe(1);
    expect(smelt.output[0].amount).toBe(1);
  });

  test("a level-gated recipe becomes available at the required level", () => {
    const player = new PlayerInstance();
    const locked = new Recipe({ ironBar: 1 }, "rustySword", (p) => p.level >= 5);
    const group = new RecipeGroup([smelt, locked]);
    player.level = 4;
    expect(group.getAllowedRecipes(player)).toEqual([smelt]);
    player.level = 5;
    expect(group.getAllowedRecipes(player)).toEqual([smelt, locked]);
  });
});

test("crafting spends every matching stack before granting output", () => {
  const bag = new DirectInventory([
    new ItemInstance("ironOre", 1),
    new ItemInstance("coal", 1),
    new ItemInstance("ironOre", 3),
  ]);
  const recipe = new Recipe({ ironOre: 3, coal: 1 }, "ironBar");
  expect(recipe.craft(bag)).toBe(true);
  expect(bag.getCountById("ironOre")).toBe(1);
  expect(bag.getCountById("coal")).toBe(0);
  expect(bag.getCountById("ironBar")).toBe(1);
  expect(recipe.craft(bag)).toBe(false);
});

test("an overweight bag refuses more weight without shrinking the original stack", () => {
  const bag = new DirectInventory([], 1);
  bag.add(new ItemInstance("coal", 4), true);
  expect(bag.add(new ItemInstance("coal", 1))).toBe(0);
  expect(bag.removeById("coal", -1)).toBe(0);
  expect(bag.getCountById("coal")).toBe(4);
});
