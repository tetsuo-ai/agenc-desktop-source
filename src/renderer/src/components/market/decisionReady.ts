import type { ReviewAction, ReviewQuote } from "../../../../vendor/agenc-wallet/reviews.js";

/**
 * Whether an open decision on a job (Ask for changes, Turn it down, a dispute) can be sent: its costs are read and
 * still the ones shown, the money is there, and it has a reason. A buyer's decision judges the delivery, so it goes
 * only with all of the job on screen and the delivery shown being the one the costs are for (`shownHash`), except a
 * delivery nothing can be read for (`unread`, `decidedUnread`): that one is decided on without reading it (0.1.23:
 * "Yes, turn it down" waited for a delivery that could never be read, and the review deadline paid the worker for
 * nothing). A delivery not fetched yet, or not reachable just now, is read first.
 */
export function decisionReady(input: {
  readonly decision: ReviewAction | null;
  /** Money the payer is short of for it, or null. */
  readonly short: unknown;
  /** The costs the decision opened with. */
  readonly terms: Pick<ReviewQuote, "id" | "actions" | "deliveryHash"> | null;
  /** The costs read last, which must still be the ones shown. */
  readonly currentQuoteId: string | undefined;
  readonly note: string;
  /** All of the job is on screen. */
  readonly complete: boolean;
  /** The fingerprint of the delivery shown, or null when none is. */
  readonly shownHash: string | null;
  readonly unread: boolean;
}): boolean {
  const { decision, terms } = input;
  if (decision === null || input.short !== null || terms === null || !terms.actions.includes(decision) || terms.id !== input.currentQuoteId) return false;
  if (input.note.trim().length === 0) return false;
  if (decision === "dispute") return true;
  return input.complete && (input.shownHash === terms.deliveryHash || input.unread);
}
