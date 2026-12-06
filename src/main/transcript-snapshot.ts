import { DAEMON_STOPPED_TURN_NOTICE } from "../shared/types.js";
import type {
  JsonObject,
  RunReplayParams,
  RunReplayResult,
} from "../vendor/agenc-sdk/index.js";
import type {
  TranscriptApprovalDenial,
  TranscriptEntry,
  TranscriptSnapshot,
  TranscriptTurnFailure,
  TranscriptTurnResult,
  TranscriptTimelineTurn,
} from "../shared/types.js";
import { pinnedCoreDeniedTools, turnChangesOf, turnUsageReportOf } from "./turn-notification.js";
import { safeTurnFailureMessage } from "./turn-notification.js";
import { timelineSwitchOn } from "./timelineCaps.js";
import { displayAttachmentsFrom } from "../shared/displayAttachments.js";
import { textPreviewText } from "../shared/textPreview.js";

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The largest artifact Core stores; see display-attachments.md. */
const TEXT_ARTIFACT_MAX_BYTES = 32 * 1024 * 1024;

/** A text artifact Desktop can read: a digest-named UTF-8 text within Core's file cap. */
function usableTextArtifact(value: unknown): NonNullable<TranscriptEntry["textArtifact"]> | null {
  if (!isJsonObject(value) || typeof value.id !== "string" || !/^[a-f0-9]{64}$/u.test(value.id) ||
    value.digest !== value.id || value.mimeType !== "text/plain" ||
    typeof value.size !== "number" || !Number.isSafeInteger(value.size) ||
    value.size < 0 || value.size > TEXT_ARTIFACT_MAX_BYTES) return null;
  return { id: value.id, digest: value.id, size: value.size, mimeType: "text/plain" };
}

/**
 * A turn the daemon was running when it stopped. The old or next daemon closes it with
 * `turn_aborted{daemon_shutdown|process_killed}`, which the turn result alone shows as a quiet
 * stop, as if the user had pressed Stop. Keep it as a turn notice marked with
 * that structured reason; the renderer words it from the mark alone.
 */
function interruptedTurn(
  event: JsonObject,
  asOfSequence: unknown,
): TranscriptTurnFailure | null {
  if (event.type !== "turn_aborted") return null;
  const payload = isJsonObject(event.payload) ? event.payload : null;
  if (
    (payload?.reason !== "process_killed" && payload?.reason !== "daemon_shutdown") ||
    typeof payload.turnId !== "string" || payload.turnId.trim().length === 0 ||
    typeof event.eventId !== "string" || event.eventId.trim().length === 0 ||
    typeof event.committedSequence !== "number" ||
    !Number.isSafeInteger(event.committedSequence) || event.committedSequence < 0 ||
    typeof asOfSequence !== "number" || event.committedSequence > asOfSequence
  ) {
    return null;
  }
  return {
    turnId: payload.turnId,
    eventId: event.eventId,
    committedSequence: event.committedSequence,
    reason: payload.reason,
    abortReason: payload.reason,
  };
}

export interface PlanModeReplaySnapshot {
  readonly planModeActive: boolean;
  readonly planModeSequence: number;
}

const RUN_REPLAY_PAGE_SIZE = 200;
/**
 * Reconstruct the runtime's plan state at the transcript watermark.
 *
 * `session.transcript.v2` carries the run id, watermark, messages and selected
 * terminal/usage events. Runtime settings live in the canonical run journal,
 * so walk that journal from its exclusive cursor and ignore events newer than
 * the snapshot. A gap makes the answer unknowable: a hidden settings event may
 * have changed the mode, and guessing would make the UI claim false authority.
 */
