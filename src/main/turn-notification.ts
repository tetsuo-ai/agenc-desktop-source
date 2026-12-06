import type {
  AgencPromptEvent,
  JsonObject,
} from "../vendor/agenc-sdk/index.js";
import { terminalStatusFromNotification } from "../vendor/agenc-sdk/events.js";
import type { TurnChangesInfo, TurnUsageReport, UiTurnEvent } from "../shared/types.js";
import { DAEMON_STOPPED_TURN_NOTICE } from "../shared/types.js";
import { displayAttachmentsFrom } from "../shared/displayAttachments.js";

export interface InspectedTurnNotification {
  readonly method?: string;
  readonly eventType?: string;
  readonly payload: JsonObject | null;
  readonly eventId?: string;
  readonly sequence?: number;
  readonly runId?: string;
  readonly historyEpoch?: string;
  readonly turnId?: string;
  readonly messageId?: string;
  readonly streamId?: string;
  readonly clientMessageId?: string;
  readonly userMessageId?: string;
  readonly turnStarted: boolean;
}

export interface TurnNotificationOwner {
  readonly clientMessageId: string;
  readonly messageObserved: boolean;
  readonly turnId?: string;
}

/** Identity gate used before a raw broadcast may affect a local turn. */
export function notificationBelongsToTurn(
  raw: InspectedTurnNotification,
  owner: TurnNotificationOwner,
): boolean {
  const observesLocalMessage = raw.userMessageId === owner.clientMessageId;
  if (observesLocalMessage) return true;
  if (
    raw.clientMessageId !== undefined &&
    raw.clientMessageId !== owner.clientMessageId
  ) {
    return false;
  }
  if (raw.userMessageId !== undefined || !owner.messageObserved) return false;

  // The durable user marker is intentionally emitted before turn_started.
  // During that interval, an identity-less tail from the preceding turn can
  // still be delivered on the session stream. Bind only a turn_started that
  // explicitly echoes this submission; all other events wait for turnId.
  if (owner.turnId === undefined) {
    return (
      raw.turnStarted &&
      raw.clientMessageId === owner.clientMessageId &&
      raw.turnId !== undefined
    );
  }

  // Once bound, accept either the exact turn or the exact client submission.
  // Identity-less notifications are never allowed to resolve a local turn.
  return (
    raw.turnId === owner.turnId ||
    raw.clientMessageId === owner.clientMessageId
  );
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function inspectTurnNotification(
  message: JsonObject,
): InspectedTurnNotification {
  const params = isJsonObject(message.params) ? message.params : message;
  const nested = isJsonObject(params.event)
    ? params.event
    : isJsonObject(params.msg)
      ? params.msg
      : null;
  const payload =
    nested !== null && isJsonObject(nested.payload) ? nested.payload : null;
  const eventType =
    nested !== null && typeof nested.type === "string" ? nested.type : undefined;
  const stringField = (...values: readonly unknown[]): string | undefined =>
    values.find(
      (value): value is string => typeof value === "string" && value.length > 0,
    );
  const eventId = stringField(params.eventId, nested?.id);
  const messageId = stringField(
    params.messageId,
    nested?.messageId,
    payload?.messageId,
  );
  const streamId = stringField(
    params.streamId,
    nested?.streamId,
    payload?.streamId,
  );
  const runId = stringField(params.runId, payload?.runId);
  const historyEpoch = stringField(params.historyEpoch, payload?.historyEpoch);
  const clientMessageId = stringField(
    params.clientMessageId,
    payload?.clientMessageId,
  );
  const turnId = stringField(params.turnId, nested?.turnId, payload?.turnId);
  const sequence =
    typeof params.sequence === "number" &&
    Number.isSafeInteger(params.sequence) &&
    params.sequence > 0
      ? params.sequence
      : undefined;
  const runStatus =
    typeof params.runStatus === "string" ? params.runStatus : undefined;
  return {
    ...(typeof message.method === "string" ? { method: message.method } : {}),
    ...(eventType !== undefined ? { eventType } : {}),
    payload,
    ...(eventId !== undefined ? { eventId } : {}),
    ...(sequence !== undefined ? { sequence } : {}),
    ...(runId !== undefined ? { runId } : {}),
    ...(historyEpoch !== undefined ? { historyEpoch } : {}),
    ...(turnId !== undefined ? { turnId } : {}),
    ...(messageId !== undefined ? { messageId } : {}),
    ...(streamId !== undefined ? { streamId } : {}),
    ...(clientMessageId !== undefined ? { clientMessageId } : {}),
    ...(eventType === "user_message" && messageId !== undefined
      ? { userMessageId: messageId }
      : {}),
    turnStarted:
      eventType === "turn_started" ||
      (message.method === "event.agent_status" && runStatus === "running"),
  };
}

function turnEventIdentity(raw: InspectedTurnNotification): {
  readonly eventId?: string;
  readonly sequence?: number;
  readonly runId?: string;
  readonly historyEpoch?: string;
  readonly turnId?: string;
  readonly messageId?: string;
  readonly streamId?: string;
  readonly clientMessageId?: string;
} {
  return {
    ...(raw.eventId !== undefined ? { eventId: raw.eventId } : {}),
    ...(raw.sequence !== undefined ? { sequence: raw.sequence } : {}),
    ...(raw.runId !== undefined ? { runId: raw.runId } : {}),
    ...(raw.historyEpoch !== undefined
      ? { historyEpoch: raw.historyEpoch }
      : {}),
    ...(raw.turnId !== undefined ? { turnId: raw.turnId } : {}),
    ...(raw.messageId !== undefined ? { messageId: raw.messageId } : {}),
    ...(raw.streamId !== undefined ? { streamId: raw.streamId } : {}),
    ...(raw.clientMessageId !== undefined
      ? { clientMessageId: raw.clientMessageId }
      : {}),
  };
}

/** Timeline (AGENC_DESKTOP_TIMELINE=1): extra events for the turn model. */
export interface TurnNotificationOptions {
  readonly keepPictures?: (result: unknown, toolName: string) => readonly string[];
  readonly timeline?: boolean;
}

function timelineSwitch(options: TurnNotificationOptions | undefined): boolean {
  return options?.timeline ?? process.env.AGENC_DESKTOP_TIMELINE === "1";
}

/** Live command output kept per event; the renderer caps the whole step. */
const TOOL_OUTPUT_CHUNK_LIMIT = 16_000;
const PLAN_TEXT_LIMIT = 32_000;

/**
 * Core events only the timeline reads: thinking, plan items, a running tool's
 * live output and an automatic compaction. Null for everything else, and
 * always null with the switch off, so the chat gets exactly the events it got
 * before.
 */
export function timelineTurnEvent(
  raw: InspectedTurnNotification,
): UiTurnEvent | null {
  const payload = raw.payload;
  if (payload === null) return null;
  const identity = turnEventIdentity(raw);
  switch (raw.eventType) {
    case "assistant_thinking_delta":
      return typeof payload.delta === "string" && payload.delta.length > 0
        ? {
            type: "reasoning",
            delta: payload.delta,
            ...(typeof payload.index === "number" ? { index: payload.index } : {}),
            ...identity,
          }
        : null;
    case "agent_thinking":
      if (payload.redacted === true) return { type: "reasoning", redacted: true, ...identity };
      return typeof payload.text === "string" && payload.text.trim().length > 0
        ? { type: "reasoning", text: payload.text, ...identity }
        : null;
    case "plan_started":
    case "plan_delta":
    case "plan_item_completed": {
      if (typeof payload.planItemId !== "string" || payload.planItemId.length === 0) return null;
      const text = (value: unknown): string | undefined =>
        typeof value === "string" ? value.slice(0, PLAN_TEXT_LIMIT) : undefined;
      const title = raw.eventType === "plan_started" ? text(payload.title) : undefined;
      const delta = raw.eventType === "plan_delta" ? text(payload.delta) : undefined;
      const finalText = raw.eventType === "plan_item_completed" ? text(payload.finalText) : undefined;
      return {
        type: "plan_update",
        planItemId: payload.planItemId,
        ...(title !== undefined ? { title } : {}),
        ...(delta !== undefined ? { delta } : {}),
        ...(finalText !== undefined ? { finalText } : {}),
        done: raw.eventType === "plan_item_completed",
        ...identity,
      };
    }
    case "context_compacted":
      // Core compacted the conversation by itself (an automatic compaction). Its transcript keeps every turn;
      // the chat says it happened with a line at this event's place.
      return { type: "context_compacted", ...identity };
    case "tool_progress": {
      if (typeof payload.callId !== "string" || typeof payload.chunk !== "string") return null;
      if (payload.chunk.length === 0) return null;
      const stream =
        payload.stream === "stdout" || payload.stream === "stderr" || payload.stream === "status"
          ? payload.stream
          : undefined;
      return {
        type: "tool_output",
        requestId: payload.callId,
        chunk: payload.chunk.slice(-TOOL_OUTPUT_CHUNK_LIMIT),
        ...(stream !== undefined ? { stream } : {}),
        ...(payload.outputDropped === true ? { dropped: true as const } : {}),
        ...identity,
      };
    }
    default:
      return null;
  }
}

export function toUiTurnEventFromNotification(
  raw: InspectedTurnNotification,
  event: AgencPromptEvent | null,
  options?: TurnNotificationOptions,
): UiTurnEvent | null {
  const identity = turnEventIdentity(raw);
  const timeline = timelineSwitch(options);
  if (timeline) {
    const extra = timelineTurnEvent(raw);
    if (extra !== null) return extra;
  }
  const resetReason = historyResetReason(raw, event);
  if (resetReason !== null) {
    return { type: "history_reset", reason: resetReason, ...identity };
  }
  if (raw.method === "event.message_chunk" && event?.type === "text") {
    return { type: "text_delta", delta: event.delta, ...identity };
  }
  if (raw.eventType === "user_message") {
    const text =
      typeof raw.payload?.displayText === "string"
        ? raw.payload.displayText
        : typeof raw.payload?.message === "string"
          ? raw.payload.message
          : null;
    if (text !== null) {
      return { type: "user_message_committed", text, ...identity };
    }
  }
  if (
    raw.eventType === "agent_message_delta" &&
    typeof raw.payload?.delta === "string"
  ) {
    return { type: "text_delta", delta: raw.payload.delta, ...identity };
  }
  if (
    raw.eventType === "agent_message" &&
    typeof raw.payload?.message === "string"
  ) {
    return {
      type: "message_committed",
      text: raw.payload.message,
      ...identity,
      ...(raw.messageId === undefined && raw.eventId !== undefined
        ? { messageId: raw.eventId }
        : {}),
    };
  }
  const planModeActive = planModeFromSessionEvent(raw);
  if (planModeActive !== null) {
    return { type: "plan_mode_changed", active: planModeActive, ...identity };
  }
  if (raw.eventType === "turn_failed") {
    // Current Core closes failed turns with a dedicated terminal event,
    // rather than the legacy turn_aborted(reason) shape below. Read only
    // its public message/code, never stringify the error's debug payload.
    const payload = raw.payload;
    // A pinned Core's denied permission request is the user's decision.
    if (
      payload?.code === "error" &&
      typeof payload.message === "string" &&
      pinnedCoreDeniedTools(payload.message) !== null
    ) {
      return null;
    }
    if (
      typeof payload?.code === "string" &&
      /^[a-z][a-z0-9_]{0,63}$/u.test(payload.code) &&
      typeof payload.message === "string" &&
      raw.turnId !== undefined &&
      (payload.turnId === undefined || payload.turnId === raw.turnId)
    ) {
      const said = payload.message.trim() || payload.code;
      // The turn's line leaves out Core's attempt ID; the main log keeps it.
      if (withoutAttemptId(said) !== said) {
        console.error(`[daemon-bridge] turn ${raw.turnId} failed (${payload.code}): ${said.slice(0, 2_000)}`);
      }
      const failure = toUiTerminalFailure({
        code: 1,
        message: safeTurnFailureMessage(said),
      });
      // The chat look offers an action for some failures (Compact for
      // compact_failed), so it keeps Core's code beside the words.
      return failure === null ? null : { ...failure, ...(timeline ? { code: payload.code } : {}), ...identity };
    }
    return null;
  }
  if (raw.eventType === "turn_aborted") {
    // The daemon closes an error-terminated turn with `turn_aborted` and the
    // error as its reason. Without this the empty-turn banner said the daemon
    // gave no reason while the reason sat in the event. A cancellation is the
    // user's own action and stays out of the banner.
    const reason =
      typeof raw.payload?.reason === "string" ? raw.payload.reason.trim() : "";
    // A denied permission request ends the turn as the user's decision; the
    // denied call's own row says what was denied.
    if (reason === APPROVAL_DENIED_ABORT_REASON) return null;
    if (reason === "daemon_shutdown" || reason === "process_killed") return null;
    if (reason.length > 0 && !isCancellationReason(reason)) {
      return { type: "stream_failed", reason: safeTurnFailureMessage(reason), ...identity };
    }
  }
  if (
    raw.eventType === "warning" &&
    (raw.payload?.cause === "provider_outage_wait" || (timeline && raw.payload?.cause === "provider_rate_limited"))
  ) {
    // The runtime waits out a provider outage with a slow backoff instead of
    // ending the turn (agenc-core #2212); its warning names the next retry.
    // Shown as the ticker's status so the user sees why nothing is arriving.
    const text =
      typeof raw.payload.message === "string" ? raw.payload.message.trim() : "";
    if (timeline) {
      const { provider, model, retryAt } = raw.payload;
      const seconds = /retry(?:ing)? in (\d+)\s*s/i.exec(text)?.[1];
      const at = typeof retryAt === "string" ? Date.parse(retryAt) : seconds ? Date.now() + Number(seconds) * 1000 : undefined;
      const name = typeof provider === "string" ? provider : /^([\w.-]+) is unavailable/i.exec(text)?.[1];
      return { type: "provider_wait", wait: {
        provider: name ?? "",
        ...(typeof model === "string" ? { model } : {}),
        ...(at !== undefined && Number.isFinite(at) ? { retryAt: at } : {}),
        ...(raw.payload.cause === "provider_rate_limited" ? { limited: true } : {}),
      }, ...identity };
    }
    return text.length > 0 ? { type: "status", text, ...identity } : null;
  }
  if (raw.eventType === "turn_resumed") {
    // After a daemon restart the runtime continues an interrupted turn from
    // its last durable checkpoint (agenc-core #2230). Without this line the
    // continuation looked like a turn that silently kept going after an error
    // notice. Halted side-effecting tools arrive as their own warnings.
    const iteration = raw.payload?.fromIteration;
    const from =
      typeof iteration === "number" && Number.isFinite(iteration)
        ? ` from iteration ${iteration}`
        : "";
    return {
      type: "status",
      text: `resumed after a daemon restart${from}`,
      ...identity,
    };
  }
  if (
    raw.eventType === "warning" &&
    raw.payload?.cause === "durable_resume_side_effect_halt"
  ) {
    // The resume does not re-run a side-effecting tool that was in flight
    // when the daemon died; the runtime's message says which one and that the
    // user must re-issue it if needed. Shown as a transcript status line.
    const text =
      typeof raw.payload.message === "string" ? raw.payload.message.trim() : "";
    return text.length > 0 ? { type: "status", text, ...identity } : null;
  }
  if (event === null) return null;
  const converted = toUiTurnEvent(event, timeline, options?.keepPictures);
  return converted === null ? null : { ...converted, ...identity };
}

/** A terminal RPC result can be the only surviving failure after reconnect. */
export function toUiTerminalFailure(terminal: {
  readonly code: number;
  readonly message?: string;
}): Extract<UiTurnEvent, { type: "stream_failed" }> | null {
  if (terminal.code === 0 || terminal.code === 130) return null;
  const reason = terminal.message?.trim().slice(0, 2_000);
  return reason ? { type: "stream_failed", reason: safeTurnFailureMessage(reason) } : null;
}

/**
 * A prompt Core never named a turn for. Nothing was interrupted: the message
 * was not sent, so the renderer offers Retry for it, never Continue.
 */
export const DAEMON_STOPPED_BEFORE_SEND = "The daemon stopped before the message was sent.";

/*
 * Core ends some compaction texts with the attempt's ID on a line of its own:
 * "Compaction attempt ID: compact-..." when it did not compact, "Rollback
 * attempt ID: ..." after it did. It is an operator's handle, not words for a
 * person. Where the main process drops it, it logs the whole text.
 */
const ATTEMPT_ID = /\s*\b(?:Compaction|Rollback) attempt ID:\s*\S+/giu;

/** Core's sentence without the attempt ID it may end with. */
export function withoutAttemptId(text: string): string {
  return text.replace(ATTEMPT_ID, "").trim();
}

/** Transport diagnostics have no useful meaning in a conversation. */
export function safeTurnFailureMessage(message: string): string {
  const trimmed = withoutAttemptId(message.trim().replace(/^[A-Za-z]*(?:Rpc)?Error:\s*/iu, ""));
  if (/^(?:daemon request cancelled\b.*|request cancelled|REQUEST_CANCELLED(?::.*)?|daemon connection closed|core connection closed|session resume superseded by a daemon reconnect)$/iu.test(trimmed)) {
    return DAEMON_STOPPED_TURN_NOTICE;
  }
  if (/(?:unresolved unknown-outcome effect\(s\):|requires effect review before model execution)/iu.test(trimmed) && !trimmed.includes("/resolve")) {
    return `${trimmed} Review the call, then enter /resolve <call-id> <confirmed_committed|confirmed_no_effect|remains_unknown> in the message box.`;
  }
  // An error without a reason is a failure, not proof the daemon stopped.
  return trimmed || "The turn failed.";
}

/** Core's `turn_aborted` reason for a turn the user ended by denying a call. */
export const APPROVAL_DENIED_ABORT_REASON = "approval_denied";

/**
 * The Core the Desktop pins (8ef6fa22c) closes a denied permission request
 * with `turn_failed` code `error` and this fixed sentence, instead of
 * `turn_aborted approval_denied`. Recognize exactly that shape so a denial is
 * never shown as an errored turn, and never anything else.
 */
const PINNED_CORE_DENIAL =
  /^Approval was denied for ([^\n]+?)\. The turn stopped without running the denied action\.(?: |$)/u;

export function pinnedCoreDeniedTools(message: string): readonly string[] | null {
  const match = PINNED_CORE_DENIAL.exec(message.trim());
  if (match === null) return null;
  const names = match[1]!.split(", ").map((name) => name.trim()).filter((name) => name.length > 0);
  return names.length > 0 ? names : null;
}

/** A terminal known only by code and message: the RPC result, a status. */
export function normalizeApprovalDenialTerminal<T extends { readonly code: number; readonly message?: string }>(
  terminal: T,
): T | { readonly code: 130; readonly message: string } {
  return terminal.code === 1 &&
    terminal.message !== undefined &&
    pinnedCoreDeniedTools(terminal.message) !== null
    ? { code: 130, message: APPROVAL_DENIED_ABORT_REASON }
    : terminal;
}

/**
 * The SDK's terminal status, with a pinned Core's denial read as the stop it
 * is. A nested `turn_failed` must also carry code `error` to count.
 */
export function desktopTerminalStatus(
  message: JsonObject,
): { readonly code: number; readonly message?: string } | null {
  const terminal = terminalStatusFromNotification(message);
  if (terminal === null || terminal.code !== 1) return terminal;
  const raw = inspectTurnNotification(message);
  if (raw.eventType === "turn_failed" && raw.payload?.code !== "error") return terminal;
  return normalizeApprovalDenialTerminal(terminal);
}

/** Abort reasons that describe a stop the user asked for, not a failure. */
export function isCancellationReason(reason: string): boolean {
  return /cancel|interrupt|\bstopped\b|\babort(ed)? by (the )?user\b/i.test(
    reason,
  );
}

/**
 * Runtime settings are authoritative. Warning causes remain a compatibility
 * bridge for older daemons that do not stream settings changes.
 */
function planModeFromSessionEvent(
  raw: InspectedTurnNotification,
): boolean | null {
  if (raw.eventType === "run_runtime_settings_changed") {
    return typeof raw.payload?.permissionMode === "string"
      ? raw.payload.permissionMode === "plan"
      : null;
  }
  if (raw.eventType !== "warning") return null;
  if (raw.payload?.cause === "mode_changed_to_plan") return true;
  if (raw.payload?.cause === "mode_exited_plan") return false;
  return null;
}

function historyResetReason(
  raw: InspectedTurnNotification,
  event: AgencPromptEvent | null,
): Extract<UiTurnEvent, { type: "history_reset" }>["reason"] | null {
  // The SDK owns wire semantics: durable `history_cleared` and
  // `transcript_epoch` notifications normalize to this one event.
  if (event?.type === "history_reset") {
    return validHistoryResetReason(event.reason);
  }

  // Defensive compatibility for old/malformed embedders that surface only
  // the nested durable event rather than the SDK's semantic event.
  if (raw.eventType === "history_cleared") return "cleared";
  if (raw.eventType === "transcript_epoch") {
    return validHistoryResetReason(raw.payload?.reason);
  }
  return null;
}

function validHistoryResetReason(
  value: unknown,
): Extract<UiTurnEvent, { type: "history_reset" }>["reason"] | null {
  return value === "cleared" ||
    value === "partial_compact" ||
    value === "rewind" ||
    value === "compaction_rollback"
    ? value
    : null;
}

function toUiTurnEvent(event: AgencPromptEvent, timeline = false, keepPictures?: TurnNotificationOptions["keepPictures"]): UiTurnEvent | null {
  const identity = {
    ...(event.eventId !== undefined ? { eventId: event.eventId } : {}),
    ...(event.sequence !== undefined ? { sequence: event.sequence } : {}),
    ...("turnId" in event && typeof event.turnId === "string"
      ? { turnId: event.turnId }
      : {}),
    ...("messageId" in event && typeof event.messageId === "string"
      ? { messageId: event.messageId }
      : {}),
    ...("streamId" in event && typeof event.streamId === "string"
      ? { streamId: event.streamId }
      : {}),
  };
  switch (event.type) {
    case "text":
      return { type: "text", delta: event.delta, ...identity };
    case "tool_call":
      return {
        type: "tool_call",
        requestId: event.requestId,
        toolName: event.toolName,
        ...(event.input !== undefined ? { input: event.input } : {}),
        ...identity,
      };
    case "session_event": {
      // The daemon streams tool completions and spawned-agent telemetry
      // only through the generic session-event channel.
      const nested = event.event;
      const payload =
        typeof nested.payload === "object" &&
        nested.payload !== null &&
        !Array.isArray(nested.payload)
          ? (nested.payload as JsonObject)
          : null;
      if (nested.type === "tool_call_started") {
        // v2 streams tool starts on the generic session-event channel;
        // without this mapping the transcript never opens a tool item,
        // so spawned agents (and every tool bar) were invisible while
        // text kept flowing.
        if (payload === null || typeof payload.callId !== "string") return null;
        let input: unknown;
        const rawArgs = payload.args;
        if (typeof rawArgs === "string") {
          try {
            input = JSON.parse(rawArgs);
          } catch {
            input = undefined;
          }
        } else if (rawArgs !== null && typeof rawArgs === "object") {
          input = rawArgs;
        }
        return {
          type: "tool_call",
          requestId: payload.callId,
          toolName:
            typeof payload.toolName === "string" ? payload.toolName : "",
          ...(input !== undefined ? { input } : {}),
          ...identity,
        };
      }
      if (nested.type === "tool_call_completed") {
        if (payload === null || typeof payload.callId !== "string") return null;
        const result = payload.result;
        const output = timeline && result && typeof result === "object" && "type" in result && result.type === "image"
          ? null : toolOutputText(result);
        const displayAttachments = displayAttachmentsFrom(payload.displayAttachments);
        const pictures = timeline && payload.isError !== true && !displayAttachments.some(item => item.kind === "image")
          ? keepPictures?.(payload.result, typeof payload.toolName === "string" ? payload.toolName : "") : undefined;
        // Core marks a call the user denied on its permission card. The
        // transcript names that decision instead of treating it as an error.
        const approvalDenied =
          isJsonObject(payload.metadata) &&
          payload.metadata.approvalDenied === true;
        const approvalDeniedStage =
          approvalDenied &&
          isJsonObject(payload.metadata) &&
          payload.metadata.approvalDeniedStage === "sandbox_escalation"
            ? ("sandbox_escalation" as const)
            : undefined;
        return {
          type: "tool_result",
          requestId: payload.callId,
          ...(typeof payload.toolName === "string" && payload.toolName.length > 0
            ? { toolName: payload.toolName }
            : {}),
          ...(pictures?.length ? { pictures } : {}),
          ...(displayAttachments.length > 0
            ? { displayAttachments }
            : {}),
          ...(output !== null ? { output } : {}),
          ...(timeline && isJsonObject(payload.metadata) && typeof payload.metadata.exitCode === "number"
            && Number.isInteger(payload.metadata.exitCode) ? { exitCode: payload.metadata.exitCode } : {}),
          ...(payload.isError === true ? { isError: true } : {}),
          ...(approvalDenied ? { approvalDenied: true } : {}),
          ...(approvalDeniedStage !== undefined ? { approvalDeniedStage } : {}),
          ...(timeline &&
          typeof payload.durationMs === "number" &&
          Number.isFinite(payload.durationMs) &&
          payload.durationMs >= 0
            ? { durationMs: Math.round(payload.durationMs) }
            : {}),
          ...identity,
        };
      }
      if (process.env.AGENC_DEBUG_EVENTS === "1") {
        console.log("[session-event]", nested.type);
      }
      if (nested.type === "warning" && payload?.cause === "stream_model_failed") {
        const reason =
          typeof payload.message === "string" ? payload.message.trim() : "";
        if (reason.length === 0) return null;
        return { type: "stream_failed", reason, ...identity };
      }
      if (nested.type === "token_count") {
        if (
          payload === null ||
          typeof payload.promptTokens !== "number" ||
          typeof payload.totalTokens !== "number"
        ) {
          return null;
        }
        return {
          type: "context_usage",
          promptTokens: payload.promptTokens,
          totalTokens: payload.totalTokens,
          ...(typeof payload.completionTokens === "number"
            ? { completionTokens: payload.completionTokens }
            : {}),
          ...(typeof payload.cachedInputTokens === "number" ? { cachedInputTokens: payload.cachedInputTokens } : {}),
          ...(typeof payload.cacheCreationInputTokens === "number" ? { cacheCreationInputTokens: payload.cacheCreationInputTokens } : {}),
          ...(typeof payload.reasoningOutputTokens === "number" ? { reasoningOutputTokens: payload.reasoningOutputTokens } : {}),
          ...(typeof payload.webSearchRequests === "number" ? { webSearchRequests: payload.webSearchRequests } : {}),
          ...(typeof payload.provider === "string" ? { provider: payload.provider } : {}),
          ...(typeof payload.model === "string" ? { model: payload.model } : {}),
          ...identity,
        };
      }
      if (nested.type === "collab_agent_status" || nested.type === "collab_agent_spawn_begin" || nested.type === "collab_agent_spawn_end") {
        if (payload === null || typeof payload.callId !== "string") return null;
        const failure = nested.type === "collab_agent_spawn_end" && isJsonObject(payload.status) &&
          typeof payload.status.error === "string" ? payload.status.error : undefined;
        const consentOutcome = failure === undefined ? undefined :
          /user denied this cross-provider|equivalent cross-provider request was already denied/i.test(failure)
            ? "consent_denied" as const :
          /consent|interactive session is no longer active|run is unattended/i.test(failure)
            ? "consent_unavailable" as const : undefined;
        // The status ships either as a plain string or as an object whose
        // own `status` field carries the word.
        const status =
          nested.type === "collab_agent_spawn_begin" ? "running" :
          typeof payload.status === "string"
            ? payload.status
            : typeof payload.status === "object" &&
                payload.status !== null &&
                typeof (payload.status as JsonObject).status === "string"
              ? ((payload.status as JsonObject).status as string)
              : undefined;
        const terminal = isJsonObject(payload.terminal) ? payload.terminal :
          isJsonObject(payload.status) && isJsonObject(payload.status.terminal) ? payload.status.terminal : undefined;
        const result = typeof terminal?.completedWork === "string" && terminal.completedWork.length > 0
          ? terminal.completedWork : typeof payload.error === "string" ? payload.error : failure;
        return {
          type: "agent_status",
          requestId: payload.callId,
          ...(status !== undefined ? { status } : {}),
          ...(typeof payload.toolUseCount === "number"
            ? { toolUses: payload.toolUseCount }
            : {}),
          ...(typeof payload.tokenCount === "number"
            ? { tokens: payload.tokenCount }
            : {}),
          ...(typeof payload.agentNickname === "string" &&
          payload.agentNickname.length > 0
            ? { nickname: payload.agentNickname }
            : {}),
          ...(typeof payload.threadId === "string" && payload.threadId.length > 0
            ? { threadId: payload.threadId }
            : {}),
          ...(typeof payload.agentRoleDisplayName === "string" &&
          payload.agentRoleDisplayName.length > 0
            ? { roleName: payload.agentRoleDisplayName }
            : {}),
          // Bounded: the pane shows it behind "Show more", never in a list row.
          ...(typeof payload.prompt === "string" && payload.prompt.length > 0
            ? { prompt: payload.prompt.slice(0, 4000) }
            : {}),
          ...(typeof payload.provider === "string" ? { provider: payload.provider } : {}),
          ...(typeof payload.model === "string" ? { model: payload.model } : {}),
          ...(typeof terminal?.reason === "string" ? { terminalReason: terminal.reason } : {}),
          ...(result !== undefined ? { result: result.slice(0, TOOL_OUTPUT_LIMIT) } : {}),
          ...(consentOutcome !== undefined ? { consentOutcome } : {}),
          ...identity,
        };
      }
      return null;
    }
    case "status": {
      const text = event.message ?? event.runStatus ?? event.status ?? null;
      // A turn the user ended (a denial or a Stop) already shows that decision;
      // Core's machine reason for it is not a status line.
      if (text === APPROVAL_DENIED_ABORT_REASON || text === "interrupted") return null;
      return { type: "status", text, ...identity };
    }
    case "gap":
      return {
        type: "gap",
        reason: "retention",
        retiredCount: event.retiredCount,
        ...(event.runId !== undefined ? { runId: event.runId } : {}),
        ...(event.afterSequence !== undefined
          ? { afterSequence: event.afterSequence }
          : {}),
        ...(event.firstAvailableSequence !== undefined
          ? { firstAvailableSequence: event.firstAvailableSequence }
          : {}),
        ...identity,
      };
    default:
      return null;
  }
}

/** Cap stored tool output: the rows show a read, not an archive. */
const TOOL_OUTPUT_LIMIT = 6_000;

/**
 * The text of a tool result, whatever shape the runtime shipped it in:
 * a plain string, MCP-style content parts, or an arbitrary object.
 */
function toolOutputText(result: unknown): string | null {
  const text = (() => {
    if (typeof result === "string") return result;
    if (Array.isArray(result)) {
      return result
        .map((part) =>
          typeof part === "string"
            ? part
            : typeof (part as { text?: unknown })?.text === "string"
              ? (part as { text: string }).text
              : "",
        )
        .join("");
    }
    if (result !== null && typeof result === "object") {
      const inner = (result as { text?: unknown; content?: unknown });
      if (typeof inner.text === "string") return inner.text;
      if (inner.content !== undefined) return toolOutputText(inner.content) ?? "";
      try {
        return JSON.stringify(result);
      } catch {
        return "";
      }
    }
    return "";
  })()
    // The runtime's bookkeeping trailer is for the model, not the reader.
    .replace(/\n?\[exec [^\]\n]*\]\s*$/, "")
    .replace(/\s+$/, "");
  if (text.length === 0) return null;
  return text.length > TOOL_OUTPUT_LIMIT
    ? `${text.slice(0, TOOL_OUTPUT_LIMIT)}\n…`
    : text;
}

