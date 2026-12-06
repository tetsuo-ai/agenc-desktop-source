import type { GoalRunStatus } from "../../shared/types.js";

export interface SavedGoalRun {
  readonly runId: string;
  readonly sessionId?: string;
  readonly check?: string;
  readonly cwd?: string;
  readonly startedAtMs?: number;
}

/** Accept the legacy bare run ID, but never turn damaged JSON into an ID. */
export function savedGoalRun(raw: string | null): SavedGoalRun | null {
  if (raw === null || raw.trim().length === 0) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
    const entry = value as Record<string, unknown>;
    if (typeof entry.runId !== "string" || entry.runId.trim().length === 0) return null;
    return {
      runId: entry.runId,
      ...(typeof entry.sessionId === "string" ? { sessionId: entry.sessionId } : {}),
      ...(typeof entry.check === "string" ? { check: entry.check } : {}),
      ...(typeof entry.cwd === "string" ? { cwd: entry.cwd } : {}),
      ...(typeof entry.startedAtMs === "number" && Number.isFinite(entry.startedAtMs)
        ? { startedAtMs: entry.startedAtMs } : {}),
    };
  } catch {
    return /^[a-zA-Z0-9:_-]+$/.test(raw) ? { runId: raw } : null;
  }
}

/**
 * One request at a time. A disposed observer can never revive an older run.
 * Failed reads preserve the run identity and retry; they are not run outcomes.
 */
export function watchGoalStatus(options: {
  readonly read: () => Promise<GoalRunStatus>;
  readonly onStatus: (status: GoalRunStatus) => void;
  readonly onError: (error: unknown) => void;
  readonly intervalMs?: number;
}): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const poll = async (): Promise<void> => {
    try {
      const status = await options.read();
      if (stopped) return;
      options.onStatus(status);
      if (status.terminal) {
        stopped = true;
        return;
      }
    } catch (error) {
      if (stopped) return;
      options.onError(error);
    }
    if (!stopped) timer = setTimeout(() => { void poll(); }, options.intervalMs ?? 4000);
  };
  void poll();
  return () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
  };
}

/** A delayed old result must never erase a newer run's recovery pointer. */
export function forgetSavedGoalRun(storage: Pick<Storage, "getItem" | "removeItem">, key: string, runId: string): void {
  try {
    if (savedGoalRun(storage.getItem(key))?.runId === runId) storage.removeItem(key);
  } catch {
    // The result remains visible and will be deduplicated on the next load.
  }
}
