/**
 * Notification → typed prompt-event mapping shared by every transport.
 *
 * The daemon delivers session activity as JSON-RPC notifications
 * (`event.message_chunk`, `event.tool_request`, `event.permission_request`,
 * `event.user_input_request`, `event.mcp_elicitation_request`,
 * `event.agent_status`, `event.session_event`). The subprocess transport's
 * `--output-format stream-json` lines carry the exact same notification
 * objects under their `event` field, so one mapper serves both.
 *
 * Terminal-status and message-chunk detection intentionally mirrors the
 * CLI's daemon one-shot path (`runtime/src/bin/agenc.ts`:
 * `daemonOneShotMessageChunk` / `daemonOneShotFinalStatus`) so an embedder
 * sees the same text and the same completion semantics as `agenc -p`.
 */

import { isJsonObject, type JsonObject, type JsonValue } from "./protocol.js";
import type { CrossProviderSpawnDisclosure } from "./protocol.js";

/** Fail closed if a newer or malformed daemon omits part of the disclosure. */
export function crossProviderDisclosureFromValue(value: unknown): CrossProviderSpawnDisclosure | undefined {
  if (!isJsonObject(value) || value.kind !== "cross_provider_spawn") return undefined;
  const strings = ["provider", "model", "endpoint", "taskId", "taskText", "workspace", "sandboxMode", "scopeKey", "payloadKey", "denialKey"];
  if (strings.some(key => typeof value[key] !== "string")) return undefined;
  if (!["byok", "sign_in", "managed", "local"].includes(String(value.billingSource)) ||
    !["task_only", "forked_history"].includes(String(value.dataScope))) return undefined;
  const stringArray = (item: unknown): item is string[] => Array.isArray(item) && item.every(part => typeof part === "string");
  if (![value.attachments, value.fileReadAllowlist, value.fileReadDenylist].every(stringArray) ||
    !(value.tools === "parent_filtered" || stringArray(value.tools))) return undefined;
  if (typeof value.network !== "boolean" || typeof value.search !== "boolean" ||
    value.futureToolResultsGoToProvider !== true ||
    !(value.maxModelCalls === null || typeof value.maxModelCalls === "number")) return undefined;
  if (value.subscriptionUsageNote !== undefined && typeof value.subscriptionUsageNote !== "string") return undefined;
  if (!(value.price === "price unknown" ||
    (isJsonObject(value.price) && typeof value.price.inputUsdPer1K === "number" &&
      typeof value.price.outputUsdPer1K === "number"))) return undefined;
  return value as CrossProviderSpawnDisclosure;
}

export type AgencStopReason = "completed" | "errored" | "stopped";

/**
 * Write or Edit: what the write would overwrite, mirroring Core's own
 * `FileWriteApprovalPreview` (runtime/src/session/event-log.ts). Not in
 * Core's own EventPermissionRequestParams schema (see protocol.ts); read
 * structurally off the notification rather than typed there.
 */
export type FileWriteApprovalPreview =
  | { readonly kind: "existing"; readonly content: string }
  | { readonly kind: "missing" }
  | { readonly kind: "unavailable"; readonly reason: string };

/** Durable identity carried unchanged from a daemon event notification. */
export interface AgencPromptEventIdentity {
  readonly eventId?: string;
  readonly sequence?: number;
  readonly runId?: string;
  readonly historyEpoch?: string;
  readonly turnId?: string;
  readonly clientMessageId?: string;
  readonly messageId?: string;
}

