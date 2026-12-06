/**
 * Prompts queued behind a running turn, kept for the life of the window.
 *
 * The queue lives in the renderer, so a reload (a crash recovery, a dev
 * reload, View > Reload) used to drop it without a word. Each session's
 * queue is written on every change, under its own key, and read back on
 * load. sessionStorage rather than the localStorage that session-meta uses:
 * it survives a reload and a renderer crash of this window and ends with the
 * window, the same lifetime as the turns the queue waits on and the
 * attachments main approved for it. Quitting stops Core and every turn with
 * it; a queue that outlived that would send into conversations the quit had
 * just stopped.
 *
 * A prompt the drain hands to Core is written here, under the ids it goes
 * out with, before it is sent. Desktop accepting it only reserves a turn;
 * the record stays until Core is seen to have the message, or until its
 * turn ends without Core ever having it, and then the prompt comes back to
 * the queue. After a reload nobody heard how the send went, so Core's own
 * record decides, and a prompt that goes out again keeps its message id,
 * which Core deduplicates. A 1.0 or 1.1 daemon keeps no message ids and
 * deduplicates nothing, so there the prompt comes back held instead.
 */

import type { QueueHold, QueuedMessage } from "./components/QueuedMessages.js";
import type { QueuedPromptBlocklist } from "./queuedPromptDrain.js";
import {
  isTurnBusy,
  type SessionProjection,
  type TranscriptItem,
} from "./sessionProjection.js";

type UserItem = Extract<TranscriptItem, { kind: "user" }>;

/** A queued prompt handed to Core, under the ids it went out with. */
export interface SentQueuedMessage extends QueuedMessage {
  readonly clientMessageId: string;
  readonly operationId: string;
  /**
   * A dead session's recovery is carrying it to a replacement session. The
   * drain leaves it alone, and a reload resumes the recovery.
   */
  readonly carried?: true;
}

export interface QueuedPromptState {
  /** Per session, in the order the prompts go out. */
  readonly queued: Readonly<Record<string, readonly QueuedMessage[]>>;
  /** Per session, the prompt handed to Core that Core is not yet seen to have. */
  readonly sending: Readonly<Record<string, SentQueuedMessage>>;
  /** Sessions where nothing goes out until the user sends again, and why. */
  readonly paused: Readonly<Record<string, QueueHold>>;
}

export const EMPTY_QUEUED_PROMPTS: QueuedPromptState = {
  queued: {},
  sending: {},
  paused: {},
};

const PREFIX = "agenc-desktop:queued-prompts:";

export function loadQueuedPrompts(): QueuedPromptState {
  const queued: Record<string, readonly QueuedMessage[]> = {};
  const sending: Record<string, SentQueuedMessage> = {};
  const paused: Record<string, QueueHold> = {};
  try {
    const storage = window.sessionStorage;
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key === null || !key.startsWith(PREFIX) || key.length === PREFIX.length) continue;
      const sessionId = key.slice(PREFIX.length);
      let entry: unknown;
      try {
        entry = JSON.parse(storage.getItem(key) ?? "null");
      } catch {
        continue;
      }
      if (!isRecord(entry)) continue;
      const items = Array.isArray(entry.queued) ? entry.queued.filter(isQueuedMessage) : [];
      const sent = isSentMessage(entry.sending) ? sentMessage(entry.sending) : undefined;
      if (items.length > 0) queued[sessionId] = items;
      if (sent !== undefined) sending[sessionId] = sent;
      if (isHold(entry.paused) && (items.length > 0 || sent !== undefined)) {
        paused[sessionId] = entry.paused;
      }
    }
  } catch {
    // Unreadable storage costs the queue from before the reload, nothing else.
    return EMPTY_QUEUED_PROMPTS;
  }
  return { queued, sending, paused };
}

/**
 * Write each session whose queue changed, before the task that changed it
 * ends. A session whose write fails loses its entry and is kept in memory
 * only from then on: an entry older than the queue in memory could bring
 * back, after a reload, a prompt that has since gone out.
 */
