export interface Poller {
  start(): void;
  stop(): void;
}

interface PollerOptions {
  intervalMs: number;
  visible(): Promise<boolean>;
  task(): void;
}

/**
 * Runs `task` on an interval while the window can be seen. The first tick that finds it hidden
 * stops the timer, so a hidden window costs nothing until something calls start() again.
 */
export function createPoller({ intervalMs, visible, task }: PollerOptions): Poller {
  let timer: ReturnType<typeof setInterval> | undefined;
  let starts = 0;
  const stop = () => {
    clearInterval(timer);
    timer = undefined;
  };
  return {
    start() {
      starts++;
      if (timer !== undefined) return;
      const mine = setInterval(async () => {
        const asked = starts;
        const shown = await visible();
        if (timer !== mine) return;
        if (shown) task();
        // An answer from before the latest start() is out of date: whoever started it saw the window shown.
        else if (asked === starts) stop();
      }, intervalMs);
      timer = mine;
    },
    stop,
  };
}