/** One streamed event observed while a prompt turn runs. */
export type AgencPromptEvent = AgencPromptEventIdentity &
  (
    | {
        readonly type: "text";
        readonly delta: string;
        readonly streamId?: string;
      }
    | {
        readonly type: "message_committed";
        readonly text: string;
      }
    | {
        /** Durable transcript replacement; consumers should fetch v2 anew. */
        readonly type: "history_reset";
        readonly reason:
          "cleared" | "partial_compact" | "rewind" | "compaction_rollback";
      }
    | {
        readonly type: "tool_call";
        readonly requestId: string;
        readonly toolName: string;
        readonly turnId?: string;
        readonly input?: JsonValue;
        readonly recoveryCategory?: string;
      }
    | {
        readonly type: "permission_request";
        readonly kind?: "cross_provider_spawn";
        readonly crossProvider?: CrossProviderSpawnDisclosure;
        /** Opaque permission occurrence; echo unchanged in tool.approve/deny. */
        readonly requestId: string;
        /** Stable tool invocation identity, distinct from the permission occurrence. */
        readonly callId?: string;
        readonly toolName?: string;
        readonly permissions: readonly string[];
        readonly input?: JsonValue;
        readonly reason?: string;
        /** ExitPlanMode: the plan awaiting approval, and where Core saved it. */
        readonly planContent?: string;
        readonly planFilePath?: string;
        readonly fileWritePreview?: FileWriteApprovalPreview;
        /**
         * Set when a spawned sub-agent (or a nested one) asks through this
         * session: its own session id, and the name and path it was spawned
         * with. The request is answered on this session like any other.
         */
        readonly sourceConversationId?: string;
        readonly sourceAgentNickname?: string;
        readonly sourceAgentPath?: string;
      }
    | {
        readonly type: "elicitation_request";
        readonly kind: "request_user_input" | "mcp";
        readonly requestId: string | number;
        readonly serverName?: string;
        readonly questions?: readonly JsonObject[];
        readonly request?: JsonObject;
        readonly clientAction?: JsonObject;
      }
    | {
        readonly type: "status";
        readonly status?: string;
        readonly runStatus?: string;
        readonly message?: string;
      }
    | {
        /** Detached live-buffer loss; reattach with the durable run cursor. */
        readonly type: "gap";
        readonly kind: "event_gap";
        readonly reason: "retention";
        readonly sessionId: string;
        readonly runId?: string;
        readonly afterSequence?: number;
        readonly firstAvailableSequence?: number;
        readonly retiredCount: number;
      }
    | {
        readonly type: "session_event";
        readonly event: JsonObject;
      }
  );

export interface AgencUsage extends JsonObject {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly costUsd: number;
}

/** Final outcome of one prompt turn. */
export interface AgencPromptResult {
  readonly stopReason: AgencStopReason;
  /** 0 success, 1 error, 130 stopped/interrupted — mirrors `agenc -p`. */
  readonly exitCode: number;
  /** The turn's final assistant message (or accumulated streamed text). */
  readonly finalMessage: string;
  /** Permission requests that were auto- or callback-denied during the turn. */
  readonly deniedPermissionRequestIds: readonly string[];
  readonly usage?: JsonObject;
  readonly cacheStats?: JsonObject;
}

export interface AgencTerminalStatus {
  readonly code: number;
  readonly message?: string;
}

function eventParams(message: JsonObject): JsonObject | null {
  return isJsonObject(message.params) ? message.params : message;
}

function nestedTranscriptEvent(message: JsonObject): JsonObject | null {
  const params = eventParams(message);
  if (params === null) return null;
  if (isJsonObject(params.event)) return params.event;
  if (isJsonObject(params.msg)) return params.msg;
  return params;
}

/**
 * Extract streamed assistant text from a daemon notification. Mirrors the
 * CLI's `daemonOneShotMessageChunk`.
 */
export function messageChunkFromNotification(
  message: JsonObject,
): string | null {
  const params = eventParams(message);
  if (
    message.method === "event.message_chunk" &&
    params !== null &&
    typeof params.delta === "string"
  ) {
    return params.delta;
  }
  const transcriptEvent = nestedTranscriptEvent(message);
  if (transcriptEvent === null) return null;
  const payload = isJsonObject(transcriptEvent.payload)
    ? transcriptEvent.payload
    : null;
  if (
    transcriptEvent.type === "agent_message_delta" &&
    payload !== null &&
    typeof payload.delta === "string"
  ) {
    return payload.delta;
  }
  return null;
}

/**
 * Detect the terminal status of a turn from a daemon notification. Mirrors
 * the CLI's `daemonOneShotFinalStatus`: `event.agent_status` with a terminal
 * run status, or a nested transcript `turn_complete`/`turn_failed` event.
 *
 * A nested `error` event is not terminal. Core emits one for every tool
 * argument the validator rejects (`schema_validation_failed`) and for other
 * recoverable faults while the turn keeps running; Core's own turn-terminal
 * contract closes a turn only with `turn_complete`, `turn_aborted` or
 * `turn_failed`. Treating `error` as the end made the app show a running
 * turn as errored and idle, refuse the next prompt as busy, and stack a
 * second terminal row on top of the first.
 */
