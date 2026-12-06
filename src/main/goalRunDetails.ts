import type { RunJournalEvent, RunReplayParams, RunReplayResult } from "../vendor/agenc-sdk/index.js";
import type { GoalProviderWait } from "../shared/types.js";

type Replay = (params: RunReplayParams) => Promise<RunReplayResult>;

const PAGE_SIZE = 200;
/** A Goal's journal is a few dozen events; this bounds a broken cursor. */
const MAX_PAGES = 20;

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

/**
 * Only the terminally failed stage can explain exhausted retries. Earlier
 * child failures remain in the journal even after their retry succeeds.
 */
export async function readGoalStopDetail(runId: string, replay: Replay): Promise<string | null> {
  const failedSteps = new Map<string, string>();
  let terminal: Record<string, unknown> | undefined;
  let afterSequence = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await replay({ runId, afterSequence, limit: PAGE_SIZE });
    if (result.source.kind !== "run_journal" || result.gap) return null;
    for (const entry of result.events) {
      const event = entry as RunJournalEvent;
      const payload = record(event.payload);
      if (event.kind === "run_terminal") terminal = payload;
      if (event.kind !== "effect_result" || typeof payload?.stepId !== "string") continue;
      // A retry without child detail must not inherit a previous error either.
      failedSteps.delete(payload.stepId);
      if (payload.outcome !== "failed") continue;
      const message = record(record(payload.evidence)?.child)?.finalMessage;
      if (typeof message === "string" && message.trim().length > 0) {
        failedSteps.set(payload.stepId, message.trim());
      }
    }
    if (!result.hasMore) {
      if (terminal?.status !== "failed" || terminal.stopReason !== "step_retries_exhausted") return null;
      // Core names the exhausted stage in its terminal message.
      const stage = typeof terminal.finalMessage === "string"
        ? /^(workflow\.[a-z]+) failed terminally after \d+ attempt\(s\)/.exec(terminal.finalMessage)?.[1]
        : undefined;
      return stage === undefined ? null : failedSteps.get(stage) ?? null;
    }
    if (result.nextAfterSequence <= afterSequence) return null;
    afterSequence = result.nextAfterSequence;
  }
  return null;
}

/**
 * The running step's provider wait, when Core reports one (run.status,
 * `providerWait` on the running step). Older Core never sends it.
 */
export function goalProviderWait(steps: unknown): { readonly providerWait?: GoalProviderWait } {
  if (!Array.isArray(steps)) return {};
  const running = steps.find((step): step is Record<string, unknown> =>
    step !== null && typeof step === "object" && (step as Record<string, unknown>).status === "running");
  const wait = running?.providerWait;
  if (wait === null || typeof wait !== "object" || Array.isArray(wait)) return {};
  const { cause, message, retryAt } = wait as Record<string, unknown>;
  if (typeof cause !== "string" || typeof message !== "string" || message.trim().length === 0) return {};
  return { providerWait: { cause, message: message.trim(), ...(typeof retryAt === "string" ? { retryAt } : {}) } };
}


/** The existing run.result output is authoritative for a terminal message. */
export function goalTerminalMessage(result: unknown): { readonly finalMessage?: string } {
  const output = record(record(result)?.output);
  const message = output?.finalMessage;
  return output?.available === true && typeof message === "string" && message.trim().length > 0
    ? { finalMessage: message }
    : {};
}

/** A terminal run's recorded worktree, only when it still exists for review. */
export async function readGoalWorktree(
  runId: string,
  replay: Replay,
  directoryExists: (path: string) => Promise<boolean>,
): Promise<{ readonly worktreePath: string; readonly branch?: string } | null> {
  let afterSequence = 0;
  let worktree: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await replay({ runId, afterSequence, limit: PAGE_SIZE });
    if (result.source.kind !== "run_journal" || result.gap) return null;
    for (const entry of result.events) {
      const event = entry as RunJournalEvent;
      const payload = record(event.payload);
      if (event.kind === "effect_result" && payload?.outcome === "committed"
        && typeof payload.stepId === "string" && /^workflow\.worktree(?:#\d+)?$/.test(payload.stepId)) {
        worktree = record(record(payload.evidence)?.worktree);
      }
    }
    if (!result.hasMore) {
      if (typeof worktree?.path !== "string" || worktree.path.length === 0 || !await directoryExists(worktree.path)) return null;
      return {
        worktreePath: worktree.path,
        ...(typeof worktree.branch === "string" ? { branch: worktree.branch } : {}),
      };
    }
    if (result.nextAfterSequence <= afterSequence) return null;
    afterSequence = result.nextAfterSequence;
  }
  return null;
}

/** Resume uses the frozen provider, even if the narration chat switched models. */
export async function readGoalFrozenProvider(runId: string, replay: Replay): Promise<string | undefined> {
  let afterSequence = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await replay({ runId, afterSequence, limit: PAGE_SIZE });
    if (result.source.kind !== "run_journal" || result.gap) break;
    for (const entry of result.events) {
      const event = entry as RunJournalEvent;
      const payload = record(event.payload);
      if (event.kind !== "effect_result" || payload?.outcome !== "committed" || payload.stepId !== "workflow.intake") continue;
      const spec = record(record(payload.evidence)?.spec);
      if (spec === undefined) break;
      return typeof spec.provider === "string" ? spec.provider : undefined;
    }
    if (!result.hasMore || result.nextAfterSequence <= afterSequence) break;
    afterSequence = result.nextAfterSequence;
  }
  throw new Error("The saved Goal specification is unavailable. Reconnect and try again.");
}
