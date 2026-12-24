import { regenerateDungeon } from "./dungeongeneration/regenerateDungeon";
import { getIo } from "./ClientFriendlyIo";
import getLocations from "./locations";
import { EntityInstance } from "./types/entity";
import { setSingleton } from "./utils";
import { generateDailyQuests } from "./questutils";
import { currentWorld } from "./worldState";

const MINUTE = 60_000;
const DUNGEON_PERIOD = 30 * MINUTE;
const QUEST_PERIOD = 2 * 60 * MINUTE;

// A single simulation step. The caller supplies elapsed seconds and owns pacing.
export function tick(deltaSeconds: number) {
  if (!Number.isFinite(deltaSeconds) || deltaSeconds <= 0) {
    throw new RangeError("Tick duration must be positive and finite");
  }
  const state = currentWorld();
  const previous = state.elapsedMs;
  state.elapsedMs += deltaSeconds * 1000;

  const rooms = Object.values(getLocations());
  const occupied = new Set<string>();
  for (const room of rooms) {
    room.entities.forEach((entity) => {
      if (entity.definitionId === "player") occupied.add(room.id);
    });
  }

  // Snapshot before running any behavior: moving between rooms must not
  // duplicate a turn or cause another entity to miss its turn.
  const toTick: EntityInstance[] = [];
  if (occupied.size) {
    for (const room of rooms) {
      if (occupied.has(room.id) || Array.from(room.exits).some((id) => occupied.has(id))) {
        room.entities.forEach((entity) => toTick.push(entity));
      }
    }
  }

  for (const creature of toTick) {
    try {
      creature.tick(deltaSeconds);
    } catch (error) {
      console.error(
        `Error ticking creature ${creature._id} (${creature.definitionId}) in location ${creature.location}:`,
        error
      );
    }
  }

  updateDungeon(previous, state.elapsedMs);
  if (Math.floor(previous / QUEST_PERIOD) < Math.floor(state.elapsedMs / QUEST_PERIOD)) {
    generateDailyQuests();
  }
  return toTick.length;
}

function updateDungeon(previous: number, elapsed: number) {
  setSingleton(
    "minutesTillDungeonRegeneration",
    Math.floor((DUNGEON_PERIOD - elapsed % DUNGEON_PERIOD) / MINUTE)
  );

  // Detect crossed deadlines even if a scheduled tick was late.
  const firstReset = (Math.floor(previous / DUNGEON_PERIOD) + 1) * DUNGEON_PERIOD;
  for (let reset = firstReset; reset <= elapsed + 5 * MINUTE; reset += DUNGEON_PERIOD) {
    for (const minutes of [5, 1]) {
      const warning = reset - minutes * MINUTE;
      if (previous < warning && warning <= elapsed) {
        const unit = minutes === 1 ? "minute" : "minutes";
        getIo().sendMsgToAll(
          `>>> NOTICE: The dungeon will be regenerated in ${minutes} ${unit}.`
        );
      }
    }
    if (elapsed >= reset) {
      const io = getIo();
      io.sendMsgToAll(">>> Dungeon regeneration in progress...");
      regenerateDungeon();
      io.sendMsgToAll(">>> Dungeon regeneration complete.");
    }
  }
}