export function saveQueuedPrompts(
  previous: QueuedPromptState,
  next: QueuedPromptState,
  memoryOnly: Set<string>,
): void {
  const sessions = new Set([
    ...Object.keys(previous.queued), ...Object.keys(previous.sending), ...Object.keys(previous.paused),
    ...Object.keys(next.queued), ...Object.keys(next.sending), ...Object.keys(next.paused),
  ]);
  for (const sessionId of sessions) {
    const items = next.queued[sessionId] ?? [];
    const sent = next.sending[sessionId];
    const hold = next.paused[sessionId];
    if (
      memoryOnly.has(sessionId) ||
      (previous.queued[sessionId] === next.queued[sessionId] &&
        previous.sending[sessionId] === sent &&
        previous.paused[sessionId] === hold)
    ) {
      continue;
    }
    const key = `${PREFIX}${sessionId}`;
    try {
      if (items.length === 0 && sent === undefined) {
        window.sessionStorage.removeItem(key);
      } else {
        window.sessionStorage.setItem(key, JSON.stringify({
          ...(items.length > 0 ? { queued: items } : {}),
          ...(sent !== undefined ? { sending: sent } : {}),
          ...(hold !== undefined ? { paused: hold } : {}),
        }));
      }
    } catch {
      memoryOnly.add(sessionId);
      try {
        // Removing frees space, so it works when a full storage refused the write.
        window.sessionStorage.removeItem(key);
      } catch {
        // Storage is gone altogether; nothing can be read back from it either.
      }
    }
  }
}

/** A hold ends with what it held: the queue and any prompt on its way. */
function withHolds(state: QueuedPromptState): QueuedPromptState {
  const kept = Object.entries(state.paused).filter(
    ([sessionId]) =>
      (state.queued[sessionId]?.length ?? 0) > 0 || state.sending[sessionId] !== undefined,
  );
  return kept.length === Object.keys(state.paused).length
    ? state
    : { ...state, paused: Object.fromEntries(kept) };
}

/** Replace the waiting prompts. */
export function withQueued(
  state: QueuedPromptState,
  queued: QueuedPromptState["queued"],
): QueuedPromptState {
  return queued === state.queued ? state : withHolds({ ...state, queued });
}

/** The drain gave this prompt to Core; it leaves the queue but is kept. */
export function handOffQueuedPrompt(
  state: QueuedPromptState,
  sessionId: string,
  id: string,
  sentAs: { readonly clientMessageId: string; readonly operationId: string },
): QueuedPromptState {
  const items = state.queued[sessionId] ?? [];
  const item = items.find((entry) => entry.id === id);
  if (item === undefined) return state;
  return withQueued(
    { ...state, sending: { ...state.sending, [sessionId]: { ...item, ...sentAs } } },
    { ...state.queued, [sessionId]: items.filter((entry) => entry.id !== id) },
  );
}

/**
 * A dead session's recovery takes this prompt over until it is resent, or
 * gives it back to the drain when it will not carry it after all.
 */
export function carryQueuedPrompt(
  state: QueuedPromptState,
  sessionId: string,
  clientMessageId: string,
  carried = true,
): QueuedPromptState {
  const sent = state.sending[sessionId];
  if (sent?.clientMessageId !== clientMessageId || (sent.carried === true) === carried) return state;
  const { carried: _carried, ...rest } = sent;
  return { ...state, sending: { ...state.sending, [sessionId]: carried ? { ...rest, carried: true } : rest } };
}

/**
 * A dead agent's recovery resends the prompt in a replacement session. The
 * hand-off moves there in one change, under the ids of the new send, so a
 * reload finds it in exactly one of the two sessions. The prompt keeps
 * everything it carries, attachments included; the dead session's retry
 * row and ids stay behind with it.
 */
export function transferQueuedPrompt(
  state: QueuedPromptState,
  fromSessionId: string,
  clientMessageId: string,
  toSessionId: string,
  sentAs: { readonly clientMessageId: string; readonly operationId: string },
): QueuedPromptState {
  const sent = state.sending[fromSessionId];
  if (sent?.clientMessageId !== clientMessageId) return state;
  const { [fromSessionId]: _moved, ...sending } = state.sending;
  const {
    clientMessageId: _clientMessageId,
    operationId: _operationId,
    retryItem: _retryItem,
    carried: _carried,
    ...prompt
  } = sent;
  return withHolds({
    ...state,
    sending: { ...sending, [toSessionId]: { ...prompt, ...sentAs } },
  });
}

