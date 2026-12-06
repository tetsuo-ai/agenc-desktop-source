import type { SessionVerbosity } from "../../shared/responseDetail.js";
import type { ModelVerbosity, PermissionMode, SessionInfo } from "../../shared/types.js";
import type { TranscriptItem } from "./sessionProjection.js";
import type { SessionMeta } from "./sessionMeta.js";

/** A user initiated fallback when Core did not resume the checkpoint itself. */
export function continueInterruptedTurn(send: (text: string) => boolean): boolean {
  return send("Continue the unfinished work from the previous turn after the app restart. Review the saved transcript and workspace first. Do not repeat completed work or retry an uncertain side effect without checking its outcome.");
}

export interface RecoverySessionRequest {
  readonly cwd: string;
  readonly model: string;
  readonly provider: string;
  readonly permissionMode: PermissionMode;
  readonly lightMode?: boolean;
  readonly projectless?: boolean;
  /** Response detail the new session starts with; absent or null is Balanced. */
  readonly modelVerbosity?: ModelVerbosity | null;
}

export interface RecoveryDefaults {
  readonly cwd: string;
  readonly model: string;
  readonly provider: string;
  readonly permissionMode: PermissionMode;
}

/**
 * Whether a session's absence from the daemon's listing means it died.
 *
 * The dead-session path carries a pending message into a new session, so this
 * question decides whether work gets duplicated. The inference is only sound
 * inside one connection: a reconnect re-lists every session from scratch, and
 * a session that is merely closed — which the daemon can still resume from
 * its rollout — comes back absent. Live, an in-app daemon restart was read as
 * a death and a failed message was re-sent into a fresh session that had none
 * of the context, redoing work that was already done.
 */
export function absenceMeansSessionDied(input: {
  readonly activeSessionId: string | null;
  readonly seenGeneration: number;
  readonly connectionGeneration: number;
  readonly seenIds: ReadonlySet<string>;
  readonly liveIds: ReadonlySet<string>;
}): boolean {
  if (input.activeSessionId === null) return false;
  if (input.seenGeneration !== input.connectionGeneration) return false;
  return (
    input.seenIds.has(input.activeSessionId) &&
    !input.liveIds.has(input.activeSessionId)
  );
}

export type DeadSessionRecoveryAction =
  | "ignore"
  | "continue-and-resend"
  | "fresh-without-resend"
  | "hand-back";

const PERMISSION_MODES = new Set<PermissionMode>([
  "default",
  "plan",
  "acceptEdits",
  "bypassPermissions",
]);

function firstNonEmpty(...values: readonly (string | undefined)[]): string {
  for (const value of values) {
    if (value !== undefined && value.trim().length > 0) return value.trim();
  }
  return "";
}

function permissionMode(
  value: string | undefined,
  fallback: PermissionMode,
): PermissionMode {
  return value !== undefined && PERMISSION_MODES.has(value as PermissionMode)
    ? (value as PermissionMode)
    : fallback;
}

/**
 * A replacement session must continue the session the user was looking at,
 * not whatever defaults happen to be selected today. `liveModel` covers the
 * short window before the same values reach persisted metadata.
 */
export function recoverySessionRequest(
  session: Pick<SessionInfo, "cwd" | "lightMode" | "modelVerbosity"> | undefined,
  meta: SessionMeta | undefined,
  liveModel: { readonly provider: string; readonly model: string } | undefined,
  defaults: RecoveryDefaults,
  remembered?: RecoverySessionRequest,
  pendingPick?: SessionVerbosity,
): RecoverySessionRequest {
  const modelVerbosity = existingSessionVerbosity(session, meta, remembered, pendingPick);
  return {
    cwd: firstNonEmpty(session?.cwd, remembered?.cwd, defaults.cwd),
    model: firstNonEmpty(
      meta?.model,
      liveModel?.model,
      remembered?.model,
      defaults.model,
    ),
    provider: firstNonEmpty(
      meta?.provider,
      liveModel?.provider,
      remembered?.provider,
      defaults.provider,
    ),
    permissionMode: permissionMode(
      meta?.permissionMode,
      remembered?.permissionMode ?? defaults.permissionMode,
    ),
    projectless: meta?.projectless ?? remembered?.projectless ?? false,
    lightMode: existingSessionLightMode(session, meta, remembered),
    // Absent is Balanced, the inherited default.
    ...(modelVerbosity !== null ? { modelVerbosity } : {}),
  };
}