export async function replayPlanModeAtSequence(
  runId: string,
  asOfSequence: number,
  replayRun: (params: RunReplayParams) => Promise<RunReplayResult>,
): Promise<PlanModeReplaySnapshot | undefined> {
  if (asOfSequence === 0) return undefined;

  let afterSequence = 0;
  let latest: PlanModeReplaySnapshot | undefined;
  while (afterSequence < asOfSequence) {
    const page = await replayRun({
      runId,
      afterSequence,
      limit: RUN_REPLAY_PAGE_SIZE,
    });
    if (page.source.kind !== "run_journal" || page.gap !== null) {
      return undefined;
    }

    for (const event of page.events) {
      if (event.sequence > asOfSequence) continue;
      if (event.kind !== "run_runtime_settings_changed") continue;
      if (!isJsonObject(event.payload)) continue;
      const permissionMode = event.payload.permissionMode;
      // Core validates this field before committing the canonical event.
      // Treat future non-Plan permission modes as Plan-off instead of
      // accidentally reviving an older Plan event we already observed.
      if (typeof permissionMode !== "string") continue;
      if (
        latest === undefined ||
        event.sequence > latest.planModeSequence
      ) {
        latest = {
          planModeActive: permissionMode === "plan",
          planModeSequence: event.sequence,
        };
      }
    }

    if (!page.hasMore || page.nextAfterSequence >= asOfSequence) break;
    if (page.nextAfterSequence <= afterSequence) return undefined;
    afterSequence = page.nextAfterSequence;
  }
  return latest;
}

/**
 * Find reviews Core recorded after a restart interruption, graceful
 * (daemon_shutdown) or abrupt (process_killed), using its canonical journal.
 * Past the deadline the answer is unknown, and no review is reported.
 */
export async function pendingReviewCallsAfterShutdown(
  snapshot: TranscriptSnapshot,
  replayRun: (params: RunReplayParams) => Promise<RunReplayResult>,
  deadline = Number.POSITIVE_INFINITY,
): Promise<readonly string[]> {
  if (snapshot.runId === undefined) return [];
  const abort = snapshot.turnFailures
    ?.filter(failure => failure.abortReason !== undefined)
    .at(-1);
  if (abort === undefined) return [];
  // Only the latest turn can hold Core's review gate. A later user message,
  // or a later result of another turn, means Core ran past this interruption.
  if (snapshot.entries.some(entry => entry.role === "user" && (entry.sequence ?? 0) > abort.committedSequence) ||
    snapshot.turnResults?.some(result => result.turnId !== abort.turnId &&
      result.committedSequence > abort.committedSequence)) return [];
  // The effect may have become unknown while shutdown was still unwinding,
  // before Core wrote turn_aborted. Read from this turn's first row: its user
  // message, or its earliest row left when Core's bounded snapshot dropped it.
  const turnSequences = snapshot.entries.flatMap(entry =>
    entry.turnId === abort.turnId && entry.sequence !== undefined ? [entry.sequence] : []);
  let afterSequence = turnSequences.length === 0 ? 0 : Math.max(0, Math.min(...turnSequences) - 1);
  const pending = new Set<string>();
  for (;;) {
    if (Date.now() >= deadline) return [];
    const page = await replayRun({ runId: snapshot.runId, afterSequence, limit: RUN_REPLAY_PAGE_SIZE });
    if (page.source.kind !== "run_journal" || page.gap !== null) return [];
    for (const event of page.events) {
      if (!isJsonObject(event.payload) || typeof event.payload.callId !== "string") continue;
      const callId = event.payload.callId;
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u.test(callId)) continue;
      if (event.kind === "effect_unknown_outcome" && event.payload.requiresReview === true) {
        pending.add(callId);
      } else if (event.kind === "effect_review_resolved") {
        const resolution = event.payload.resolution;
        // Mirror Core's gate: only a structured resolution whose workflow is
        // no longer pending settles the call. An operator's remains_unknown is
        // abandoned (settled); a system settlement that cannot tell stays
        // pending; legacy string evidence never lifts the gate.
        if (isJsonObject(resolution) && typeof resolution.workflowStatus === "string" &&
            resolution.workflowStatus !== "pending") {
          pending.delete(callId);
        }
      }
    }
    if (!page.hasMore) return [...pending];
    if (page.nextAfterSequence <= afterSequence) return [];
    afterSequence = page.nextAfterSequence;
  }
}

export function normalizeLegacyTranscript(
  sessionId: string,
  messages: readonly { readonly role: string; readonly text: string }[],
): TranscriptSnapshot {
  return {
    schemaVersion: 1,
    sessionId,
    entries: messages.map((message, index): TranscriptEntry => ({
      id: `legacy:${sessionId}:${String(index)}`,
      role: message.role,
      text: message.text,
    })),
  };
}

