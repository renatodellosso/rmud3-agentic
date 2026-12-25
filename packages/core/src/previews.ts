import generateDungeon from "./dungeongeneration/generateDungeon";
import generateDungeonLayout from "./dungeongeneration/generateDungeonLayout";
import { getCoordsFromId } from "./dungeongeneration/utils";
import { getDailyQuests, randomQuest } from "./questutils";
import { getGameRng } from "./gameRandom";
import { questToString } from "./types/Quest";
import { createGameWorld } from "./GameWorld";

// Generate tool data in an independent world, never from the live dungeon.
export async function preview(kind: string) {
  const sample = createGameWorld();
  try {
    return sample.run(() => {
      if (kind === "daily" || kind === "quests") {
        const quests = kind === "daily" ? getDailyQuests()
          : Array.from({ length: 5 }, (_, i) => randomQuest(i, getGameRng()));
        return quests.map(q => questToString(q));
      }
      const dungeon = kind === "layout" ? generateDungeonLayout() : generateDungeon();
      return {
        floors: dungeon.floors.map(({ depth, roomCount, definition }) => ({
          depth, roomCount, definition: { name: definition.name },
        })),
        locations: dungeon.locations.map(floor => floor.map(row => row.map(room => room ? ({
          name: room.name, population: room.entities.size, color: room.floor.definition.visualizerColor,
          exits: Array.from(room.exits).filter(id => id.startsWith("dungeon-") && id !== "dungeon-entrance").map(getCoordsFromId),
        }) : null))),
      };
    });
  } finally {
    await sample.close();
  }
}
