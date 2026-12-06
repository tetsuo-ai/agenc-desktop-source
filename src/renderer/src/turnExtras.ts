import { modelRefused, providerMadeProgress, type ProviderWait } from "../../shared/providerWait.js";
/**
 * Timeline (AGENC_DESKTOP_TIMELINE=1): what a turn's drawing needs that the
 * transcript projection does not keep. Core's thinking, plan items, a running
 * tool's live output and wall time, each model call's reported tokens, the
 * cumulative usage at each turn end and the turn error's code.
 *
 * It lives beside the projection, never in it: the projection stays the one
 * owner of text merging, and with the switch off nothing here runs.
 *
 * Pure reducer plus a small module store the renderer subscribes to.
 */

import { useSyncExternalStore } from "react";

import type {
  IpcEvent,
  TranscriptSnapshot,
  TranscriptTimelineTurn,
  TurnChangesInfo,
  TurnUsageReport,
  UiTurnEvent,
  UsageInfo,
} from "../../shared/types.js";
import { keptWorkBesideTimeline, keptWorkFor, type KeptTurnWork } from "../../shared/coreTurnWork.js";
import { keptCalls, type ToolItem } from "./sessionProjection.js";

/** Live command output kept per step (DESIGN.md 3.1). */
export const STEP_OUTPUT_CAP = 64_000;
/** Thinking text kept per turn. */
export const REASONING_CAP = 64_000;

export interface ReasoningBlock {
  readonly text: string;
  readonly redacted: boolean;
  /** Tool calls the turn had made when this block began: where it sits. */
  readonly afterTools: number;
}

export interface PlanItemExtra {
  readonly id: string;
  readonly title?: string;
  readonly text: string;
  readonly done: boolean;
}

export interface ReportedCalls {
  readonly count: number;
  readonly input: number;
  readonly output: number;
  readonly cached: number;
  readonly reasoning: number;
  readonly provider?: string;
}

export interface TurnExtra {
  readonly key: string;
  readonly turnId?: string;
  readonly operationId?: string;
  readonly toolCalls: number;
  readonly reasoning: readonly ReasoningBlock[];
  readonly plans: readonly PlanItemExtra[];
  readonly calls?: ReportedCalls;
  /** Cumulative session usage Core reported at this turn's end. */
  readonly cumulative?: UsageInfo;
  /** The cumulative usage at the previous turn end this app saw. */
  readonly previous?: UsageInfo;
  readonly error?: { readonly code?: string; readonly retryable?: boolean; readonly message: string };
  /** The provider's own words when the model phase threw (stream_failed): what a failed turn says. */
  readonly failure?: string;
  /** Core's turn_failed code for that failure, such as compact_failed. */
  readonly failureCode?: string;
  /** Core's own count for this turn (turn.usage.v1). */
  readonly coreUsage?: TurnUsageReport;
  /** Core's workspace snapshot of this turn (turn.changes.v1). */
  readonly changes?: TurnChangesInfo;
  /** Core's advice on this failed turn (turn.failure.v1). */
  readonly advice?: { readonly retryable: boolean; readonly sessionUsable: boolean; readonly code?: string };
  readonly startedAt?: number;
  readonly endedAt?: number;
  readonly admittedAt?: number;
  /** The saved work already spans a live resume. */
  readonly resumed?: true;
  readonly waitingSince?: number;
  readonly waitedMs?: number;
  readonly providerWait?: ProviderWait;
}

export interface ToolExtra {
  readonly durationMs?: number;
  readonly output?: string;
  readonly outputDropped?: boolean;
}

export interface SessionExtras {
  readonly turns: Readonly<Record<string, TurnExtra>>;
  /** turnId and operationId both lead to the record's key. */
  readonly alias: Readonly<Record<string, string>>;
  readonly tools: Readonly<Record<string, ToolExtra>>;
  readonly lastCumulative?: UsageInfo;
  /** Replay of finished work absent from Core, separate so a newer snapshot can replace it. */
  readonly history?: SessionExtras;
  /**
   * A reopened chat's turns from Core's schema 3 transcript (steps, plan,
   * to-dos), by turn id. Absent unless the switch is on and Core has them.
   */
  readonly snapshot?: Readonly<Record<string, SnapshotTurn>>;
}

