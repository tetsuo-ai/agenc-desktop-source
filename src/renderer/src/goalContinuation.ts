import type { GoalRunRequest } from "../../shared/types.js";
import type { GoalApplyTarget } from "./sessionProjection.js";

export interface GoalContinuationDraft {
  readonly goal: string;
  readonly maxCostUsd: string;
  readonly maxHours: string;
}

export interface PendingGoalContinuation {
  readonly sessionId: string;
  readonly sourceCommit: string;
  readonly request: GoalRunRequest & {
    readonly continuation: { readonly sourceRunId: string; readonly requestId: string };
    readonly maxCostUsd: number;
    readonly deadlineAt: string;
  };
}

export const continuationStorageKey = (sourceRunId: string): string => `agenc-desktop:goal-continuation:${sourceRunId}`;

/** Only the request is kept. Provider credentials are added in the main process. */
export function readPendingGoalContinuation(sourceRunId: string, storage: Pick<Storage, "getItem">): PendingGoalContinuation | null {
  const raw = storage.getItem(continuationStorageKey(sourceRunId));
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as PendingGoalContinuation;
    const request = value.request;
    if (typeof value.sessionId !== "string" || typeof value.sourceCommit !== "string"
      || request?.continuation?.sourceRunId !== sourceRunId || typeof request.continuation.requestId !== "string"
      || typeof request.goal !== "string" || request.goal.trim().length === 0 || typeof request.cwd !== "string"
      || !Number.isFinite(request.maxCostUsd) || request.maxCostUsd <= 0
      || !Number.isFinite(Date.parse(request.deadlineAt)) || !Array.isArray(request.verification)) throw new Error("invalid");
    return value;
  } catch {
    throw new Error("The saved continuation request cannot be read. Keep it for recovery before starting another Goal.");
  }
}

export function prepareGoalContinuation(input: {
  readonly target: GoalApplyTarget;
  readonly sessionId: string;
  readonly draft: GoalContinuationDraft;
  readonly requestId: string;
  readonly now: number;
  readonly model: Pick<GoalRunRequest, "provider" | "model" | "permissionMode">;
  readonly verification: GoalRunRequest["verification"];
}): PendingGoalContinuation {
  const goal = input.draft.goal.trim();
  const maxCostUsd = Number(input.draft.maxCostUsd);
  const hours = Number(input.draft.maxHours);
  const deadline = new Date(input.now + hours * 3_600_000);
  if (goal.length === 0 || goal.length > 10000) throw new Error("Enter a new objective, up to 10,000 characters.");
  if (input.draft.maxCostUsd.trim().length === 0 || !Number.isFinite(maxCostUsd) || maxCostUsd <= 0)
    throw new Error("Enter an additional cost limit greater than zero.");
  if (input.draft.maxHours.trim().length === 0 || !Number.isFinite(hours) || hours <= 0 || (!Number.isFinite(deadline.getTime()) || deadline.getTime() <= input.now))
    throw new Error("Enter a time limit greater than zero.");
  if (input.target.commit === null || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(input.target.commit)) throw new Error("The completed result commit is unavailable.");
  return { sessionId: input.sessionId, sourceCommit: input.target.commit, request: {
    ...(input.model.provider ? { provider: input.model.provider } : {}),
    ...(input.model.model && input.model.model !== "default" ? { model: input.model.model } : {}),
    ...(input.model.permissionMode !== undefined ? { permissionMode: input.model.permissionMode } : {}),
    goal, cwd: input.target.cwd, maxCostUsd, deadlineAt: deadline.toISOString(),
    verification: input.verification,
    continuation: { sourceRunId: input.target.runId, requestId: input.requestId },
  } };
}


export function goalContinuationError(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (/checkout changed|unchanged clean base|exact delivered commit/i.test(message))
    return "The project changed since this result. Continue from its unchanged clean base or exact delivered commit, then retry this request.";
  if (/requires a completed verified|no valid verified snapshot|source Goal spec/i.test(message))
    return "This Goal has no completed verified result available to continue.";
  if (/continuation deadline must be in the future/i.test(message))
    return "The saved deadline has passed. Check the original request's run before starting another continuation.";
  if (/incomplete intake|did not commit intake/i.test(message))
    return "This request already owns a run that needs recovery. Reconnect and inspect that run before creating another request.";
  return "The continuation could not be confirmed. Retry the same request after checking the connection, provider and project. Its limits will stay the same.";
}