export function normalizeTranscriptV2(
  requestedSessionId: string,
  result: JsonObject,
): TranscriptSnapshot {
  if (
    // Schema 3 (asked for only with the timeline switch on) is schema 2
    // plus `turns`; every schema 2 rule below holds for it.
    (result.schemaVersion !== 2 && result.schemaVersion !== 3) ||
    result.sessionId !== requestedSessionId ||
    typeof result.runId !== "string" ||
    result.runId.length === 0 ||
    typeof result.historyEpoch !== "string" ||
    result.historyEpoch.length === 0 ||
    typeof result.asOfSequence !== "number" ||
    !Number.isSafeInteger(result.asOfSequence) ||
    result.asOfSequence < 0 ||
    !Array.isArray(result.messages)
  ) {
    throw new Error("Daemon returned a malformed session.transcript.v2 snapshot");
  }

  const entries: TranscriptEntry[] = result.messages.map((value) => {
    if (!isJsonObject(value)) {
      throw new Error("Daemon returned a malformed transcript message");
    }
    const sequence = value.committedSequence;
    if (
      typeof value.messageId !== "string" ||
      value.messageId.length === 0 ||
      typeof value.commitEventId !== "string" ||
      value.commitEventId.length === 0 ||
      (value.role !== "user" && value.role !== "assistant") ||
      typeof value.text !== "string" ||
      typeof sequence !== "number" ||
      !Number.isSafeInteger(sequence) ||
      // Zero is Core's documented legacy materialization sentinel. It is a
      // stable snapshot row but never advances the durable replay cursor.
      sequence < 0
    ) {
      throw new Error("Daemon returned a malformed transcript message identity");
    }
    // A message Core replaced by a reference carries only a preview. When the
    // reference cannot be read, the preview must never pass as the message.
    const textArtifact = value.textArtifact === undefined ? undefined : usableTextArtifact(value.textArtifact);
    return {
      id: value.messageId,
      role: value.role,
      ...(textArtifact === null
        ? { text: textPreviewText(value.text, value.role), textPreview: true as const }
        : { text: value.text, ...(textArtifact !== undefined ? { textArtifact } : {}) }),
      commitEventId: value.commitEventId,
      eventId: value.commitEventId,
      sequence,
      ...(typeof value.turnId === "string" ? { turnId: value.turnId } : {}),
      ...(typeof value.clientMessageId === "string"
        ? { clientMessageId: value.clientMessageId }
        : {}),
    };
  });

  const displayCalls: NonNullable<TranscriptSnapshot["displayCalls"]>[number][] = [];
  if (Array.isArray(result.events)) {
    for (const event of result.events) {
      if (!isJsonObject(event) || event.type !== "tool_call_completed") continue;
      const payload = isJsonObject(event.payload) ? event.payload : null;
      const attachments = displayAttachmentsFrom(payload?.displayAttachments);
      if (
        attachments.length === 0 || typeof event.eventId !== "string" ||
        typeof event.committedSequence !== "number" ||
        !Number.isSafeInteger(event.committedSequence) || event.committedSequence < 0 ||
        event.committedSequence > result.asOfSequence ||
        typeof payload?.callId !== "string" || payload.callId.length === 0
      ) continue;
      displayCalls.push({
        eventId: event.eventId,
        committedSequence: event.committedSequence,
        callId: payload.callId,
        toolName: typeof payload.toolName === "string" ? payload.toolName : "Tool",
        displayAttachments: attachments,
      });
    }
  }

  /* Additive field from newer daemons: rows that fail the shape check are
     dropped one by one — a malformed marker costs its own timing line, not
     the whole transcript. */
  const turnResults: TranscriptTurnResult[] = [];
  if (Array.isArray(result.turnResults)) {
    for (const value of result.turnResults) {
      if (!isJsonObject(value)) continue;
      if (
        typeof value.turnId !== "string" ||
        value.turnId.length === 0 ||
        typeof value.committedSequence !== "number" ||
        !Number.isSafeInteger(value.committedSequence) ||
        value.committedSequence < 0 ||
        (value.outcome !== "completed" &&
          value.outcome !== "aborted" &&
          value.outcome !== "errored")
      ) {
        continue;
      }
      const optionalNumber = (input: unknown): number | undefined =>
        typeof input === "number" && Number.isFinite(input) && input >= 0
          ? input
          : undefined;
      const durationMs = optionalNumber(value.durationMs);
      const inputTokens = optionalNumber(value.inputTokens);
      const outputTokens = optionalNumber(value.outputTokens);
      const totalTokens = optionalNumber(value.totalTokens);
      turnResults.push({
        turnId: value.turnId,
        committedSequence: value.committedSequence,
        outcome: value.outcome,
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(inputTokens !== undefined ? { inputTokens } : {}),
        ...(outputTokens !== undefined ? { outputTokens } : {}),
        ...(totalTokens !== undefined ? { totalTokens } : {}),
        ...(typeof value.model === "string" && value.model.length > 0
          ? { model: value.model }
          : {}),
        ...(typeof value.provider === "string" && value.provider.length > 0
          ? { provider: value.provider }
          : {}),
      });
    }
  }

  // The existing snapshot includes durable terminal events. Keep only the
  // canonical failure's identity and bounded public reason so it survives
  // reopening, without another RPC or exposing arbitrary diagnostic fields.
  const turnFailures: TranscriptTurnFailure[] = [];
  // A pinned Core records a denied permission request as this failure; it
  // is the user's decision, reopened as denial rows and a stopped turn.
  const pinnedCoreDenials: TranscriptApprovalDenial[] = [];
  const pinnedCoreDeniedTurns = new Set<string>();
  if (Array.isArray(result.events)) {
    for (const event of result.events) {
      if (!isJsonObject(event)) continue;
      const killed = interruptedTurn(event, result.asOfSequence);
      if (killed !== null) {
        turnFailures.push(killed);
        continue;
      }
      if (event.type !== "turn_failed") continue;
      const payload = isJsonObject(event.payload) ? event.payload : null;
      if (
        typeof event.eventId !== "string" || event.eventId.trim().length === 0 ||
        typeof event.committedSequence !== "number" ||
        !Number.isSafeInteger(event.committedSequence) || event.committedSequence < 0 ||
        event.committedSequence > result.asOfSequence ||
        typeof payload?.turnId !== "string" || payload.turnId.trim().length === 0 ||
        typeof payload.code !== "string" || !/^[a-z][a-z0-9_]{0,63}$/u.test(payload.code) ||
        typeof payload.message !== "string" ||
        (payload.runId !== undefined && payload.runId !== result.runId)
      ) continue;
      const deniedTools = payload.code === "error" ? pinnedCoreDeniedTools(payload.message) : null;
      if (deniedTools !== null) {
        pinnedCoreDeniedTurns.add(payload.turnId);
        deniedTools.forEach((toolName, index) => {
          pinnedCoreDenials.push({
            eventId: `${event.eventId as string}:denied:${index}`,
            committedSequence: event.committedSequence as number,
            turnId: payload.turnId as string,
            toolName,
            stage: "before_execution",
          });
        });
        continue;
      }
      turnFailures.push({
        turnId: payload.turnId,
        eventId: event.eventId,
        committedSequence: event.committedSequence,
        reason: safeTurnFailureMessage((payload.message.trim() || payload.code).slice(0, 2_000)),
        // The chat look offers Compact on a reopened compact_failed turn too.
        ...(timelineSwitchOn() ? { code: payload.code } : {}),
      });
    }
  }

  // Calls the user denied (newer daemons). Only the call's identity and the
  // bounded fields that name its target are kept, for the "You denied" row.
  const approvalDenials: TranscriptApprovalDenial[] = [...pinnedCoreDenials];
  if (Array.isArray(result.events)) {
    for (const event of result.events) {
      if (!isJsonObject(event) || event.type !== "approval_denied") continue;
      const payload = isJsonObject(event.payload) ? event.payload : null;
      if (
        typeof event.eventId !== "string" || event.eventId.trim().length === 0 ||
        typeof event.committedSequence !== "number" ||
        !Number.isSafeInteger(event.committedSequence) || event.committedSequence < 0 ||
        event.committedSequence > result.asOfSequence ||
        typeof payload?.toolName !== "string" || payload.toolName.trim().length === 0
      ) continue;
      const input: Record<string, string> = Object.create(null);
      if (isJsonObject(payload.input)) {
        for (const [key, value] of Object.entries(payload.input)) {
          if (typeof value === "string") input[key] = value.slice(0, 1_000);
        }
      }
      approvalDenials.push({
        eventId: event.eventId,
        committedSequence: event.committedSequence,
        toolName: payload.toolName,
        stage: payload.stage === "sandbox_escalation" ? "sandbox_escalation" : "before_execution",
        ...(typeof payload.turnId === "string" && payload.turnId.length > 0 ? { turnId: payload.turnId } : {}),
        ...(typeof payload.callId === "string" && payload.callId.length > 0 ? { callId: payload.callId } : {}),
        ...(Object.keys(input).length > 0 ? { input } : {}),
      });
    }
  }

  // Additive field from newer daemons: plan-mode state derived from the same
  // history the transcript was rebuilt from. When present, transcript() skips
  // the run-journal replay that otherwise reconstructs it at ~45 s per 22k
  // events. A malformed pair is ignored, and the replay fallback still runs.
  const planMode =
    typeof result.planModeActive === "boolean" &&
    typeof result.planModeSequence === "number" &&
    Number.isSafeInteger(result.planModeSequence) &&
    result.planModeSequence >= 0 &&
    result.planModeSequence <= result.asOfSequence
      ? {
          planModeActive: result.planModeActive,
          planModeSequence: result.planModeSequence,
        }
      : {};

  const active = isJsonObject(result.activeTurn) ? result.activeTurn : null;
  if (
    result.activeTurn !== undefined &&
    (active === null ||
      typeof active.turnId !== "string" ||
      active.turnId.length === 0)
  ) {
    throw new Error("Daemon returned a malformed active transcript turn");
  }
  const activeTurnId =
    active !== null && typeof active.turnId === "string"
      ? active.turnId
      : undefined;
  const interruptedIds = new Set(turnFailures.filter(failure => failure.abortReason !== undefined)
    .map(failure => failure.turnId));
  const interruptedFailures = turnFailures.filter(failure =>
    failure.abortReason !== undefined || !interruptedIds.has(failure.turnId) ||
    (failure.reason !== DAEMON_STOPPED_TURN_NOTICE &&
      !/\bSend the message again\.?$/iu.test(failure.reason))).map(failure =>
    failure.abortReason !== undefined && (
      activeTurnId === failure.turnId ||
      turnResults.some(result => result.turnId === failure.turnId &&
        result.committedSequence > failure.committedSequence)
    )
      ? { ...failure, continued: true }
      : failure,
  );

  return {
    schemaVersion: 2,
    sessionId: requestedSessionId,
    runId: result.runId,
    historyEpoch: result.historyEpoch,
    asOfSequence: result.asOfSequence,
    entries,
    ...(result.truncated === true ? { truncated: true } : {}),
    ...(displayCalls.length > 0 ? { displayCalls } : {}),
    ...planMode,
    ...(active !== null && activeTurnId !== undefined
      ? {
          activeTurn: {
            turnId: activeTurnId,
            ...(typeof active.clientMessageId === "string"
              ? { clientMessageId: active.clientMessageId }
              : {}),
          },
        }
      : {}),
    ...(turnResults.length > 0
      ? {
          turnResults: turnResults.map((turn) =>
            turn.outcome === "errored" && pinnedCoreDeniedTurns.has(turn.turnId)
              ? { ...turn, outcome: "aborted" as const }
              : turn),
        }
      : {}),
    ...(interruptedFailures.length > 0 ? { turnFailures: interruptedFailures } : {}),
    ...(approvalDenials.length > 0 ? { approvalDenials } : {}),
    ...(result.schemaVersion === 3 ? timelineTurnsOf(result) : {}),
  };
}

