/**
 * Small words of a job view (real test 4): when a seller's job was taken, and
 * what its model cost, in plain words and cents.
 */
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";

type WithParties = JobView & { parties?: { claimedAt: number | null }; hiredAt?: number };

/**
 * When the job's line says it started. A seller's job is "Taken" when its
 * agent claimed it, which the chain records; the job's own record was made
 * at the submission, so its time is used only when no claim time is known.
 * A buyer's job counts from when its hire landed, when the wallet knows it.
 */
export function jobStartedAt(job: WithParties): number {
  const claimed = job.parties?.claimedAt;
  if (job.role === "working") return typeof claimed === "number" && Number.isFinite(claimed) && claimed > 0 ? claimed : job.createdAt;
  // A buyer's job is "Hired" when the hire landed, after the person's yes, not when the agent asked (rt5 A 5).
  const hired = job.hiredAt;
  return typeof hired === "number" && Number.isFinite(hired) && hired >= job.createdAt ? hired : job.createdAt;
}

/** "$0.03", "less than $0.01", "$0.00": a model's spend never shows nine decimals. */
export function spendText(usd: number): string {
  if (usd > 0 && usd < 0.005) return "less than $0.01";
  return (Math.round(usd * 100) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/** The model cost line: the spend when the AI provider reported it, else plain words. */
export function modelCostText(costUsd: number | null | undefined, runs: number | undefined): string {
  if (typeof costUsd === "number" && Number.isFinite(costUsd) && costUsd >= 0) return spendText(costUsd);
  return runs === 0 ? "Nothing yet" : "Not reported by the AI provider";
}