/** Core has this message, or it went back to the queue by another road. */
export function settleQueuedPrompt(
  state: QueuedPromptState,
  sessionId: string,
  clientMessageId: string,
): QueuedPromptState {
  if (state.sending[sessionId]?.clientMessageId !== clientMessageId) return state;
  const { [sessionId]: _settled, ...sending } = state.sending;
  return withHolds({ ...state, sending });
}

/**
 * The prompt never reached Core: back into the queue as a visible row,
 * keeping the message id it was sent under so a resend is deduplicated. At
 * the head, since it was first, unless Steer put another prompt there on
 * purpose. A held queue waits for the user rather than failing again.
 */
export function returnQueuedPrompt(
  state: QueuedPromptState,
  sessionId: string,
  clientMessageId: string,
  options: {
    readonly hold?: QueueHold;
    readonly behindHead?: boolean;
    /** This window's row for the send, so a resend replaces it. */
    readonly retryItem?: UserItem;
  } = {},
): QueuedPromptState {
  const sent = state.sending[sessionId];
  if (sent?.clientMessageId !== clientMessageId) return state;
  const { [sessionId]: _returned, ...sending } = state.sending;
  const { operationId: _operationId, carried: _carried, ...row } = sent;
  const item: QueuedMessage =
    options.retryItem !== undefined ? { ...row, retryItem: options.retryItem } : row;
  const items = state.queued[sessionId] ?? [];
  const at = options.behindHead === true && items.length > 0 ? 1 : 0;
  return withHolds({
    queued: { ...state.queued, [sessionId]: [...items.slice(0, at), item, ...items.slice(at)] },
    sending,
    paused:
      options.hold !== undefined ? { ...state.paused, [sessionId]: options.hold } : state.paused,
  });
}

/**
 * Core has this message: its user row is committed in the transcript, or a
 * live turn runs it under Core's turn id. This window's own row for the
 * send proves nothing, and neither does a turn Desktop has only reserved.
 */
export function coreHasPrompt(
  projection: SessionProjection,
  clientMessageId: string,
): boolean {
  const { turn } = projection;
  if (turn.clientMessageId === clientMessageId && turn.turnId !== undefined) return true;
  return [...projection.canonical, ...projection.overlay].some(
    (entry) =>
      entry.layer !== "optimistic" &&
      (entry.clientMessageId === clientMessageId ||
        (entry.item.kind === "user" && entry.item.clientMessageId === clientMessageId)),
  );
}

/**
 * Whether the session's transcript can show that Core never got a message.
 * Only one that carries message ids can; a 1.0 or 1.1 daemon's cannot.
 */
export function transcriptConfirmsMessages(projection: SessionProjection): boolean {
  return projection.hydration.status === "ready" && projection.transcriptSchemaVersion === 2;
}

export type HandOffOutcome = "delivered" | "stopped" | "failed" | "unknown" | "pending";

/**
 * Where a handed-off prompt stands. A turn of its own that ended before
 * Core had the message ended without it; a completed one had it. With no
 * turn of its own in sight, "unknown": nothing is still carrying it.
 */
export function resolveHandOff(
  projection: SessionProjection | undefined,
  sent: SentQueuedMessage,
): HandOffOutcome {
  if (projection === undefined) return "pending";
  if (coreHasPrompt(projection, sent.clientMessageId)) return "delivered";
  const { turn } = projection;
  if (isTurnBusy(turn)) return "pending";
  const outcome = turn.lastOutcome;
  if (outcome?.operationId !== sent.operationId) return "unknown";
  if (outcome.outcome === "completed" || outcome.turnId !== undefined) return "delivered";
  return outcome.outcome;
}