/** One reopened turn: Core's record, and its steps as tool items. */
export interface SnapshotTurn {
  readonly turn: TranscriptTimelineTurn;
  /** Made once per snapshot, so the turn model's cache keeps working. */
  readonly steps: readonly ToolItem[];
  /** Which kept record of this app filled the steps, if one did. */
  readonly kept?: string;
  /**
   * A watched turn's messages by id, with how many of the row's calls came
   * before each one's first words live (`notePlaces`). Core commits a note
   * after the calls it requested, and the row's calls carry no position.
   */
  readonly notesAfter?: ReadonlyMap<string, number>;
}

export const EMPTY_EXTRAS: SessionExtras = { turns: {}, alias: {}, tools: {} };

export type ExtrasState = Readonly<Record<string, SessionExtras>>;

const TIMELINE_EVENTS = new Set<UiTurnEvent["type"]>([
  "reasoning",
  "plan_update",
  "tool_output",
  "provider_wait",
  "turn_usage",
  "turn_changes",
  "turn_advice",
]);

/** Events only the timeline reads; the projection never sees them. */
export function isTimelineOnlyEvent(event: UiTurnEvent): boolean {
  return TIMELINE_EVENTS.has(event.type);
}

function turnRecord(
  session: SessionExtras,
  ids: { readonly turnId?: string; readonly operationId?: string },
  at: number,
): { readonly session: SessionExtras; readonly record: TurnExtra } {
  const known =
    (ids.operationId !== undefined ? session.alias[ids.operationId] : undefined) ??
    (ids.turnId !== undefined ? session.alias[ids.turnId] : undefined);
  const key = known ?? ids.operationId ?? ids.turnId ?? "unknown";
  const existing = session.turns[key];
  const record: TurnExtra = existing ?? {
    key,
    toolCalls: 0,
    reasoning: [],
    plans: [],
    startedAt: at,
  };
  const withIds: TurnExtra = {
    ...record,
    ...(ids.turnId !== undefined && record.turnId === undefined ? { turnId: ids.turnId } : {}),
    ...(ids.operationId !== undefined && record.operationId === undefined
      ? { operationId: ids.operationId }
      : {}),
  };
  const alias = { ...session.alias };
  if (ids.turnId !== undefined) alias[ids.turnId] = key;
  if (ids.operationId !== undefined) alias[ids.operationId] = key;
  return { session: { ...session, alias }, record: withIds };
}

function put(session: SessionExtras, record: TurnExtra): SessionExtras {
  return { ...session, turns: { ...session.turns, [record.key]: record } };
}

function capTail(text: string, cap: number): { readonly text: string; readonly dropped: boolean } {
  return text.length > cap ? { text: text.slice(text.length - cap), dropped: true } : { text, dropped: false };
}

