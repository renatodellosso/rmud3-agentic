import type { ManualGameClock } from "./gameTimers";
import type { AsyncLocalStorage } from "node:async_hooks";
import type Rand from "rand-seed";
import type { LocationId } from "./gamedata/rawLocations";
import type { Location } from "./types/Location";
import type { SingletonId } from "./utils";
import type ClientFriendlyIo from "./ClientFriendlyIo";

export class WorldState {
  locations = {} as Record<LocationId, Location>;
  readonly services = new Map<SingletonId, unknown>();
  readonly pendingSaves = new Set<Promise<void>>();
  readonly timers = new Set<ReturnType<typeof setTimeout>>();
  elapsedMs = 0;
  stopTicks?: () => void;
  rng?: Rand;
  closed = false;

  constructor(
    readonly io?: ClientFriendlyIo,
    readonly inMemory = false,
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
