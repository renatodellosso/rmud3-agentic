import type { ManualGameClock } from "./gameTimers";
import { tick } from "./simulation";
import { currentWorld } from "./worldState";

const TICK_INTERVAL_MS = 1000;

export function scheduleManualTicks(clock: ManualGameClock) {
  const step = () => {
    clock.schedule(step, TICK_INTERVAL_MS);
    tick(TICK_INTERVAL_MS / 1000);
  };
  clock.schedule(step, TICK_INTERVAL_MS);
}

export function startTicking() {
  const world = currentWorld();
  if (world.manualClock) throw new Error("Manual worlds advance without an interval");
  if (world.stopTicks) throw new Error("World is already ticking");

  let lastTick = performance.now();
  let tickCount = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    const deltaSeconds = (now - lastTick) / 1000;
    lastTick = now;

    const shouldLog = tickCount++ % 60 === 0;
    if (shouldLog) console.time("Tick");
    const count = tick(deltaSeconds);
    if (shouldLog) {
      console.log(`Ticked ${count} creatures`);
      console.timeEnd("Tick");
    }
  }, TICK_INTERVAL_MS);

  function stop() {
    clearInterval(timer);
    if (world.stopTicks === stop) world.stopTicks = undefined;
  }
  world.stopTicks = stop;
  return stop;
}
