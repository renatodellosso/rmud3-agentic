import generateDungeonLayout from "../src/dungeongeneration/generateDungeonLayout";
import { selectRandomTargets, chanceToMoveRandomly } from "../src/entityutils";
import { CreatureInstance } from "../src/types/entities/creature";
import { AbilityWithSource } from "../src/types/Ability";
import { Location } from "../src/types/Location";
import getLocations from "../src/locations";
import { setGameSeed } from "../src/gameRandom";
import { chance, randInRangeFloat, randInRangeInt } from "../src/utils";
import { WeightedTable } from "../src/types/WeightedTable";
import { LootTable } from "../src/types/LootTable";
import { ItemId } from "../src/gamedata/items";
import { ContainerInstance } from "../src/types/entities/container";
import { DungeonLocation } from "../src/dungeongeneration/types";
import populateDungeon, {
  randomContainer,
} from "../src/dungeongeneration/populateDungeon";
import { getDailyQuests } from "../src/questutils";

afterEach(() => setGameSeed(undefined));

test("replaying the world seed reproduces populated rooms and subsequent rolls", () => {
  const table = new WeightedTable<ItemId>([
    { item: "coal", amount: [1, 10], weight: 1 },
    { item: "ironOre", amount: [2, 5], weight: 2 },
  ]);
  const loot = new LootTable([{ item: table, amount: 20, chance: 0.5 }]);

  function run(seed: string) {
    setGameSeed(seed);
    const dungeon = generateDungeonLayout();
    populateDungeon(dungeon);
    // Compare gameplay state independently of Mongo IDs and wall-clock fields.
    const rooms = [];
    for (const floor of dungeon.floors) {
      for (const room of floor.locations.flat()) {
        if (!room) continue;
        rooms.push({
          id: room.id,
          exits: Array.from(room.exits),
          entities: Array.from(room.entities, (entity) => ({
            type: entity.definitionId,
            items: entity instanceof ContainerInstance
              ? entity.inventory.getItems().map(({ definitionId, amount }) => [definitionId, amount])
              : [],
          })),
        });
      }
    }
    return {
      rooms,
      rolls: Array.from({ length: 10 }, () => [
        randInRangeInt(0, 100), randInRangeFloat(0, 1), chance(0.5), table.roll(),
      ]),
      drops: loot.roll().map(({ definitionId, amount }) => [definitionId, amount]),
    };
  }

  const first = run("replay");
  expect(first.rooms.some((room) => room.entities.length > 0)).toBe(true);
  expect(first.drops.length).toBeGreaterThan(0);
  expect(run("replay")).toEqual(first);
  expect(run("other").rolls).not.toEqual(first.rolls);
});

test("a container rerolls its configured count on each spawn and replay", () => {
  const spawn = randomContainer("Chest", new WeightedTable<ItemId>([
    { item: "coal", amount: 1, weight: 1 },
  ]), [1, 5]);
  function counts() {
    setGameSeed("chests");
    return Array.from({ length: 12 }, () => {
      const chest = spawn(new DungeonLocation()) as ContainerInstance;
      return chest.inventory.getCountById("coal");
    });
  }
  const first = counts();
  expect(new Set(first).size).toBeGreaterThan(1);
  expect(counts()).toEqual(first);
});

test("daily quests replay from the calendar independently of world rolls", () => {
  const now = new Date("2026-12-24T12:00:00Z");
  const quests = getDailyQuests(now);
  setGameSeed("different-world");
  randInRangeInt(1, 100);
  expect(getDailyQuests(now)).toEqual(quests);
});

test("combat target selection and movement replay in action order", () => {
  function run() {
    setGameSeed("combat");
    for (const id of ["docks", "town-square", "tavern"] as const) {
      getLocations()[id] = new Location();
      getLocations()[id].id = id;
    }
    const room = getLocations().docks;
    room.exits.add("town-square");
    room.exits.add("tavern");
    const actor = new CreatureInstance("slime", room.id);
    const targets = [
      new CreatureInstance("slime", room.id),
      new CreatureInstance("slime", room.id),
    ];
    targets.forEach((target) => room.enter(target));
    const strike: AbilityWithSource = {
      source: actor,
      ability: {
        name: "Strike",
        getDescription: "",
        getCooldown: 0,
        getTargetCount: 1,
        canTarget: (_, target) => targets.some((other) => other === target),
        activate: () => true,
      },
    };

    return Array.from({ length: 20 }, () => {
      room.enter(actor);
      const [target] = selectRandomTargets(actor, strike);
      expect(targets).toContain(target);
      chanceToMoveRandomly(actor, 0.7);
      return [target === targets[0] ? 0 : 1, actor.location];
    });
  }

  const actions = run();
  expect(run()).toEqual(actions);
  expect(new Set(actions.map(([target]) => target)).size).toBe(2);
  expect(new Set(actions.map(([, location]) => location)).size).toBe(3);
});

test("daily quest IDs survive regeneration until the next local day", () => {
  const ids = (date: Date) => getDailyQuests(date).map(quest => quest.id);
  const morning = ids(new Date(2026, 11, 24, 1));
  expect(new Set(morning).size).toBe(morning.length);
  expect(ids(new Date(2026, 11, 24, 23, 59))).toEqual(morning);
  for (const id of ids(new Date(2026, 11, 25))) expect(morning).not.toContain(id);
});
