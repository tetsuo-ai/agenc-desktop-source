/**
 * Market made ready before the person clicks it (product decision, 2026-11-25: "Can
 * Market ... load during the install, not after, so the person does not have
 * to click and wait"). The renderer asks for this once, after the first
 * window has painted and the app is idle.
 *
 * Warming only starts what opening Market would start anyway, and only where
 * that start makes nothing new that matters: real money only when this
 * install already holds its wallet's secret (a first start would make one),
 * practice money only where this build can run it. It never creates a
 * wallet, signs, quotes, approves, moves money or turns anything on.
 */
import type { MarketHostState } from "../../shared/market.js";

export type MarketWarmStep = "start" | "already" | "no-wallet" | "no-practice" | "not-here";

export interface MarketWarmInput {
  readonly state: MarketHostState;
  /** Whether real money's wallet secret is already on this computer. */
  readonly secretExists: boolean;
}

/** What warming does for the host as it stands. Pure, for tests. */
export function marketWarmStep({ state, secretExists }: MarketWarmInput): MarketWarmStep {
  if (state.status === "ready" || state.status === "starting") return "already";
  // An error or "not here" stays as it is: only the person's Try again starts it again.
  if (state.status !== "off") return "not-here";
  if (state.network === "sandbox") return state.practiceAvailable ? "start" : "no-practice";
  return secretExists ? "start" : "no-wallet";
}

export interface WarmableHost {
  readonly state: MarketHostState;
  ensureStarted(): Promise<void>;
}

/** Start the host for the network last used when that is safe (`marketWarmStep`). Never throws. */
export function warmMarketHost(host: WarmableHost, secretExists: () => boolean): { readonly step: MarketWarmStep; readonly state: MarketHostState } {
  let exists = false;
  try {
    exists = secretExists();
  } catch {
    exists = false;
  }
  const step = marketWarmStep({ state: host.state, secretExists: exists });
  if (step === "start") void host.ensureStarted().catch(() => undefined);
  return { step, state: host.state };
}
