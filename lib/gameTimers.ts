import { currentWorld } from "./worldState";

export function scheduleGameTimeout(callback: () => void, delay: number) {
  const { timers } = currentWorld();
  const timer = setTimeout(() => {
    timers.delete(timer);
    callback();
  }, delay);
  timers.add(timer);
}

export function clearGameTimeouts() {
  const { timers } = currentWorld();
  timers.forEach((timer) => clearTimeout(timer));
  timers.clear();
}
