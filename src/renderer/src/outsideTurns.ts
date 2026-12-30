/**
 * An outside agent's chat in the timeline (AGENC_DESKTOP_TIMELINE=1 and
 * AGENC_DESKTOP_OUTSIDE_AGENTS=1): the main process sends each turn as whole
 * parts (`outside-turn` events, src/shared/chatTurn.ts); this module keeps
 * them by id and hands the transcript the same items and ChatTurns a Core
 * chat has, so the same fold, groups, live step line and cards draw them.
 *
 * Nothing here merges text: a part is replaced whole by its id.
 */

import { useEffect, useMemo, useSyncExternalStore } from "react";

import type { IpcEvent } from "../../shared/types.js";
import type { WireChatTurn, WirePart } from "../../shared/chatTurn.js";
import type { ToolItem, TranscriptItem } from "./sessionProjection.js";
import type { ChatTurn, Part, StepPart } from "./turnModel.js";
import { unansweredUserItem } from "./sessionRecovery.js";
import { toolActionWords } from "../../shared/toolNames.js";

// ---------------------------------------------------------------------------
// Store: turns by id, parts by id.

interface StoredTurn {
  readonly head: Omit<WireChatTurn, "parts">;
  readonly order: readonly string[];
  readonly parts: Readonly<Record<string, WirePart>>;
}

export interface OutsideSessionTurns {
  readonly order: readonly string[];
  readonly turns: Readonly<Record<string, StoredTurn>>;
  /** The main process's record was read once. */
  readonly loaded: boolean;
}

export type OutsideTurnsState = Readonly<Record<string, OutsideSessionTurns>>;

const EMPTY_SESSION: OutsideSessionTurns = { order: [], turns: {}, loaded: false };

/** Applies one `outside-turn` event. Other events leave the state as it is. */
export function reduceOutsideTurns(state: OutsideTurnsState, event: IpcEvent): OutsideTurnsState {
  if (event.kind !== "outside-turn") return state;
  const session = state[event.sessionId] ?? EMPTY_SESSION;
  const previous = session.turns[event.turn.id];
  const parts: Record<string, WirePart> = {};
  for (const id of event.order) {
    const part = event.parts.find((candidate) => candidate.id === id) ?? previous?.parts[id];
    if (part !== undefined) parts[id] = part;
  }
  const turn: StoredTurn = { head: event.turn, order: event.order.filter((id) => parts[id] !== undefined), parts };
  return {
    ...state,
    [event.sessionId]: {
      ...session,
      order: previous === undefined ? [...session.order, event.turn.id] : session.order,
      turns: { ...session.turns, [event.turn.id]: turn },
    },
  };
}

/** The main process's record of a chat, merged under what arrived live meanwhile. */
export function mergeLoadedTurns(state: OutsideTurnsState, sessionId: string, loaded: readonly WireChatTurn[]): OutsideTurnsState {
  const session = state[sessionId] ?? EMPTY_SESSION;
  const turns: Record<string, StoredTurn> = {};
  const order: string[] = [];
  for (const turn of loaded) {
    const live = session.turns[turn.id];
    const { parts, ...head } = turn;
    turns[turn.id] = live ?? { head, order: parts.map((part) => part.id), parts: Object.fromEntries(parts.map((part) => [part.id, part])) };
    order.push(turn.id);
  }
  for (const id of session.order) {
    if (turns[id] === undefined) {
      turns[id] = session.turns[id]!;
      order.push(id);
    }
  }
  return { ...state, [sessionId]: { order, turns, loaded: true } };
}

/** The session's turns as whole wire turns, oldest first. */
export function wireTurnsOf(session: OutsideSessionTurns | undefined): readonly WireChatTurn[] {
  if (session === undefined) return [];
  return session.order.flatMap((id) => {
    const turn = session.turns[id];
    if (turn === undefined) return [];
    return [{ ...turn.head, parts: turn.order.flatMap((partId) => (turn.parts[partId] !== undefined ? [turn.parts[partId]!] : [])) }];
  });
}

