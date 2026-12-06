/**
 * Hand-mirrored subset of the AgenC daemon JSON-RPC protocol
 * (`runtime/src/app-server/protocol/index.ts`).
 *
 * This package deliberately does NOT import runtime internals; the shapes
 * here are a standalone mirror of the daemon's public control surface.
 * Drift is guarded by `tests/protocol-contract-drift.test.ts`, which compares
 * {@link AGENC_SDK_DAEMON_PROTOCOL_VERSION}, {@link AGENC_SDK_DAEMON_METHODS}
 * and {@link AGENC_SDK_DAEMON_NOTIFICATION_METHODS} against
 * `./protocol.contract.generated.ts`, generated from the vendored copy of
 * core's protocol schema (`./protocol.schema.json`), so any protocol change
 * fails tests until this mirror is updated.
 */

import { OWNER_TELEGRAM_METHODS } from "./telegram.generated.js";
import type { OwnerTelegramCapabilities, OwnerTelegramConfigureParams, OwnerTelegramStatus, TelegramAgentStatus, TelegramAgentCreateParams, TelegramAgentUpdateParams, TelegramAgentPairingResult } from "./telegram.generated.js";
import type {
  RoutineCapabilities, RoutineListResult, RoutineResult, RoutineDeleteResult,
  RoutineRunResult, RoutineRunsResult, RoutineIdParams, RoutineRunParams, RoutineCreateParams,
  RoutineUpdateParams, RoutineDeleteParams, RoutineRunsParams, RoutineCancelParams,
  RoutineSessionPrepareResponse,
} from "./routines.generated.js";
import type {
  CsvJobReviewListParams,
  CsvJobReviewListResult,
  CsvJobReviewResolveParams,
  CsvJobReviewResolveResult,
  CsvJobReviewShowParams,
  CsvJobReviewShowResult,
} from "./csv-jobs.js";

export const AGENC_SDK_JSON_RPC_VERSION = "2.0" as const;
export const AGENC_SDK_DAEMON_PROTOCOL_VERSION = "1.39.0" as const;

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | readonly JsonValue[] | JsonObject;
export interface JsonObject {
  readonly [key: string]: JsonValue | undefined;
}

export type RequestId = string | number;

/**
 * Every public daemon request method, in the runtime's declaration order.
 * Mirror of `AGENC_DAEMON_METHODS` — see the module docblock for the drift
 * guard.
 */
export const AGENC_SDK_DAEMON_METHODS = [
  ...OWNER_TELEGRAM_METHODS,
  "initialize",
  "request.cancel",
  "print.invoke",
  "print.admit",
  "print.ack",
  "print.cancel",
  "agent.create",
  "agent.list",
  "agent.attach",
  "agent.stop",
  "agent.logs",
  "run.status",
  "run.result",
  "run.replay",
  "run.evidence",
  "run.cancel",
  "run.pause",
  "run.resume",
  "run.start",
  "routine.capabilities",
  "routine.list",
  "routine.get",
  "routine.create",
  "routine.update",
  "routine.delete",
  "routine.run",
  "routine.runs",
  "routine.cancel",
  "routine.session.prepare.respond",
  "csvJob.review.list",
  "csvJob.review.show",
  "csvJob.review.resolve",
  "session.create",
  "session.list",
  "session.attach",
  "session.detach",
  "session.terminate",
  "session.clear",
  "session.compact",
  "session.releaseTools",
  "session.snapshot",
  "session.transcript",
  "session.transcript.v2",
  "session.turn.diff",
  "session.artifact.read",
  "session.processes.list",
  "session.processes.stop",
  "session.goal",
  "session.cancelTurn",
  "session.resolveToolCall",
  "session.mcp.status",
  "session.mcp.addServer",
  "plugin.settings.get",
  "plugin.settings.set",
  "plugin.settings.reset",
  "message.send",
  "message.stream",
  "thread/realtime/start",
  "thread/realtime/appendAudio",
  "thread/realtime/appendText",
  "thread/realtime/stop",
  "thread/realtime/listVoices",
  "tool.approve",
  "tool.deny",
  "tool.cancel",
  "elicitation.respond",
  "elicitation.pending",
  "permission.list",
  "project.trustStatus",
  "project.trust",
  "fs.fuzzy_search",
  "commandExec.start",
  "commandExec.write",
  "commandExec.resize",
  "commandExec.terminate",
  "health.ping",
  "health.ready",
  "health.stats",
  "daemon.reload",
  "daemon.shutdown",
  "daemon.shutdownIfIdle",
] as const;

export type AgencDaemonMethod = (typeof AGENC_SDK_DAEMON_METHODS)[number];

/**
 * Every server-to-client notification method, in the runtime's declaration
 * order. Mirror of `AGENC_DAEMON_NOTIFICATION_METHODS`.
 */
export const AGENC_SDK_DAEMON_NOTIFICATION_METHODS = [
  "print.admission",
  "print.output",
  "routine.updated",
  "routine.session.prepare",
  "commandExec.outputDelta",
  "event.message_chunk",
  "event.tool_request",
  "event.permission_request",
  "event.user_input_request",
  "event.mcp_elicitation_request",
  "event.mcp_status_changed",
  "event.agent_status",
  "event.session_event",
  "event.event_gap",
  "thread/realtime/started",
  "thread/realtime/itemAdded",
  "thread/realtime/transcript/delta",
  "thread/realtime/transcript/done",
  "thread/realtime/outputAudio/delta",
  "thread/realtime/sdp",
  "thread/realtime/error",
  "thread/realtime/closed",
] as const;

export type AgencDaemonNotificationMethod =
  (typeof AGENC_SDK_DAEMON_NOTIFICATION_METHODS)[number];

// ── Shared params/result shapes ──────────────────────────────────────

export interface DaemonProtocolInfo extends JsonObject {
  readonly version: string;
}

export interface InitializeParams extends JsonObject {
  readonly protocolVersion?: string;
  readonly protocol?: DaemonProtocolInfo;
  readonly clientName?: string;
  readonly authCookie?: string;
  readonly capabilities?: JsonObject;
}

export interface RequestCancelParams extends JsonObject {
  readonly requestId: RequestId;
  readonly reason?: string;
}

/**
 * Desktop-only. `audio.transcribe` is not in the pinned core schema, so it is
 * not in {@link AGENC_SDK_DAEMON_METHODS}; the bridge sends it through
 * `NON_PUBLIC_DAEMON_METHOD` (src/main/daemon-methods.ts).
 */
export interface AudioTranscribeInput extends JsonObject {
  readonly data: string;
  readonly mimeType: string;
  readonly fileName: string;
}

export interface AudioTranscribeParams extends JsonObject {
  readonly audio: AudioTranscribeInput;
  /** Local is always attempted first; cloud upload requires this opt-in. */
  readonly preferredProvider?: "openai" | "gemini" | "local";
}

export type PermissionMode =
  "default" | "plan" | "acceptEdits" | "bypassPermissions";

export type MessageContentBlock =
  | (JsonObject & { readonly type: "text"; readonly text: string })
  | (JsonObject & {
      readonly type: "image_url";
      readonly image_url: JsonObject & { readonly url: string };
    });

export type MessageContent = string | readonly MessageContentBlock[];

export interface AgentCreateParams extends JsonObject {
  readonly objective?: string;
  /**
   * Absolute workspace directory. Required by the daemon (DAE-02).
   * SDK `spawnAgent` / `createSession` will fill `process.cwd()` when omitted
   * at the client boundary — never leave this unset on the wire.
   */
  readonly cwd?: string;
  readonly model?: string;
  readonly provider?: string;
  readonly profile?: string;
  readonly instructions?: string;
  readonly initialContent?: MessageContent;
  readonly unattendedAllow?: readonly string[];
  readonly unattendedDeny?: readonly string[];
  readonly metadata?: JsonObject;
  readonly permissionMode?: PermissionMode;
  readonly envOverrides?: { readonly [key: string]: string };
  /** Light mode defers tool exposure from protocol 1.19; instructions, schemas and execution policy are unchanged. Omitted means standard. */
  readonly runtimeOptions?: JsonObject & { readonly lightMode?: boolean };
}

export interface AgentListParams extends JsonObject {
  readonly cursor?: string;
  readonly limit?: number;
}

export interface AgentAttachParams extends JsonObject {
  readonly agentId: string;
  readonly clientId?: string;
}

export interface AgentStopParams extends JsonObject {
  readonly agentId: string;
  readonly reason?: string;
}

export interface AgentLogsParams extends JsonObject {
  readonly agentId: string;
}

export interface RunStatusParams extends JsonObject {
  readonly runId: string;
}

export interface RunResultParams extends JsonObject {
  readonly runId: string;
}

export interface RunReplayParams extends JsonObject {
  readonly runId: string;
  readonly afterSequence?: number;
  readonly limit?: number;
}

export interface RunEvidenceParams extends JsonObject {
  readonly runId: string;
  readonly afterSequence?: number;
  readonly limit?: number;
}

export interface RunCancelParams extends JsonObject {
  readonly runId: string;
  readonly reason?: string;
}

export interface RunPauseParams extends JsonObject {
  readonly runId: string;
  readonly requestId: string;
}

export interface RunResumeParams extends JsonObject {
  readonly runId: string;
  readonly suspensionId: string;
  readonly envOverrides?: { readonly [key: string]: string };
}