export function isRetryablePromptError(message: string): boolean {
  return /disconnect|socket|timed? out|timeout|ECONN|in-flight|rate limit|busy|turn.+progress/i.test(
    message,
  );
}

// ---------------------------------------------------------------------------
// Timeline capabilities (Core's timeline contract, C1, C3 and C5). Core sends
// these only on a connection that asked for them, and Desktop asks only with
// the switch on. They come beside the events the chat already reads: the
// chat's own handling of turn_complete and turn_failed does not change.

/** A side event and the turn it names. */
export interface TimelineSideEvent {
  readonly turnId: string;
  readonly event: UiTurnEvent;
  /** turn_changes only: Core's diff text, kept in the main process. */
  readonly diff?: string;
}

const USAGE_FIELDS = ["input", "output", "cached", "reasoning", "costUsd", "billedEstimateUsd", "planCalls"] as const;
const CHANGED_PATH_LIMIT = 256;
const CHANGES_NOTE_LIMIT = 1_000;

function nonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** The event a notification carries: a session event, or a status's turn event. */
function carriedEvent(message: JsonObject): { readonly type: string; readonly payload: JsonObject } | null {
  const params = isJsonObject(message.params) ? message.params : null;
  if (params === null) return null;
  const event = message.method === "event.session_event"
    ? params.event
    : message.method === "event.agent_status"
      ? params.turnEvent
      : undefined;
  if (!isJsonObject(event) || typeof event.type !== "string" || !isJsonObject(event.payload)) return null;
  return { type: event.type, payload: event.payload };
}

