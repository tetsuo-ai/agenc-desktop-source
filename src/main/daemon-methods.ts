/**
 * Wire names of the daemon JSON-RPC methods the bridge sends.
 *
 * daemon.ts refers to these instead of spelling method names inline, so
 * tests/protocol-contract-drift.test.ts can check the whole surface against
 * the generated registry (src/vendor/agenc-sdk/protocol.contract.generated.ts)
 * and name the drift when core's pinned schema moves.
 */

import type { GeneratedDaemonMethod } from "../vendor/agenc-sdk/protocol.contract.generated.js";

/** Public methods. Every value must be in the pinned schema; tsc enforces it. */
export const DAEMON_METHOD = {
  agentCreate: "agent.create",
  daemonReload: "daemon.reload",
  daemonShutdown: "daemon.shutdown",
  elicitationRespond: "elicitation.respond",
  healthReady: "health.ready",
  messageSend: "message.send",
  pluginSettingsGet: "plugin.settings.get",
  pluginSettingsReset: "plugin.settings.reset",
  pluginSettingsSet: "plugin.settings.set",
  projectTrust: "project.trust",
  projectTrustStatus: "project.trustStatus",
  runCancel: "run.cancel",
  runPause: "run.pause",
  runResume: "run.resume",
  runEvidence: "run.evidence",
  runResult: "run.result",
  runStart: "run.start",
  runStatus: "run.status",
  routineSessionPrepareRespond: "routine.session.prepare.respond",
  sessionArtifactRead: "session.artifact.read",
  sessionCancelTurn: "session.cancelTurn",
  // Compact (timeline switch): the TUI's /compact for one idle session, public
  // from Core protocol 1.37. Sent only when Core advertised it in daemon.methods.
  sessionCompact: "session.compact",
  sessionList: "session.list",
  sessionMcpAddServer: "session.mcp.addServer",
  sessionResolveToolCall: "session.resolveToolCall",
  sessionSnapshot: "session.snapshot",
  sessionTerminate: "session.terminate",
  sessionTranscript: "session.transcript",
  sessionTranscriptV2: "session.transcript.v2",
  toolApprove: "tool.approve",
  toolDeny: "tool.deny",
} as const satisfies Record<string, GeneratedDaemonMethod>;

/**
 * Methods the bridge sends that the pinned public schema does not list. They
 * stay apart from DAEMON_METHOD so the gap is visible at every call site. The
 * drift test fails if one of them turns up in the public registry; move it to
 * DAEMON_METHOD then.
 */
export const NON_PUBLIC_DAEMON_METHOD = {
  sessionApplyConfig: "session.applyConfig",
  // Internal core methods (AGENC_DAEMON_INTERNAL_METHODS in core's
  // runtime/src/app-server/protocol/index.ts at the pinned commit). They
  // change a live session's model or permission mode; see AGENTS.md.
  sessionSetModel: "session.setModel",
  sessionSetPermissionMode: "session.setPermissionMode",
  // Rollback (timeline switch): takes a live session's history back to before
  // one of its prompts, the seam behind the TUI's rewind.
  sessionRewindConversation: "session.rewindConversationToMessage",
  // Not in core at the pinned commit. Voice-note transcription; a daemon
  // without it answers "unknown daemon method" and transcribeAudio surfaces
  // that error to the user.
  audioTranscribe: "audio.transcribe",
} as const;

/** Client capability, not a daemon request method. */
export const DAEMON_CLIENT_CAPABILITY = { routineSessionPrepare: "routine.session.prepare.v1" } as const;
