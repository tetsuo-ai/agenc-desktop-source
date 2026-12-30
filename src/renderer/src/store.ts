/** Renderer state fed by preload snapshots, daemon events, and local intent. */

import { modelRefused } from "../../shared/providerWait.js";
import { isOutsideChatId } from "../../shared/outsideAgents.js";
import { loadSessionMeta } from "./sessionMeta.js";
import { timelineEnabled } from "./timeline.js";
import { turnUsageOf } from "./turnModel.js";
import { isTimelineOnlyEvent, observedTurn, workDuration } from "./turnExtras.js";
import { useEffect, useMemo, useReducer } from "react";

import { readTurnMarks, recordTurnMark } from "./turnMarks.js";
import { readCompactionMarks, recordCompactionMark } from "./compactionMarks.js";
import {
  acceptSessionUsage,
  beginSessionUsageTurn,
  createSessionUsage,
  finishSessionUsageTurn,
  hydrateSessionUsage,
  invalidateSessionUsageObservation,
  lastSessionTurnUsage,
  observeSessionUsageCall,
  sessionSpendFromUsage,
  type LiveContextMeasurement,
  type SessionSpend,
  type SessionUsageAccounting,
} from "./sessionUsage.js";
import { recordTurnUsage } from "./usageLocal.js";

import type {
  CsvJobRef,
  IpcEvent,
  PendingElicitation,
  PendingPermission,
  PromptAdmission,
  SessionInfo,
  StateSnapshot,
  TranscriptSnapshot,
  UsageInfo,
} from "../../shared/types.js";
import {
  autoCompactionMark,
  createSessionProjection,
  isTurnBusy,
  materializeTranscript,
  reduceSessionProjection,
  turnIdentityMatches,
  type SessionProjection,
  type TranscriptItem,
} from "./sessionProjection.js";

export type { SessionTurnState, ToolItem, TranscriptItem } from "./sessionProjection.js";

export type { SessionSpend } from "./sessionUsage.js";

export interface RendererState {
  /** Transient idle answers stay out of transcripts, handovers, usage and retries. */
  readonly messageReplies?: readonly Extract<IpcEvent, { kind: "message-reply" }>[];
  readonly snapshot: StateSnapshot | null;
  readonly activeSessionId: string | null;
  readonly sessions: Readonly<Record<string, SessionProjection>>;
  /** Monotonic daemon connection generation used to re-establish observers. */
  readonly connectionGeneration: number;
  readonly usage: Readonly<Record<string, UsageInfo>>;
  readonly sessionSpend: Readonly<Record<string, SessionSpend>>;
  readonly usageAccounting: Readonly<Record<string, SessionUsageAccounting>>;
  readonly streamTicks: Readonly<Record<string, number>>;
  /**
   * The provider's own token count for each session's latest model call —
   * the real weight of its context. The chars/4 transcript estimate stays
   * as the fallback before the first call reports.
   */
  readonly liveContext: Readonly<Record<string, LiveContextMeasurement>>;
  /** Sessions whose turn finished while the user was somewhere else. */
  readonly unseenDone: Readonly<Record<string, boolean>>;
  readonly permissions: readonly PendingPermission[];
  readonly elicitations: readonly PendingElicitation[];
  readonly newSessionDialogOpen: boolean;
  readonly mySessionIds: ReadonlySet<string>;
  readonly showAllSessions: boolean;
  readonly csvJobs: readonly CsvJobRef[];
  readonly reviewsOpen: boolean;
}

export type Action =
  | { readonly type: "state"; readonly snapshot: StateSnapshot }
  | { readonly type: "ipc"; readonly event: IpcEvent; readonly receivedAt: number }
  | { readonly type: "activate"; readonly sessionId: string | null }
  | {
      readonly type: "hydrateStarted";
      readonly sessionId: string;
      readonly requestId: string;
    }
  | {
      readonly type: "hydrateSucceeded";
      readonly sessionId: string;
      readonly requestId: string;
      readonly snapshot: TranscriptSnapshot;
    }
  | {
      readonly type: "hydrateFailed";
      readonly sessionId: string;
      readonly requestId: string;
      readonly message: string;
      /** The chat look: Core closed the chat for good, and `message` is its sentence. */
      readonly closed?: true;
    }
  | {
      readonly type: "promptSubmitted";
      readonly sessionId: string;
      readonly operationId: string;
      readonly clientMessageId: string;
      readonly itemId: string;
      readonly content: string;
      readonly submittedAt: number;
      readonly retryItemId?: string;
      readonly imageAttachments?: readonly string[];
      readonly textAttachments?: readonly string[];
    }
  | {
      readonly type: "promptAdmission";
      readonly sessionId: string;
      readonly admission: PromptAdmission;
      readonly receivedAt: number;
    }
  | {
      readonly type: "promptFailed";
      readonly sessionId: string;
      readonly operationId: string;
      readonly message: string;
      readonly failedAt: number;
    }
  | {
      readonly type: "stopRequested";
      readonly sessionId: string;
      readonly operationId: string;
    }
  | {
      readonly type: "stopRejected";
      readonly sessionId: string;
      readonly operationId: string;
    }
  | {
      readonly type: "appendLocal";
      readonly sessionId: string;
      readonly items: readonly TranscriptItem[];
    }
  | { readonly type: "dialog"; readonly open: boolean }
  | { readonly type: "usage"; readonly sessionId: string; readonly usage: UsageInfo; readonly connectionGeneration?: number }
  | { readonly type: "invalidateContext"; readonly sessionId: string }
  | { readonly type: "registerMySession"; readonly sessionId: string }
  | { readonly type: "toggleShowAll" }
  | { readonly type: "toggleReviews" };