export function terminalStatusFromNotification(
  message: JsonObject,
): AgencTerminalStatus | null {
  const params = eventParams(message);
  if (message.method === "event.agent_status" && params !== null) {
    // The projected turn terminal is the authority: an idle agent says
    // nothing about whether its turn completed or was stopped.
    if (isJsonObject(params.turnEvent) && typeof params.turnEvent.type === "string") {
      const embedded = turnTerminalStatus(
        params.turnEvent.type,
        isJsonObject(params.turnEvent.payload) ? params.turnEvent.payload : null,
        [params.turnId],
      );
      if (embedded !== null) return embedded;
    }
    const runStatus =
      typeof params.runStatus === "string" ? params.runStatus : undefined;
    const status =
      typeof params.status === "string" ? params.status : undefined;
    const statusMessage =
      typeof params.message === "string" ? params.message : undefined;
    const code =
      runStatus === "stopped" ? 130
        : runStatus === "errored" ? 1
          : runStatus === "completed" ? 0
            : status === "stopped" ? 130
              : status === "error" ? 1
                : status === "idle" ? 0
                  : undefined;
    if (code !== undefined) {
      return {
        code,
        ...(statusMessage !== undefined ? { message: statusMessage } : {}),
      };
    }
  }
  const transcriptEvent = nestedTranscriptEvent(message);
  if (transcriptEvent === null || typeof transcriptEvent.type !== "string") return null;
  const payload = isJsonObject(transcriptEvent.payload)
    ? transcriptEvent.payload
    : null;
  return turnTerminalStatus(transcriptEvent.type, payload, [
    transcriptEvent.turnId,
    params?.turnId,
  ]);
}

/**
 * Core's turn terminal contract: `turn_complete` (0), `turn_aborted` (130,
 * a Stop or a denied permission request) and `turn_failed` (1).
 */
function turnTerminalStatus(
  type: string,
  payload: JsonObject | null,
  envelopeTurnIds: readonly unknown[],
): AgencTerminalStatus | null {
  if (type === "turn_complete") {
    const finalMessage =
      payload !== null && typeof payload.lastAgentMessage === "string"
        ? payload.lastAgentMessage
        : undefined;
    return {
      code: 0,
      ...(finalMessage !== undefined ? { message: finalMessage } : {}),
    };
  }
  if (type === "turn_aborted") {
    const reason =
      payload !== null && typeof payload.reason === "string"
        ? payload.reason
        : undefined;
    return { code: 130, ...(reason !== undefined ? { message: reason } : {}) };
  }
  if (type === "turn_failed") {
    const turnIds = [payload?.turnId, ...envelopeTurnIds]
      .filter((value): value is string => typeof value === "string" && value.trim().length > 0);
    if (
      payload === null ||
      typeof payload.code !== "string" ||
      !/^[a-z][a-z0-9_]{0,63}$/u.test(payload.code) ||
      typeof payload.message !== "string" ||
      turnIds.length === 0 ||
      turnIds.some((turnId) => turnId !== turnIds[0])
    ) {
      return null;
    }
    return {
      code: 1,
      message: payload.message.slice(0, 2_000),
    };
  }
  return null;
}

/**
 * Validate a raw `fileWritePreview` value into Core's own three-state shape.
 * Anything that is not exactly one of the three known shapes is dropped
 * rather than partially trusted.
 */
export function fileWritePreviewFromValue(
  value: unknown,
): FileWriteApprovalPreview | undefined {
  if (!isJsonObject(value)) return undefined;
  if (value.kind === "existing" && typeof value.content === "string") {
    return { kind: "existing", content: value.content };
  }
  if (value.kind === "missing") {
    return { kind: "missing" };
  }
  if (value.kind === "unavailable" && typeof value.reason === "string") {
    return { kind: "unavailable", reason: value.reason };
  }
  return undefined;
}

export function stopReasonFromExitCode(code: number): AgencStopReason {
  if (code === 0) return "completed";
  if (code === 130) return "stopped";
  return "errored";
}

/**
 * Map a raw daemon notification to a typed prompt event. Returns `null` for
 * notifications that carry no session-facing meaning (e.g. realtime audio).
 */