function reduceTurnEvent(
  session: SessionExtras,
  event: UiTurnEvent,
  ids: { readonly turnId?: string; readonly operationId?: string },
  at: number,
): SessionExtras {
  const key = (ids.operationId && session.alias[ids.operationId]) ?? (ids.turnId && session.alias[ids.turnId]);
  const previous = key === undefined ? undefined : session.turns[key];
  if (previous?.providerWait && providerMadeProgress(event.type)) {
    const { providerWait: _wait, ...record } = previous;
    session = put(session, record);
  }
  switch (event.type) {
    case "stream_failed": {
      // Only a refusal is an error before the turn's end: Core may still go on after another failure.
      const { session: next, record } = turnRecord(session, ids, at);
      const failure = event.reason.trim().slice(0, 600);
      return put(next, { ...record, ...(failure.length > 0 ? { failure } : {}),
        ...(event.code !== undefined ? { failureCode: event.code } : {}),
        ...(modelRefused(event.reason) ? { error: { message: event.reason } } : {}) });
    }
    case "provider_wait": {
      const { session: next, record } = turnRecord(session, ids, at);
      return put(next, { ...record, providerWait: event.wait });
    }
    case "tool_call": {
      const { session: next, record } = turnRecord(session, ids, at);
      return put(next, { ...record, toolCalls: record.toolCalls + 1 });
    }
    case "tool_result": {
      if (event.durationMs === undefined) return session;
      const previous = session.tools[event.requestId];
      return {
        ...session,
        tools: { ...session.tools, [event.requestId]: { ...previous, durationMs: event.durationMs } },
      };
    }
    case "tool_output": {
      const previous = session.tools[event.requestId];
      const joined = capTail(`${previous?.output ?? ""}${event.chunk}`, STEP_OUTPUT_CAP);
      return {
        ...session,
        tools: {
          ...session.tools,
          [event.requestId]: {
            ...previous,
            output: joined.text,
            ...(joined.dropped || event.dropped === true || previous?.outputDropped === true
              ? { outputDropped: true }
              : {}),
          },
        },
      };
    }
    case "reasoning": {
      const { session: next, record } = turnRecord(session, ids, at);
      const blocks = [...record.reasoning];
      const last = blocks.at(-1);
      if (event.redacted === true) {
        blocks.push({ text: "", redacted: true, afterTools: record.toolCalls });
      } else if (event.text !== undefined) {
        // A whole block (agent_thinking) closes the streamed one it repeats.
        // It can arrive after the model call's tool calls, so it is matched
        // by text, not by place.
        const whole = event.text;
        const same = blocks.findIndex((block) => !block.redacted &&
          (whole.trim() === block.text.trim() || (block.text.length > 0 && whole.startsWith(block.text))));
        if (same >= 0) {
          blocks[same] = { ...blocks[same]!, text: capTail(whole, REASONING_CAP).text };
        } else {
          blocks.push({ text: capTail(event.text, REASONING_CAP).text, redacted: false, afterTools: record.toolCalls });
        }
      } else if (event.delta !== undefined) {
        if (last !== undefined && !last.redacted && last.afterTools === record.toolCalls) {
          blocks[blocks.length - 1] = { ...last, text: capTail(last.text + event.delta, REASONING_CAP).text };
        } else {
          blocks.push({ text: event.delta, redacted: false, afterTools: record.toolCalls });
        }
      }
      return put(next, { ...record, reasoning: blocks });
    }
    case "plan_update": {
      const { session: next, record } = turnRecord(session, ids, at);
      const plans = [...record.plans];
      const index = plans.findIndex((plan) => plan.id === event.planItemId);
      const current: PlanItemExtra = index >= 0 ? plans[index]! : { id: event.planItemId, text: "", done: false };
      const updated: PlanItemExtra = {
        ...current,
        ...(event.title !== undefined ? { title: event.title } : {}),
        text: event.finalText ?? `${current.text}${event.delta ?? ""}`,
        done: current.done || event.done,
      };
      if (index >= 0) plans[index] = updated;
      else plans.push(updated);
      return put(next, { ...record, plans });
    }
    case "turn_usage": {
      const { session: next, record } = turnRecord(session, ids, at);
      return put(next, { ...record, coreUsage: event.usage });
    }
    case "turn_changes": {
      const { session: next, record } = turnRecord(session, ids, at);
      return put(next, { ...record, changes: event.changes });
    }
    case "turn_advice": {
      const { session: next, record } = turnRecord(session, ids, at);
      return put(next, {
        ...record,
        advice: {
          retryable: event.retryable,
          sessionUsable: event.sessionUsable,
          ...(event.code !== undefined ? { code: event.code } : {}),
        },
      });
    }
    case "context_usage": {
      const { session: next, record } = turnRecord(session, ids, at);
      const calls = record.calls;
      return put(next, {
        ...record,
        calls: {
          count: (calls?.count ?? 0) + 1,
          input: (calls?.input ?? 0) + event.promptTokens,
          output: (calls?.output ?? 0) + (event.completionTokens ?? Math.max(0, event.totalTokens - event.promptTokens)),
          cached: (calls?.cached ?? 0) + (event.cachedInputTokens ?? 0),
          reasoning: (calls?.reasoning ?? 0) + (event.reasoningOutputTokens ?? 0),
          ...(event.provider !== undefined ? { provider: event.provider } : calls?.provider !== undefined ? { provider: calls.provider } : {}),
        },
      });
    }
    default:
      return session;
  }
}

