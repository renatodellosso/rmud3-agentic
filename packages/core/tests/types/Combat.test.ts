/** @jest-environment node */
import { createGameWorld } from "../../src/GameWorld";
import { ContainerInstance } from "../../src/types/entities/container";
import { DisabledIo } from "../../src/ClientFriendlyIo";
import { DamageType } from "../../src/types/Damage";
import { CreatureInstance } from "../../src/types/entities/creature";
import { getDefaultPlayerAndProgress } from "../../src/types/entities/player";
import Difficulty from "../../src/types/Difficulty";
import { ItemInstance } from "../../src/types/item";
import getLocations from "../../src/locations";
import { Location } from "../../src/types/Location";
import AbilityScore from "../../src/types/AbilityScore";
import { jest } from "@jest/globals";

const startTime = Date.UTC(2026, 11, 24, 12);
const io = new DisabledIo();
let world: ReturnType<typeof createGameWorld>;

beforeEach(() => {
  world = createGameWorld({ seed: "combat", startTime, io });
  world.run(() => {
    const room = new Location();
    room.id = "docks";
    getLocations().docks = room;
  });
});

afterEach(async () => {
  jest.restoreAllMocks();
  await world.close();
});

test("fire immunity blocks burning but still allows unrelated effects", () => {
  world.run(() => {
    const actor = new CreatureInstance("slime", "docks");
    actor.addStatusEffect({ id: "fireImmune", strength: 1, duration: 5 });
    actor.addStatusEffect({ id: "burning", strength: 3, duration: 2 });
    actor.addStatusEffect({ id: "stunned", strength: 2, duration: 1 });
    expect(actor.statusEffects.map((effect) => effect.definitionId)).toEqual([
      "fireImmune", "stunned",
    ]);
  });
});

test("resistance subtracts from matching damage only, clamps at zero and preserves input", () => {
  world.run(() => {
    const actor = new CreatureInstance("player", "docks");
    actor.addStatusEffect({ id: "fireImmune", strength: 1, duration: 10 });
    const damage = [
      { type: DamageType.Fire, amount: 15 },
      { type: DamageType.Poison, amount: 4 },
    ];
    expect(actor.getDamageToTake(damage)).toEqual([
      { type: DamageType.Fire, amount: 0 },
      { type: DamageType.Poison, amount: 4 },
    ]);
    expect(damage[0].amount).toBe(15);
    expect(actor.getDamageToTake([{ type: DamageType.Fire, amount: 24 }])[0].amount).toBe(4);
  });
});

test("stacked buffs keep the stronger value, add remaining time and restore base stats on expiry", () => {
  const actor = world.run(() => new CreatureInstance("slime", "docks"));
  const base = world.run(() => actor.getAbilityScore(AbilityScore.Strength));
  world.run(() => actor.addStatusEffect({ id: "overcharged", strength: 4, duration: 3 }));
  world.advance(1500);
  world.run(() => {
    actor.addStatusEffect({ id: "overcharged", strength: 2, duration: 2 });
    expect(actor.statusEffects).toHaveLength(1);
    expect(actor.statusEffects[0].expiresAt.getTime()).toBe(startTime + 5000);
    expect(actor.getAbilityScore(AbilityScore.Strength)).toBe(base + 4);
  });
  world.advance(3500);
  world.run(() => {
    actor.tick(1);
    expect(actor.statusEffects).toHaveLength(0);
    expect(actor.getAbilityScore(AbilityScore.Strength)).toBe(base);
  });
});

test("separate stacks have independent expiry and strength caps", () => {
  const actor = world.run(() => {
    const creature = new CreatureInstance("slime", "docks");
    creature.addStatusEffect({ id: "stunned", strength: 12, duration: 1 });
    creature.addStatusEffect({ id: "stunned", strength: 2, duration: 3 });
    return creature;
  });
  expect(actor.statusEffects.map((effect) => effect.strength)).toEqual([5, 2]);
  world.advance(1000);
  world.run(() => actor.tick(1));
  expect(actor.statusEffects.map((effect) => effect.strength)).toEqual([2]);
});

test("healing reports only the actual gain and never exceeds maximum health", () => {
  world.run(() => {
    const actor = new CreatureInstance("slime", "docks");
    const max = actor.getMaxHealth();
    actor.health = max - 2;
    expect(actor.addHealth(10)).toBe(2);
    expect(actor.health).toBe(max);
    expect(actor.addHealth(10)).toBe(0);
    expect(actor.health).toBe(max);
  });
});