const MY_SESSIONS_KEY = "agenc-desktop:my-sessions";
const SHOW_ALL_KEY = "agenc-desktop:show-all-sessions";

function loadMySessionIds(): ReadonlySet<string> {
  try {
    const raw = window.localStorage.getItem(MY_SESSIONS_KEY);
    if (raw === null) return new Set();
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? new Set(parsed.filter((id): id is string => typeof id === "string"))
      : new Set();
  } catch {
    return new Set();
  }
}

function persistMySessionIds(ids: ReadonlySet<string>): void {
  try {
    window.localStorage.setItem(MY_SESSIONS_KEY, JSON.stringify([...ids]));
  } catch {
    // Storage unavailable: the daemon remains authoritative.
  }
}

function loadShowAll(): boolean {
  // Default to showing every session: the curated "my sessions" view only
  // engages when the user has explicitly stored "0". An absent key (fresh
  // or recovered profile) must never hide history.
  try {
    return window.localStorage.getItem(SHOW_ALL_KEY) !== "0";
  } catch {
    return true;
  }
}

/** Browser-free whole-store factory; local preferences are passed explicitly. */
export function createRendererState(
  overrides: Partial<RendererState> = {},
): RendererState {
  return {
    snapshot: null,
    activeSessionId: null,
    sessions: {},
    connectionGeneration: 0,
    usage: {},
    sessionSpend: {},
    usageAccounting: {},
    streamTicks: {},
    liveContext: {},
    unseenDone: {},
    permissions: [],
    elicitations: [],
    newSessionDialogOpen: false,
    mySessionIds: new Set(),
    showAllSessions: true,
    csvJobs: [],
    reviewsOpen: false,
    ...overrides,
  };
}

const initialState = createRendererState({
  mySessionIds: loadMySessionIds(),
  showAllSessions: loadShowAll(),
});

function getProjection(state: RendererState, sessionId: string): SessionProjection {
  return state.sessions[sessionId] ?? createSessionProjection();
}

function updateUsage(
  state: RendererState,
  sessionId: string,
  accounting: SessionUsageAccounting,
): RendererState {
  const last = lastSessionTurnUsage(accounting);
  const usage = { ...state.usage };
  if (last === undefined) delete usage[sessionId];
  else usage[sessionId] = last;
  return {
    ...state,
    usage,
    usageAccounting: { ...state.usageAccounting, [sessionId]: accounting },
    sessionSpend: { ...state.sessionSpend, [sessionId]: sessionSpendFromUsage(accounting) },
  };
}

function updateProjection(
  state: RendererState,
  sessionId: string,
  update: (current: SessionProjection) => SessionProjection,
): RendererState {
  const current = getProjection(state, sessionId);
  const next = update(current);
  if (next === current) return state;
  return { ...state, sessions: { ...state.sessions, [sessionId]: next } };
}

// Projections are immutable. UI-only updates must not sort and reconstruct
// the same history again, or invalidate Transcript's derived-item memoization.
const transcriptCache = new WeakMap<SessionProjection, readonly TranscriptItem[]>();

export function transcriptForSession(
  state: RendererState,
  sessionId: string,
): readonly TranscriptItem[] {
  const projection = getProjection(state, sessionId);
  let items = transcriptCache.get(projection);
  if (items === undefined) {
    items = materializeTranscript(projection);
    transcriptCache.set(projection, items);
  }
  return items;
}

export function sessionIsBusy(state: RendererState, sessionId: string): boolean {
  return isTurnBusy(getProjection(state, sessionId).turn);
}

export function busySessions(
  state: RendererState,
): Readonly<Record<string, boolean>> {
  const result: Record<string, boolean> = {};
  for (const [sessionId, projection] of Object.entries(state.sessions)) {
    if (isTurnBusy(projection.turn)) result[sessionId] = true;
  }
  return result;
}

/**
 * Listing records (sessions, agents, providers) carry primitive
 * fields only, so one level of comparison decides whether two are the same.
 */
export function sameFlatRecord(a: object | null, b: object | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  for (const key of keys) {
    if (!(key in right) || left[key] !== right[key]) return false;
  }
  return true;
}

/**
 * The bridge re-lists every row on any change, so a one-row change arrives
 * as fresh objects for every row. Returns `previous` itself when nothing
 * changed, and otherwise keeps each unchanged row's object so memoized
 * consumers (one sidebar row per session) skip the rows that did not move.
 */
function mergeListing<T extends object>(
  previous: readonly T[],
  next: readonly T[],
  key: (item: T) => string,
): readonly T[] {
  const byKey = new Map<string, T>();
  for (const item of previous) byKey.set(key(item), item);
  let same = previous.length === next.length;
  const merged = next.map((item, index) => {
    const prior = byKey.get(key(item));
    const kept = prior !== undefined && sameFlatRecord(prior, item) ? prior : item;
    if (kept !== previous[index]) same = false;
    return kept;
  });
  return same ? previous : merged;
}