export function turnUsageReportOf(value: unknown): TurnUsageReport | null {
  if (!isJsonObject(value)) return null;
  const usage: Record<string, number> = {};
  for (const field of USAGE_FIELDS) {
    if (nonNegative(value[field])) usage[field] = value[field];
  }
  return usage as TurnUsageReport;
}

export function turnChangesOf(payload: JsonObject): { readonly changes: TurnChangesInfo; readonly diff?: string } | null {
  if (payload.from !== "checkpoint" || !Array.isArray(payload.files)) return null;
  const files: TurnChangesInfo["files"][number][] = [];
  for (const file of payload.files.slice(0, CHANGED_PATH_LIMIT)) {
    if (!isJsonObject(file) || typeof file.path !== "string" || file.path.length === 0 ||
      (file.op !== "created" && file.op !== "modified" && file.op !== "deleted") ||
      !nonNegative(file.added) || !nonNegative(file.removed)) continue;
    files.push({
      path: file.path,
      op: file.op,
      added: file.added,
      removed: file.removed,
      ...(file.binary === true ? { binary: true as const } : {}),
    });
  }
  const diff = typeof payload.diff === "string" && payload.diff.length > 0 ? payload.diff : undefined;
  return {
    changes: {
      from: "checkpoint",
      files,
      ...(payload.skipped === true ? { skipped: true as const } : {}),
      ...(typeof payload.note === "string" && payload.note.trim().length > 0
        ? { note: payload.note.trim().slice(0, CHANGES_NOTE_LIMIT) }
        : {}),
      ...(diff !== undefined ? { hasDiff: true } : {}),
      ...(payload.diffTruncated === true ? { diffTruncated: true as const } : {}),
    },
    ...(diff !== undefined ? { diff } : {}),
  };
}

