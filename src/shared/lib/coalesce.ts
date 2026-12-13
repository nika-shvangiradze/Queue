export function createCoalescer(run: () => void, waitMs = 180): { schedule: () => void; cancel: () => void } {
  let timer: number | null = null;

  return {
    schedule() {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        run();
      }, waitMs);
    },
    cancel() {
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
    },
  };
}