export function rendererReducer(state: RendererState, action: Action): RendererState {
  switch (action.type) {
    case "state": {
      let next: RendererState = {
        ...state,
        snapshot: action.snapshot,
        permissions: [],
        elicitations: [],
      };
      const activeSessions = new Set(action.snapshot.activeTurns.map(turn => turn.sessionId));
      for (const [sessionId, projection] of Object.entries(state.sessions)) {
        if (activeSessions.has(sessionId)) continue;
        // A busy turn without a turn id is a send Core has not taken, whether
        // or not main reserved it yet. It is ended by its own answer or by a
        // lost connection, never by a daemon state that does not list it.
        if (isTurnBusy(projection.turn) && projection.turn.turnId === undefined) continue;
        next = updateProjection(next, sessionId, projection =>
          reduceSessionProjection(projection, { type: "turn_state", activeTurn: null }),
        );
      }
      for (const activeTurn of action.snapshot.activeTurns) {
        next = updateProjection(next, activeTurn.sessionId, (projection) =>
          reduceSessionProjection(projection, {
            type: "turn_state",
            activeTurn,
          }),
        );
      }
      /*
       * The daemon is BLOCKED on everything it lists as pending, so a
       * prompt may only be dropped when it is provably stale: this client
       * is running a DIFFERENT turn in that session. After a reload the
       * local turn identity is often gone entirely — discarding the
       * prompt then left the session locked forever with no dialog to
       * answer it.
       */
      const stillAnswerable = (identity: {
        readonly sessionId: string;
        readonly operationId?: string;
        readonly clientMessageId?: string;
        readonly turnId?: string;
      }): boolean => {
        const turn = getProjection(next, identity.sessionId).turn;
        return turnIdentityMatches(turn, identity) || !isTurnBusy(turn);
      };
      const pendingPermissions = uniqueByPendingId(
        action.snapshot.pendingPermissions,
      ).filter(permission => permission.kind === "cross_provider_spawn" || permission.subAgent !== undefined ||
        permission.restored === true || stillAnswerable(permission));
      const pendingElicitations = uniqueByPendingId(
        action.snapshot.pendingElicitations,
      ).filter(stillAnswerable);
      next = {
        ...next,
        permissions: pendingPermissions,
        elicitations: pendingElicitations,
      };
      for (const permission of pendingPermissions) {
        next = updateProjection(next, permission.sessionId, (projection) =>
          reduceSessionProjection(projection, {
            type: "permission_requested",
            pendingId: permission.pendingId,
            ...(permission.operationId !== undefined
              ? { operationId: permission.operationId }
              : {}),
            ...(permission.clientMessageId !== undefined
              ? { clientMessageId: permission.clientMessageId }
              : {}),
            ...(permission.turnId !== undefined
              ? { turnId: permission.turnId }
              : {}),
          }),
        );
      }
      for (const elicitation of pendingElicitations) {
        next = updateProjection(next, elicitation.sessionId, (projection) =>
          reduceSessionProjection(projection, {
            type: "elicitation_requested",
            pendingId: elicitation.pendingId,
            ...(elicitation.operationId !== undefined
              ? { operationId: elicitation.operationId }
              : {}),
            ...(elicitation.clientMessageId !== undefined
              ? { clientMessageId: elicitation.clientMessageId }
              : {}),
            ...(elicitation.turnId !== undefined
              ? { turnId: elicitation.turnId }
              : {}),
          }),
        );
      }
      return next;
    }
    case "dialog":
      return { ...state, newSessionDialogOpen: action.open };
    case "activate":
      return {
        ...state,
        activeSessionId: action.sessionId,
        // Entering the session is seeing it: the sidebar alarm clears.
        unseenDone:
          action.sessionId !== null && state.unseenDone[action.sessionId]
            ? Object.fromEntries(
                Object.entries(state.unseenDone).filter(
                  ([id]) => id !== action.sessionId,
                ),
              )
            : state.unseenDone,
      };
    case "hydrateStarted":
      return updateProjection(state, action.sessionId, (projection) =>
        reduceSessionProjection(projection, {
          type: "hydrate_started",
          requestId: action.requestId,
        }),
      );
    case "hydrateSucceeded": {
      const current = getProjection(state, action.sessionId);
      const marks = readTurnMarks(action.sessionId);
      const next = updateProjection(state, action.sessionId, (projection) =>
        reduceSessionProjection(projection, {
          type: "hydrate_succeeded",
          requestId: action.requestId,
          snapshot: action.snapshot,
          marks,
          // The chat look: where Core compacted by itself, for a chat opened again.
          ...(timelineEnabled() ? { compactions: readCompactionMarks(action.sessionId) } : {}),
        }),
      );
      // The chat look: an automatic compaction of the next history, held back until its snapshot,
      // is drawn only now. Its place is kept as a live one's is.
      if (timelineEnabled() && next !== state) {
        for (const held of current.hydration.buffered) {
          const mark = autoCompactionMark(getProjection(next, action.sessionId), held.envelope.event);
          if (mark !== undefined) recordCompactionMark(action.sessionId, mark);
        }
      }
      // Only the accepted request may update usage history, just like transcript rows.
      if (current.hydration.requestId !== action.requestId || next === state ||
        next.sessions[action.sessionId]?.hydration.status !== "ready") return next;
      const lastId = action.snapshot.turnResults?.at(-1)?.turnId ?? action.snapshot.entries.at(-1)?.turnId;
      const context = timelineEnabled() && !next.liveContext[action.sessionId] && lastId
        ? marks.find(mark => mark.turnId === lastId)?.timeline?.context : undefined;
      const hydrated = context?.turnId === lastId && context !== undefined
        ? { ...next, liveContext: { ...next.liveContext, [action.sessionId]: context } } : next;
      return updateUsage(hydrated, action.sessionId, hydrateSessionUsage(
        state.usageAccounting[action.sessionId] ?? createSessionUsage(), action.snapshot, marks,
      ));
    }
    case "hydrateFailed":
      return updateProjection(state, action.sessionId, (projection) =>
        reduceSessionProjection(projection, {
          type: "hydrate_failed",
          requestId: action.requestId,
          message: action.message,
          ...(action.closed === true ? { closed: true as const } : {}),
        }),
      );
    case "promptSubmitted": {
      const next = updateProjection(state, action.sessionId, (projection) =>
        reduceSessionProjection(projection, {
          type: "submit_requested",
          operationId: action.operationId,
          clientMessageId: action.clientMessageId,
          itemId: action.itemId,
          content: action.content,
          submittedAt: action.submittedAt,
          ...(action.imageAttachments?.length ? { imageAttachments: action.imageAttachments } : {}),
          ...(action.textAttachments?.length ? { textAttachments: action.textAttachments } : {}),
          ...(action.retryItemId !== undefined
            ? { retryItemId: action.retryItemId }
            : {}),
        }),
      );
      if (next === state) return state;
      return updateUsage(next, action.sessionId, beginSessionUsageTurn(
        state.usageAccounting[action.sessionId] ?? createSessionUsage(), action.operationId,
      ));
    }
    case "promptAdmission":
      return updateProjection(state, action.sessionId, (projection) =>
        reduceSessionProjection(projection, {
          type: "admission_received",
          admission: action.admission,
          receivedAt: action.receivedAt,
        }),
      );
    case "promptFailed":
      return updateProjection(state, action.sessionId, (projection) =>
        reduceSessionProjection(projection, {
          type: "admission_failed",
          operationId: action.operationId,
          message: action.message,
          failedAt: action.failedAt,
        }),
      );
    case "stopRequested":
      return updateProjection(state, action.sessionId, (projection) =>
        reduceSessionProjection(projection, {
          type: "stop_requested",
          operationId: action.operationId,
        }),
      );
    case "stopRejected":
      return updateProjection(state, action.sessionId, (projection) =>
        reduceSessionProjection(projection, {
          type: "stop_rejected",
          operationId: action.operationId,
        }),
      );
    case "appendLocal":
      return updateProjection(state, action.sessionId, (projection) =>
        reduceSessionProjection(projection, {
          type: "append_local",
          items: action.items,
        }),
      );
    case "registerMySession": {
      if (state.mySessionIds.has(action.sessionId)) return state;
      const next = new Set(state.mySessionIds);
      next.add(action.sessionId);
      persistMySessionIds(next);
      return { ...state, mySessionIds: next };
    }
    case "toggleShowAll": {
      const next = !state.showAllSessions;
      try {
        window.localStorage.setItem(SHOW_ALL_KEY, next ? "1" : "0");
      } catch {
        // Preference remains in memory for this process.
      }
      return { ...state, showAllSessions: next };
    }
    case "toggleReviews":
      return { ...state, reviewsOpen: !state.reviewsOpen };
    case "usage": {
      if (action.connectionGeneration !== undefined && action.connectionGeneration !== state.connectionGeneration) return state;
      return updateUsage(state, action.sessionId, acceptSessionUsage(
        state.usageAccounting[action.sessionId] ?? createSessionUsage(), action.usage,
        { trustWholeSession: timelineEnabled() },
      ));
    }
    case "invalidateContext": {
      const liveContext = { ...state.liveContext };
      delete liveContext[action.sessionId];
      return { ...state, liveContext };
    }
    case "ipc":
      return applyIpcEvent(state, action.event, action.receivedAt);
  }
}