// ---------------------------------------------------------------------------
// View: the transcript's items and the timeline's ChatTurns.

export interface OutsideTurnView {
  readonly items: readonly TranscriptItem[];
  readonly turns: readonly ChatTurn[];
}

/**
 * The row's tool name by the step's kind, so the step rows and the fold's
 * summary read the same for every agent ("bash", "run_shell_command" and
 * "exec_command" all ran a command). Agents, Market and other tools keep
 * their own name.
 */
const KIND_TOOL: Partial<Record<Extract<WirePart, { type: "step" }>["kind"], string>> = {
  command: "exec_command", read: "read", edit: "edit", write: "write", search: "search", fetch: "fetch",
};

function rowInput(part: Extract<WirePart, { type: "step" }>): unknown {
  const own = part.input !== null && typeof part.input === "object" && !Array.isArray(part.input) ? part.input as Record<string, unknown> : {};
  const target = part.target;
  const named = target === undefined ? {}
    : part.kind === "command" ? { command: target }
      : part.kind === "read" || part.kind === "edit" || part.kind === "write" ? { path: target }
        : part.kind === "search" ? { pattern: target }
          : part.kind === "fetch" ? { url: target } : {};
  const merged = { ...named, ...own };
  return Object.keys(merged).length > 0 ? merged : part.input;
}

function toolItem(part: Extract<WirePart, { type: "step" }>, turnId: string): ToolItem {
  const input = rowInput(part);
  return {
    kind: "tool",
    id: part.id,
    requestId: part.id,
    toolName: KIND_TOOL[part.kind] ?? part.tool,
    ...(input !== undefined ? { input } : {}),
    state: part.state === "running" ? "running" : "done",
    settled: part.state !== "running",
    ...(part.state === "done" ? { acceptedAnswer: true } : {}),
    turnId,
    ...(part.output !== undefined ? { output: part.output } : {}),
    ...(part.state === "failed" ? { isError: true } : {}),
    ...(part.state === "denied" ? { approvalDenied: true, actionName: toolActionWords(part.tool) } : {}),
  } as ToolItem;
}

function durationOf(turn: WireChatTurn): number | undefined {
  if (turn.durationMs !== undefined) return turn.durationMs;
  if (turn.endedAt !== undefined && turn.startedAt > 0) return Math.max(0, turn.endedAt - turn.startedAt);
  return undefined;
}

/** The other models a turn's messages ran on, as kept with the chat: only names, a few at most. */
function ranOnOf(turn: WireChatTurn): { readonly ranOn?: readonly string[] } {
  const models = Array.isArray(turn.ranOn)
    ? turn.ranOn.filter((model): model is string => typeof model === "string" && model.length > 0 && model.length <= 200).slice(0, 8)
    : [];
  return models.length > 0 ? { ranOn: models } : {};
}

/**
 * The items and ChatTurns of an outside chat. `streaming` says the chat's
 * agent is answering: only then is a turn without an end running.
 */
