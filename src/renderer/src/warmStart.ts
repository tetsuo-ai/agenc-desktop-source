/**
 * Market and Plugins made ready before the person clicks them (owner,
 * 2026-11-25: "Can Market (and its options inside), Plugins and the rest load
 * during the install, not after, so the person does not have to click and
 * wait like I did?").
 *
 * Once per launch, after the first window has painted and the app is idle,
 * one step at a time with an idle wait before each, never in a burst:
 *  1. Start Market's host for the money the person last used, where that is
 *     safe (main's `marketWarm.ts`: never a new wallet).
 *  2. Read the Plugins page's catalog.
 *  3. With real money, read Hire's first page from the public catalog (it
 *     needs no wallet).
 *  4. Once Market is ready, read what its panel shows (Home, Jobs, waiting
 *     requests), then with practice money Hire's first page.
 * On a first launch this runs while the person is on the welcome and setup
 * screens. It only reads: it never creates a wallet, signs, quotes, approves,
 * moves money or turns anything on. Offline it does nothing and every page
 * loads as it does without it. Any step that fails is left for the page.
 */
import type { MarketHostState } from "../../shared/market.js";

export type WarmStep = "offline" | "market-host" | "plugins" | "hire" | "market-panel" | "market-not-ready";

export interface WarmStartDeps {
  /** Resolves after the first window has painted. */
  readonly painted: () => Promise<void>;
  /** Resolves when the app is idle (or after a short bound). */
  readonly idle: () => Promise<void>;
  readonly online: () => boolean;
  /** Main's warm start of the host; resolves to its state then. */
  readonly startMarket: () => Promise<MarketHostState>;
  /** Resolves with the host once it is ready, or null when it will not be (error, not here, too long). */
  readonly marketReady: (state: MarketHostState) => Promise<MarketHostState | null>;
  readonly warmPlugins: () => Promise<boolean>;
  readonly warmHire: (network: MarketHostState["network"]) => Promise<boolean>;
  readonly warmPanel: (state: MarketHostState) => Promise<boolean>;
}

/** Run the warm-up. Resolves with the steps that were done, in order. Never throws. */
export async function warmStart(deps: WarmStartDeps): Promise<readonly WarmStep[]> {
  const done: WarmStep[] = [];
  try {
    await deps.painted();
    await deps.idle();
    if (!deps.online()) return ["offline"];

    let state: MarketHostState | null = null;
    try {
      state = await deps.startMarket();
      done.push("market-host");
    } catch {
      state = null;
    }

    await deps.idle();
    if (await deps.warmPlugins().catch(() => false)) done.push("plugins");

    if (state !== null && state.network === "mainnet") {
      await deps.idle();
      if (await deps.warmHire("mainnet").catch(() => false)) done.push("hire");
    }

    if (state === null || state.status === "unavailable" || state.status === "error") return done;
    // Not started (no wallet yet): opening Market makes it, as before.
    if (state.status === "off") return done;
    const ready = await deps.marketReady(state).catch(() => null);
    if (ready === null || !deps.online()) {
      done.push("market-not-ready");
      return done;
    }
    await deps.idle();
    if (await deps.warmPanel(ready).catch(() => false)) done.push("market-panel");
    if (ready.network === "sandbox") {
      await deps.idle();
      if (await deps.warmHire("sandbox").catch(() => false)) done.push("hire");
    }
  } catch {
    // Warming is a head start only: whatever it did not do, the page does.
  }
  return done;
}

/** How long warming waits for Market to be ready before leaving it to the panel. */
export const MARKET_READY_WAIT_MS = 120_000;

/** The host once it is ready, from its own state events. */
export function waitForMarketReady(
  state: MarketHostState,
  subscribe: (listener: (state: MarketHostState) => void) => () => void,
  waitMs = MARKET_READY_WAIT_MS,
): Promise<MarketHostState | null> {
  if (state.status === "ready") return Promise.resolve(state);
  return new Promise((resolve) => {
    let off: () => void = () => {};
    const finish = (value: MarketHostState | null): void => {
      clearTimeout(timer);
      off();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), waitMs);
    off = subscribe((next) => {
      if (next.network !== state.network) finish(null);
      else if (next.status === "ready") finish(next);
      else if (next.status === "error" || next.status === "unavailable") finish(null);
    });
  });
}

/** Two frames after the first render: the window has painted. */
export function afterPaint(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

/** The next idle moment, at most `boundMs` away. */
export function whenIdle(boundMs = 2_000): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === "function") requestIdleCallback(() => resolve(), { timeout: boundMs });
    else setTimeout(resolve, 200);
  });
}