export interface RunWorkflowControlState extends JsonObject {
  readonly runId: string;
  readonly state: "running" | "pause_requested" | "paused" | "terminal";
  readonly requestId?: string;
  readonly suspensionId?: string;
  readonly requestedAt?: string;
  readonly pausedAt?: string;
  readonly afterStage?: string;
}

export type RunPauseResult = RunWorkflowControlState;
export type RunResumeResult = RunWorkflowControlState;


/** One required verification command for a verified-change workflow run. */
export interface RunStartVerificationCommand extends JsonObject {
  readonly label: string;
  readonly script: string;
}

export interface RunStartParams extends JsonObject {
  readonly continuation?: { readonly sourceRunId: string; readonly requestId: string };
  /** Ephemeral client credential snapshot. Never persisted in the workflow spec. */
  readonly envOverrides?: { readonly [key: string]: string };
  /** The engineering goal / issue text driving the change. */
  readonly goal: string;
  /** Absolute directory inside the target git repository (daemon cwd default). */
  readonly cwd?: string;
  readonly model?: string;
  readonly provider?: string;
  /** Reviewer configuration pinned into the frozen spec at intake. */
  readonly reviewerModel?: string;
  readonly maxCostUsd?: number;
  readonly maxTokens?: number;
  readonly deadlineAt?: string;
  readonly permissionMode?: PermissionMode;
  readonly unattendedAllow?: readonly string[];
  readonly unattendedDeny?: readonly string[];
  /** Required verification commands; the workflow demands at least one. */
  readonly requiredVerification?: readonly RunStartVerificationCommand[];
  readonly maxImplementAttempts?: number;
}

export interface SessionCreateParams extends JsonObject {
  readonly agentId?: string;
  readonly cwd?: string;
  readonly initialPrompt?: string;
  readonly metadata?: JsonObject;
}

