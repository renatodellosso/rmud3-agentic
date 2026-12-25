import { EquipmentHotbar } from "../../src/types/Hotbar";
import { PlayerInstance } from "../../src/types/entities/player";
import { ItemInstance } from "../../src/types/item";

describe(EquipmentHotbar.name, () => {
  let player: PlayerInstance;
  let hotbar: EquipmentHotbar;
  const skull = new ItemInstance("skull", 1);

  beforeEach(() => {
    player = new PlayerInstance();
    hotbar = player.equipment;
  });

  test("allows equipment in an open slot", () => {
    expect(hotbar.canEquip(player, skull)).toBe(true);
  });

  test("rejects a second head item even with capacity remaining", () => {
    hotbar.items = [skull];
    expect(hotbar.getCapacity(player)).toBeGreaterThan(1);
    expect(hotbar.canEquip(player, new ItemInstance("ironHelmet", 1))).toBe(false);
  });

  test("equips an allowed item", () => {
    expect(hotbar.equip(player, skull)).toBe(true);
    expect(hotbar.items).toEqual([skull]);
  });

  test("rejects duplicate headgear without changing the hotbar", () => {
    hotbar.items = [skull];
    expect(hotbar.equip(player, skull)).toBe(false);
    expect(hotbar.items).toEqual([skull]);
  });

  test("unequips a matching item", () => {
    hotbar.items = [skull];
    expect(hotbar.unequip(new ItemInstance("skull", 1))).toBe(true);
    expect(hotbar.items).toEqual([]);
  });

  test("leaves unrelated equipment in place", () => {
    hotbar.items = [skull];
    expect(hotbar.unequip(new ItemInstance("rustySword", 1))).toBe(false);
    expect(hotbar.items).toEqual([skull]);
  });
});

describe(PlayerInstance.prototype.getConsumables.name, () => {
  let player: PlayerInstance;
  beforeEach(() => {
    player = new PlayerInstance();
  });

  test("starts with no consumables", () => {
    expect(player.getConsumables()).toEqual([]);
  });

  test("excludes materials and equipment", () => {
    player.inventory.add(new ItemInstance("coal", 1));
    player.inventory.add(new ItemInstance("skull", 1));
    expect(player.getConsumables()).toEqual([]);
  });

  test("finds the potion in a mixed inventory", () => {
    player.inventory.add(new ItemInstance("coal", 1));
    player.inventory.add(new ItemInstance("healthPotion5", 1));
    expect(player.getConsumables()).toEqual([player.inventory.items[1]]);
  });

  test("combines identical potions into one stack", () => {
    player.inventory.add(new ItemInstance("healthPotion5", 1));
    player.inventory.add(new ItemInstance("healthPotion5", 2));
    expect(player.getConsumables()).toMatchObject([
      { definitionId: "healthPotion5", amount: 3 },
    ]);
  });

  test("removing a potion leaves the other potion available", () => {
    player.inventory.add(new ItemInstance("healthPotion5", 1));
    player.inventory.add(new ItemInstance("healthPotion10", 1));
    expect(player.getConsumables()).toHaveLength(2);
    player.inventory.remove(new ItemInstance("healthPotion5", 1));
    expect(player.getConsumables()).toMatchObject([
      { definitionId: "healthPotion10", amount: 1 },
    ]);
  });

  test("removing an absent potion preserves the stack", () => {
    player.inventory.add(new ItemInstance("healthPotion5", 2));
    expect(player.inventory.remove(new ItemInstance("healthPotion10", 1))).toBe(0);
    expect(player.getConsumables()).toMatchObject([
      { definitionId: "healthPotion5", amount: 2 },
    ]);
  });
});
