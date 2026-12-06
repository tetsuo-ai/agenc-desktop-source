import { monotonicMs } from "./bootClock.js";
export { monotonicMs };

// Node timers can stop during suspend. Re-read the boot clock on each wake.
export function deadlineSignal(end: number, parent: AbortSignal, now = monotonicMs): AbortSignal {
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, parent]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = () => {
    if (signal.aborted) return;
    try {
      const left = end - now();
      if (left > 0) { timer = setTimeout(check, Math.min(left, 100)); timer.unref(); return; }
    } catch { /* An unreadable clock closes the grant. */ }
    stop.abort();
  };
  signal.addEventListener("abort", () => clearTimeout(timer), {once:true});
  check();
  return signal;
}

// The wire tag distinguishes this boot clock from older awake-time deadlines.
export function claimCutoff(value: string): number {
  if (/^boot:[0-9]{1,15}$/.test(value)) return Number(value.slice(5));
  // A wall timestamp alone cannot bound a paid job on a skewed host.
  throw new Error("Invalid claim deadline.");
}