/**
 * A reopened turn's step as a tool item, with only Core's target fields as
 * input. Core's row says whether a call failed, and how long it ran, only once
 * Core answered it, so a call with neither was never answered (its turn was
 * cut short while it waited or ran) and is not settled. When this app saw the
 * same call, what it kept of it fills the step (its whole input, what came
 * back, whether it was answered, a sub-agent's state); Core's step still says
 * which tool ran and whether it failed.
 */
function snapshotStep(turnId: string, call: TranscriptTimelineTurn["toolCalls"][number], seen?: ToolItem): ToolItem {
  const answered = call.isError !== undefined || call.durationMs !== undefined;
  const step: ToolItem = {
    kind: "tool",
    id: `snapshot-step-${call.callId}`,
    requestId: call.callId,
    toolName: call.toolName,
    input: call.inputDigest,
    state: "done",
    ...(answered ? { settled: true } : {}),
    turnId,
    ...(call.isError === true ? { isError: true } : {}),
  };
  if (seen === undefined || seen.toolName !== call.toolName) return step;
  const { completionEventId: _replayed, displayAttachments: _stored, ...kept } = seen;
  return { ...kept, ...step, input: seen.input ?? call.inputDigest, ...(call.isError !== undefined ? { isError: call.isError } : {}) };
}

/**
 * Where the first `count` calls this app saw end in Core's schema 3 row: the
 * place of the last of them the row lists, so what came after them live comes
 * after that many of the row's calls. Found by call id.
 */
function callPlaces(work: KeptTurnWork, core: TranscriptTimelineTurn): (count: number) => number {
  // One entry per tool_call event, as `toolCalls` counted them.
  const made = work.events.flatMap(({ event }) => (event.type === "tool_call" ? [event.requestId] : []));
  const position = new Map(core.toolCalls.map((call, index) => [call.callId, index + 1] as const));
  return (count: number): number => {
    for (let index = Math.min(count, made.length) - 1; index >= 0; index -= 1) {
      const at = position.get(made[index]!);
      if (at !== undefined) return at;
    }
    return 0;
  };
}

/**
 * Where each message of a watched turn started among the row's calls, by
 * message id (its first start counts). Core commits a note when its model
 * call ends, after the calls that call requested, so its sequence puts it
 * after them; the record saw its first words come before them.
 *
 * A record can miss calls the row lists: the first ones when it starts in
 * the middle of the turn (its oldest events cut, or watched only after a
 * restart), the last ones when they came in while the app was not
 * listening. So a message also comes after every row call before the next
 * call the record saw after it, and one with no recorded call after it
 * comes after all of the row's calls: the steps never land below the
 * turn's answer.
 */
function notePlaces(work: KeptTurnWork, core: TranscriptTimelineTurn): ReadonlyMap<string, number> | undefined {
  const after = callPlaces(work, core);
  const position = new Map(core.toolCalls.map((call, index) => [call.callId, index + 1] as const));
  const events = work.events.map(({ event }) => event);
  const places = new Map<string, number>();
  let calls = 0;
  events.forEach((event, index) => {
    if (event.type === "tool_call") calls += 1;
    else if (event.type === "message_start" && !places.has(event.messageId)) {
      let next: number | undefined;
      for (let later = index + 1; next === undefined && later < events.length; later += 1) {
        const call = events[later]!;
        if (call.type === "tool_call") next = position.get(call.requestId);
      }
      places.set(event.messageId, next === undefined ? core.toolCalls.length : Math.max(after(calls), next - 1));
    }
  });
  return places.size > 0 ? places : undefined;
}