export function outsideTurnView(
  wire: readonly WireChatTurn[],
  streaming: boolean,
  title: (item: ToolItem) => string,
): OutsideTurnView {
  const items: TranscriptItem[] = [];
  const turns: ChatTurn[] = [];
  wire.forEach((turn, index) => {
    const running = turn.end === undefined && streaming && index === wire.length - 1;
    const parts: Part[] = [];
    const span: TranscriptItem[] = [];
    let user: Extract<TranscriptItem, { kind: "user" }> | undefined;
    for (const part of turn.parts) {
      switch (part.type) {
        case "message": {
          if (part.role === "user") {
            if (user === undefined) {
              // The host names a person's message `user-<clientMessageId>`: a rollback finds its turn by it.
              user = { kind: "user", id: part.id, text: part.text, delivery: "committed",
                ...(part.id.startsWith("user-") ? { clientMessageId: part.id.slice(5) } : {}) };
              items.push(user);
            }
            parts.push({ type: "message", id: part.id, role: "user", text: part.text, final: true });
            break;
          }
          if (part.text.trim().length === 0) break;
          const item: TranscriptItem = { kind: "assistant", id: part.id, text: part.text, messageId: part.id, turnId: turn.id };
          items.push(item);
          span.push(item);
          parts.push({ type: "message", id: part.id, role: "agent", text: part.text, final: part.final });
          break;
        }
        case "step": {
          const item = toolItem(part, turn.id);
          items.push(item);
          span.push(item);
          const step: StepPart = {
            type: "step", id: part.id, kind: part.kind, tool: part.tool, title: part.title ?? title(item),
            ...(part.target !== undefined ? { target: part.target } : {}),
            state: part.state,
            ...(part.output !== undefined ? { output: part.output } : {}),
            ...(part.outputDropped === true ? { outputDropped: true } : {}),
            ...(part.startedAt !== undefined ? { startedAt: part.startedAt } : {}),
            ...(part.durationMs !== undefined ? { durationMs: part.durationMs } : {}),
            ...(part.media !== undefined ? { media: part.media } : {}),
            ...(part.exitCode !== undefined ? { exitCode: part.exitCode } : {}),
            item,
          };
          parts.push(step);
          break;
        }
        case "notice": {
          const item: TranscriptItem = part.tone === "error"
            ? { kind: "error", id: part.id, text: part.text, turnId: turn.id }
            : { kind: "status", id: part.id, text: part.text };
          items.push(item);
          span.push(item);
          parts.push(part);
          break;
        }
        case "media": {
          if (part.origin === "made") {
            // Pictures the agent made render in the chat as Core's do.
            const item: TranscriptItem = { kind: "media", id: part.id, paths: part.paths };
            items.push(item);
            span.push(item);
          }
          parts.push(part);
          break;
        }
        case "reasoning":
        case "plan":
        case "changes":
        case "child":
          parts.push(part);
          break;
        case "ask":
          // The card is the permission sheet above the composer; a no shows on its step.
          break;
        default:
          // A part kind this renderer does not know yet: left out, never a failure.
          break;
      }
    }
    let result: Extract<TranscriptItem, { kind: "turn-result" }> | undefined;
    if (turn.end !== undefined) {
      const durationMs = durationOf(turn);
      result = {
        kind: "turn-result",
        id: `result-${turn.id}`,
        ok: turn.end.state === "done",
        text: "",
        turnId: turn.id,
        stopReason: turn.end.state === "done" ? "completed" : turn.end.state === "stopped" ? "stopped" : "errored",
        ...(durationMs !== undefined ? { durationMs } : {}),
      };
      items.push(result);
    }
    turns.push({
      id: turn.id,
      source: "outside",
      agent: turn.agent,
      startedAt: turn.startedAt,
      ...(turn.endedAt !== undefined ? { endedAt: turn.endedAt } : {}),
      ...(turn.end !== undefined ? { end: turn.end } : {}),
      usage: turn.usage,
      ...ranOnOf(turn),
      parts,
      span,
      ...(user !== undefined ? { user } : {}),
      ...(result !== undefined ? { result } : {}),
      running,
      lastItemId: result?.id ?? span.at(-1)?.id ?? user?.id ?? turn.id,
    });
  });
  return { items, turns };
}

/**
 * The rows of an outside chat with the lines its host refused. Such a line starts no turn, so only the projection has it,
 * with the reason. It stays where the person wrote it: before the next message the host did take.
 */
export function withRefusedLines(items: readonly TranscriptItem[], projected: readonly TranscriptItem[]): readonly TranscriptItem[] {
  if (!projected.some(item => item.kind === "user" && item.delivery === "failed")) return items;
  const placeOf = (id: string) => rows.findIndex(row => row.kind === "user" && row.clientMessageId === id);
  const rows = [...items];
  let next = rows.length;
  for (const item of [...projected].reverse()) {
    if (item.kind !== "user" || item.clientMessageId === undefined) continue;
    const place = placeOf(item.clientMessageId);
    if (place >= 0) next = place;
    else if (item.delivery === "failed") rows.splice(next, 0, item);
  }
  return rows;
}

