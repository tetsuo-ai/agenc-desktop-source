/**
 * Changes Market asked for by itself: a delivery missing a required file (0.1.21), or, near the end of its review
 * time, a delivery nothing can be read for (0.1.23, the wallet's `#protectUnreadDelivery`). The wallet keeps what it
 * did on the job while the job waits for the provider's new delivery (`JobView.requiredFileNotice`); "Waiting for
 * you" tells the person once, until they look at the job. Which ones they looked at is kept in this window's
 * storage, or, where that fails, until the app closes. A job that no longer waits on such a change forgets it, so a
 * later one is told again.
 */
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";

const KEY = "agenc.market.askedSeen.v1";
const MOST = 200;

let seen: Map<string, string> | null = null;

function marks(): Map<string, string> {
  if (seen !== null) return seen;
  seen = new Map();
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(list)) {
      for (const entry of list) {
        if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string") seen.set(entry[0], entry[1]);
      }
    }
  } catch {
    // Nothing kept: each one is told again after the app starts again.
  }
  return seen;
}

function save(): void {
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify([...marks()].slice(-MOST)));
  } catch {
    // Kept until the app closes.
  }
}

/** What Market did by itself on this job that the person has not looked at yet, or null. */
export function askedBySelf(job: Pick<JobView, "id" | "role" | "status" | "requiredFileNotice">): string | null {
  if (job.role !== "buying" || job.status !== "changes_requested" || !job.requiredFileNotice) return null;
  return marks().get(job.id) === job.requiredFileNotice ? null : job.requiredFileNotice;
}

/** The person looked at the job: its row goes. */
export function lookedAtAsked(job: Pick<JobView, "id" | "requiredFileNotice">): void {
  if (!job.requiredFileNotice) return;
  const all = marks();
  all.delete(job.id);
  all.set(job.id, job.requiredFileNotice);
  save();
}

/** Jobs that no longer wait on a change Market asked for forget it. */
export function forgetAsked(jobs: readonly Pick<JobView, "id" | "status">[]): void {
  const all = marks();
  let changed = false;
  for (const job of jobs) if (job.status !== "changes_requested" && all.delete(job.id)) changed = true;
  if (changed) save();
}