test("a rejected heal does not consume a potion or start its cooldown", () => {
  world.run(() => {
    const { instance } = getDefaultPlayerAndProgress(Difficulty.Normal);
    instance.inventory.add(new ItemInstance("healthPotion5", 2));
    const potion = instance.inventory.getById("healthPotion5")!;
    const heal = instance.getAbilities().find(({ source }) => source === potion)!;
    const ready = potion.canActAt.getTime();
    instance.activateAbility(heal.ability, [instance], potion);
    expect(instance.inventory.getCountById("healthPotion5")).toBe(2);
    expect(potion.canActAt.getTime()).toBe(ready);
    expect(potion.lastActedAt.getTime()).toBe(0);
  });
});

test("a successful potion heals, consumes one dose, and starts the item cooldown", () => {
  const update = jest.spyOn(io, "updateGameStateForRoom");
  world.run(() => {
    const { instance } = getDefaultPlayerAndProgress(Difficulty.Normal);
    instance.inventory.add(new ItemInstance("healthPotion5", 2));
    const potion = instance.inventory.getById("healthPotion5")!;
    const heal = instance.getAbilities().find(({ source }) => source === potion)!;
    const max = instance.getMaxHealth();
    instance.health = max - 7;
    instance.activateAbility(heal.ability, [instance], potion);
    expect(instance.health).toBe(max - 2);
    expect(instance.inventory.getCountById("healthPotion5")).toBe(1);
    expect(potion.lastActedAt.getTime()).toBe(startTime);
    expect(potion.canActAt.getTime()).toBe(startTime + 100);
    expect(update).toHaveBeenCalledWith("docks");
  });
});

test.each([
  "friendlySlime", "friendlyCentaur", "friendlyTreant", "friendlySkeleton", "friendlyGolem",
] as const)("%s leaves an empty corpse without trying to roll an empty table", (id) => {
  world.run(() => {
    const room = getLocations().docks;
    const ally = new CreatureInstance(id, room.id);
    room.enter(ally);
    const corpse = ally.die();
    expect(room.entities.has(ally)).toBe(false);
    expect(room.entities.has(corpse)).toBe(true);
    expect(corpse.inventory.getItems()).toEqual([]);
  });
});

test("a training dummy's guaranteed reward ends up in the corpse", () => {
  world.run(() => {
    const room = getLocations().docks;
    const dummy = new CreatureInstance("trainingDummy", room.id);
    room.enter(dummy);
    const corpse = dummy.die();
    expect(room.entities.has(dummy)).toBe(false);
    expect(room.entities.has(corpse)).toBe(true);
    expect(corpse.inventory.getItems()).toMatchObject([
      { definitionId: "certificateOfAchievement", amount: 1 },
    ]);
  });
});

test.each([
  [Difficulty.Normal, 2, 1, 0, 0],
  [Difficulty.Hard, 2, 1, 0, 0],
  [Difficulty.VeryHard, 0, 0, 2, 1],
  [Difficulty.Insane, 0, 0, 0, 0],
] as const)("lethal damage on %s applies the item penalty through respawn", (difficulty, bag, equipped, dropped, swords) => {
  const room = world.run(getLocations).docks;
  const player = world.run(() => {
    const { instance } = getDefaultPlayerAndProgress(difficulty);
    instance.inventory.add(new ItemInstance("coal", 2), true);
    instance.vault.inventory.add(new ItemInstance("ironBar", 3), true);
    room.enter(instance);
    const attacker = new CreatureInstance("slime", "docks");
    instance.takeDamage([{ type: DamageType.Fire, amount: 10000 }], attacker, attacker);
    return instance;
  });

  expect(player.health).toBeLessThanOrEqual(0);
  const corpses = Array.from(room.entities).filter((entity): entity is ContainerInstance => entity instanceof ContainerInstance);
  expect(corpses).toHaveLength(1);
  expect(corpses[0].inventory.getCountById("coal")).toBe(dropped);
  expect(corpses[0].inventory.getCountById("rustySword")).toBe(swords);
  world.advance(1249);
  expect(room.entities.has(player)).toBe(false);
  world.advance(1);
  expect(room.entities.has(player)).toBe(true);
  expect(player.health).toBeGreaterThan(0);
  expect(player.inventory.getCountById("coal")).toBe(bag);
  expect(player.equipment.items).toHaveLength(equipped);
  expect(player.vault.inventory.getCountById("ironBar")).toBe(3);
});