/**
 * The person's last message when its outside turn ended with nothing to show for it, as `unansweredUserItem`
 * finds it in Core's items. A Codex Plan turn answers with its plan and no message, so a plan, changed files, a
 * sub-agent or a picture the agent made answer a turn too: the items alone would call it unanswered and offer a Retry.
 */
export function outsideUnansweredUser(view: OutsideTurnView): Extract<TranscriptItem, { kind: "user" }> | undefined {
  const user = unansweredUserItem(view.items);
  if (user === undefined) return undefined;
  const turn = view.turns.find(candidate => candidate.user?.id === user.id);
  const answered = turn?.parts.some(part => part.type === "plan" || part.type === "changes" || part.type === "child"
    || (part.type === "media" && part.origin === "made"));
  return answered === true ? undefined : user;
}

/** The turn `user` started ended with a line of its own that says how (failed, or the agent exited). */
export function outsideTurnSaysWhy(view: OutsideTurnView, user: Extract<TranscriptItem, { kind: "user" }>): boolean {
  const end = view.turns.find(candidate => candidate.user?.id === user.id)?.end;
  return end?.state === "failed" || end?.state === "interrupted";
}

// ---------------------------------------------------------------------------
// Module store and hook.

type Api = {
  onEvent?: (listener: (event: IpcEvent) => void) => () => void;
  outsideChatTurns?: (sessionId: string) => Promise<readonly WireChatTurn[]>;
};

let state: OutsideTurnsState = {};
const listeners = new Set<() => void>();
let installed = false;
const loading = new Set<string>();

function api(): Api | undefined {
  return typeof window === "undefined" ? undefined : (window as { agenc?: Api }).agenc;
}

function set(next: OutsideTurnsState): void {
  if (next === state) return;
  state = next;
  for (const listener of listeners) listener();
}

/** Starts listening once. Called only with both switches on. */
export function installOutsideTurns(): void {
  if (installed) return;
  const bridge = api();
  if (bridge?.onEvent === undefined) return;
  installed = true;
  bridge.onEvent((event) => set(reduceOutsideTurns(state, event)));
}

function load(sessionId: string): void {
  const bridge = api();
  if (bridge?.outsideChatTurns === undefined || loading.has(sessionId) || state[sessionId]?.loaded === true) return;
  loading.add(sessionId);
  void bridge.outsideChatTurns(sessionId).then(
    (turns) => set(mergeLoadedTurns(state, sessionId, Array.isArray(turns) ? turns : [])),
    () => set(mergeLoadedTurns(state, sessionId, [])),
  ).finally(() => loading.delete(sessionId));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The view of an outside chat, or null when this is not one or a switch is
 * off (the chat then renders from the projection exactly as before).
 */
export function useOutsideTurns(
  sessionId: string | undefined,
  enabled: boolean,
  streaming: boolean,
  title: (item: ToolItem) => string,
): OutsideTurnView | null {
  if (enabled) installOutsideTurns();
  const snapshot = useSyncExternalStore(subscribe, () => state, () => state);
  useEffect(() => {
    if (enabled && sessionId !== undefined) load(sessionId);
  }, [enabled, sessionId]);
  const session = enabled && sessionId !== undefined ? snapshot[sessionId] : undefined;
  return useMemo(
    () => (enabled && sessionId !== undefined ? outsideTurnView(wireTurnsOf(session), streaming, title) : null),
    [enabled, sessionId, session, streaming, title],
  );
}

/** Rollback: the chat's turns are read again whole, dropping what was kept here. */
export function reloadOutsideTurns(sessionId: string): Promise<void> {
  const bridge = api();
  if (bridge?.outsideChatTurns === undefined) return Promise.resolve();
  return bridge.outsideChatTurns(sessionId).then(
    (turns) => { const { [sessionId]: _dropped, ...rest } = state; set(mergeLoadedTurns(rest, sessionId, Array.isArray(turns) ? turns : [])); },
    () => undefined,
  );
}

/** Tests only. */
export function resetOutsideTurnsForTest(next: OutsideTurnsState = {}): void {
  state = next;
  for (const listener of listeners) listener();
}
