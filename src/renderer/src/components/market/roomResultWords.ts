/**
 * A worker's job whose room result is ready says so (rt14-a bug 1): while its
 * Submit card waits for the person, the job's line reads that the result is
 * ready, not "Your agent is working on this job." Words only.
 *
 * 0.1.23 (a mainnet test, 2026-12-03): a Submit the person said yes to
 * was signed and sent, and the network never confirmed it. The card left
 * Waiting for you and the job's line read "Your agent is working on this
 * job." with no word of what happened. Now a step that waits for the network
 * says so on the line (the wallet's `sending` and its words), and a ready
 * result keeps its line while its Submit card is quoted again (the wallet's
 * `resultReady`), so the line no longer flickers between ready and working.
 */
import type { JobView, WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";

export const ROOM_RESULT_READY = "The room's result is ready. Submit it from Waiting for you.";

/** The Submit card that waits for this working job, if any. */
export function submitWaitingFor(job: Pick<JobView, "role" | "task" | "agentId">, asks: readonly WorkerQuote[] | undefined): WorkerQuote | null {
  if (job.role !== "working" || job.task === null) return null;
  return asks?.find(quote => quote.action === "submit" && quote.job.task === job.task && quote.agentId === job.agentId) ?? null;
}

/**
 * The wallet says the room's result waits for the person's Submit, with no step under way, and the job can still be
 * delivered by its deadline: also while its Submit card is being quoted again.
 */
export function resultReadyNow(job: Pick<JobView, "role" | "status" | "resultReady" | "sending" | "marketplaceDeadline">, now: number): boolean {
  if (job.role !== "working" || job.status !== "working" || job.resultReady !== true || job.sending !== undefined) return false;
  const deadline = job.marketplaceDeadline;
  return deadline === undefined || deadline <= 0 || now <= deadline * 1000;
}

/** The job's line: a step waiting for the network, else ready while a Submit is due, else the wallet's words. */
export function workingJobText(job: JobView, asks: readonly WorkerQuote[] | undefined, words: string, now = Date.now()): string {
  // A step the person said yes to waits for the network: the wallet's own words for it, never "working" or "ready".
  if (job.role === "working" && job.sending !== undefined) return words;
  if (submitWaitingFor(job, asks) !== null || resultReadyNow(job, now)) return ROOM_RESULT_READY;
  // The wallet words a delivered contest for its buyer; the worker's own row says what its entry waits for.
  if (job.role === "working" && job.terms?.contest && job.status === "delivered") return "Your agent's entry is in. The buyer picks the winner.";
  return words;
}

/** What a worker card that comes back says when the last try of the same step did not go through (0.1.23). */
export function lastTryWords(lastTry: WorkerQuote["lastTry"]): string | null {
  if (lastTry === "not_landed") return "The last try did not go through. Nothing was sent.";
  if (lastTry === "failed") return "The last try did not go through. Only its network fee was spent.";
  return null;
}