/**
 * A kept turn whose calls Core's schema 3 row supplies. Its thinking sits
 * where it sat among the calls, found by call id in Core's list. The row owns
 * the plan, so the record's plan items are left out.
 */
function besideTimeline(record: TurnExtra, work: KeptTurnWork, core: TranscriptTimelineTurn): TurnExtra {
  const after = callPlaces(work, core);
  return {
    ...record,
    toolCalls: core.toolCalls.length,
    reasoning: record.reasoning.map((block) => ({ ...block, afterTools: after(block.afterTools) })),
  };
}

/** Build a fresh fallback on every accepted snapshot. Live extras are kept separately. */
function restoredExtras(snapshot: TranscriptSnapshot): SessionExtras | undefined {
  let history = EMPTY_EXTRAS;
  const rows = new Map((snapshot.timelineTurns ?? []).map((turn) => [turn.turnId, turn] as const));
  for (const work of [...keptWorkFor(snapshot), ...keptWorkBesideTimeline(snapshot)]) {
    const ids = { turnId: work.turnId };
    const core = rows.get(work.turnId);
    let turn = EMPTY_EXTRAS;
    for (const { event, at } of work.events) {
      if (event.type === "message_start" || (core !== undefined && event.type === "plan_update")) continue;
      turn = reduceTurnEvent(turn, event, ids, at);
    }
    const { session, record } = turnRecord(turn, ids, work.startedAt);
    const kept: TurnExtra = { ...record, startedAt: work.startedAt, endedAt: work.endedAt, resumed: work.resumed,
      ...(work.error ? { error: work.error } : {}) };
    const restored = put(session, core === undefined ? kept : besideTimeline(kept, work, core));
    history = { turns: { ...history.turns, ...restored.turns }, alias: { ...history.alias, ...restored.alias },
      tools: { ...history.tools, ...restored.tools } };
  }
  return history === EMPTY_EXTRAS ? undefined : history;
}

export function reduceTranscriptSnapshot(state: ExtrasState, snapshot: TranscriptSnapshot): ExtrasState {
  const session = state[snapshot.sessionId] ?? EMPTY_EXTRAS;
  if (snapshot.timelineTurns === undefined && !snapshot.keptTurnWork && !session.history) return state;
  const history = restoredExtras(snapshot);
  if (snapshot.timelineTurns === undefined) return { ...state, [snapshot.sessionId]: { ...session, history } };
  const previous = session.snapshot ?? {};
  const turns: Record<string, SnapshotTurn> = {};
  const tools = { ...session.tools };
  const seen = new Map(keptWorkBesideTimeline(snapshot).map((work) => [work.turnId, work] as const));
  for (const turn of snapshot.timelineTurns) {
    const kept = previous[turn.turnId];
    const work = seen.get(turn.turnId);
    // A kept record changes only when a resumed turn is saved again.
    const source = work === undefined ? undefined : `${work.startedAt}:${work.endedAt}:${work.events.length}`;
    // The same record again keeps its items (and the turn cache).
    if (kept !== undefined && kept.kept === source && JSON.stringify(kept.turn) === JSON.stringify(turn)) {
      turns[turn.turnId] = kept;
    } else {
      const calls = work === undefined ? undefined : keptCalls(work);
      const notes = work === undefined ? undefined : notePlaces(work, turn);
      turns[turn.turnId] = {
        turn,
        steps: turn.toolCalls.map((call) => snapshotStep(turn.turnId, call, calls?.get(call.callId))),
        ...(source !== undefined ? { kept: source } : {}),
        ...(notes !== undefined ? { notesAfter: notes } : {}),
      };
    }
    for (const call of turn.toolCalls) {
      if (call.durationMs !== undefined && tools[call.callId]?.durationMs === undefined) {
        tools[call.callId] = { ...tools[call.callId], durationMs: call.durationMs };
      }
    }
  }
  return { ...state, [snapshot.sessionId]: { ...session, tools, snapshot: turns, history } };
}

