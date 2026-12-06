/**
 * The seller's row reads a turn-down as soon as it shows the buyer's reason (rt16-b bug 2: the row
 * kept "Delivered. Waiting for the buyer to approve it." for 61 s beside the reason and its dispute
 * deadline, and "Dispute this turn-down" came only after). The review record is read from the
 * marketplace when the row opens; the jobs list catches up later. Until it does, the row reads the
 * job as the record has it. Words only: the dispute itself is still the wallet's quote and checks.
 */

import type { JobView } from "../../../../vendor/agenc-wallet/types.js";
import type { ReviewRecord } from "../../../../vendor/agenc-wallet/reviews.js";
import { marketDollars } from "../../market.js";
import { whenWords } from "./JobTerms.js";

/** The job as its review record has it, when the record holds a turn-down the jobs list has not read yet. */
export function sellerTurnDownView(job: JobView, record: ReviewRecord | null | undefined, now = Date.now()): JobView {
  if (job.role !== "working" || job.turnDown !== null && job.turnDown !== undefined || record === null || record === undefined) return job;
  if (job.status !== "delivered" && job.status !== "in_review") return job;
  const last = record.entries.at(-1);
  if (last === undefined || last.action !== "reject") return job;
  const ends = last.deadline;
  const open = ends !== null && ends > now;
  const quote = record.quote;
  const bond = quote?.bond ?? last.bond ?? null;
  const canDispute = open && quote?.actions.includes("dispute") === true;
  const bondWords = marketDollars(bond);
  const statusText = !open
    ? "The buyer turned this down and nobody disputed it in time, so the price goes back to the buyer."
    : canDispute
      ? `The buyer turned this down. You can dispute that${bondWords === null ? "" : ` for a bond of ${bondWords}`}. The time to dispute it ends ${whenWords(ends ?? now, now)}. If you do not dispute it, the price goes back to the buyer.`
      : `The buyer turned this down. The time to dispute it ends ${whenWords(ends ?? now, now)}. If nobody disputes it, the price goes back to the buyer.`;
  return {
    ...job,
    status: "in_review",
    statusText,
    reviewEndsAt: ends,
    canDispute,
    turnDown: { disputable: true, disputeEndsAt: ends, disputed: false, bond, ifNobodyActs: "buyer_refunded", providerSuspended: false },
  };
}
