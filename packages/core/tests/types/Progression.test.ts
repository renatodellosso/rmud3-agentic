import { setSingleton } from "../../src/utils";
import { CreatureInstance } from "../../src/types/entities/creature";
import { getDefaultPlayerAndProgress } from "../../src/types/entities/player";
import Difficulty from "../../src/types/Difficulty";
import Quest, { QuestType } from "../../src/types/Quest";
import { getXpForNextLevel } from "../../src/gamedata/levelling";

afterEach(() => setSingleton("dailyQuests", undefined));

test("crossing an XP threshold grants exactly one level and one stat increase", () => {
  const { instance } = getDefaultPlayerAndProgress(Difficulty.Normal);
  expect(instance.level).toBe(0);
  instance.addXp(99);
  expect(instance.level).toBe(0);
  expect(instance.abilityScoreIncreases).toBe(0);
  instance.addXp(1);
  expect(instance.level).toBe(1);
  expect(instance.abilityScoreIncreases).toBe(1);
  expect(instance.xp).toBe(100);
  instance.addXp(1);
  expect(instance.level).toBe(1);
  expect(instance.abilityScoreIncreases).toBe(1);
});

test("XP thresholds are cumulative and round each level's contribution", () => {
  expect([0, 1, 2, 3].map(getXpForNextLevel)).toEqual([100, 210, 331, 464]);
});

test("a food bonus applies before the level check", () => {
  const { instance } = getDefaultPlayerAndProgress(Difficulty.Normal);
  instance.addStatusEffect({ id: "satiated", strength: 25, duration: 10 });
  instance.addXp(80);
  expect(instance.xp).toBe(100);
  expect(instance.level).toBe(1);
});

test("a kill rewards matching quests once and leaves other quests available", () => {
  const { instance } = getDefaultPlayerAndProgress(Difficulty.Normal);
  const quest: Quest = {
    id: "hunt-slime",
    type: QuestType.Kill,
    level: 1,
    objective: "slime",
    expiresAt: new Date(Date.now() + 60_000),
    rewards: { xp: 15, items: { coal: 3, ironOre: 1 } },
  };
  setSingleton<Quest[]>("dailyQuests", [
    quest,
    { ...quest, id: "hunt-rat", objective: "rat" },
  ]);

  const slime = new CreatureInstance("slime", "docks");
  instance.onKill(slime);
  instance.onKill(slime);
  expect(instance.completedQuests).toEqual(["hunt-slime"]);
  expect(instance.xp).toBe(15);
  expect(instance.inventory.getCountById("coal")).toBe(3);
  expect(instance.inventory.getCountById("ironOre")).toBe(1);

  instance.onKill(new CreatureInstance("rat", "docks"));
  expect(instance.completedQuests).toEqual(["hunt-slime", "hunt-rat"]);
  expect(instance.xp).toBe(30);
  expect(instance.inventory.getCountById("coal")).toBe(6);
  expect(instance.inventory.getCountById("ironOre")).toBe(2);
});