function uniqueByPendingId<T extends { readonly pendingId: string }>(
  entries: readonly T[],
): readonly T[] {
  const seen = new Set<string>();
  return entries.filter((entry) => {
    if (seen.has(entry.pendingId)) return false;
    seen.add(entry.pendingId);
    return true;
  });
}

function applyIpcEvent(
  state: RendererState,
  event: IpcEvent,
  receivedAt: number,
): RendererState {
  switch (event.kind) {
    case "message-reply":
      if (event.idlePaused) {
        const keep = state.messageReplies?.filter(r => !r.idlePaused || r.sessionId !== event.sessionId) ?? [];
        return { ...state, messageReplies: event.text ? [...keep, event].slice(-40) : keep };
      }
      return { ...state, messageReplies: [...(state.messageReplies ?? []), event].slice(-40) };
    case "session-effort-applied":
      return state; // The effort hook acknowledges the submitted revision.
    case "delegation-jobs":
      return state; // delegationJobs.ts keeps the jobs.
    case "outside-turn":
      return state; // An outside agent's turn: outsideTurns.ts keeps it, never the projection.
    case "runtime-readiness":
      // Consumed only by the first-run gate. The regular app owns no copy of
      // this startup-only state.
      return state;
    case "daemon-status":
      if (state.snapshot === null) return state;
      if (
        state.snapshot.status !== "connected" &&
        event.status === "connected"
      ) {
        // An outside agent's chat (the person's own Claude Code or Codex) runs in this app, not in
        // Core: Core coming back ends none of its turns and resets none of its numbers.
        const sessions: Record<string, SessionProjection> = {};
        for (const [sessionId, projection] of Object.entries(state.sessions)) {
          sessions[sessionId] = isOutsideChatId(sessionId) ? projection : reduceSessionProjection(projection, {
            type: "connection_invalidated",
          });
        }
        const accounting = Object.entries(state.usageAccounting).map(([id, value]) =>
          [id, isOutsideChatId(id) ? value : invalidateSessionUsageObservation(value, true)] as const);
        return {
          ...state,
          connectionGeneration: state.connectionGeneration + 1,
          liveContext: Object.fromEntries(Object.entries(state.liveContext).filter(([id]) => isOutsideChatId(id))),
          usageAccounting: Object.fromEntries(accounting),
          sessionSpend: Object.fromEntries(accounting.map(([id, value]) =>
            [id, isOutsideChatId(id) ? state.sessionSpend[id] ?? sessionSpendFromUsage(value) : sessionSpendFromUsage(value)])),
          sessions,
          snapshot: {
            ...state.snapshot,
            status: event.status,
            statusDetail: event.detail,
            negotiatedProtocolVersion: event.negotiatedProtocolVersion ?? null,
            goalContinuationAvailable: event.status === "connected" && event.goalContinuationAvailable === true,
            responseDetailAvailable: event.status === "connected" && event.responseDetailAvailable === true,
            compactAvailable: event.status === "connected" && event.compactAvailable === true,
            uptimeMs: event.uptimeMs,
          },
        };
      }
      return {
        ...state,
        snapshot: {
          ...state.snapshot,
          status: event.status,
          statusDetail: event.detail,
            negotiatedProtocolVersion: event.negotiatedProtocolVersion ?? null,
            goalContinuationAvailable: event.status === "connected" && event.goalContinuationAvailable === true,
            responseDetailAvailable: event.status === "connected" && event.responseDetailAvailable === true,
            compactAvailable: event.status === "connected" && event.compactAvailable === true,
          uptimeMs: event.uptimeMs,
        },
      };
    case "providers-updated": {
      if (state.snapshot === null) return state;
      const providers = mergeListing(state.snapshot.providers, event.providers, (provider) => provider.name);
      if (
        providers === state.snapshot.providers &&
        event.defaultProvider === state.snapshot.defaultProvider &&
        event.defaultModel === state.snapshot.defaultModel
      ) {
        return state;
      }
      return {
        ...state,
        snapshot: {
          ...state.snapshot,
          providers,
          defaultProvider: event.defaultProvider,
          defaultModel: event.defaultModel,
        },
      };
    }
    case "sessions-updated": {
      if (state.snapshot === null) return state;
      const sessions = mergeListing(state.snapshot.sessions, event.sessions, (session) => session.sessionId);
      if (sessions === state.snapshot.sessions) return state;
      const messageReplies = state.messageReplies?.filter(r =>
        sessions.some(s => s.sessionId === r.sessionId && s.status !== "closed" && s.status !== "archived"));
      return { ...state, messageReplies, snapshot: { ...state.snapshot, sessions } };
    }
    case "agents-updated": {
      if (state.snapshot === null) return state;
      const agents = mergeListing(state.snapshot.agents, event.agents, (agent) => agent.agentId);
      return agents === state.snapshot.agents
        ? state
        : { ...state, snapshot: { ...state.snapshot, agents } };
    }
    case "transcript-updated": {
      const sessionId = event.snapshot.sessionId;
      if (getProjection(state, sessionId).hydration.status === "loading") return state;
      const requestId = `remote:${sessionId}:${receivedAt}`;
      return rendererReducer(rendererReducer(state, { type: "hydrateStarted", sessionId, requestId }), {
        type: "hydrateSucceeded", sessionId, requestId, snapshot: event.snapshot,
      });
    }
    case "session-observer-invalidated": {
      const liveContext = { ...state.liveContext };
      delete liveContext[event.sessionId];
      const invalidated = updateProjection(
        state,
        event.sessionId,
        (projection) =>
          reduceSessionProjection(projection, {
            type: "connection_invalidated",
          }),
      );
      return {
        ...invalidated,
        connectionGeneration: state.connectionGeneration + 1,
        liveContext,
        usageAccounting: {
          ...state.usageAccounting,
          [event.sessionId]: invalidateSessionUsageObservation(state.usageAccounting[event.sessionId] ?? createSessionUsage(), true),
        },
        sessionSpend: {
          ...state.sessionSpend,
          [event.sessionId]: sessionSpendFromUsage(invalidateSessionUsageObservation(state.usageAccounting[event.sessionId] ?? createSessionUsage(), true)),
        },
      };
    }
    case "remote-turn-idle":
      return updateProjection(state, event.sessionId, projection =>
        projection.turn.operationId === event.operationId
          ? reduceSessionProjection(projection, { type: "turn_state", activeTurn: null })
          : projection,
      );
    case "turn-state":
      if (state.messageReplies?.some(r => r.sessionId === event.turn.sessionId))
        state = { ...state, messageReplies: state.messageReplies.filter(r => r.idlePaused || r.sessionId !== event.turn.sessionId) };
      return updateProjection(state, event.turn.sessionId, (projection) =>
        reduceSessionProjection(projection, {
          type: "turn_state",
          activeTurn: event.turn,
        }),
      );
    case "turn-event": {
      // Timeline-only events (sent only with AGENC_DESKTOP_TIMELINE=1) go to
      // the turn extras (turnExtras.ts), never to the projection.
      const current = getProjection(state, event.sessionId);
      if (event.event.type === "turn_usage") {
        const { input, output } = event.event.usage;
        const turnId = event.turnId ?? current.turn.turnId;
        const previous = state.liveContext[event.sessionId];
        const matches = isTurnBusy(current.turn)
          ? turnIdentityMatches(current.turn, event) && (!current.turn.turnId || current.turn.turnId === turnId)
          : current.turn.lastOutcome?.outcome === "completed" && current.turn.lastOutcome.turnId === turnId;
        if (!turnId || !matches ||
          current.needsResync || previous?.turnId === turnId ||
          (event.event.usage.planCalls ?? 0) > 1 || input === undefined || output === undefined ||
          input < 0 || output < 0 || !Number.isSafeInteger(input + output) || input + output === 0) return state;
        // A tool-free answer can use its turn report as an estimate. A tool loop
        // counts the prompt repeatedly and needs a last-call measurement.
        const hasTool = (row: SessionProjection["overlay"][number]) => row.item.kind === "tool" &&
          (row.turnId === turnId || (event.operationId !== undefined && row.operationId === event.operationId));
        if (current.overlay.some(hasTool) || current.canonical.some(hasTool)) return state;
        const session = state.snapshot?.sessions.find(row => row.sessionId === event.sessionId);
        return { ...state, liveContext: { ...state.liveContext, [event.sessionId]: {
          promptTokens: input, totalTokens: input + output, turnId, estimated: true,
          ...(session?.model ? { model: session.model } : {}),
          ...(session?.provider ? { provider: session.provider } : {}),
        } } };
      }
      if (isTimelineOnlyEvent(event.event)) return state;
      const next = updateProjection(state, event.sessionId, (projection) =>
        reduceSessionProjection(projection, {
          type: "live_event",
          envelope: {
            event: event.event,
            ...(event.operationId !== undefined
              ? { operationId: event.operationId }
              : {}),
            ...(event.clientMessageId !== undefined
              ? { clientMessageId: event.clientMessageId }
              : {}),
            ...(event.turnId !== undefined ? { turnId: event.turnId } : {}),
          },
          receivedAt,
          // The chat look keeps what a compaction took out of Core's transcript.
          ...(event.event.type === "history_reset" && timelineEnabled() ? { keepEarlier: true } : {}),
        }),
      );
      if (event.event.type === "context_compacted" && next !== state && timelineEnabled()) {
        // The chat look: Core's transcript says nothing of an automatic compaction, so the
        // app remembers where its line went, for a chat opened again.
        const mark = autoCompactionMark(getProjection(next, event.sessionId), event.event);
        if (mark !== undefined) recordCompactionMark(event.sessionId, mark);
      }
      if (event.event.type === "context_usage") {
        const acceptedProjection = getProjection(next, event.sessionId);
        // Context and call counts obey the same turn/epoch acceptance as the transcript.
        if (next === state ||
          (event.event.eventId !== undefined && current.eventFingerprints[event.event.eventId] !== undefined) ||
          (event.event.eventId !== undefined && acceptedProjection.eventFingerprints[event.event.eventId] === undefined) ||
          (event.event.sequence !== undefined && current.snapshotCursor !== undefined && event.event.sequence <= current.snapshotCursor) ||
          (event.turnId !== undefined && current.turn.lastOutcome?.turnId === event.turnId && !isTurnBusy(current.turn)) ||
          (event.event.runId !== undefined && current.runId !== undefined && event.event.runId !== current.runId) ||
          (event.event.historyEpoch !== undefined && current.historyEpoch !== undefined && event.event.historyEpoch !== current.historyEpoch) ||
          !turnIdentityMatches(acceptedProjection.turn, event)) return next;
        const measurement = event.event;
        const previousMeasurement = state.liveContext[event.sessionId];
        if (measurement.sequence !== undefined && previousMeasurement?.sequence !== undefined &&
          measurement.sequence <= previousMeasurement.sequence) return next;
        if (measurement.totalTokens === 0 ||
          ![measurement.promptTokens, measurement.totalTokens,
            measurement.cachedInputTokens ?? 0, measurement.cacheCreationInputTokens ?? 0,
          ].every((value) => Number.isFinite(value) && value >= 0)) {
          return updateUsage(next, event.sessionId, invalidateSessionUsageObservation(
            state.usageAccounting[event.sessionId] ?? createSessionUsage(),
          ));
        }
        const withUsage = updateUsage(next, event.sessionId, observeSessionUsageCall(
          state.usageAccounting[event.sessionId] ?? createSessionUsage(),
          event.turnId ?? event.event.turnId ?? current.turn.turnId ?? event.operationId,
          event.event,
        ));
        return {
          ...withUsage,
          liveContext: {
            ...withUsage.liveContext,
            [event.sessionId]: { ...measurement, ...(event.turnId ? { turnId: event.turnId } : {}) },
          },
          // The gauges re-render on the same tick the stream uses, so the
          // orb and the panel move the moment the provider reports.
          streamTicks: {
            ...next.streamTicks,
            [event.sessionId]: (next.streamTicks[event.sessionId] ?? 0) + 1,
          },
        };
      }
      if (event.event.type === "history_reset" || event.event.type === "gap") {
        if (next === state) return state;
        const liveContext = { ...next.liveContext };
        delete liveContext[event.sessionId];
        return { ...next, liveContext, usageAccounting: {
          ...next.usageAccounting,
          [event.sessionId]: invalidateSessionUsageObservation(next.usageAccounting[event.sessionId] ?? createSessionUsage()),
        } };
      }
      return event.event.type === "text" || event.event.type === "text_delta"
        ? {
            ...next,
            streamTicks: {
              ...next.streamTicks,
              [event.sessionId]: (next.streamTicks[event.sessionId] ?? 0) + 1,
            },
          }
        : next;
    }
    case "turn-result": {
      const current = getProjection(state, event.sessionId);
      const previousAccounting = state.usageAccounting[event.sessionId] ?? createSessionUsage();
      const accounting = finishSessionUsageTurn(
        previousAccounting,
        event.turnId ?? event.operationId ?? current.turn.turnId ?? `legacy:${receivedAt}`,
        event.operationId,
        event.result.usage,
        current.appliedCursor,
        { trustWholeSession: timelineEnabled() },
      );
      const turnUsage = lastSessionTurnUsage(accounting);
      const { usage: _cumulative, ...resultWithoutUsage } = event.result;
      const projection = reduceSessionProjection(current, {
        type: "turn_result",
        result: { ...resultWithoutUsage, ...(turnUsage !== undefined ? { usage: turnUsage } : {}) },
        ...(event.operationId !== undefined
          ? { operationId: event.operationId }
          : {}),
        ...(event.turnId !== undefined ? { turnId: event.turnId } : {}),
        receivedAt,
      });
      if (projection === current) {
        // A racing hydrate may already have projected the same durable terminal.
        // It must not prevent its newer cumulative snapshot from being accepted.
        const knownTurn = event.turnId !== undefined && previousAccounting.turns[event.turnId]?.completed;
        if (!knownTurn || accounting === previousAccounting) return state;
      }
      /*
       * Remember the timing before it goes. The marker itself is an
       * ephemeral overlay row and history carries nothing about a turn, so
       * without this a reopened session shows every turn untimed.
       */
      if (event.turnId !== undefined) {
        const placed = projection.overlay.find(
          (entry) =>
            entry.item.kind === "turn-result" && entry.turnId === event.turnId,
        );
        const item = placed?.item;
        if (placed !== undefined && item?.kind === "turn-result") {
          const sequence = placed.orderAfterSequence ?? placed.sequence;
          if (sequence !== undefined) {
            const timeline = timelineEnabled();
            const extra = timeline ? observedTurn(event.sessionId, event.turnId) : undefined;
            const duration = workDuration(extra, item.durationMs);
            const context = state.liveContext[event.sessionId];
            const problem = extra?.providerWait?.capped ? "paused" :
              extra?.error && modelRefused(extra.error.message) ? "refused" : undefined;
            const model = problem && (extra?.providerWait?.model ?? loadSessionMeta()[event.sessionId]?.model ??
              state.snapshot?.sessions.find(session => session.sessionId === event.sessionId)?.model);
            recordTurnMark(event.sessionId, {
              ...(timeline ? { timeline: {
                usage: turnUsageOf(extra, item),
                ...(problem ? { recovery: { kind: problem, ...(model ? { model } : {}) } } : {}),
                ...(duration !== undefined ? { durationMs: duration } : {}),
                ...(context?.turnId === event.turnId ? { context } : {}),
              } } : {}),
              turnId: event.turnId,
              sequence,
              ok: item.ok,
              ...(item.stopReason !== undefined
                ? { stopReason: item.stopReason }
                : {}),
              ...(item.durationMs !== undefined
                ? { durationMs: item.durationMs }
                : {}),
              ...(item.usage !== undefined ? { usage: item.usage } : {}),
            });
          }
        }
      }
      if (turnUsage !== undefined && accounting !== previousAccounting &&
        (previousAccounting.baseline !== undefined || previousAccounting.observationsComplete === true) &&
        event.operationId === previousAccounting.activeOperationId) {
        // Unknown history is never relabelled with the currently selected model.
        const turnId = accounting.latestTurnId;
        const record = turnId === undefined ? undefined : accounting.turns[turnId];
        const models = Object.values(record?.calls ?? {});
        const first = models[0];
        const fullyAttributed = first !== undefined &&
          models.every((call) => call.provider === first.provider && call.model === first.model) &&
          models.reduce((sum, call) => sum + call.totalTokens, 0) === turnUsage.totalTokens;
        recordTurnUsage(turnUsage, fullyAttributed ? first.provider : "unknown",
          fullyAttributed ? first.model : "unknown", `${event.sessionId}:${turnId}`);
      }
      return updateUsage({
        ...state,
        // A turn that ends off-screen arms the sidebar alarm for its row.
        unseenDone:
          event.sessionId !== state.activeSessionId &&
            (projection !== current || (event.operationId !== undefined && event.operationId === previousAccounting.activeOperationId))
            ? { ...state.unseenDone, [event.sessionId]: true }
            : state.unseenDone,
        sessions: { ...state.sessions, [event.sessionId]: projection },
      }, event.sessionId, accounting);
    }
    case "turn-error":
      return updateProjection(state, event.sessionId, (projection) =>
        reduceSessionProjection(projection, {
          type: "turn_error",
          message: event.message,
          ...(event.retryable !== undefined ? { retryable: event.retryable } : {}),
          ...(event.operationId !== undefined
            ? { operationId: event.operationId }
            : {}),
          ...(event.clientMessageId !== undefined
            ? { clientMessageId: event.clientMessageId }
            : {}),
          ...(event.turnId !== undefined ? { turnId: event.turnId } : {}),
          ...(event.eventId !== undefined ? { eventId: event.eventId } : {}),
          receivedAt,
        }),
      );
    case "permission-request": {
      // A sub-agent's request belongs to no local turn: an async child can
      // still be asking after its parent's turn ended. A card restored from
      // Core's pending listing has lost its turn with the old connection.
      // A Goal run's request never had one: the run narrates into a chat
      // that takes no turn. Dropping any of these here would leave the
      // asker blocked with no card; Core's decision retires it.
      if (
        event.permission.kind !== "cross_provider_spawn" &&
        event.permission.subAgent === undefined &&
        event.permission.goalRun === undefined &&
        event.permission.restored !== true &&
        !turnIdentityMatches(
          getProjection(state, event.permission.sessionId).turn,
          event.permission,
        )
      ) {
        return state;
      }
      const withProjection = updateProjection(
        state,
        event.permission.sessionId,
        (projection) =>
          reduceSessionProjection(projection, {
            type: "permission_requested",
            pendingId: event.permission.pendingId,
            ...(event.permission.operationId !== undefined
              ? { operationId: event.permission.operationId }
              : {}),
            ...(event.permission.clientMessageId !== undefined
              ? { clientMessageId: event.permission.clientMessageId }
              : {}),
            ...(event.permission.turnId !== undefined
              ? { turnId: event.permission.turnId }
              : {}),
          }),
      );
      if (
        withProjection.permissions.some(
          (permission) => permission.pendingId === event.permission.pendingId,
        )
      ) {
        return withProjection;
      }
      return {
        ...withProjection,
        permissions: [...withProjection.permissions, event.permission],
      };
    }
    case "permission-resolved": {
      const pending = state.permissions.find(
        (permission) => permission.pendingId === event.pendingId,
      );
      let next = state;
      const sessionIds =
        pending === undefined ? Object.keys(state.sessions) : [pending.sessionId];
      for (const sessionId of sessionIds) {
        next = updateProjection(next, sessionId, (projection) =>
          reduceSessionProjection(projection, {
            type: "permission_resolved",
            pendingId: event.pendingId,
            ...(pending?.operationId !== undefined
              ? { operationId: pending.operationId }
              : {}),
            ...(pending?.clientMessageId !== undefined
              ? { clientMessageId: pending.clientMessageId }
              : {}),
            ...(pending?.turnId !== undefined ? { turnId: pending.turnId } : {}),
          }),
        );
      }
      return {
        ...next,
        permissions: next.permissions.filter(
          (permission) => permission.pendingId !== event.pendingId,
        ),
      };
    }
    case "permission-response-error":
      return {
        ...state,
        permissions: state.permissions.map(permission => permission.pendingId === event.pendingId
          ? { ...permission, responseError: event.message } : permission),
      };
    case "elicitation-request": {
      if (
        !turnIdentityMatches(
          getProjection(state, event.elicitation.sessionId).turn,
          event.elicitation,
        )
      ) {
        return state;
      }
      const withProjection = updateProjection(
        state,
        event.elicitation.sessionId,
        (projection) =>
          reduceSessionProjection(projection, {
            type: "elicitation_requested",
            pendingId: event.elicitation.pendingId,
            ...(event.elicitation.operationId !== undefined
              ? { operationId: event.elicitation.operationId }
              : {}),
            ...(event.elicitation.clientMessageId !== undefined
              ? { clientMessageId: event.elicitation.clientMessageId }
              : {}),
            ...(event.elicitation.turnId !== undefined
              ? { turnId: event.elicitation.turnId }
              : {}),
          }),
      );
      if (
        withProjection.elicitations.some(
          (elicitation) => elicitation.pendingId === event.elicitation.pendingId,
        )
      ) {
        return withProjection;
      }
      return {
        ...withProjection,
        elicitations: [...withProjection.elicitations, event.elicitation],
      };
    }
    case "elicitation-resolved": {
      const pending = state.elicitations.find(
        (elicitation) => elicitation.pendingId === event.pendingId,
      );
      let next = state;
      const sessionIds =
        pending === undefined ? Object.keys(state.sessions) : [pending.sessionId];
      for (const sessionId of sessionIds) {
        next = updateProjection(next, sessionId, (projection) =>
          reduceSessionProjection(projection, {
            type: "elicitation_resolved",
            pendingId: event.pendingId,
            ...(pending?.operationId !== undefined
              ? { operationId: pending.operationId }
              : {}),
            ...(pending?.clientMessageId !== undefined
              ? { clientMessageId: pending.clientMessageId }
              : {}),
            ...(pending?.turnId !== undefined ? { turnId: pending.turnId } : {}),
          }),
        );
      }
      return {
        ...next,
        elicitations: next.elicitations.filter(
          (elicitation) => elicitation.pendingId !== event.pendingId,
        ),
      };
    }
    case "csv-jobs-updated":
      return { ...state, csvJobs: event.jobs };
    case "routine-updated":
      // The routines surface owns its daemon inventory and invalidation reloads.
      return state;
    case "project-trusted":
      // Shown once as a notice; nothing in the transcript state changes.
      return state;
  }
}

