import { currentWorld } from "./worldState";

export function scheduleGameTimeout(callback: () => void, delay: number) {
  const { timers, manualClock } = currentWorld();
  if (manualClock) {
    manualClock.schedule(callback, delay);
    return;
  }
  const timer = setTimeout(() => {
    timers.delete(timer);
    callback();
  }, delay);
  timers.add(timer);
  return timer;
}

export function clearGameTimeouts() {
  const { timers, manualClock } = currentWorld();
  manualClock?.clear();
  timers.forEach((timer) => clearTimeout(timer));
  timers.clear();
}

export function gameNow(): number {
  return currentWorld().manualClock?.now ?? Date.now();
}

export function gameDate(): Date {
  return new Date(gameNow());
}

export class ManualGameClock {
  private readonly queue: { at: number; callback: () => void }[] = [];
  private advancing = false;

  constructor(public now: number) {
    if (!Number.isFinite(new Date(now).getTime())) throw new RangeError("Invalid start time");
  }

  schedule(callback: () => void, delay: number) {
    if (!Number.isFinite(delay) || delay < 0) throw new RangeError("Invalid delay");
    // As with Node timers, a callback cannot reschedule itself indefinitely
    // at the same instant. Equal deadlines run in registration order.
    const at = this.now + Math.max(1, Math.trunc(delay));
    const index = this.queue.findIndex((entry) => entry.at > at);
    this.queue.splice(index < 0 ? this.queue.length : index, 0, { at, callback });
  }

  advance(ms: number) {
    if (!Number.isSafeInteger(ms) || ms < 0 || !Number.isFinite(new Date(this.now + ms).getTime())) {
      throw new RangeError("Advance by a non-negative integer number of milliseconds");
    }
    if (this.advancing) throw new Error("Cannot advance time recursively");
    const end = this.now + ms;
    this.advancing = true;
    try {
      while (this.queue.length && this.queue[0].at <= end) {
        const event = this.queue.shift()!;
        this.now = event.at;
        event.callback();
      }
      this.now = end;
    } finally {
      this.advancing = false;
    }
  }

  clear() {
    this.queue.length = 0;
  }
}