export interface SessionListParams extends JsonObject {
  readonly agentId?: string;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface SessionAttachParams extends JsonObject {
  readonly sessionId: string;
  readonly clientId?: string;
}

export interface SessionDetachParams extends JsonObject {
  readonly sessionId: string;
  readonly attachmentId?: string;
  readonly clientId?: string;
}

export interface SessionTerminateParams extends JsonObject {
  readonly sessionId: string;
  readonly reason?: string;
}

export interface SessionClearParams extends JsonObject {
  readonly sessionId: string;
}

export interface SessionSnapshotParams extends JsonObject {
  readonly sessionId: string;
}

export interface SessionTranscriptParams extends JsonObject {
  readonly sessionId: string;
}

export interface SessionTranscriptV2Params extends JsonObject {
  readonly sessionId: string;
}

export interface SessionProcessesListParams extends JsonObject {
  readonly sessionId: string;
}

export interface SessionProcessesStopParams extends JsonObject {
  readonly sessionId: string;
  readonly taskId: string;
}

export interface SessionProcessSnapshot extends JsonObject {
  readonly taskId: string;
  readonly command: string;
  readonly cwd: string;
  readonly tty: boolean;
  readonly ownerId?: string;
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly status: "running" | "completed" | "failed" | "killed";
  readonly exitCode?: number;
  readonly outputTail: string;
  readonly outputBytes: number;
}

export interface SessionProcessesListResult extends JsonObject {
  readonly processes: SessionProcessSnapshot[];
}

export interface SessionProcessesStopResult extends JsonObject {
  readonly stopped: boolean;
}



export interface SessionGoalVerificationCommand extends JsonObject {
  readonly label: string;
  readonly script: string;
}

export interface SessionGoalBudget extends JsonObject {
  readonly maxRounds: number;
  readonly maxCostUsd?: number;
  readonly deadlineAt?: string;
}

export interface SessionGoalVerdict extends JsonObject {
  readonly verdict: "met" | "not_met" | "impossible" | "blocked" | "verification_failed";
  readonly reason: string;
  readonly at: string;
}

/** Wire mirror of the runtime's session goal; see docs/reference/goal.md. */
export interface SessionGoalSnapshot extends JsonObject {
  readonly id: string;
  readonly objective: string;
  readonly verification: SessionGoalVerificationCommand[];
  readonly criteria: string[];
  readonly constraints: string[];
  readonly budget: SessionGoalBudget;
  readonly status:
    | "active"
    | "paused"
    | "met"
    | "impossible"
    | "blocked"
    | "budget_exhausted"
    | "stalled"
    | "cleared";
  readonly rounds: number;
  readonly stalledRounds: number;
  readonly startedAt: string;
  readonly startCostUsd: number;
  readonly baseCommit?: string;
  readonly lastVerdict?: SessionGoalVerdict;
  readonly pauseReason?: string;
}

export interface SessionGoalSetRequest extends JsonObject {
  readonly objective: string;
  readonly verify: SessionGoalVerificationCommand[];
  readonly noVerify: boolean;
  readonly maxRounds?: number;
  readonly maxCostUsd?: number;
}

export interface SessionGoalParams extends JsonObject {
  readonly sessionId: string;
  readonly action: "get" | "set" | "clear" | "pause" | "resume";
  /** Required for `set`, rejected otherwise. */
  readonly request?: SessionGoalSetRequest;
}

export interface SessionGoalResult extends JsonObject {
  /** False when the action was refused; `message` says why and what to do. */
  readonly ok: boolean;
  /** The goal after the action; absent when the session has none. */
  readonly goal?: SessionGoalSnapshot;
  readonly message?: string;
  /** `set` only: true when the verification commands were auto-detected. */
  readonly detectedVerification?: boolean;
  /** Current session cost, so a client can show spend since the goal was set. */
  readonly sessionCostUsd?: number;
}


export interface SessionArtifactReadParams extends JsonObject {
  readonly sessionId: string;
  readonly id: string;
  readonly offset?: number;
  readonly length?: number;
}

export interface SessionArtifactReadResult extends JsonObject {
  readonly sessionId: string;
  readonly id: string;
  readonly encoding: "base64";
  readonly data: string;
  readonly size: number;
  readonly offset: number;
  readonly nextOffset: number | null;
}

export interface DisplayAttachment extends JsonObject {
  readonly id: string;
  readonly kind: "chart" | "table" | "image" | "file";
  readonly title: string;
  readonly mimeType: string;
  readonly size: number;
  readonly digest: string;
  readonly data?: JsonValue;
}

export interface SessionCancelTurnParams extends JsonObject {
  readonly sessionId: string;
  readonly reason?: string;
  readonly expectedTurnId?: string;
}

/** Protocol-1.0 request shape shipped with agenc-sdk 0.3.0. */
export interface SessionResolveToolCallLegacyParams extends JsonObject {
  readonly sessionId: string;
  /** When omitted, every eligible legacy effect in the session is reviewed. */
  readonly toolCallId?: string;
  readonly reviewer?: string;
  readonly disposition?: never;
  readonly evidenceRef?: never;
  readonly evidenceSha256?: never;
  readonly attestation?: never;
  readonly attempt?: never;
}

/**
 * Protocol 1.20: the exact recorded attempt a review settles. Core refuses a
 * missing or different record with `EFFECT_REVIEW_STALE` before appending.
 */
export interface SessionResolveToolCallAttempt extends JsonObject {
  readonly runId: string;
  readonly stepId: string;
  readonly unknownEventId: string;
  readonly unknownSequence: number;
}

/** Evidence-bearing request required for canonical durable effect records. */
export interface SessionResolveToolCallEvidenceParams extends JsonObject {
  readonly sessionId: string;
  readonly toolCallId: string;
  readonly disposition:
    "confirmed_committed" | "confirmed_no_effect" | "remains_unknown";
  readonly evidenceRef: string;
  readonly evidenceSha256: string;
  readonly reviewer?: string;
  readonly attestation?: never;
  readonly attempt?: SessionResolveToolCallAttempt;
}

/** Operator attestation; Core records the attestation as the evidence. */
export interface SessionResolveToolCallAttestationParams extends JsonObject {
  readonly sessionId: string;
  readonly toolCallId: string;
  readonly disposition:
    "confirmed_committed" | "confirmed_no_effect" | "remains_unknown";
  readonly attestation: "operator";
  readonly reviewer?: string;
  readonly evidenceRef?: never;
  readonly evidenceSha256?: never;
  readonly attempt?: SessionResolveToolCallAttempt;
}

export type SessionResolveToolCallParams =
  | SessionResolveToolCallLegacyParams
  | SessionResolveToolCallEvidenceParams
  | SessionResolveToolCallAttestationParams;

export interface PluginSettingsParams extends JsonObject {
  readonly pluginId: string;
}

export interface PluginSettingsSetParams extends PluginSettingsParams {
  readonly values: Readonly<Record<string, string | number | boolean | readonly string[]>>;
}

export interface PluginSettingOption extends JsonObject {
  readonly type: "string" | "number" | "boolean" | "directory" | "file";
  readonly title: string;
  readonly description: string;
  readonly required?: boolean;
  readonly sensitive?: boolean;
  readonly default?: string | number | boolean | readonly string[];
  readonly multiple?: boolean;
  readonly min?: number;
  readonly max?: number;
  readonly pattern?: string;
}

export interface PluginSettingsResult extends JsonObject {
  readonly pluginId: string;
  readonly schema: Readonly<Record<string, PluginSettingOption>>;
  readonly values: Readonly<Record<string, string | number | boolean | readonly string[]>>;
  readonly sensitiveSet: Readonly<Record<string, boolean>>;
  readonly needsSetup: readonly string[];
}

export interface SessionMcpServerConfig extends JsonObject {
  readonly name: string;
  readonly transport?: "stdio" | "sse" | "http" | "websocket" | "ws";
  readonly command?: string;
  readonly args?: readonly string[];
  readonly endpoint?: string;
  readonly enabled?: boolean;
  readonly required?: boolean;
  /** Session-private transport credentials; never persisted or exposed in status. */
  readonly headers?: Readonly<Record<string, string>>;
  readonly localOnly?: boolean;
  /** Native Desktop proof, bound to this endpoint and bearer capability. */
  readonly desktopAuthority?: { readonly id: string; readonly signature: string };
}

export interface SessionMcpStatusParams extends JsonObject {
  readonly sessionId: string;
  /** Opt in to the on-demand `stopped` state. Older clients receive `disconnected`. */
  readonly includeStoppedState?: boolean;
}

export interface SessionMcpAddServerParams extends JsonObject {
  readonly sessionId: string;
  readonly config: SessionMcpServerConfig;
  readonly replace?: boolean;
}

export interface MessageSendParams extends JsonObject {
  readonly sessionId: string;
  readonly content: MessageContent;
  readonly clientMessageId?: string;
  readonly ifBusy?: "reject";
  readonly metadata?: JsonObject;
  /** Protocol 1.38: the turn's tool calls wait until `session.releaseTools` names this message. */
  readonly holdToolsUntilReleased?: boolean;
}

export interface MessageStreamParams extends MessageSendParams {
  readonly streamId?: string;
}

export interface ThreadRealtimeStartParams extends JsonObject {
  readonly threadId: string;
  readonly transport?: JsonObject | null;
  readonly realtimeSessionId?: string | null;
  readonly prompt?: string | null;
  readonly outputModality: "audio" | "text";
  readonly voice?: string | null;
}

export interface ThreadRealtimeAudioChunk extends JsonObject {
  readonly data: string;
  readonly sampleRate: number;
  readonly numChannels: number;
  readonly samplesPerChannel?: number | null;
  readonly itemId?: string | null;
}

export interface ThreadRealtimeAppendAudioParams extends JsonObject {
  readonly threadId: string;
  readonly audio: ThreadRealtimeAudioChunk;
}

export interface ThreadRealtimeAppendTextParams extends JsonObject {
  readonly threadId: string;
  readonly text: string;
}

export interface ThreadRealtimeStopParams extends JsonObject {
  readonly threadId: string;
}

export interface ExitPlanApprovalPayload extends JsonObject {
  readonly action: "approve" | "revise";
  readonly mode?: "acceptEdits" | "default";
  readonly applyAllowedPrompts?: boolean;
  readonly clearContext?: boolean;
  readonly feedback?: string;
}

export interface ToolApproveParams extends JsonObject {
  readonly sessionId: string;
  readonly requestId: string;
  readonly scope?: "once" | "session" | "agent";
  /** Core runtime/src/app-server/protocol/index.ts: required for cross-provider consent. */
  readonly approvalKind?: "cross_provider_spawn";
  /**
   * Promote this approval to bypass-permissions mode for the owning daemon
   * session. This is intentionally opt-in: plain `scope: "session"` keeps its
   * existing, narrower cache semantics for semantically-equivalent calls.
   */
  readonly allowAllToolsForSession?: boolean;
  readonly exitPlan?: ExitPlanApprovalPayload;
}

export interface ToolDenyParams extends JsonObject {
  readonly sessionId: string;
  readonly requestId: string;
  readonly reason?: string;
}

export interface ToolCancelParams extends JsonObject {
  readonly sessionId: string;
  readonly requestId: string;
  readonly reason?: string;
}

export interface ElicitationRespondParams extends JsonObject {
  readonly sessionId: string;
  readonly requestId: RequestId;
  readonly kind: "request_user_input" | "mcp";
  readonly serverName?: string;
  readonly response: JsonObject;
}

export interface PermissionListParams extends JsonObject {
  readonly agentId?: string;
  readonly sessionId?: string;
}

/**
 * Core keys trust by project root: a session resolves its folder to the
 * nearest ancestor holding a project-root marker and looks that root up
 * exactly. `cwd` is an absolute path to an existing directory.
 */
export interface ProjectTrustStatusParams extends JsonObject {
  readonly cwd: string;
}

export interface ProjectTrustParams extends JsonObject {
  readonly cwd: string;
}

export interface FuzzyFileSearchParams extends JsonObject {
  readonly query: string;
  readonly roots: readonly string[];
  readonly cancellationToken?: string | null;
  /** Maximum number of results to return. The daemon accepts 1 through 1,000. */
  readonly limit?: number;
  /** Rebuild the persistent index before evaluating the query. */
  readonly refresh?: boolean;
}

export interface CommandExecTerminalSize extends JsonObject {
  readonly rows: number;
  readonly cols: number;
}

interface CommandExecStartBase extends JsonObject {
  readonly command: readonly string[];
  readonly processId?: string | null;
  readonly tty?: boolean;
  readonly streamStdin?: boolean;
  readonly streamStdoutStderr?: boolean;
  readonly outputBytesCap?: number | null;
  readonly disableOutputCap?: boolean;
  readonly disableTimeout?: boolean;
  readonly timeoutMs?: number | null;
  readonly cwd?: string | null;
  readonly env?: Readonly<Record<string, string | null>> | null;
  readonly size?: CommandExecTerminalSize | null;
}

export type CommandExecStartParams = CommandExecStartBase &
  (
    | {
        readonly permissionProfile: string;
        readonly sandboxPolicy?: null;
      }
    | {
        readonly sandboxPolicy: JsonObject;
        readonly permissionProfile?: null;
      }
  );

export interface CommandExecWriteParams extends JsonObject {
  readonly processId: string;
  readonly deltaBase64?: string | null;
  readonly closeStdin?: boolean;
}

export interface CommandExecResizeParams extends JsonObject {
  readonly processId: string;
  readonly size: CommandExecTerminalSize;
}

export interface CommandExecTerminateParams extends JsonObject {
  readonly processId: string;
}

export interface DaemonShutdownParams extends JsonObject {
  readonly instanceId: string;
}

export type EmptyParams = Record<string, never>;

export type CsvJobReviewListWireParams = CsvJobReviewListParams & {
  readonly cwd: string;
};
export type CsvJobReviewShowWireParams = CsvJobReviewShowParams & {
  readonly cwd: string;
};
export type CsvJobReviewResolveWireParams = CsvJobReviewResolveParams & {
  readonly cwd: string;
};

// Protocol 1.29 to 1.37 additions, copied from the pinned Core SDK
// (packages/agenc-sdk/src/protocol-wire.generated.ts). The method maps below
// need a shape for every listed method, including those Desktop never calls.

export interface PrintInvokeParams extends JsonObject {
  readonly invocationId: string;
  /** User argv, excluding executable and script. */
  readonly argv: readonly string[];
  readonly cwd: string;
  /** Ephemeral complete ingress snapshot, never journaled or logged. */
  readonly env: Readonly<Record<string, string>>;
  readonly caller: {
    readonly pid: number;
    readonly stdinIsTTY: boolean;
    readonly stdoutIsTTY: boolean;
    readonly stderrIsTTY: boolean;
  };
}
export type PrintInvokeResult = {
  readonly kind: "fallback";
} | {
  readonly kind: "exit";
  readonly exitCode: number;
};
export interface PrintAdmitParams extends JsonObject {
  readonly invocationId: string;
  readonly challenge: string;
}
export interface PrintAckParams extends JsonObject {
  readonly invocationId: string;
  readonly sequence: number;
}
export interface PrintCancelParams extends JsonObject {
  readonly invocationId: string;
  readonly reason: "signal" | "broken_pipe";
  readonly signal?: "SIGINT" | "SIGTERM" | "SIGHUP";
  readonly stream?: "stdout" | "stderr";
}
export interface SessionCompactParams extends JsonObject {
  readonly sessionId: string;
}
export interface SessionCompactResult extends JsonObject {
  readonly sessionId: string;
  readonly ok: boolean;
  /** The active conversation's context tokens before compaction, as the compaction measured them. */
  readonly tokensBefore?: number;
  /** The same measure of the compacted conversation. */
  readonly tokensAfter?: number;
  /** The durable compaction's rollback ID (`session.rollbackCompaction`). */
  readonly attemptId?: string;
  /** The text the TUI's /compact prints for this compaction. */
  readonly displayText?: string;
  readonly code?: string;
  readonly message?: string;
}
// Protocol 1.38 addition, copied from the pinned Core SDK
// (packages/agenc-sdk/src/protocol-wire.generated.ts).
/** `session.releaseTools`: the message, sent with `holdToolsUntilReleased`, whose turn may run its tools. */
export interface SessionReleaseToolsParams extends JsonObject {
  readonly sessionId: string;
  readonly clientMessageId: string;
}
/**
 * `session.releaseTools`. `released` is true when a held turn was waiting; a
 * release that comes first is kept for that message's turn, which then does not
 * wait.
 */
export interface SessionReleaseToolsResult extends JsonObject {
  readonly sessionId: string;
  readonly released: boolean;
}
export interface SessionTurnDiffParams extends JsonObject {
  readonly sessionId: string;
  readonly turnId: string;
  readonly path: string;
}
export interface SessionTurnDiffResult extends JsonObject {
  readonly sessionId: string;
  readonly turnId: string;
  readonly path: string;
  readonly diff?: string;
  readonly binary?: true;
  readonly diffTruncated?: true;
  readonly unavailable?: true;
  readonly note?: string;
}
export interface ElicitationPendingParams extends JsonObject {
  readonly sessionId: string;
}
export interface ElicitationPendingEntry extends JsonObject {
  readonly eventId: string;
  readonly sequence?: number;
  readonly kind: "request_user_input" | "mcp";
  readonly requestId: RequestId;
  readonly serverName?: string;
  readonly turnId: string;
}
export interface ElicitationPendingResult extends JsonObject {
  readonly sessionId: string;
  /**
   * The session event sequence the list is current at: a request event at or
   * below it that is not listed is no longer pending.
   */
  readonly asOfSequence: number;
  readonly pending: readonly ElicitationPendingEntry[];
}
export interface DaemonShutdownIfIdleParams extends JsonObject {
  readonly instanceId: string;
  /**
   * Attachments of the client that asked for the restart and follows it (a
   * TUI updating itself). Each must belong to `requesterAgentId`'s
   * conversation; every other attachment counts as a client.
   */
  readonly exemptAttachmentIds?: readonly string[];
  readonly requesterAgentId?: string;
}
export interface DaemonShutdownIfIdleResult extends JsonObject {
  /** False when work was running; the daemon keeps running. */
  readonly shuttingDown: boolean;
  readonly instanceId: string;
  /** Why the daemon is busy, when it stays up. */
  readonly reason?: string;
}

export interface AgencParamsByMethod {
  readonly "telegram.capabilities": JsonObject;
  readonly "telegram.status": JsonObject;
  readonly "telegram.configure": OwnerTelegramConfigureParams;
  readonly "telegram.start": JsonObject;
  readonly "telegram.stop": JsonObject;
  readonly "telegram.revoke": JsonObject;
  readonly "telegram.agents.list": JsonObject;
  readonly "telegram.agents.create": TelegramAgentCreateParams;
  readonly "telegram.agents.update": TelegramAgentUpdateParams;
  readonly "telegram.agents.start": { readonly agentId: string; readonly provider?: string; readonly envOverrides?: Readonly<Record<string, string>> };
  readonly "telegram.agents.stop": { readonly agentId: string };
  readonly "telegram.agents.remove": { readonly agentId: string };
  readonly "telegram.agents.pair.begin": { readonly agentId: string };
  readonly "telegram.agents.pair.confirm": { readonly agentId: string; readonly challengeId: string };
  readonly "telegram.agents.pair.cancel": { readonly agentId: string; readonly challengeId?: string };
  readonly "routine.capabilities": JsonObject;
  readonly "routine.list": JsonObject;
  readonly "routine.get": RoutineIdParams;
  readonly "routine.create": RoutineCreateParams;
  readonly "routine.update": RoutineUpdateParams;
  readonly "routine.delete": RoutineDeleteParams;
  readonly "routine.run": RoutineRunParams;
  readonly "routine.runs": RoutineRunsParams;
  readonly "routine.cancel": RoutineCancelParams;
  readonly "routine.session.prepare.respond": RoutineSessionPrepareResponse;
  readonly initialize: InitializeParams;
  readonly "request.cancel": RequestCancelParams;
  readonly "print.invoke": PrintInvokeParams;
  readonly "print.admit": PrintAdmitParams;
  readonly "print.ack": PrintAckParams;
  readonly "print.cancel": PrintCancelParams;
  readonly "session.compact": SessionCompactParams;
  readonly "session.releaseTools": SessionReleaseToolsParams;
  readonly "session.turn.diff": SessionTurnDiffParams;
  readonly "agent.create": AgentCreateParams;
  readonly "agent.list": AgentListParams;
  readonly "agent.attach": AgentAttachParams;
  readonly "agent.stop": AgentStopParams;
  readonly "agent.logs": AgentLogsParams;
  readonly "run.status": RunStatusParams;
  readonly "run.result": RunResultParams;
  readonly "run.replay": RunReplayParams;
  readonly "run.evidence": RunEvidenceParams;
  readonly "run.cancel": RunCancelParams;
  readonly "run.pause": RunPauseParams;
  readonly "run.resume": RunResumeParams;
  readonly "run.start": RunStartParams;
  readonly "csvJob.review.list": CsvJobReviewListWireParams;
  readonly "csvJob.review.show": CsvJobReviewShowWireParams;
  readonly "csvJob.review.resolve": CsvJobReviewResolveWireParams;
  readonly "session.create": SessionCreateParams;
  readonly "session.list": SessionListParams;
  readonly "session.attach": SessionAttachParams;
  readonly "session.detach": SessionDetachParams;
  readonly "session.terminate": SessionTerminateParams;
  readonly "session.clear": SessionClearParams;
  readonly "session.snapshot": SessionSnapshotParams;
  readonly "session.transcript": SessionTranscriptParams;
  readonly "session.transcript.v2": SessionTranscriptV2Params;
  readonly "session.artifact.read": SessionArtifactReadParams;
  readonly "session.processes.list": SessionProcessesListParams;
  readonly "session.processes.stop": SessionProcessesStopParams;
  readonly "session.goal": SessionGoalParams;
  readonly "session.cancelTurn": SessionCancelTurnParams;
  readonly "session.resolveToolCall": SessionResolveToolCallParams;
  readonly "session.mcp.status": SessionMcpStatusParams;
  readonly "session.mcp.addServer": SessionMcpAddServerParams;
  readonly "plugin.settings.get": PluginSettingsParams;
  readonly "plugin.settings.set": PluginSettingsSetParams;
  readonly "plugin.settings.reset": PluginSettingsParams;
  readonly "message.send": MessageSendParams;
  readonly "message.stream": MessageStreamParams;
  readonly "thread/realtime/start": ThreadRealtimeStartParams;
  readonly "thread/realtime/appendAudio": ThreadRealtimeAppendAudioParams;
  readonly "thread/realtime/appendText": ThreadRealtimeAppendTextParams;
  readonly "thread/realtime/stop": ThreadRealtimeStopParams;
  readonly "thread/realtime/listVoices": EmptyParams;
  readonly "tool.approve": ToolApproveParams;
  readonly "tool.deny": ToolDenyParams;
  readonly "tool.cancel": ToolCancelParams;
  readonly "elicitation.respond": ElicitationRespondParams;
  readonly "elicitation.pending": ElicitationPendingParams;
  readonly "permission.list": PermissionListParams;
  readonly "project.trustStatus": ProjectTrustStatusParams;
  readonly "project.trust": ProjectTrustParams;
  readonly "fs.fuzzy_search": FuzzyFileSearchParams;
  readonly "commandExec.start": CommandExecStartParams;
  readonly "commandExec.write": CommandExecWriteParams;
  readonly "commandExec.resize": CommandExecResizeParams;
  readonly "commandExec.terminate": CommandExecTerminateParams;
  readonly "health.ping": EmptyParams;
  readonly "health.ready": EmptyParams;
  readonly "health.stats": EmptyParams;
  readonly "daemon.reload": EmptyParams;
  readonly "daemon.shutdown": DaemonShutdownParams;
  readonly "daemon.shutdownIfIdle": DaemonShutdownIfIdleParams;
}

// ── Result shapes ────────────────────────────────────────────────────

export type AgentStatus = "idle" | "running" | "stopping" | "stopped" | "error";
export type AgentRunStatus =
  | "pending"
  | "running"
  | "working"
  | "paused"
  | "blocked"
  | "suspended"
  | "completed"
  | "errored"
  | "stopped";
export type SessionStatus = "idle" | "running" | "waiting" | "closed" | "error";

export interface AgentSummary extends JsonObject {
  readonly agentId: string;
  readonly agentPath?: string;
  readonly objective?: string;
  readonly status: AgentStatus;
  readonly createdAt: string;
  readonly startedAt?: string;
  readonly lastActiveAt?: string;
  readonly cwd?: string;
  readonly activeSessionIds?: readonly string[];
  readonly metadata?: JsonObject;
}

export interface SessionSummary extends JsonObject {
  readonly sessionId: string;
  readonly agentId: string;
  readonly status: SessionStatus;
  readonly createdAt: string;
  readonly lastActiveAt?: string;
  readonly cwd?: string;
  readonly metadata?: JsonObject;
  readonly activeAttachmentIds?: readonly string[];
  readonly closedAt?: string;
}

export interface InitializeResult extends JsonObject {
  readonly type: "initialized";
  readonly protocolVersion: string;
  readonly protocol: DaemonProtocolInfo;
  readonly capabilities: JsonObject;
}

export interface RequestCancelResult extends JsonObject {
  readonly requestId: RequestId;
  readonly cancelled: boolean;
  readonly reason?: string;
}

export interface AudioTranscribeResult extends JsonObject {
  readonly text: string;
  readonly model: string;
  readonly provider: "openai" | "gemini" | "local";
}

export interface AgentCreateResult extends AgentSummary {
  readonly sessionId?: string;
}

export interface AgentListResult extends JsonObject {
  readonly agents: readonly AgentSummary[];
  readonly nextCursor?: string;
}

export interface AgentAttachResult extends JsonObject {
  readonly agentId: string;
  readonly attachmentId: string;
  readonly sessionIds: readonly string[];
  readonly runtimeSessionId?: string;
  readonly sessions?: readonly SessionSummary[];
}

export interface AgentStopResult extends JsonObject {
  readonly agentId: string;
  readonly stopped: boolean;
}

export interface AgentLogSession extends JsonObject {
  readonly sessionId: string;
  readonly itemCount: number;
  readonly transcript: string;
  readonly rolloutPath?: string;
  readonly source?: string;
}

export interface AgentLogsResult extends JsonObject {
  readonly agentId: string;
  readonly transcript: string;
  readonly sessions: readonly AgentLogSession[];
  readonly toolOutputs?: readonly JsonObject[];
}

export interface RunCancelResult extends JsonObject {
  readonly runId: string;
  readonly alreadyTerminal: boolean;
  readonly cancelledRunIds: readonly string[];
  readonly closedEdgeChildIds: readonly string[];
  readonly interruptedLiveAgentIds: readonly string[];
  readonly voidedHolds: number;
}

/** Dirty-state summary of the user's checkout captured at workflow intake. */
export interface RunStartBaseDirty extends JsonObject {
  readonly dirty: boolean;
  readonly fileCount: number;
}

export interface RunStartResult extends JsonObject {
  readonly replayed?: boolean;
  readonly continuationOf?: RunWorkflowContinuation;
  readonly runId: string;
  /** Canonical digest of the frozen WorkflowSpec (the spec's durable identity). */
  readonly specDigest: string;
  /** Exact base commit recorded before any work began. */
  readonly baseCommit: string;
  readonly baseDirty: RunStartBaseDirty;
}

/** JSON-serializable mirror of a workflow step's content-addressed artifact. */
export interface RunWorkflowArtifactPointer extends JsonObject {
  readonly step: {
    readonly runId: string;
    readonly stepId: string;
    readonly parentRunId?: string;
  };
  readonly role: string;
  readonly digest: string;
  readonly bytes: number;
  readonly storagePath: string;
  readonly recordedAt: string;
}

export type RunWorkflowStepStatus =
  | "pending"
  | "running"
  | "committed"
  | "failed"
  | "cancelled"
  | "unknown_outcome"
  | "blocked";

export interface RunWorkflowStatusStep extends JsonObject {
  readonly stepId: string;
  readonly stage: string;
  readonly status: RunWorkflowStepStatus;
  readonly attempts: number;
  readonly verdict?: string;
  readonly artifacts?: readonly RunWorkflowArtifactPointer[];
}

/**
 * M5 verified-change workflow projection, present on `run.status` only for
 * runs that recorded workflow steps.
 */
export interface RunWorkflowRuntimeFailure extends JsonObject {
  readonly state: "stopped";
  readonly reason: "terminal_persistence_failed";
  readonly observedAt: string;
  readonly message: string;
  readonly worktree?: { readonly path: string; readonly branch: string };
  readonly usage?: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly totalTokens: number;
    readonly costUsd: number;
    readonly costEstimated?: boolean;
  };
}

