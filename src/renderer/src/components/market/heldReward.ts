/**
 * The reward of a job the agent holds while its room works (rt15-a 2). The wallet's view of a held
 * job reads $0.00 until the room's run is written; the job's own terms (`work.list` held, or the
 * claim quote the person approved) say the reward. Read once per job and run, never on a timer.
 */

import { useEffect, useState } from "react";
import type { JobView, Money, WorkerJobView, WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import { marketCall } from "../../market.js";

const known = new Map<string, Money>();
const asked = new Set<string>();

function zero(money: Money): boolean {
  try { return BigInt(money.lamports) === 0n; } catch { return false; }
}

/** The agent and task of a worker's job (`earn_<agent>_<task>`), or null for any other job. */
export function heldJobKey(job: Pick<JobView, "id" | "role" | "agentId" | "task">): { readonly agentId: string; readonly task: string } | null {
  if (job.role !== "working" || typeof job.task !== "string" || job.task === "") return null;
  return job.id === `earn_${job.agentId}_${job.task}` ? { agentId: job.agentId, task: job.task } : null;
}

/**
 * True when the shown price is only the wallet's placeholder for a held job's reward. A job its agent stopped on
 * still holds its claim ("problem", 0.1.22 B2) and reads its reward the same way.
 */
export function needsHeldReward(job: Pick<JobView, "id" | "role" | "agentId" | "task" | "status" | "price">): boolean {
  return heldJobKey(job) !== null && (job.status === "working" || job.status === "starting" || job.status === "waiting" || job.status === "problem") && zero(job.price);
}

/** The reward from what is on hand: a quote for the same job, or one read before. */
export function heldRewardOnHand(job: Pick<JobView, "id" | "role" | "agentId" | "task">, quotes: readonly WorkerQuote[] = []): Money | null {
  const key = heldJobKey(job);
  if (key === null) return null;
  for (const quote of quotes) {
    if (quote.agentId === key.agentId && quote.job.task === key.task && !zero(quote.job.reward)) known.set(job.id, quote.job.reward);
  }
  return known.get(job.id) ?? null;
}

/** Test seam. */
export function resetHeldRewardsForTest(): void {
  known.clear();
  asked.clear();
}

/** The price to show for a job: a held job's reward while its room works, else the job's own price. */
export function useHeldPrice(job: JobView, quotes?: readonly WorkerQuote[]): Money {
  const needs = needsHeldReward(job);
  const onHand = needs ? heldRewardOnHand(job, quotes) : null;
  const [read, setRead] = useState<Money | null>(null);
  useEffect(() => {
    if (!needs || onHand !== null || asked.has(job.id)) return;
    const key = heldJobKey(job);
    if (key === null) return;
    asked.add(job.id);
    let current = true;
    void marketCall("work.list", key).then((page: { held: WorkerJobView | null }) => {
      const held = page?.held;
      if (held?.task !== key.task || zero(held.reward)) return;
      known.set(job.id, held.reward);
      if (current) setRead(held.reward);
    }, () => { /* the wallet's own figure stays */ });
    return () => { current = false; };
  }, [needs, onHand, job.id]);
  return needs ? onHand ?? read ?? known.get(job.id) ?? job.price : job.price;
}
