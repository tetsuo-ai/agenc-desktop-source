import { useSyncExternalStore } from "react";
import type { CreditQuote, PaymentOutcome, TransferQuote, TransferRequest } from "../../vendor/agenc-wallet/money-operations.js";
import type { JobView } from "../../vendor/agenc-wallet/types.js";

export const SENT = "Sent. Solana will confirm it in a moment.";
type Submission = { id: string; job: JobView; action: string };
type Progress = { sent: Submission; failure?: string };
const acknowledgements = new WeakSet<JobView>();
export const acknowledged = (job: JobView) => acknowledgements.has(job);
const requests = new Map<string, Progress>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
let revision = 0;
function changed() {
  revision++;
  for (const listener of listeners) listener();
}
export function useSubmissions() {
  useSyncExternalStore(subscribe, () => revision, () => 0);
}

let owner: string | undefined;
export function submissionOwner(next: string) {
  if (owner && owner !== next) {
    requests.clear();
    activeOperations.clear();
    transfers.clear();
    changed();
  }
  owner = next;
}

// A sheet can close or a tab can unmount while the wallet is answering.
// Only an unresolved confirmation survives the view, scoped to this wallet.
export type OpenTransfer = {
  quote: TransferQuote | CreditQuote;
  waiting: boolean;
  submitted?: string;
  outcome?: PaymentOutcome;
};
const transfers = new Map<string, OpenTransfer>();
export function transferKey(request: TransferRequest) {
  return JSON.stringify([request.kind, request.agentId, request.to, request.asset ?? "SOL", request.amount]);
}
export function openTransfer(key: string) { return transfers.get(key); }
export function trackTransfer(key: string, value: OpenTransfer | undefined) {
  if (value) transfers.set(key, value);
  else transfers.delete(key);
  changed();
}

const TAKEN: readonly JobView["status"][] = ["working", "changes_requested", "delivered", "in_review", "paid"];
/**
 * A job can only be taken once its text is on the chain. A fast seller takes it before the wallet has read the text
 * back, and the wallet then never says that it is published: that somebody took it says so.
 */
export function published(job: JobView): boolean {
  return job.publicationVerified !== false || TAKEN.includes(job.status);
}

function complete(action: string, job: JobView) {
  if (job.status === "problem" || job.status === "failed") return false;
  switch (action) {
    case "approve": return job.status === "paid";
    case "cancel": return job.status === "refunded";
    case "change": return job.status === "changes_requested";
    case "reject": return job.status === "in_review";
    case "hire": return !["starting", "needs_approval", "refunded", "declined"].includes(job.status) && published(job);
    case "rate": return job.rating != null;
    default: return false;
  }
}

export function submission(job: JobView) {
  const request = requests.get(job.id);
  if (!request) return;
  // A committed job event can arrive before the full receipt.
  if (complete(request.sent.action, job)) return;
  return request;
}

export function failedSubmissions(buying: readonly JobView[], working: readonly JobView[] = []) {
  const failures: { job: JobView; failure: string }[] = [];
  let current: Map<string, JobView> | undefined;
  for (const [id, request] of requests) {
    if (!request.failure) continue;
    // Only scan the lists when a confirmation failed. Prefer the first
    // buying row, then a working row, then the original acknowledgement.
    if (!current) {
      current = new Map();
      for (const list of [buying, working]) {
        for (const row of list) {
          const key = row.id;
          if (requests.has(key) && !current.has(key)) current.set(key, row);
        }
      }
    }
    const job = current.get(id) ?? request.sent.job;
    if (submission(job)) failures.push({ job, failure: request.failure });
  }
  return failures;
}

export function forgetSubmission(jobId: string) {
  if (requests.delete(jobId)) changed();
}

function target(method: string, value: unknown) {
  const p = value as { approvalId?: string; approve?: boolean; jobId?: string; quoteId?: string;
    review?: { quoteId?: string; action?: string }; ratingQuoteId?: string };
  switch (method) {
    case "approvals.decide": return p.approve && { id: p.approvalId, action: "hire" };
    case "jobs.approve": return { id: p.quoteId, jobId: p.jobId, action: "approve" };
    case "jobs.confirmReview": return { id: p.review?.quoteId, jobId: p.jobId, action: p.review?.action };
    case "jobs.refund": return { id: p.jobId, jobId: p.jobId, action: "cancel" };
    case "jobs.rate": return { id: p.ratingQuoteId, jobId: p.jobId, action: "rate" };
  }
}

/** Stop waiting on screen. The wallet can still answer the original call. */
export class MissingAnswer extends Error {
  constructor(readonly answer: Promise<unknown>) {
    super("Confirmation is missing. Check the result before trying again.");
  }
}