export interface RunWorkflowContinuation extends JsonObject {
  readonly sourceRunId: string;
  readonly sourceSpecDigest: string;
  readonly sourceBaseCommit: string;
  readonly sourceHeadCommit: string;
  readonly sourceTreeHash: string;
  readonly sourcePatchDigest: string;
  readonly sourceSealDigest: string;
  readonly seriesRootRunId: string;
  readonly requestId: string;
  readonly requestDigest: string;
  /** Earlier iteration spend, including the source. Null remains unknown. */
  readonly previousCostUsd: number | null;
  readonly previousCostEstimated?: boolean;
  readonly sourceUsage: {
    readonly inputTokens: number; readonly outputTokens: number;
    readonly totalTokens: number; readonly costUsd: number;
    readonly costKnown?: boolean; readonly costEstimated?: boolean;
  } | null;
}

/** Recorded source for the Continue form. Core revalidates its Git snapshot at intake. */
export interface RunWorkflowCompletedResult extends JsonObject {
  readonly headCommit: string;
  readonly specDigest: string;
  readonly baseCommit: string;
  readonly cumulativeCostUsd: number | null;
  readonly cumulativeCostEstimated?: boolean;
}

export interface RunWorkflowStatus extends JsonObject {
  readonly continuationOf?: RunWorkflowContinuation;
  readonly completedResult?: RunWorkflowCompletedResult;
  readonly runtimeFailure?: RunWorkflowRuntimeFailure;
  readonly control?: RunWorkflowControlState;
  readonly steps: readonly RunWorkflowStatusStep[];
  readonly stopReason?: string;
}

