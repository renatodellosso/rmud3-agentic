import { currentWorld } from "../worldState";
import getLocations from "../locations";
import { Dungeon, DungeonLocation, FloorInstance } from "./types";
import generateDungeon from "./generateDungeon";
import { LocationId } from "../gamedata/rawLocations";
import { isInTown, setSingleton } from "../utils";
import { setupDungeonLocations } from "../startup";
import getPlayerManager from "../PlayerManager";
import { getIo } from "../ClientFriendlyIo";

export function regenerateDungeon() {
  console.log("Regenerating dungeon...");

  removeOldDungeon();

  const dungeon = generateDungeon();
  setSingleton<Dungeon>("dungeon", dungeon);
  setupDungeonLocations();

  currentWorld().dungeonEpoch++;
  resetPlayerMaps();

  console.log("Dungeon regenerated!");
}

function resetPlayerMaps() {
  getIo().resetPlayerMaps?.();
}

function removeOldDungeon() {
  for (const location of Object.values(getLocations())) {
    if (isInTown(location.id)) {
      continue;
    }

    for (const entity of Array.from(location.entities)) {
      if (entity.definitionId === "player") {
        location.exit(entity);
        getLocations()["dungeon-entrance"].enter(entity);
      }
    }

    delete getLocations()[location.id];
  }

  getLocations()["dungeon-entrance"].exits = new Set<LocationId>(
    Array.from(getLocations()["dungeon-entrance"].exits).filter(
      (exit) => isInTown(exit)
    )
  );
}