export function waitForAnswer<T>(answer: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new MissingAnswer(answer)), 120_000);
  });
  return Promise.race([answer, deadline]).finally(() => clearTimeout(timer));
}

/** Only the renderer may finish a press at acknowledgement. Its original
 * request still owns confirmation and recovery, including after navigation.
 * Older wallets never send this event and return their ordinary answer. */
export function untilSubmitted<T>(method: string, params: unknown, run: () => Promise<T>, show: (job: JobView) => void): Promise<T> {
  const key = target(method, params);
  if (!key || !key.id) return run();
  const scope = owner;
  let active: Progress | undefined;
  let release!: (result: T) => void;
  const early = new Promise<T>(resolve => { release = resolve; });
  const stop = window.agenc.onMarketEvent?.(event => {
    if (active || (scope && owner !== scope) || event.type !== "job") return;
    const sent = (event as { submitted?: Submission }).submitted;
    if (!sent || sent.id !== key.id || sent.job?.id !== event.jobId ||
        sent.action !== key.action || ("jobId" in key && key.jobId !== event.jobId)) return;
    acknowledgements.add(sent.job);
    requests.set(event.jobId, active = { sent });
    release({ job: sent.job } as T);
    show(sent.job);
    changed();
  });
  const action = key.action;
  const jobId = "jobId" in key ? key.jobId : undefined;
  let done: Promise<T>;
  try { done = run(); }
  catch (error) { stop?.(); throw error; }
  let timedOut = false;
  function finish(result?: T, error?: unknown) {
    const job = (result as { job?: JobView } | undefined)?.job;
    if (!active) {
      if (timedOut && scope === owner && job && job.id === jobId && !requests.has(job.id)) show(job);
      return;
    }
    if (requests.get(active.sent.job.id) !== active) return;
    if (job?.id === active.sent.job.id) show(job);
    if (!job || job.id !== active.sent.job.id || (action !== "dispute" && !complete(active.sent.action, job)) ||
        job.status === "failed" || job.status === "problem") {
      active.failure = (error instanceof Error && error.message) || job?.error ||
        (job?.status === "refunded" ? "The job did not start. Your money was returned." : "Confirmation is missing. Check this job before trying again.");
      changed();
    } else forgetSubmission(job.id);
  }
  void done.then(value => finish(value), error => finish(undefined, error));
  const answer = waitForAnswer(done).catch(error => {
    if (error instanceof MissingAnswer) {
      timedOut = true;
      finish(undefined, error);
    }
    throw error;
  });
  return Promise.race([early, answer]).finally(stop);
}

type Operation = { key: string; title: string; failure?: string };
const activeOperations = new Map<string, Operation>();
export const operations = () => [...activeOperations.values()];
export function dismissOperation(key: string) {
  if (activeOperations.delete(key)) changed();
}

/** End the UI wait only. The original handler still interprets the receipt,
 * so a pending transfer or a submitted claim cannot be mistaken for success. */
export async function followOperation(method: string, id: string | undefined, title: string, run: () => Promise<unknown>,
  onSent?: (signature: string) => void, onMissing?: () => void): Promise<void> {
  if (!id) { await waitForAnswer(run()); return; }
  const key = method + ":" + id;
  const scope = owner;
  let active: Operation | undefined;
  let release!: () => void;
  const early = new Promise<void>(resolve => { release = resolve; });
  const stop = window.agenc.onMarketEvent?.(event => {
    if (active || (scope && owner !== scope) || event.type !== "activity") return;
    const sent = (event as { submitted?: { method: string; id: string; signature: string } }).submitted;
    if (typeof sent?.signature !== "string" || !sent.signature || sent.method !== method || sent.id !== id) return;
    activeOperations.set(key, active = { key, title });
    release();
    changed();
    onSent?.(sent.signature);
  });
  const done = (async () => {
    try {
      const result = await run();
      if (!active || activeOperations.get(key) !== active) return;
      const state = (result as { state?: string } | undefined)?.state;
      if (state === "failed" || state === "pending") {
        active.failure = state === "failed" ? "The transfer failed. Check the receipt." : "Check the receipt before sending again.";
        changed();
      } else dismissOperation(key);
    } catch (cause) {
      if (!active) throw cause;
      if (activeOperations.get(key) === active) {
        onMissing?.();
        active.failure = cause instanceof Error ? cause.message : "The network did not confirm this step. Check its receipt.";
        changed();
      }
    }
  })();
  const answer = waitForAnswer(done).catch(error => {
    if (active && activeOperations.get(key) === active) {
      onMissing?.();
      active.failure = "Confirmation is missing. Check the receipt before trying again.";
      changed();
    }
    throw error;
  });
  await Promise.race([early, answer]).finally(stop);
}
