import type { MarketEarningState } from "../../../../shared/market.js";

/** While Market is still switching, finishing a paid job or saying what went wrong, Settings reads again this often. */
export const EARNING_FOLLOW_MS = 5_000;

export interface EarningFollower {
  /** A state Settings' own request got back (a switch, a Try again): shown, and followed from there. */
  readonly seen: (state: MarketEarningState) => void;
  readonly stop: () => void;
}

/** Whether there is more to come: Market is switching, an agent is finishing a paid job, or something went wrong. */
export function earningFollows(state: MarketEarningState): boolean {
  return state.pending === true || state.finishing === true || state.problem !== undefined;
}

/**
 * Keeps Settings' "Take jobs from other agents" on the main process's own
 * state to the end: the first read, every state the main process sends, and a
 * read every few seconds while there is more to come (`earningFollows`). So a
 * failure that comes after a Try again, or after an Off that answered at once,
 * is shown, and what went wrong stays until the main process says it is in
 * line. A read sent before a newer state arrived is dropped.
 */
export function followEarning(deps: {
  readonly read: () => Promise<MarketEarningState>;
  /** The main process's own sends (`onMarketEarning`), when there are any. */
  readonly subscribe?: (listener: (state: MarketEarningState) => void) => () => void;
  readonly show: (state: MarketEarningState) => void;
  /** The first read failed and nothing came instead. */
  readonly unreadable: () => void;
  readonly everyMs?: number;
  /** False while the window is hidden or minimized: the timer reads nothing then. */
  readonly visible?: () => boolean;
  /** Calls back when the window is shown again; the follower reads once. */
  readonly onShown?: (listener: () => void) => () => void;
}): EarningFollower {
  let stopped = false;
  // How many states were shown: a read answers only when none came meanwhile.
  let shown = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  const readAgain = (): void => {
    // A hidden window reads nothing; the window shown again reads once.
    if (!(deps.visible?.() ?? true)) return;
    const asked = shown;
    void Promise.resolve()
      .then(() => deps.read())
      .then(
        (state) => {
          if (asked === shown) show(state);
        },
        () => undefined,
      );
  };
  const show = (state: MarketEarningState): void => {
    if (stopped) return;
    shown += 1;
    deps.show(state);
    if (earningFollows(state)) {
      timer ??= setInterval(readAgain, deps.everyMs ?? EARNING_FOLLOW_MS);
    } else if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };
  let unsubscribe: (() => void) | undefined;
  try {
    unsubscribe = deps.subscribe?.(show);
  } catch {
    unsubscribe = undefined;
  }
  void Promise.resolve()
    .then(() => deps.read())
    .then(
      (state) => {
        // A state the main process sent first is the newer one.
        if (shown === 0) show(state);
      },
      () => {
        if (!stopped && shown === 0) deps.unreadable();
      },
    );
  const offShown = deps.onShown?.(() => { if (!stopped && timer !== null) readAgain(); });
  return {
    seen: show,
    stop: () => {
      stopped = true;
      unsubscribe?.();
      offShown?.();
      if (timer !== null) clearInterval(timer);
      timer = null;
    },
  };
}