/**
 * M5 evidence-bundle summary for `run.evidence`, present only when the run
 * has a per-run evidence ledger directory.
 */
export interface RunEvidenceBundle extends JsonObject {
  readonly recordDigest?: string;
  readonly sealed: boolean;
  readonly ledgerPath: string;
  readonly artifacts: readonly RunWorkflowArtifactPointer[];
}

export interface RunDurableRecord extends JsonObject {
  readonly objective: string;
  readonly status: string;
  readonly startedAt: string;
  readonly lastActiveAt: string;
  readonly currentSessionId?: string;
  readonly createdByClient?: string;
  readonly lastSnapshotAt?: string;
  readonly metadata?: JsonObject;
}

export interface RunStateSource extends JsonObject {
  readonly kind: "existing_state_database";
  readonly projectDir: string;
  readonly readonly: true;
}

export interface RunAdmissionSourceAvailability extends JsonObject {
  readonly jobs: boolean;
  readonly reservations: boolean;
  readonly allocations: boolean;
  readonly journal: boolean;
}

export type RunAdmissionAggregateStatus =
  | "none"
  | "queued"
  | "running"
  | "approval_required"
  | "reconciled"
  | "voided"
  | "held_unknown"
  | "provider_overrun"
  | "denied"
  | "cancelled"
  | "terminal_mixed";

export interface RunAdmissionSummary extends JsonObject {
  readonly present: boolean;
  readonly currentStatus: RunAdmissionAggregateStatus;
  readonly active: boolean;
  readonly stepCount: number;
  readonly stepStatusCounts: Readonly<Record<string, number>>;
  readonly reservationCount: number;
  readonly reservationStatusCounts: Readonly<Record<string, number>>;
  readonly openReservationCount: number;
  readonly reservedTokens: number;
  readonly reservedCostUsd: number;
  readonly actualTokens: number;
  readonly actualCostUsd: number;
  readonly costEstimated?: boolean;
  readonly unpricedActualReservationCount: number;
  readonly allocationCount: number;
  readonly usedTokens: number;
  readonly heldTokens: number;
  readonly usedCostUsd: number;
  readonly heldCostUsd: number;
  readonly providerOverrunBlockedAllocationCount: number;
  readonly fallbackCount: number;
  readonly sources: RunAdmissionSourceAvailability;
  readonly updatedAt?: string;
}

export interface RunStatusResult extends JsonObject {
  readonly runId: string;
  readonly pendingRequests?: readonly PendingToolApproval[];
  readonly status: string;
  readonly terminal: boolean;
  readonly statusSource:
    | "runtime_observation"
    | "run_terminal_result"
    | "run_lifecycle_epoch"
    | "agent_run"
    | "admission_state";
  readonly durableRun?: RunDurableRecord;
  readonly admission: RunAdmissionSummary;
  readonly source: RunStateSource;
  /** M5 workflow projection; present only for verified-change workflow runs. */
  readonly workflow?: RunWorkflowStatus;
}

export type RunTerminalOutcome =
  "completed" | "failed" | "cancelled" | "stopped" | "unknown_outcome";

export interface RunTerminalOutputAvailability extends JsonObject {
  readonly available: false;
  readonly reason: "terminal_output_not_persisted_in_existing_state";
}

export interface RunUsageTotals extends JsonObject {
  readonly costKnown?: boolean;
  readonly costEstimated?: boolean;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly costUsd: number;
}

/** Terminal output committed by M4 and readable after disconnect/restart. */
export interface RunTerminalPersistedOutput extends JsonObject {
  readonly available: true;
  readonly exitCode: number | null;
  readonly stopReason: string | null;
  readonly finalMessage: string | null;
  readonly usage: RunUsageTotals | null;
  readonly lastSequence: number | null;
}

/** Compatibility alias for code that names the unavailable branch directly. */
export type RunTerminalOutputUnavailable = RunTerminalOutputAvailability;
export type RunTerminalOutput =
  RunTerminalPersistedOutput | RunTerminalOutputAvailability;

export interface RunResultResult extends JsonObject {
  readonly runId: string;
  readonly status: string;
  readonly terminal: true;
  readonly terminalAt: string;
  readonly outcome: RunTerminalOutcome;
  readonly epoch?: number;
  readonly durableRun?: RunDurableRecord;
  readonly output: RunTerminalOutput;
  readonly source: RunStateSource;
}

export type RunJournalCategory =
  | "run"
  | "step"
  | "admission"
  | "budget"
  | "permission"
  | "approval"
  | "effect"
  | "model"
  | "artifact"
  | "cancellation"
  | "recovery"
  | "terminal"
  | "session";

/**
 * One event from the canonical append-only run journal.
 *
 * M3 admission events remain valid members of this shape; M4 workflow events
 * add a canonical category/name/payload envelope without forcing consumers to
 * understand every future event payload before they can advance a cursor.
 */
export interface RunJournalEvent extends JsonObject {
  readonly sequence: number;
  readonly eventId: string;
  readonly timestamp?: string;
  readonly runId: string;
  readonly childRunId?: string;
  readonly sessionId?: string;
  readonly stepId?: string;
  readonly category: RunJournalCategory;
  readonly kind: string;
  readonly event: string;
  readonly payload?: JsonValue;
  readonly reason?: string;
  readonly reservationId?: string;
  readonly model?: string;
  readonly provider?: string;
  readonly reservedTokens?: number;
  readonly reservedCostUsd?: number;
  readonly actualTokens?: number;
  readonly actualCostUsd?: number;
  readonly details?: JsonObject;
}