/** Folds one IPC event into the extras. Unrelated events return the same state. */
export function reduceTurnExtras(state: ExtrasState, event: IpcEvent, at: number): ExtrasState {
  if (event.kind === "transcript-updated") return reduceTranscriptSnapshot(state, event.snapshot);
  if (event.kind === "turn-event") {
    const session = state[event.sessionId] ?? EMPTY_EXTRAS;
    const ids = {
      ...((event.turnId ?? event.event.turnId) !== undefined ? { turnId: (event.turnId ?? event.event.turnId)! } : {}),
      ...(event.operationId !== undefined ? { operationId: event.operationId } : {}),
    };
    const next = reduceTurnEvent(session, event.event, ids, at);
    return next === session ? state : { ...state, [event.sessionId]: next };
  }
  if (event.kind === "turn-result") {
    const session = state[event.sessionId] ?? EMPTY_EXTRAS;
    const { session: next, record } = turnRecord(session, {
      ...(event.turnId !== undefined ? { turnId: event.turnId } : {}),
      ...(event.operationId !== undefined ? { operationId: event.operationId } : {}),
    }, at);
    const cumulative = event.result.usage;
    const updated: TurnExtra = {
      ...record,
      endedAt: at,
      ...(cumulative !== undefined ? { cumulative } : {}),
      ...(cumulative !== undefined && next.lastCumulative !== undefined && record.previous === undefined
        ? { previous: next.lastCumulative }
        : {}),
    };
    return {
      ...state,
      [event.sessionId]: {
        ...put(next, updated),
        ...(cumulative !== undefined ? { lastCumulative: cumulative } : {}),
      },
    };
  }
  if (event.kind === "turn-error") {
    const session = state[event.sessionId] ?? EMPTY_EXTRAS;
    const { session: next, record } = turnRecord(session, {
      ...(event.turnId !== undefined ? { turnId: event.turnId } : {}),
      ...(event.operationId !== undefined ? { operationId: event.operationId } : {}),
    }, at);
    return {
      ...state,
      [event.sessionId]: put(next, {
        ...record,
        error: {
          message: record.error && modelRefused(record.error.message) ? record.error.message : event.message,
          ...(event.code !== undefined ? { code: event.code } : {}),
          ...(event.retryable !== undefined ? { retryable: event.retryable } : {}),
        },
      }),
    };
  }
  if (event.kind === "turn-state" && event.turn.sessionId !== undefined) {
    const turn = event.turn;
    const { session, record } = turnRecord(state[turn.sessionId] ?? EMPTY_EXTRAS, turn, at);
    const { waitingSince, providerWait, ...rest } = record;
    const admittedAt = Date.parse(turn.startedAt);
    const waiting = turn.phase === "awaiting_user";
    return { ...state, [turn.sessionId]: put(session, {
      ...rest,
      ...(!waiting && providerWait ? { providerWait } : {}),
      ...(Number.isFinite(admittedAt) ? { admittedAt } : {}),
      ...(waiting ? { waitingSince: waitingSince ?? at } : {}),
      ...(!waiting && waitingSince !== undefined ? { waitedMs: (record.waitedMs ?? 0) + Math.max(0, at - waitingSince) } : {}),
    }) };
  }
  return state;
}