/**
 * Per-turn usage, changes and failure advice from one raw notification.
 * Null when it carries none of them, and always null with the switch off.
 */
export function timelineSideEvent(
  message: JsonObject,
  options?: TurnNotificationOptions,
): TimelineSideEvent | null {
  if (!timelineSwitch(options)) return null;
  const carried = carriedEvent(message);
  if (carried === null) return null;
  const params = isJsonObject(message.params) ? message.params : {};
  const turnId = [carried.payload.turnId, params.turnId].find(
    (value): value is string => typeof value === "string" && value.length > 0);
  if (turnId === undefined) return null;
  switch (carried.type) {
    case "turn_complete": {
      const usage = turnUsageReportOf(carried.payload.usage);
      return usage === null ? null : { turnId, event: { type: "turn_usage", usage } };
    }
    case "turn_changes": {
      const parsed = turnChangesOf(carried.payload);
      if (parsed === null) return null;
      return { turnId, event: { type: "turn_changes", changes: parsed.changes }, ...(parsed.diff !== undefined ? { diff: parsed.diff } : {}) };
    }
    case "turn_failed": {
      const { retryable, sessionUsable, code } = carried.payload;
      if (typeof retryable !== "boolean" || typeof sessionUsable !== "boolean") return null;
      return {
        turnId,
        event: {
          type: "turn_advice",
          retryable,
          sessionUsable,
          ...(typeof code === "string" && /^[a-z][a-z0-9_]{0,63}$/u.test(code) ? { code } : {}),
        },
      };
    }
    default:
      return null;
  }
}