/** Source-compatible M3 admission event contract. */
export interface RunAdmissionJournalEvent extends JsonObject {
  readonly sequence: number;
  readonly eventId: string;
  readonly timestamp: string;
  readonly runId: string;
  readonly stepId: string;
  readonly kind: string;
  readonly event: string;
  readonly reason?: string;
  readonly reservationId?: string;
  readonly model?: string;
  readonly provider?: string;
  readonly reservedTokens?: number;
  readonly reservedCostUsd?: number;
  readonly actualTokens?: number;
  readonly actualCostUsd?: number;
  readonly details?: JsonObject;
}

/**
 * Event returned by the pre-M4 admission-journal compatibility reader.
 *
 * `category` is optional because SDK clients can connect to an older daemon
 * that predates the generalized M4 envelope. Every required M3 field remains
 * unchanged, so `isRunAdmissionReplayResult` restores the original
 * source-compatible event type without a cast.
 */
export interface RunAdmissionReplayEvent extends RunAdmissionJournalEvent {
  readonly category?: "admission";
  readonly payload?: JsonValue;
}

/** One event from either the canonical M4 or compatibility M3 replay source. */
export type RunReplayEvent = RunJournalEvent | RunAdmissionReplayEvent;

export interface RunReplaySourceUnavailableGap extends JsonObject {
  readonly kind: "source_unavailable";
  readonly reason:
    "execution_admission_journal_not_present" | "run_journal_not_present";
}

/** A cursor range was retired or could not be recovered contiguously. */
export interface RunReplayRetentionGap extends JsonObject {
  readonly kind: "event_gap";
  readonly runId: string;
  readonly afterSequence: number;
  readonly firstAvailableSequence: number;
  readonly reason: "retention" | "corruption_truncated" | "compaction";
}

/** The supplied cursor is beyond the canonical journal tail. */
export interface RunReplayCursorAheadGap extends JsonObject {
  readonly kind: "cursor_ahead";
  readonly runId: string;
  readonly afterSequence: number;
  readonly lastAvailableSequence: number;
  readonly reason: "cursor_ahead";
}

export type RunReplayGap =
  | RunReplayRetentionGap
  | RunReplayCursorAheadGap
  | RunReplaySourceUnavailableGap;

export interface RunJournalReplaySource extends JsonObject {
  readonly kind: "run_journal";
  readonly available: boolean;
  readonly sequenceScope: "run";
  readonly canonical: "rollout_jsonl";
  readonly projection: "thread_rollout_items";
  readonly projectDir: string;
}

export interface RunAdmissionReplaySource extends JsonObject {
  readonly kind: "execution_admission_journal";
  readonly available: boolean;
  readonly sequenceScope: "project_state_database";
  readonly projectDir: string;
}

export type RunReplaySource = RunJournalReplaySource | RunAdmissionReplaySource;

export interface RunReplayPage extends JsonObject {
  readonly runId: string;
  readonly afterSequence: number;
  readonly limit: number;
  readonly hasMore: boolean;
  readonly nextAfterSequence: number;
  readonly firstAvailableSequence?: number;
  readonly lastAvailableSequence?: number;
  readonly gap: RunReplayGap | null;
}

export interface RunJournalReplayResult extends RunReplayPage {
  readonly events: readonly RunJournalEvent[];
  readonly source: RunJournalReplaySource;
}

/** Source-compatible result for the existing M3 admission replay reader. */
export interface RunAdmissionReplayResult extends RunReplayPage {
  readonly events: readonly RunAdmissionReplayEvent[];
  readonly source: RunAdmissionReplaySource;
}

/** Discriminated by `source.kind`; M3 and M4 event contracts stay precise. */
export type RunReplayResult = RunJournalReplayResult | RunAdmissionReplayResult;

export function isRunAdmissionReplayResult(
  result: RunReplayResult,
): result is RunAdmissionReplayResult {
  return result.source.kind === "execution_admission_journal";
}

export function isRunJournalReplayResult(
  result: RunReplayResult,
): result is RunJournalReplayResult {
  return result.source.kind === "run_journal";
}

export type RunEvidenceCompleteness =
  "complete" | "partial" | "admission_source_unavailable" | "journal_gap";

export interface RunEvidenceSource extends JsonObject {
  readonly kind: "canonical_run_journal" | "existing_m3_admission_state";
  readonly projectDir: string;
  readonly admissionJournal: boolean;
  readonly workflowEvidenceIncluded: boolean;
  readonly completeness: RunEvidenceCompleteness;
}

export interface RunEvidenceCursor extends JsonObject {
  readonly afterSequence: number;
  readonly nextAfterSequence: number;
  readonly limit: number;
}

export interface RunEvidenceEventHash extends JsonObject {
  readonly sequence: number;
  readonly eventId: string;
  readonly sha256: string;
}

export interface RunEvidenceHashes extends JsonObject {
  readonly algorithm: "sha256";
  readonly runStateSha256: string;
  readonly admissionSummarySha256: string;
  readonly gapSha256: string;
  readonly eventHashes: readonly RunEvidenceEventHash[];
  readonly bundleSha256: string;
}

export interface RunEvidenceResult extends JsonObject {
  readonly runId: string;
  readonly source: RunEvidenceSource;
  readonly cursor: RunEvidenceCursor;
  readonly hasMore: boolean;
  readonly gap: RunReplayGap | null;
  readonly events: readonly RunReplayEvent[];
  readonly hashes: RunEvidenceHashes;
  /** M5 evidence-ledger summary; present only when the run has a ledger dir. */
  readonly bundle?: RunEvidenceBundle;
}

export interface SessionCreateResult extends SessionSummary {}

export interface SessionListResult extends JsonObject {
  readonly sessions: readonly SessionSummary[];
  readonly nextCursor?: string;
}

export interface SessionAttachResult extends JsonObject {
  readonly sessionId: string;
  readonly attachmentId: string;
  readonly attachedAt: string;
  readonly clientId?: string;
  readonly activeAttachmentIds: readonly string[];
}

export interface SessionDetachResult extends JsonObject {
  readonly sessionId: string;
  readonly detached: boolean;
  readonly attachmentId?: string;
  readonly remainingAttachmentIds: readonly string[];
}

export interface SessionTerminateResult extends JsonObject {
  readonly sessionId: string;
  readonly terminated: boolean;
  readonly status: "closed";
  readonly closedAt: string;
  readonly reason?: string;
}

export interface SessionClearResult extends JsonObject {
  readonly sessionId: string;
  readonly cleared: true;
  readonly clearedAt: string;
}

export interface TokenUsage extends JsonObject {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly costUsd: number;
}

export interface CacheStats extends JsonObject {
  readonly requestCount: number;
  readonly cacheReadInputTokens: number;
  readonly cacheCreationInputTokens: number;
  readonly cacheTotalInputTokens: number;
  readonly hitRate: number | null;
}

export interface SessionSnapshotResult extends JsonObject {
  readonly sessionId: string;
  readonly turnCount: number;
  readonly tokenUsage: TokenUsage;
  readonly cacheStats: CacheStats;
}

export interface SessionTranscriptMessage extends JsonObject {
  readonly role: string;
  readonly text: string;
}

export interface SessionTranscriptResult extends JsonObject {
  readonly sessionId: string;
  readonly messages: readonly SessionTranscriptMessage[];
}

export interface SessionTranscriptV2Message extends JsonObject {
  readonly messageId: string;
  readonly commitEventId: string;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly textArtifact?: { readonly id: string; readonly digest: string; readonly size: number; readonly mimeType: "text/plain" };
  readonly turnId?: string;
  readonly clientMessageId?: string;
  /** Zero only for migrated response_item rows that predate event sequencing. */
  readonly committedSequence: number;
}

export interface SessionTranscriptV2ActiveTurn extends JsonObject {
  readonly turnId: string;
  readonly clientMessageId?: string;
}

export interface SessionTranscriptV2Event extends JsonObject {
  readonly eventId: string;
  readonly committedSequence: number;
  readonly type: "token_count" | "session_usage" | "turn_failed" | "turn_aborted" | "approval_denied" | "tool_call_completed";
  readonly payload: JsonObject & {
    readonly callId?: string;
    readonly toolName?: string;
    readonly turnId?: string;
    readonly result?: string;
    readonly isError?: boolean;
    readonly displayAttachments?: readonly DisplayAttachment[];
  };
}

export interface SessionTranscriptV2Result extends JsonObject {
  readonly schemaVersion: 2;
  readonly sessionId: string;
  readonly runId: string;
  readonly historyEpoch: string;
  readonly asOfSequence: number;
  readonly messages: readonly SessionTranscriptV2Message[];
  readonly truncated?: boolean;
  readonly activeTurn?: SessionTranscriptV2ActiveTurn;
  readonly events?: readonly SessionTranscriptV2Event[];
}

export interface SessionCancelTurnResult extends JsonObject {
  readonly sessionId: string;
  readonly cancelled: boolean;
  readonly reason?: string;
  readonly activeTurnId?: string;
  readonly stale?: boolean;
}

