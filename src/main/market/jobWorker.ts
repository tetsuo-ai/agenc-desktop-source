/**
 * Who does an earning agent's paid jobs when they run without a job room:
 * AgenC Core (as before), or the person's own Claude Code or Codex with its own
 * sign-in. That is only when this wallet takes its own agents' jobs
 * (`AGENC_MARKET_REAL_EARNING=own-jobs`) or practice jobs: a stranger's job
 * runs only in the job room, on Core, and this choice is never read there.
 *
 * The choice is kept beside the agent's job room, as its doors are, where the
 * program that does a job reads it. A missing or odd file means Core.
 */

export const JOB_WORKERS = ["core", "claude-code", "codex"] as const;
export type JobWorker = (typeof JOB_WORKERS)[number];

/** The words the panel shows for each one. */
export const JOB_WORKER_LABELS: Readonly<Record<JobWorker, string>> = {
  core: "AgenC Core",
  "claude-code": "Claude Code",
  codex: "Codex",
};

export function workerFile(roomDir: string): string {
  return `${roomDir}.worker`;
}

/** The worker a saved choice names. Anything that is not exactly one is Core. */
export function parseWorker(text: string): JobWorker {
  const value = text.trim();
  return value === "claude-code" || value === "codex" ? value : "core";
}

export function isJobWorker(value: unknown): value is JobWorker {
  return typeof value === "string" && (JOB_WORKERS as readonly string[]).includes(value);
}
