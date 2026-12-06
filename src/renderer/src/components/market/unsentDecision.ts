/**
 * A decision on a job that the wallet knows was not sent (0.1.22 K). On a tester's Mac the seller's
 * "Yes, dispute it" published its evidence, then the send failed with a network error: nothing went out.
 * After that the job only said "The decision has not been confirmed." and "Dispute this turn-down" stayed
 * disabled while the costs could not be read, so the dispute could never be tried again. The wallet now
 * says when a decision is known not sent (`publication.notSent`), and the job says so with the way to try
 * again; the decision opens with the note and files that were not sent, to send again as they were.
 */

import type { ReviewAction, ReviewPublication, ReviewRecord } from "../../../../vendor/agenc-wallet/reviews.js";

const DECISION_NAMES = { dispute: "dispute", reject: "turn-down", change: "change request", approve: "payment" } as const;

/** The person's last decision on the job when the wallet knows it was not sent, or null. */
export function unsentDecision(record: ReviewRecord | null | undefined): (ReviewPublication & { readonly action: ReviewAction | "approve" }) | null {
  const publication = record?.publication;
  if (!publication || publication.confirmed || publication.notSent !== true || publication.action === undefined) return null;
  return publication as ReviewPublication & { readonly action: ReviewAction | "approve" };
}

/** "The dispute was not sent. Try again.", without "Try again." where the job no longer allows it. */
export function unsentWords(action: ReviewAction | "approve", again: boolean): string {
  return `The ${DECISION_NAMES[action]} was not sent.${again ? " Try again." : ""}`;
}

/**
 * Whether the terms read last still offer a decision. Terms that could not be read (a busy network) take
 * no button away: the decision opens and reads them again, and nothing is sent without them.
 */
export function decisionOffered(record: ReviewRecord | null | undefined, decision: ReviewAction): boolean {
  return record?.termsAvailable !== true || record.quote?.actions.includes(decision) === true;
}

/** What an open decision says while it has no terms to show yet. */
export function decisionTermsWords(record: ReviewRecord | null | undefined, decision: ReviewAction): string {
  if (record === undefined) return "Reading the current costs and deadlines.";
  if (record === null || !record.termsAvailable) return "The current costs and deadlines could not be read yet. Market reads them again soon.";
  return record.quote?.actions.includes(decision) ? "Reading the current costs and deadlines." : "This job no longer allows this.";
}
