const timers = new Set<ReturnType<typeof setTimeout>>();

export function scheduleGameTimeout(callback: () => void, delay: number) {
  const timer = setTimeout(() => {
    timers.delete(timer);
    callback();
  }, delay);
  timers.add(timer);
}

export function clearGameTimeouts() {
  timers.forEach((timer) => clearTimeout(timer));
  timers.clear();
}