/** The turn record for any of a turn's identities, if this app saw it live. */
export function turnExtraFor(
  session: SessionExtras,
  ids: readonly (string | undefined)[],
): TurnExtra | undefined {
  let live: TurnExtra | undefined;
  let kept: TurnExtra | undefined;
  for (const id of ids) {
    if (id === undefined) continue;
    live ??= session.turns[session.alias[id]!];
    kept ??= session.history?.turns[id];
  }
  if (!live || !kept) return live ?? kept;
  if (live.startedAt === undefined || kept.endedAt === undefined) return live;
  // While Core resumes a turn the saved segment precedes the live one. Once
  // it ends, the file already includes both segments in their original order.
  const beforeLive = live.startedAt >= kept.endedAt && live.endedAt !== kept.endedAt;
  if (!beforeLive && !kept.resumed) return live;
  const cached = resumedExtras.get(live);
  if (cached?.kept === kept) return cached.record;
  const record = { ...live, startedAt: kept.startedAt,
    toolCalls: beforeLive ? kept.toolCalls + live.toolCalls : kept.toolCalls,
    reasoning: beforeLive
      ? [...kept.reasoning, ...live.reasoning.map(block => ({ ...block, afterTools: block.afterTools + kept.toolCalls }))]
      : kept.reasoning,
    plans: beforeLive ? [...new Map([...kept.plans, ...live.plans].map(plan => [plan.id, plan])).values()] : kept.plans,
    changes: live.changes ?? kept.changes };
  resumedExtras.set(live, { kept, record });
  return record;
}

const resumedExtras = new WeakMap<TurnExtra, { kept: TurnExtra; record: TurnExtra }>();

export function toolExtraFor(session: SessionExtras, id: string): ToolExtra | undefined {
  return session.tools[id] ?? session.history?.tools[id];
}

// ---------------------------------------------------------------------------
// Module store: one subscription to the main process, only with the switch on.

let state: ExtrasState = {};
const listeners = new Set<() => void>();
let installed = false;

function emit(): void {
  for (const listener of listeners) listener();
}

/** Starts listening once. Called only when the timeline switch is on. */
export function installTurnExtras(): void {
  if (installed || typeof window === "undefined") return;
  const api = (window as { agenc?: { onEvent?: (listener: (event: IpcEvent) => void) => () => void } }).agenc;
  if (api?.onEvent === undefined) return;
  installed = true;
  api.onEvent((event) => {
    const next = reduceTurnExtras(state, event, Date.now());
    if (next !== state) {
      state = next;
      emit();
    }
  });
}

/** A reopened chat's transcript, as the app hydrates it. Only with the switch on. */
export function noteTranscriptSnapshot(snapshot: TranscriptSnapshot): void {
  if (!installed) return;
  const next = reduceTranscriptSnapshot(state, snapshot);
  if (next !== state) {
    state = next;
    emit();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSessionExtras(sessionId: string | undefined, enabled: boolean): SessionExtras {
  const snapshot = useSyncExternalStore(subscribe, () => state, () => state);
  if (!enabled || sessionId === undefined) return EMPTY_EXTRAS;
  return snapshot[sessionId] ?? EMPTY_EXTRAS;
}

/** Look up the same record the live timeline uses when saving a terminal marker. */
export function observedTurn(sessionId: string, turnId: string): TurnExtra | undefined {
  return turnExtraFor(state[sessionId] ?? EMPTY_EXTRAS, [turnId]);
}

export function workDuration(extra: TurnExtra | undefined, fallback?: number): number | undefined {
  const wall = extra?.endedAt !== undefined && extra.admittedAt !== undefined
    ? extra.endedAt - extra.admittedAt : fallback;
  if (wall === undefined) return undefined;
  const tail = extra?.waitingSince !== undefined && extra.endedAt !== undefined ? Math.max(0, extra.endedAt - extra.waitingSince) : 0;
  return Math.max(0, wall - (extra?.waitedMs ?? 0) - tail);
}

/** Tests only. */
export function resetTurnExtrasForTest(next: ExtrasState = {}): void {
  state = next;
  emit();
}