/** This window's own row for a send, which a resend of it should replace. */
export function retryItemFor(
  projection: SessionProjection | undefined,
  clientMessageId: string,
): UserItem | undefined {
  const entry = projection?.overlay.find(
    (candidate) =>
      candidate.layer === "optimistic" &&
      candidate.item.kind === "user" &&
      candidate.item.clientMessageId === clientMessageId,
  );
  return entry?.item.kind === "user" ? entry.item : undefined;
}

/** A queued prompt Core turns out to have already is not sent again. */
export function dropDeliveredPrompts(
  state: QueuedPromptState,
  sessionId: string,
  projection: SessionProjection,
): QueuedPromptState {
  const items = state.queued[sessionId] ?? [];
  const kept = items.filter(
    (item) => item.clientMessageId === undefined || !coreHasPrompt(projection, item.clientMessageId),
  );
  return kept.length === items.length
    ? state
    : withQueued(state, { ...state.queued, [sessionId]: kept });
}

/** A deleted session keeps nothing: not its queue, its hand-off or its hold. */
export function forgetQueuedPrompts(
  state: QueuedPromptState,
  sessionId: string,
): QueuedPromptState {
  if (
    state.queued[sessionId] === undefined &&
    state.sending[sessionId] === undefined &&
    state.paused[sessionId] === undefined
  ) {
    return state;
  }
  const { [sessionId]: _queued, ...queued } = state.queued;
  const { [sessionId]: _sending, ...sending } = state.sending;
  const { [sessionId]: _paused, ...paused } = state.paused;
  return { queued, sending, paused };
}

/** Hold what is queued, and a prompt still on its way to Core. */
export function pauseQueuedPrompts(
  state: QueuedPromptState,
  sessionId: string,
  hold: QueueHold,
): QueuedPromptState {
  if (
    ((state.queued[sessionId]?.length ?? 0) === 0 && state.sending[sessionId] === undefined) ||
    state.paused[sessionId] !== undefined
  ) {
    return state;
  }
  return { ...state, paused: { ...state.paused, [sessionId]: hold } };
}

export function resumeQueuedPrompts(
  state: QueuedPromptState,
  sessionId: string,
): QueuedPromptState {
  if (state.paused[sessionId] === undefined) return state;
  const { [sessionId]: _resumed, ...paused } = state.paused;
  return { ...state, paused };
}

/**
 * Sessions whose queue must not drain: held, or with a prompt handed to Core
 * whose fate is not settled. Other holds, such as a model switch in flight,
 * join through `also`.
 */
export function heldQueuedSessions(
  state: QueuedPromptState,
  also?: QueuedPromptBlocklist,
): QueuedPromptBlocklist {
  return {
    has: (sessionId) =>
      also?.has(sessionId) === true ||
      state.paused[sessionId] !== undefined ||
      state.sending[sessionId] !== undefined,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isHold(value: unknown): value is QueueHold {
  return value === "stop" || value === "failed" || value === "unverified";
}

function isQueuedMessage(value: unknown): value is QueuedMessage {
  if (!isRecord(value) || !isText(value.id) || !isText(value.text)) return false;
  if (
    value.imageAttachments !== undefined &&
    !(Array.isArray(value.imageAttachments) && value.imageAttachments.every(isText))
  ) {
    return false;
  }
  if (value.clientMessageId !== undefined && !isText(value.clientMessageId)) return false;
  if (value.textAttachments !== undefined && !(Array.isArray(value.textAttachments) && value.textAttachments.every(isText))) return false;
  const retry = value.retryItem;
  return (
    retry === undefined ||
    (isRecord(retry) && retry.kind === "user" && isText(retry.id) && typeof retry.text === "string" &&
      (retry.clientMessageId === undefined || isText(retry.clientMessageId)))
  );
}

function isSentMessage(value: unknown): value is SentQueuedMessage {
  return (
    isQueuedMessage(value) &&
    isText(value.clientMessageId) &&
    isText((value as unknown as Record<string, unknown>).operationId)
  );
}

/** A stored hand-off, with a carried mark only when it is exactly that. */
function sentMessage(value: SentQueuedMessage): SentQueuedMessage {
  const { carried, ...sent } = value;
  return carried === true ? { ...sent, carried } : sent;
}