export function uid(): string {
  return globalThis.crypto.randomUUID();
}

export function formatCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
}

export function sessionLabel(session: SessionInfo): string {
  if (session.cwd !== undefined && session.cwd.length > 0) {
    return session.cwd.split("/").filter(Boolean).pop() ?? session.cwd;
  }
  return session.sessionId.slice(0, 8);
}

/** Boots the renderer store: initial snapshot plus one event subscription. */
export function useRendererStore(): [RendererState, React.Dispatch<Action>] {
  const [state, dispatch] = useReducer(rendererReducer, initialState);

  useEffect(() => {
    let snapshotReady = false;
    const buffered: { readonly event: IpcEvent; readonly receivedAt: number }[] = [];
    const unsubscribe = window.agenc.onEvent((event) => {
      const receivedAt = Date.now();
      if (!snapshotReady) {
        buffered.push({ event, receivedAt });
        return;
      }
      dispatch({ type: "ipc", event, receivedAt });
    });
    void window.agenc.getState().then((snapshot) => {
      dispatch({ type: "state", snapshot });
      for (const entry of buffered.splice(0)) {
        dispatch({ type: "ipc", ...entry });
      }
      snapshotReady = true;
    });
    void window.agenc.csvJobs().then((jobs) => {
      dispatch({
        type: "ipc",
        event: { kind: "csv-jobs-updated", jobs },
        receivedAt: Date.now(),
      });
    });
    return unsubscribe;
  }, []);

  return useMemo(() => [state, dispatch] as const, [state]);
}