/**
 * One file's part of a turn's unified diff (Core's turn_changes). Core
 * writes each file as "--- " then "+++ " lines, the paths JSON quoted with
 * a/ and b/, or /dev/null. Null when the file is not in it.
 */
export function fileDiffOf(diff: string, path: string): string | null {
  const lines = diff.split("\n");
  const header = (line: string, side: "a" | "b"): string | null => {
    const rest = line.slice(4).split("\t")[0]!;
    if (rest === "/dev/null") return "";
    let name: unknown = rest;
    if (rest.startsWith('"')) {
      try {
        name = JSON.parse(rest) as unknown;
      } catch {
        return null;
      }
    }
    return typeof name === "string" && name.startsWith(`${side}/`) ? name.slice(2) : null;
  };
  const files: { readonly start: number; end: number; readonly path: string }[] = [];
  let oldLeft = 0;
  let newLeft = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    // Inside a hunk every line is content, whatever it looks like.
    if (oldLeft > 0 || newLeft > 0) {
      if (line.startsWith(" ")) { oldLeft -= 1; newLeft -= 1; }
      else if (line.startsWith("-")) oldLeft -= 1;
      else if (line.startsWith("+")) newLeft -= 1;
      continue;
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (hunk !== null) {
      oldLeft = Number(hunk[1] ?? 1);
      newLeft = Number(hunk[2] ?? 1);
      continue;
    }
    if (!line.startsWith("--- ") || !lines[index + 1]?.startsWith("+++ ")) continue;
    const before = header(line, "a");
    const after = header(lines[index + 1]!, "b");
    if (before === null || after === null) continue;
    const previous = files.at(-1);
    if (previous !== undefined) previous.end = index;
    files.push({ start: index, end: lines.length, path: after.length > 0 ? after : before });
    index += 1;
  }
  const file = files.find((entry) => entry.path === path);
  if (file === undefined) return null;
  return `${lines.slice(file.start, file.end).join("\n").replace(/\n+$/, "")}\n`;
}