export function promptEventFromNotification(
  message: JsonObject,
): AgencPromptEvent | null {
  const params = eventParams(message);
  const method = message.method;
  const identity = eventIdentityFromParams(params);

  if (method === "event.event_gap" && params !== null) {
    if (
      params.kind !== "event_gap" ||
      params.reason !== "retention" ||
      typeof params.sessionId !== "string" ||
      !Number.isSafeInteger(params.retiredCount) ||
      (params.retiredCount as number) < 1
    ) {
      return null;
    }
    const afterSequence = positiveOrZeroInteger(params.afterSequence);
    const firstAvailableSequence = positiveInteger(
      params.firstAvailableSequence,
    );
    return {
      type: "gap",
      kind: "event_gap",
      reason: "retention",
      ...identity,
      sessionId: params.sessionId,
      retiredCount: params.retiredCount as number,
      ...(typeof params.runId === "string" ? { runId: params.runId } : {}),
      ...(afterSequence !== undefined ? { afterSequence } : {}),
      ...(firstAvailableSequence !== undefined
        ? { firstAvailableSequence }
        : {}),
    };
  }

  if (method === "event.message_chunk" || method === "event.session_event") {
    const delta = messageChunkFromNotification(message);
    if (delta !== null && delta.length > 0) {
      const chunkParams = params ?? {};
      return {
        type: "text",
        delta,
        ...identity,
        ...(typeof chunkParams.streamId === "string"
          ? { streamId: chunkParams.streamId }
          : {}),
      };
    }
    if (method === "event.session_event" && params !== null) {
      const nested = nestedTranscriptEvent(message) ?? params;
      const payload = isJsonObject(nested.payload) ? nested.payload : null;
      if (
        nested.type === "agent_message" &&
        payload !== null &&
        typeof payload.message === "string"
      ) {
        return {
          type: "message_committed",
          text: payload.message,
          ...identity,
        };
      }
      if (nested.type === "history_cleared") {
        return { type: "history_reset", reason: "cleared", ...identity };
      }
      if (
        nested.type === "transcript_epoch" &&
        payload !== null &&
        (payload.reason === "partial_compact" ||
          payload.reason === "rewind" ||
          payload.reason === "compaction_rollback")
      ) {
        return {
          type: "history_reset",
          reason: payload.reason,
          ...identity,
        };
      }
      return { type: "session_event", event: nested, ...identity };
    }
    return null;
  }

  if (params === null) return null;

  if (method === "event.tool_request") {
    if (typeof params.requestId !== "string") return null;
    return {
      type: "tool_call",
      requestId: params.requestId,
      toolName: typeof params.toolName === "string" ? params.toolName : "",
      ...identity,
      ...(typeof params.turnId === "string" ? { turnId: params.turnId } : {}),
      ...(params.input !== undefined ? { input: params.input } : {}),
      ...(typeof params.recoveryCategory === "string"
        ? { recoveryCategory: params.recoveryCategory }
        : {}),
    };
  }

  if (method === "event.permission_request") {
    if (typeof params.requestId !== "string" || params.requestId.length === 0) {
      return null;
    }
    const permissions = Array.isArray(params.permissions)
      ? params.permissions.filter(
          (value): value is string => typeof value === "string",
        )
      : [];
    const fileWritePreview = fileWritePreviewFromValue(params.fileWritePreview);
    const crossProvider = params.kind === "cross_provider_spawn"
      ? crossProviderDisclosureFromValue(params.crossProvider) : undefined;
    return {
      type: "permission_request",
      requestId: params.requestId,
      ...(params.kind === "cross_provider_spawn" ? { kind: params.kind } : {}),
      ...(crossProvider !== undefined ? { crossProvider } : {}),
      ...(typeof params.callId === "string" ? { callId: params.callId } : {}),
      permissions,
      ...identity,
      ...(typeof params.toolName === "string"
        ? { toolName: params.toolName }
        : {}),
      ...(params.input !== undefined ? { input: params.input } : {}),
      ...(typeof params.reason === "string" ? { reason: params.reason } : {}),
      ...(typeof params.planContent === "string"
        ? { planContent: params.planContent }
        : {}),
      ...(typeof params.planFilePath === "string"
        ? { planFilePath: params.planFilePath }
        : {}),
      ...(fileWritePreview !== undefined ? { fileWritePreview } : {}),
      ...(typeof params.sourceConversationId === "string" &&
      params.sourceConversationId.length > 0
        ? { sourceConversationId: params.sourceConversationId }
        : {}),
      ...(typeof params.sourceAgentNickname === "string" &&
      params.sourceAgentNickname.length > 0
        ? { sourceAgentNickname: params.sourceAgentNickname }
        : {}),
      ...(typeof params.sourceAgentPath === "string" &&
      params.sourceAgentPath.length > 0
        ? { sourceAgentPath: params.sourceAgentPath }
        : {}),
    };
  }

  if (method === "event.user_input_request") {
    if (typeof params.requestId !== "string") return null;
    const questions = Array.isArray(params.questions)
      ? params.questions.filter(isJsonObject)
      : [];
    return {
      type: "elicitation_request",
      kind: "request_user_input",
      requestId: params.requestId,
      questions,
      ...identity,
      ...(isJsonObject(params.clientAction)
        ? { clientAction: params.clientAction }
        : {}),
    };
  }

  if (method === "event.mcp_elicitation_request") {
    const requestId = params.requestId;
    if (typeof requestId !== "string" && typeof requestId !== "number") {
      return null;
    }
    return {
      type: "elicitation_request",
      kind: "mcp",
      requestId,
      ...identity,
      ...(typeof params.serverName === "string"
        ? { serverName: params.serverName }
        : {}),
      ...(isJsonObject(params.request) ? { request: params.request } : {}),
    };
  }

  if (method === "event.agent_status") {
    return {
      type: "status",
      ...identity,
      ...(typeof params.status === "string" ? { status: params.status } : {}),
      ...(typeof params.runStatus === "string"
        ? { runStatus: params.runStatus }
        : {}),
      ...(typeof params.message === "string"
        ? { message: params.message }
        : {}),
    };
  }

  return null;
}