const SNAPSHOT_TURN_LIMIT = 128;
const SNAPSHOT_CALL_LIMIT = 128;
const DIGEST_VALUE_LIMIT = 512;
const PLAN_TEXT_LIMIT = 16_384;
const TODO_LIMIT = 128;

/**
 * Core's recorded usage of a reopened turn. "missing" (a resumed turn's empty
 * record) and a record without numbers say nothing, so they are left out.
 */
function recordedUsageOf(value: unknown): TranscriptTimelineTurn["usage"] {
  if (!isJsonObject(value) || value.mark !== "reported") return undefined;
  const usage = turnUsageReportOf(value);
  return usage !== null && Object.keys(usage).length > 0 ? usage : undefined;
}

/** Core's change summary of a reopened turn. Schema 3 holds no diff, and Desktop none for it. */
function recordedChangesOf(value: unknown): TranscriptTimelineTurn["changes"] {
  if (!isJsonObject(value)) return undefined;
  const parsed = turnChangesOf(value);
  if (parsed === null) return undefined;
  const { hasDiff: _hasDiff, diffTruncated: _diffTruncated, ...changes } = parsed.changes;
  return changes;
}

/**
 * Timeline: schema 3's per-turn steps, plan, to-dos, usage and changes. Each
 * row is checked on its own and a bad one is dropped, as for turnResults.
 * Only target fields are kept (Core sends no outputs or file contents here).
 */