/**
 * A pending local pick survives recovery. Otherwise Core's live report wins
 * over metadata, which may lag behind another client's change.
 */
export function existingSessionVerbosity(
  session: Pick<SessionInfo, "modelVerbosity"> | undefined,
  meta: Pick<SessionMeta, "modelVerbosity" | "modelVerbosityPending"> | undefined,
  remembered?: Pick<RecoverySessionRequest, "modelVerbosity">,
  pendingPick?: SessionVerbosity,
): ModelVerbosity | null {
  if (pendingPick !== undefined) return pendingPick;
  if (meta?.modelVerbosityPending === true && meta.modelVerbosity !== undefined) return meta.modelVerbosity;
  for (const value of [session?.modelVerbosity, meta?.modelVerbosity, remembered?.modelVerbosity]) {
    if (value !== undefined) return value;
  }
  return null;
}

/** A legacy conversation stays standard even when the new-session default changes. */
export function existingSessionLightMode(
  session: Pick<SessionInfo, "lightMode"> | undefined,
  meta: Pick<SessionMeta, "lightMode"> | undefined,
  remembered?: Pick<RecoverySessionRequest, "lightMode">,
): boolean {
  for (const value of [session?.lightMode, meta?.lightMode, remembered?.lightMode]) {
    if (typeof value === "boolean") return value;
  }
  return false;
}

/**
 * The only automatic resend is the first handoff from a dead legacy agent.
 * If that handoff also dies, open a usable blank session and put the prompt
 * back in the composer. The user remains in control and no recovery loop can
 * form without a new user send.
 */
export function deadSessionRecoveryAction(input: {
  readonly alreadyHandled: boolean;
  readonly isContinuation: boolean;
  readonly cooldownElapsed: boolean;
  readonly hasPrompt: boolean;
  readonly hasWorkspace: boolean;
}): DeadSessionRecoveryAction {
  if (input.alreadyHandled) return "ignore";
  if (!input.hasPrompt || !input.hasWorkspace) return "hand-back";
  if (input.isContinuation) return "fresh-without-resend";
  return input.cooldownElapsed ? "continue-and-resend" : "hand-back";
}

/**
 * Turn-result/tool/status rows are internal bookkeeping. If none of the
 * visible answer-bearing rows follows the latest user message, that message
 * is the one the empty-turn banner can retry.
 */
export function unansweredUserItem(
  items: readonly TranscriptItem[],
): Extract<TranscriptItem, { kind: "user" }> | undefined {
  let stoppedAfterUser = false;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item === undefined) continue;
    if (item.kind === "turn-result") {
      if (item.stopReason === "stopped") stoppedAfterUser = true;
      continue;
    }
    if (item.kind === "user") {
      // A Goal's message is answered by its run's own messages, never by a
      // turn: it has no empty answer to retry, and Retry would send the goal
      // as a chat message.
      if (item.id.startsWith("goal-ask:")) return undefined;
      // A manual stop is an intentional end state, not an empty answer.
      // The marker is relative to this user, so an older stop cannot hide a
      // genuinely unanswered newer prompt.
      return stoppedAfterUser ? undefined : item;
    }
    if (
      (item.kind === "assistant" && item.text.trim().length > 0) ||
      (item.kind === "media" && item.paths.length > 0) ||
      item.kind === "error" ||
      // A denied permission request is the user's answer to this turn, even
      // from a daemon that still reports the turn as errored.
      (item.kind === "tool" && item.approvalDenied === true)
    ) {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Admission failures never reached Core, so reuse their identity. A provider
 * failure did reach a durable terminal result; retrying that identity would
 * only replay the old failure, so it must become a new submission.
 */
export function failedAdmissionRetryItem(
  item: Extract<TranscriptItem, { kind: "user" }>,
): Extract<TranscriptItem, { kind: "user" }> | undefined {
  return item.delivery === "failed" ? item : undefined;
}