export interface SessionResolveToolCallResult extends JsonObject {
  readonly sessionId: string;
  readonly resolved: readonly {
    readonly toolCallId: string;
    readonly toolName: string;
    readonly eventId?: string;
  }[];
  readonly remaining: number;
}

export interface SessionMcpStatusServer extends JsonObject {
  readonly name: string;
  readonly transport: "stdio" | "sse" | "http" | "websocket";
  readonly enabled: boolean;
  readonly required: boolean;
  /** `stopped` means an idle plugin server will start on the next call. */
  readonly state:
    | "connected"
    | "pending"
    | "failed"
    | "disabled"
    | "needs-auth"
    | "stopped"
    | "disconnected";
  readonly displayTarget?: string;
  readonly toolCount: number;
}

export interface SessionMcpStatusTool extends JsonObject {
  readonly serverName: string;
  readonly name: string;
}

export interface SessionMcpStatusResult extends JsonObject {
  readonly sessionId: string;
  readonly revision: number;
  readonly servers: readonly SessionMcpStatusServer[];
  readonly tools: readonly SessionMcpStatusTool[];
}

export interface SessionMcpAddServerResult extends JsonObject {
  readonly sessionId: string;
  readonly serverName: string;
  readonly success: boolean;
  readonly toolCount: number;
  readonly error?: string;
}

export interface MessageSendResult extends JsonObject {
  readonly messageId: string;
  readonly acceptedAt: string;
  readonly disposition?: "started" | "duplicate";
  /** Present for duplicate submissions so callers never guess crash outcomes. */
  readonly duplicateState?: "completed" | "incomplete";
  readonly turnId?: string;
  readonly terminal?: MessageSendTerminalResult;
}

export interface MessageSendTerminalResult extends JsonObject {
  readonly code: 0 | 1 | 130;
  readonly message?: string;
}

export interface MessageStreamResult extends MessageSendResult {
  readonly streamId: string;
}

export interface ToolDecisionResult extends JsonObject {
  readonly requestId: string;
  readonly decision: "approved" | "denied" | "cancelled";
}

export interface ElicitationRespondResult extends JsonObject {
  readonly requestId: RequestId;
  readonly resolved: boolean;
}

export interface PermissionGrant extends JsonObject {
  readonly permissionId: string;
  readonly subject: string;
  readonly action: string;
  readonly scope?: string;
  readonly grantedAt?: string;
  readonly expiresAt?: string;
}

export interface PermissionListResult extends JsonObject {
  readonly permissions: readonly PermissionGrant[];
  readonly pendingRequests?: readonly PendingToolApproval[];
}

export interface ProjectTrustStatusResult extends JsonObject {
  /** `cwd` in its canonical on-disk spelling. */
  readonly cwd: string;
  /** The root trust is keyed by: the nearest marker ancestor, else `cwd`. */
  readonly projectRoot: string;
  readonly trusted: boolean;
}

export interface ProjectTrustResult extends JsonObject {
  readonly cwd: string;
  readonly projectRoot: string;
  readonly trusted: true;
  /** Whether `projectRoot` was trusted before this call. */
  readonly alreadyTrusted: boolean;
}

export interface FuzzyFileSearchResult extends JsonObject {
  readonly root: string;
  readonly path: string;
  readonly match_type: "file" | "directory";
  readonly file_name: string;
  readonly score: number;
  readonly indices?: readonly number[];
}

export interface FuzzyFileIndexRootFreshness extends JsonObject {
  readonly root: string;
  readonly canonicalRoot: string;
  readonly generationId: number | null;
  readonly builtAt: string | null;
  readonly ageMs: number | null;
  readonly watcherStatus: "active" | "unsupported" | "failed" | "not_started";
  readonly directoryCoverage: "complete" | "nonempty_only";
  readonly lastAuditAt: string | null;
  readonly building: boolean;
  readonly stale: boolean;
  readonly degraded: boolean;
  readonly truncated: boolean;
  readonly reason: string | null;
}

export interface FuzzyFileIndexFreshness extends JsonObject {
  readonly schemaVersion: number;
  readonly stale: boolean;
  readonly degraded: boolean;
  readonly truncated: boolean;
  readonly roots: readonly FuzzyFileIndexRootFreshness[];
}

export interface FuzzyFileMatcherMetadata extends JsonObject {
  readonly quality: "optimal" | "degraded";
  readonly resourceLimited: boolean;
  readonly evaluatedCandidates: number;
  readonly totalCandidates: number;
}

export interface FuzzyFileSearchResponse extends JsonObject {
  readonly files: readonly FuzzyFileSearchResult[];
  /** Present for searches served by the persistent index. */
  readonly freshness?: FuzzyFileIndexFreshness;
  /** Present for searches served by the persistent index. */
  readonly matcher?: FuzzyFileMatcherMetadata;
}

