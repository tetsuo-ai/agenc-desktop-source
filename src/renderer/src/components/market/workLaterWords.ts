/**
 * What became of a job a chat's worker card took or handed in (rt15-a 4, rt15-c 4): the Take card's
 * end "Job taken. The room will prepare a result for you to submit." stayed after the job was
 * submitted and paid. The card and its record say what became of the job, from the wallet's own view
 * of it (Working on, `earn_<agent>_<task>`). Words only: nothing here decides or moves money.
 */

import type { JobView, WorkAction } from "../../../../vendor/agenc-wallet/types.js";
import { marketDollars } from "../../market.js";
import { whenWords } from "./JobTerms.js";
import { providerSuspended, turnDownStage } from "./turnDown.js";

/** The wallet names a worker's job `earn_<agent>_<task>`. */
export function workJobId(agentId: string, task: string): string {
  return `earn_${agentId}_${task}`;
}

/** What became of the job, once it is past the room's work; null while it waits for its result (the card's own end stands). */
export type WorkLaterJob = Pick<JobView, "status" | "price"> & Partial<Pick<JobView, "role" | "turnDown" | "canDispute" | "reviewEndsAt" | "kind" | "statusText" | "sending">>;

/**
 * rt16-a bug 1: a job the buyer turned down read "Waiting for the buyer to approve it". It says the turn-down,
 * and the time and bond to dispute it, as Market's job view does (`turnDown.ts`). A time is written out
 * ("Nov 29, 2:18 PM"), never "in 3 days", since a chat's record keeps these words after a relaunch.
 */
export function turnDownLaterWords(job: WorkLaterJob, now = Date.now()): string {
  const view = { role: "working" as const, turnDown: null, canDispute: false, reviewEndsAt: null, ...job } as JobView;
  const stage = turnDownStage(view, now);
  const turnDown = view.turnDown ?? null;
  const bond = marketDollars(turnDown?.bond ?? null);
  const ends = turnDown?.disputeEndsAt ?? null;
  const price = marketDollars(job.price);
  // rt17-b 4: a posted request pays a reward, not a price, as the buyer's side says.
  const back = `the ${job.kind === "request" ? "reward" : "price"}${price !== null ? ` of ${price}` : ""} goes back to the buyer`;
  switch (stage) {
    case "dispute_open":
      return `The buyer turned it down. You can dispute that in Market${ends !== null ? ` until ${whenWords(ends, now)}` : ""}${bond !== null ? ` for a bond of ${bond}` : ""}. If you do not, ${back}.`;
    case "disputed":
      return `The buyer turned it down and you disputed it.${view.reviewEndsAt !== null ? ` The marketplace's reviewers rule by ${whenWords(view.reviewEndsAt, now)}.` : ""}`;
    case "legacy":
      return `The buyer turned it down. The marketplace's reviewers look at it${view.reviewEndsAt !== null ? ` until ${whenWords(view.reviewEndsAt, now)}` : ""}. If nobody rules, your agent is paid.`;
    default:
      return providerSuspended(view)
        ? `The buyer turned it down. Your agent cannot dispute it: the marketplace has suspended it. When the time to dispute ends, ${back}.`
        : `The buyer turned it down and nobody disputed it in time, so ${back}.`;
  }
}

export function workLaterWords(action: WorkAction, job: WorkLaterJob | undefined, now = Date.now()): string | null {
  // A step that waits for the network is not past anything yet: never "Job taken" before its claim is confirmed (0.1.23).
  if (job === undefined || action === "release" || job.sending !== undefined) return null;
  const start = action === "claim" ? "Job taken." : "Room result submitted.";
  switch (job.status) {
    case "in_review":
      return `${action === "claim" ? "Job taken. Its result was submitted." : start} ${turnDownLaterWords(job, now)}`;
    case "delivered":
      return action === "claim" ? "Job taken. Its result was submitted. Waiting for the buyer to approve it." : `${start} Waiting for the buyer to approve it.`;
    case "changes_requested":
      return `${action === "claim" ? "Job taken. Its result was submitted." : start} The buyer asked for changes.`;
    case "paid": {
      const paid = marketDollars(job.price);
      return `${action === "claim" ? "Job taken and submitted." : start} The buyer approved it${paid !== null ? ` and your agent was paid ${paid}` : ""}.`;
    }
    case "failed":
    case "problem":
      // A job its agent could not do says why and what became of its claim, as Market's line does (0.1.22 B2:
      // one whose program could not run on the seller's setup was given back, or waits for the person).
      if (job.statusText) return `${start} ${job.statusText}`;
      return action === "submit" ? "The job ended without pay." : `${start} It ended without pay.`;
    case "refunded":
    case "declined":
      // The unpaid status can follow either a submission or a give-back.
      if (action === "submit") return "The job ended without pay.";
      return `${start} It ended without pay.`;
    default:
      return null;
  }
}