function timelineTurnsOf(result: JsonObject): Pick<TranscriptSnapshot, "timelineTurns" | "timelineTurnsTruncated"> {
  if (!Array.isArray(result.turns)) return {};
  const turns: TranscriptTimelineTurn[] = [];
  for (const value of result.turns.slice(-SNAPSHOT_TURN_LIMIT)) {
    if (!isJsonObject(value) || typeof value.turnId !== "string" || value.turnId.length === 0) continue;
    const toolCalls: TranscriptTimelineTurn["toolCalls"][number][] = [];
    for (const call of Array.isArray(value.toolCalls) ? value.toolCalls.slice(0, SNAPSHOT_CALL_LIMIT) : []) {
      if (!isJsonObject(call) || typeof call.callId !== "string" || call.callId.length === 0 ||
        typeof call.toolName !== "string" || call.toolName.length === 0) continue;
      const digest: Record<string, string> = {};
      if (isJsonObject(call.inputDigest)) {
        for (const [key, text] of Object.entries(call.inputDigest)) {
          if (typeof text === "string") digest[key] = text.slice(0, DIGEST_VALUE_LIMIT);
        }
      }
      toolCalls.push({
        callId: call.callId,
        toolName: call.toolName,
        inputDigest: digest,
        ...(typeof call.isError === "boolean" ? { isError: call.isError } : {}),
        ...(typeof call.durationMs === "number" && Number.isFinite(call.durationMs) && call.durationMs >= 0
          ? { durationMs: call.durationMs }
          : {}),
      });
    }
    const plan = isJsonObject(value.plan) && typeof value.plan.planItemId === "string" &&
      typeof value.plan.text === "string" && (value.plan.state === "running" || value.plan.state === "done")
      ? {
          planItemId: value.plan.planItemId,
          title: typeof value.plan.title === "string" ? value.plan.title : "",
          text: value.plan.text.slice(0, PLAN_TEXT_LIMIT),
          state: value.plan.state as "running" | "done",
          ...(value.plan.truncated === true ? { truncated: true as const } : {}),
        }
      : undefined;
    const todos = Array.isArray(value.todos)
      ? value.todos.slice(0, TODO_LIMIT).flatMap((todo) =>
          isJsonObject(todo) && typeof todo.text === "string" &&
            (todo.state === "pending" || todo.state === "running" || todo.state === "done")
            ? [{ text: todo.text.slice(0, DIGEST_VALUE_LIMIT), state: todo.state as "pending" | "running" | "done" }]
            : [])
      : undefined;
    const usage = recordedUsageOf(value.usage);
    const changes = recordedChangesOf(value.changes);
    turns.push({
      turnId: value.turnId,
      toolCalls,
      ...(plan !== undefined ? { plan } : {}),
      ...(todos !== undefined ? { todos } : {}),
      ...(value.todosTruncated === true ? { todosTruncated: true as const } : {}),
      ...(usage !== undefined ? { usage } : {}),
      ...(changes !== undefined ? { changes } : {}),
    });
  }
  return {
    timelineTurns: turns,
    ...(result.turnsTruncated === true ? { timelineTurnsTruncated: true as const } : {}),
  };
}
