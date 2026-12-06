/**
 * What Market says above everything about a yes on a worker card while it goes through, and what became of a take.
 *
 * 0.1.23 (a mainnet test, 2026-12-03, "Write a haiku about spring rain"): "Job taken. The room will prepare a
 * result for you to submit." stood above Market while a take was still under way, and it never landed; then only
 * "The worker could not confirm this action. Refresh the jobs before trying again."; and on the next take that
 * error stood there for 40 s next to it. Now a new decision replaces the line at once with its step's own words
 * while it goes through, a take says "Job taken." only once its claim is confirmed (the wallet's yes, or its job
 * held with no step waiting for the network), and a take whose yes did not end in "taken" is followed until Market
 * knows what became of it. Words only.
 */
import type { JobView, WorkAction, WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";

export const JOB_TAKEN = "Job taken. The room will prepare a result for you to submit.";
/** The wallet's words for a take that never reached the network (its card comes back by itself). */
export const TAKE_NOT_SENT = "The take did not reach the network. Nothing was sent and nothing was spent. Take it again.";
/** The wallet's words for a take the network refused. */
export const TAKE_REFUSED = "The network refused the claim. Only its network fee was spent. Check the job before taking it again.";

/** A step's words while it goes through, as the job's row says them while the network has not confirmed it. */
export function sendingWords(action: WorkAction, cleanup = false): string {
  if (action === "claim") return "Taking the job. Waiting for the network to confirm.";
  if (action === "submit") return "Submitting. Waiting for the network to confirm.";
  return cleanup ? "Closing the expired claim. Waiting for the network to confirm." : "Giving the job back. Waiting for the network to confirm.";
}

/** What a yes that went through says, by its step. */
export function doneWords(action: WorkAction, cleanup = false): string {
  if (action === "claim") return JOB_TAKEN;
  if (action === "submit") return "Room result submitted.";
  return cleanup ? "Expired claim closed." : "Job given back.";
}

/** A take whose yes did not answer "taken", followed until Market knows what became of it. */
export interface FollowedTake {
  readonly agentId: string;
  readonly task: string;
}

/**
 * Says `message` above Market in place of whatever was there (null clears it). With `take`, the line follows that
 * take and changes to what became of it once Market reads it (`takeOutcomeWords`).
 */
export type MarketNotice = (message: string | null, take?: FollowedTake) => void;

/**
 * What became of `take` as Market reads it now, or null while that is not known: "Job taken." once its job is held
 * with no step waiting for the network (the claim is confirmed), and the take's own words once its card came back
 * after a try that did not go through. Never "taken" while its row says the take waits for the network.
 */
export function takeOutcomeWords(take: FollowedTake, data: { readonly working: readonly JobView[]; readonly workAsks?: readonly WorkerQuote[] }): string | null {
  const held = data.working.find((job) => job.role === "working" && job.agentId === take.agentId && job.task === take.task);
  if (held !== undefined) return held.sending === undefined ? JOB_TAKEN : null;
  const back = data.workAsks?.find((quote) => quote.action === "claim" && quote.agentId === take.agentId && quote.job.task === take.task);
  if (back?.lastTry === "not_landed") return TAKE_NOT_SENT;
  if (back?.lastTry === "failed") return TAKE_REFUSED;
  return null;
}
