import getLocations from "lib/locations";
import { Dungeon, DungeonLocation, FloorInstance } from "./types";
import generateDungeon from "./generateDungeon";
import { LocationId } from "lib/gamedata/rawLocations";
import { isInTown, setSingleton } from "lib/utils";
import { setupDungeonLocations } from "lib/startup";
import getPlayerManager from "lib/PlayerManager";
import { getRawIoSingleton } from "lib/types/socketioserverutils";
import LocationMap from "lib/types/LocationMap";

export function regenerateDungeon() {
  console.log("Regenerating dungeon...");

  removeOldDungeon();

  const dungeon = generateDungeon();
  setSingleton<Dungeon>("dungeon", dungeon);
  setupDungeonLocations();

  resetPlayerMaps();

  console.log("Dungeon regenerated!");
}

function resetPlayerMaps() {
  const io = getRawIoSingleton();
  if (!io) {
    return;
  }

  for (const socket of Array.from(io.sockets.sockets.values())) {
    if (!socket.data.session) {
      continue;
    }
    socket.data.session.interactions = [];
    socket.data.session.map = new LocationMap();
  }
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