function eventIdentityFromParams(
  params: JsonObject | null,
): AgencPromptEventIdentity {
  if (params === null) return {};
  const sequence = params.sequence;
  const hasSequence =
    typeof sequence === "number" &&
    Number.isSafeInteger(sequence) &&
    sequence > 0;
  return {
    ...(typeof params.eventId === "string" ? { eventId: params.eventId } : {}),
    ...(hasSequence ? { sequence } : {}),
    ...(typeof params.runId === "string" ? { runId: params.runId } : {}),
    ...(typeof params.historyEpoch === "string"
      ? { historyEpoch: params.historyEpoch }
      : {}),
    ...(typeof params.turnId === "string" ? { turnId: params.turnId } : {}),
    ...(typeof params.clientMessageId === "string"
      ? { clientMessageId: params.clientMessageId }
      : {}),
    ...(typeof params.messageId === "string"
      ? { messageId: params.messageId }
      : {}),
  };
}

function positiveOrZeroInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;
}

/** sessionId carried by a daemon notification, if any. */
export function sessionIdFromNotification(message: JsonObject): string | null {
  if (typeof message.sessionId === "string") return message.sessionId;
  const params = message.params;
  if (isJsonObject(params) && typeof params.sessionId === "string") {
    return params.sessionId;
  }
  return null;
}

/**
 * A durable-run step, from the pair of notifications core emits around
 * every tool call: `effect_intent` before it runs and `effect_result` when
 * it finishes, both carrying the same `stepId`.
 *
 * Core has no plan or todo event; this stream is the closest thing to what
 * the agent is actually doing, step by step, while a turn runs.
 */
export interface AgencRunStep {
  readonly stepId: string;
  readonly toolName: string;
  readonly done: boolean;
}

export function runStepFromNotification(
  message: JsonObject,
): AgencRunStep | null {
  const params = eventParams(message);
  if (params === null) return null;
  const nested = isJsonObject(params.event)
    ? params.event
    : isJsonObject(params.msg)
      ? params.msg
      : params;
  const type = nested.type;
  if (type !== "effect_intent" && type !== "effect_result") return null;
  const payload = isJsonObject(nested.payload) ? nested.payload : null;
  if (payload === null) return null;
  const stepId = payload.stepId;
  const toolName = payload.toolName;
  if (typeof stepId !== "string" || typeof toolName !== "string") return null;
  return { stepId, toolName, done: type === "effect_result" };
}
