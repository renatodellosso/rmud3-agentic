import { MemoryStorage, type GameStorage } from "./storage";
import type { ManualGameClock } from "./gameTimers";
import type { AsyncLocalStorage } from "node:async_hooks";
import type Rand from "rand-seed";
import type { LocationId } from "./gamedata/rawLocations";
import type { Location } from "./types/Location";
import type { SingletonId } from "./utils";
import type ClientFriendlyIo from "./ClientFriendlyIo";

export class WorldState {
  readonly guildWrites = new Map<string, Promise<void>>();
  locations = {} as Record<LocationId, Location>;
  readonly services = new Map<SingletonId, unknown>();
  readonly pendingSaves = new Set<Promise<void>>();
  readonly lastSave = new Map<string, Promise<void>>();
  readonly pendingUpdates = new Set<Promise<unknown>>();
  readonly timers = new Set<ReturnType<typeof setTimeout>>();
  dungeonEpoch = 0;
  elapsedMs = 0;
  stopTicks?: () => void;
  rng?: Rand;
  closed = false;

  constructor(
    readonly io?: ClientFriendlyIo,
    readonly storage: GameStorage = new MemoryStorage(),
    readonly manualClock?: ManualGameClock,
  ) {}
}

// Resolve the world at action time, including after awaits and in timers.
// Shared browser code must not bundle Node's async hooks.
const scope: AsyncLocalStorage<WorldState> | undefined =
  typeof window === "undefined"
    ? new (process.getBuiltinModule("node:async_hooks").AsyncLocalStorage)()
    : undefined;

const standalone = new WorldState();

export function currentWorld(): WorldState {
  const state = scope?.getStore() ?? standalone;
  if (state.closed) throw new Error("World has been closed");
  return state;
}

export function runInWorld<T>(world: WorldState, action: () => T): T {
  if (!scope) throw new Error("Game worlds require a Node environment");
  return scope.run(world, action);
}

// State broadcasts can still be fetching guild data when a socket disconnects.
export function trackUpdate<T>(update: Promise<T>): Promise<T> {
  const { pendingUpdates } = currentWorld();
  pendingUpdates.add(update);
  update.then(
    () => pendingUpdates.delete(update),
    error => {
      pendingUpdates.delete(update);
      console.error("Game update failed", error);
    }
  );
  return update;
}

export async function drainUpdates() {
  const { pendingUpdates } = currentWorld();
  while (pendingUpdates.size) await Promise.allSettled(Array.from(pendingUpdates));
}

export function getStorage(): GameStorage {
  return currentWorld().storage;
}