export interface CommandExecResponse extends JsonObject {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface HealthPingResult extends JsonObject {
  readonly ok: true;
  readonly now: string;
}

export interface HealthReadyResult extends JsonObject {
  readonly ready: boolean;
  readonly uptimeMs: number;
  readonly now: string;
  /**
   * Sessions open at the daemon's last shutdown that it is still restoring.
   * The daemon answers requests while it restores them; one that names such a
   * session waits for its restore. 0 once all of them are restored. Absent
   * from daemons that restored every session before they started serving.
   */
  readonly restoringSessions?: number;
}

export interface HealthStatsResult extends JsonObject {
  readonly uptimeMs: number;
  readonly now: string;
  readonly sessions: JsonObject;
  readonly memory: JsonObject;
  readonly state?: JsonObject;
}

export interface DaemonReloadCrossProviderSettingsFailure extends JsonObject {
  readonly sessionId: string;
  /** Why, in plain words, with secrets redacted. */
  readonly reason: string;
  /**
   * Present when the read only ran out of time. It still runs once the
   * session's config is free, so such a session usually takes its settings
   * by itself.
   */
  readonly timedOut?: true;
}

export interface DaemonReloadCrossProviderSettingsResult extends JsonObject {
  /**
   * Sessions that could not read their cross-provider subagent settings
   * again, or not in time. Each keeps its earlier settings without what the
   * save took away from the daemon's settings, until a later read of its own
   * settings succeeds.
   */
  readonly failed: readonly DaemonReloadCrossProviderSettingsFailure[];
}

export interface DaemonReloadResult extends JsonObject {
  readonly reloaded: true;
  readonly configReloadedAt: string;
  readonly mcpServer: JsonObject;
  /** Present only when an open session could not take the new settings. */
  readonly crossProviderSettings?: DaemonReloadCrossProviderSettingsResult;
}

export interface DaemonShutdownResult extends JsonObject {
  readonly shuttingDown: true;
  readonly instanceId: string;
}

export interface AgencResultByMethod {
  readonly "telegram.capabilities": OwnerTelegramCapabilities;
  readonly "telegram.status": OwnerTelegramStatus;
  readonly "telegram.configure": OwnerTelegramStatus;
  readonly "telegram.start": OwnerTelegramStatus;
  readonly "telegram.stop": OwnerTelegramStatus;
  readonly "telegram.revoke": OwnerTelegramStatus;
  readonly "telegram.agents.list": { readonly agents: TelegramAgentStatus[] };
  readonly "telegram.agents.create": TelegramAgentStatus;
  readonly "telegram.agents.update": TelegramAgentStatus;
  readonly "telegram.agents.start": TelegramAgentStatus;
  readonly "telegram.agents.stop": TelegramAgentStatus;
  readonly "telegram.agents.remove": { readonly removed: true; readonly agentId: string };
  readonly "telegram.agents.pair.begin": TelegramAgentPairingResult;
  readonly "telegram.agents.pair.confirm": TelegramAgentStatus;
  readonly "telegram.agents.pair.cancel": TelegramAgentStatus;
  readonly "routine.capabilities": RoutineCapabilities;
  readonly "routine.list": RoutineListResult;
  readonly "routine.get": RoutineResult;
  readonly "routine.create": RoutineResult;
  readonly "routine.update": RoutineResult;
  readonly "routine.delete": RoutineDeleteResult;
  readonly "routine.run": RoutineRunResult;
  readonly "routine.runs": RoutineRunsResult;
  readonly "routine.cancel": RoutineRunResult;
  readonly "routine.session.prepare.respond": { readonly accepted: boolean };
  readonly initialize: InitializeResult;
  readonly "request.cancel": RequestCancelResult;
  readonly "print.invoke": PrintInvokeResult;
  readonly "print.admit": { readonly ok: true };
  readonly "print.ack": { readonly ok: true };
  readonly "print.cancel": { readonly ok: true };
  readonly "session.compact": SessionCompactResult;
  readonly "session.releaseTools": SessionReleaseToolsResult;
  readonly "session.turn.diff": SessionTurnDiffResult;
  readonly "agent.create": AgentCreateResult;
  readonly "agent.list": AgentListResult;
  readonly "agent.attach": AgentAttachResult;
  readonly "agent.stop": AgentStopResult;
  readonly "agent.logs": AgentLogsResult;
  readonly "run.status": RunStatusResult;
  readonly "run.result": RunResultResult;
  readonly "run.replay": RunReplayResult;
  readonly "run.evidence": RunEvidenceResult;
  readonly "run.cancel": RunCancelResult;
  readonly "run.pause": RunPauseResult;
  readonly "run.resume": RunResumeResult;
  readonly "run.start": RunStartResult;
  readonly "csvJob.review.list": CsvJobReviewListResult;
  readonly "csvJob.review.show": CsvJobReviewShowResult;
  readonly "csvJob.review.resolve": CsvJobReviewResolveResult;
  readonly "session.create": SessionCreateResult;
  readonly "session.list": SessionListResult;
  readonly "session.attach": SessionAttachResult;
  readonly "session.detach": SessionDetachResult;
  readonly "session.terminate": SessionTerminateResult;
  readonly "session.clear": SessionClearResult;
  readonly "session.snapshot": SessionSnapshotResult;
  readonly "session.transcript": SessionTranscriptResult;
  readonly "session.transcript.v2": SessionTranscriptV2Result;
  readonly "session.artifact.read": SessionArtifactReadResult;
  readonly "session.processes.list": SessionProcessesListResult;
  readonly "session.processes.stop": SessionProcessesStopResult;
  readonly "session.goal": SessionGoalResult;
  readonly "session.cancelTurn": SessionCancelTurnResult;
  readonly "session.resolveToolCall": SessionResolveToolCallResult;
  readonly "session.mcp.status": SessionMcpStatusResult;
  readonly "session.mcp.addServer": SessionMcpAddServerResult;
  readonly "plugin.settings.get": PluginSettingsResult;
  readonly "plugin.settings.set": PluginSettingsResult;
  readonly "plugin.settings.reset": PluginSettingsResult;
  readonly "message.send": MessageSendResult;
  readonly "message.stream": MessageStreamResult;
  readonly "thread/realtime/start": JsonObject;
  readonly "thread/realtime/appendAudio": JsonObject;
  readonly "thread/realtime/appendText": JsonObject;
  readonly "thread/realtime/stop": JsonObject;
  readonly "thread/realtime/listVoices": JsonObject;
  readonly "tool.approve": ToolDecisionResult;
  readonly "tool.deny": ToolDecisionResult;
  readonly "tool.cancel": ToolDecisionResult;
  readonly "elicitation.respond": ElicitationRespondResult;
  readonly "elicitation.pending": ElicitationPendingResult;
  readonly "permission.list": PermissionListResult;
  readonly "project.trustStatus": ProjectTrustStatusResult;
  readonly "project.trust": ProjectTrustResult;
  readonly "fs.fuzzy_search": FuzzyFileSearchResponse;
  readonly "commandExec.start": CommandExecResponse;
  readonly "commandExec.write": JsonObject;
  readonly "commandExec.resize": JsonObject;
  readonly "commandExec.terminate": JsonObject;
  readonly "health.ping": HealthPingResult;
  readonly "health.ready": HealthReadyResult;
  readonly "health.stats": HealthStatsResult;
  readonly "daemon.reload": DaemonReloadResult;
  readonly "daemon.shutdown": DaemonShutdownResult;
  readonly "daemon.shutdownIfIdle": DaemonShutdownIfIdleResult;
}

// ── Notification params ──────────────────────────────────────────────

export interface AgencEventBaseParams extends JsonObject {
  readonly sessionId: string;
  readonly eventId: string;
  readonly agentId?: string;
  readonly runId?: string;
  readonly historyEpoch?: string;
  readonly sequence?: number;
  readonly acceptedAt?: string;
  readonly turnId?: string;
  readonly clientMessageId?: string;
  readonly messageId?: string;
  readonly metadata?: JsonObject;
}

export interface EventMessageChunkParams extends AgencEventBaseParams {
  readonly streamId?: string;
  readonly delta: string;
}

export interface EventToolRequestParams extends AgencEventBaseParams {
  readonly requestId: string;
  readonly toolName: string;
  readonly turnId?: string;
  readonly input?: JsonValue;
  readonly recoveryCategory?: "idempotent" | "side-effecting" | "interactive";
}

export interface EventPermissionRequestParams extends AgencEventBaseParams {
  readonly requestId: string;
  readonly callId?: string;
  readonly kind?: "cross_provider_spawn";
  readonly crossProvider?: CrossProviderSpawnDisclosure;
  /** Set when a spawned sub-agent (or a nested one) asks through its owner. */
  readonly sourceConversationId?: string;
  readonly sourceAgentNickname?: string;
  readonly sourceAgentPath?: string;
  readonly toolName?: string;
  readonly turnId?: string;
  readonly permissions: readonly string[];
  readonly input?: JsonValue;
  readonly reason?: string;
}

/** Mirrors Core's CrossProviderSpawnDisclosure and generated SDK wire type. */
export interface CrossProviderSpawnDisclosure extends JsonObject {
  readonly kind: "cross_provider_spawn";
  readonly provider: string;
  readonly model: string;
  readonly endpoint: string;
  readonly billingSource: "byok" | "sign_in" | "managed" | "local";
  readonly taskId: string;
  readonly taskText: string;
  readonly attachments: readonly string[];
  readonly workspace: string;
  readonly sandboxMode: string;
  readonly fileReadAllowlist: readonly string[];
  readonly fileReadDenylist: readonly string[];
  readonly dataScope: "task_only" | "forked_history";
  readonly tools: "parent_filtered" | readonly string[];
  readonly network: boolean;
  readonly search: boolean;
  readonly price: { readonly inputUsdPer1K: number; readonly outputUsdPer1K: number } | "price unknown";
  readonly maxModelCalls: number | null;
  readonly futureToolResultsGoToProvider: true;
  /** Sign-in workers: says usage counts against the subscription limits. */
  readonly subscriptionUsageNote?: string;
  readonly scopeKey: string;
  readonly payloadKey: string;
  readonly denialKey: string;
}

/** Core's pending approval wire type, mirrored from protocol-wire.generated.ts. */
export interface PendingToolApproval extends JsonObject {
  readonly requestId: string;
  readonly kind?: "cross_provider_spawn";
  readonly crossProvider?: CrossProviderSpawnDisclosure;
  readonly ownerRunId: string;
  readonly sessionId: string;
  readonly sourceAgentNickname?: string;
  readonly sourceAgentPath?: string;
  readonly toolName: string;
  readonly input?: JsonObject;
  readonly turnId?: string;
  readonly reason?: string;
  readonly planContent?: string;
  readonly planFilePath?: string;
  readonly fileWritePreview?: JsonObject;
}

export interface EventUserInputRequestParams extends AgencEventBaseParams {
  readonly requestId: string;
  readonly callId: string;
  readonly turnId: string;
  readonly questions: readonly JsonObject[];
  readonly clientAction?: JsonObject;
}

export interface EventMcpElicitationRequestParams extends AgencEventBaseParams {
  readonly requestId: RequestId;
  readonly serverName: string;
  readonly turnId: string;
  readonly request: JsonObject;
}

export interface EventMcpStatusChangedParams extends JsonObject {
  readonly sessionId: string;
  readonly revision: number;
}

export interface EventAgentStatusParams extends AgencEventBaseParams {
  readonly agentId: string;
  readonly status: AgentStatus;
  readonly runStatus?: AgentRunStatus;
  readonly turnId?: string;
  readonly message?: string;
}

export interface EventSessionEventParams extends AgencEventBaseParams {
  readonly event: JsonObject & {
    readonly payload?: JsonObject & {
      /** Core 1.18 durable tool_call_completed display entries. */
      readonly displayAttachments?: readonly DisplayAttachment[];
    };
  };
}

/** Observable, non-journal sentinel emitted by bounded live-delivery buffers. */
export interface EventGapParams extends JsonObject {
  readonly type: "event_gap";
  readonly kind: "event_gap";
  readonly sessionId: string;
  readonly runId: string;
  readonly eventId?: string;
  readonly agentId?: string;
  readonly sequence?: number;
  readonly reason: "retention";
  readonly source: "background_runner_retention" | "multiplexer_retention";
  readonly retiredCount: number;
  readonly coordinatesAvailable?: boolean;
  readonly afterSequence?: number;
  readonly firstAvailableSequence?: number;
}

// ── Envelopes ────────────────────────────────────────────────────────

export interface AgencDaemonRequest<
  Method extends AgencDaemonMethod = AgencDaemonMethod,
> {
  readonly jsonrpc: typeof AGENC_SDK_JSON_RPC_VERSION;
  readonly id: RequestId;
  readonly method: Method;
  readonly params?: AgencParamsByMethod[Method];
}

export type AgencDaemonErrorCode =
  -32700 | -32600 | -32601 | -32602 | -32603 | -32000;

export interface AgencDaemonErrorObject extends JsonObject {
  readonly code: AgencDaemonErrorCode;
  readonly message: string;
  readonly data?: JsonValue;
}

export interface AgencDaemonSuccessResponse<
  Method extends AgencDaemonMethod = AgencDaemonMethod,
> {
  readonly jsonrpc: typeof AGENC_SDK_JSON_RPC_VERSION;
  readonly id: RequestId;
  readonly result: AgencResultByMethod[Method];
}

export interface AgencDaemonErrorResponse {
  readonly jsonrpc: typeof AGENC_SDK_JSON_RPC_VERSION;
  readonly id: RequestId | null;
  readonly error: AgencDaemonErrorObject;
}

export type AgencDaemonResponse<
  Method extends AgencDaemonMethod = AgencDaemonMethod,
> = AgencDaemonSuccessResponse<Method> | AgencDaemonErrorResponse;

export interface AgencDaemonNotification extends JsonObject {
  readonly jsonrpc: typeof AGENC_SDK_JSON_RPC_VERSION;
  readonly method: AgencDaemonNotificationMethod;
  readonly params: JsonObject;
}

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
