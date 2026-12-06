import { DAEMON_METHOD } from "./daemon-methods.js";

/**
 * Timeline (AGENC_DESKTOP_TIMELINE=1): the six opt-in Core capabilities the
 * timeline reads (Core runtime/docs/timeline-core-contract.md).
 *
 * They are asked for in the turn connection's existing `initialize`, and a
 * request field is added only when Core said it has the capability. Core
 * that does not know them (0.19.37 and older) answers without them, and
 * Desktop then sends exactly what it sent before. Branch on capabilities,
 * never on version strings.
 */

export const TIMELINE_CAPABILITY = {
  failure: "turn.failure.v1",
  usage: "turn.usage.v1",
  tools: "transcript.tools.v3",
  plans: "transcript.plans.v3",
  progress: "tool.progress.shell.v1",
  changes: "turn.changes.v1",
} as const;

export function timelineSwitchOn(): boolean {
  return process.env.AGENC_DESKTOP_TIMELINE === "1";
}

/**
 * The chat look offers Compact on a turn that failed because the conversation
 * no longer fits, so Core leaves its own advice out of that failure for this
 * connection's turns. A Core without `session.compact` ignores it.
 */
export const COMPACT_ACTION_CAPABILITY = "turn.advice.compactAction.v1";

/**
 * What the turn connection asks for in `initialize`. The transcript
 * capabilities need no ask: a v3 request is enough. Empty with the switch off.
 */
export function timelineClientCapabilities(on = timelineSwitchOn()): Readonly<Record<string, true>> {
  if (!on) return {};
  return {
    [TIMELINE_CAPABILITY.failure]: true,
    [TIMELINE_CAPABILITY.usage]: true,
    [TIMELINE_CAPABILITY.progress]: true,
    [TIMELINE_CAPABILITY.changes]: true,
    [COMPACT_ACTION_CAPABILITY]: true,
  };
}

/** Whether the chat look can offer Compact: the switch is on and Core advertised `session.compact`. */
export function compactSupported(capabilities: unknown, on = timelineSwitchOn()): boolean {
  if (!on || capabilities === null || typeof capabilities !== "object") return false;
  const methods = (capabilities as Record<string, unknown>)["daemon.methods"];
  return methods !== null && typeof methods === "object" && !Array.isArray(methods)
    && (methods as Record<string, unknown>)[DAEMON_METHOD.sessionCompact] === true;
}

type ServerCapabilities = Readonly<Record<string, unknown>> | undefined | null;

function has(capabilities: ServerCapabilities, name: string): boolean {
  return capabilities !== undefined && capabilities !== null && capabilities[name] === true;
}

export interface TimelineSupport {
  readonly failure: boolean;
  readonly usage: boolean;
  readonly tools: boolean;
  readonly plans: boolean;
  readonly progress: boolean;
  readonly changes: boolean;
}

export const NO_TIMELINE_SUPPORT: TimelineSupport = {
  failure: false, usage: false, tools: false, plans: false, progress: false, changes: false,
};

/** What this Core advertised, read from the `initialize` answer. All false with the switch off. */
export function timelineSupport(capabilities: ServerCapabilities, on = timelineSwitchOn()): TimelineSupport {
  if (!on) return NO_TIMELINE_SUPPORT;
  return {
    failure: has(capabilities, TIMELINE_CAPABILITY.failure),
    usage: has(capabilities, TIMELINE_CAPABILITY.usage),
    tools: has(capabilities, TIMELINE_CAPABILITY.tools),
    plans: has(capabilities, TIMELINE_CAPABILITY.plans),
    progress: has(capabilities, TIMELINE_CAPABILITY.progress),
    changes: has(capabilities, TIMELINE_CAPABILITY.changes),
  };
}

/**
 * Fields added to `message.send`: live shell output for open command steps
 * and the per-turn change list. The diff text is not asked for here; it is
 * read for one file when the person opens it (see turnChangesDiff).
 */
export function timelinePromptFields(support: TimelineSupport): {
  readonly includeToolProgress?: true;
  readonly turnChanges?: { readonly includeDiff: boolean };
} {
  return {
    ...(support.progress ? { includeToolProgress: true as const } : {}),
    ...(support.changes ? { turnChanges: { includeDiff: true } } : {}),
  };
}

/** `session.transcript.v2` params: schema 3 only when Core advertised it. */
export function timelineTranscriptParams(sessionId: string, support: TimelineSupport): {
  readonly sessionId: string;
  readonly schemaVersion?: 3;
} {
  return support.tools || support.plans ? { sessionId, schemaVersion: 3 } : { sessionId };
}
