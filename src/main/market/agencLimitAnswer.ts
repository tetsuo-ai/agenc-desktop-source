/**
 * A payment (`approvals.decide`) the wallet called a network failure may be
 * AgenC's daily limit. Market asks the same way a failed read does, waits for
 * that answer or the one already under way, and when the limit is reached
 * says when it ends. The wallet's code, sentence and whether it can be tried
 * again stay as they are. Nothing here is sent, stored or charged.
 */

import type { MarketCallResult } from "../../shared/market.js";

/** How long a payment waits for the limit answer: the connection check's own timeout (`CHECK_TIMEOUT_MS`). */
export const AGENC_LIMIT_WAIT_MS = 10_000;

/** The question a failed read already asks, and the answer it keeps. */
export interface AgencLimitWatch {
  /** Ask at most once a minute, and not while one question is already under way. */
  ask(): void;
  /** The question under way, or null when none is. */
  pending(): Promise<void> | null;
  /** When the limit ends (Unix ms), or 0 when it is not reached. */
  until(now: number): number;
}

/** Wait for the limit question, but no longer than its own timeout. A question that never answers is not a payment that never answers. */
export function waitForAgencLimit(pending: Promise<unknown> | null, timeoutMs = AGENC_LIMIT_WAIT_MS): Promise<void> {
  if (pending === null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    const finish = (): void => {
      clearTimeout(timer);
      resolve();
    };
    pending.then(finish, finish);
  });
}

/**
 * The failure the panel gets. `limitUntil` is added only for a network failure
 * whose limit is still ahead. A plain network failure, one whose limit has
 * ended, and a revision-gate refusal stay as the wallet said them.
 */
export function withAgencLimit(answer: MarketCallResult, until: number, now: number): MarketCallResult {
  if (answer.ok || answer.error.code !== "NETWORK" || !(until > now)) return answer;
  return { ok: false, error: { ...answer.error, limitUntil: until } };
}

/** Ask, wait, then attach the limit when it is reached. Any other call is returned as it is, and is not asked. */
export async function agencLimitAnswer(
  method: string,
  answer: MarketCallResult,
  watch: AgencLimitWatch,
  now: () => number = Date.now,
  timeoutMs = AGENC_LIMIT_WAIT_MS,
): Promise<MarketCallResult> {
  if (method !== "approvals.decide" || answer.ok || answer.error.code !== "NETWORK") return answer;
  watch.ask();
  await waitForAgencLimit(watch.pending(), timeoutMs);
  const at = now();
  return withAgencLimit(answer, watch.until(at), at);
}
