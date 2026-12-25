import ClientFriendlyIo, { DisabledIo } from "./ClientFriendlyIo";
import { setGameSeed } from "./gameRandom";
import { scheduleManualTicks } from "./TickManager";
import { ManualGameClock, clearGameTimeouts } from "./gameTimers";
import type { CollectionManager } from "./getCollectionManager";
import { closeMongoClient } from "./getMongoClient";
import { generateDailyQuests } from "./questutils";
import { setupLocations } from "./startup";
import { drainPlayerSaves, getSingleton } from "./utils";
import { drainUpdates, runInWorld, WorldState } from "./worldState";

interface WorldOptions {
  seed?: string;
  /** Start a manually driven world at this date or Unix timestamp in milliseconds. */
  startTime?: Date | number;
  io?: ClientFriendlyIo;
  persistence?: "memory" | "mongo";
}

// A headless world defaults to silent I/O and private in-memory collections.
// The network server explicitly opts into its Socket.IO and MongoDB adapters.
export function createGameWorld(options: WorldOptions = {}) {
  const state = new WorldState(
    options.io ?? new DisabledIo(),
    options.persistence !== "mongo",
    options.startTime === undefined
      ? undefined
      : new ManualGameClock(Number(options.startTime)),
  );
  let closing: Promise<void> | undefined;

  function run<T>(action: () => T): T {
    if (closing) throw new Error("World has been closed");
    return runInWorld(state, action);
  }

  run(() => setGameSeed(options.seed));

  function initialize() {
    run(() => {
      if (getSingleton("dungeon")) throw new Error("World already initialized");
      setupLocations();
      generateDailyQuests();
      if (state.manualClock) scheduleManualTicks(state.manualClock);
    });
  }

  function advance(milliseconds: number) {
    run(() => {
      if (!state.manualClock) throw new Error("Set startTime to use manual time");
      state.manualClock.advance(milliseconds);
    });
  }

  async function dispose() {
    state.stopTicks?.();
    clearGameTimeouts();
    try {
      await drainUpdates();
      await drainPlayerSaves();
    } finally {
      getSingleton<CollectionManager>("collectionManager")?.close();
      try {
        await closeMongoClient();
      } finally {
        state.services.clear();
        state.locations = {} as typeof state.locations;
        state.closed = true;
        state.rng = undefined;
      }
    }
  }

  return {
    run,
    initialize,
    advance,
    close: () => closing ??= run(dispose),
  };
}
