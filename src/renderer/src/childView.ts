/**
 * Which sub-agent's timeline is open beside a chat (pw-lineage). One per
 * window: opening another child replaces it. Only an id is kept here; the
 * child itself is read from the chat's turns on every render, so the view
 * follows it live.
 */

import { useSyncExternalStore } from "react";

import type { ChatTurn, ChildPart } from "./turnModel.js";

export interface OpenChild {
  readonly sessionId: string;
  readonly childId: string;
}

let open: OpenChild | null = null;
const listeners = new Set<() => void>();

function set(next: OpenChild | null): void {
  if (next?.sessionId === open?.sessionId && next?.childId === open?.childId) return;
  open = next;
  for (const listener of listeners) listener();
}

export function openChild(sessionId: string, childId: string): void { set({ sessionId, childId }); }
export function closeChild(): void { set(null); }
export function openChildNow(): OpenChild | null { return open; }

export function useOpenChild(): OpenChild | null {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    () => open,
    () => open,
  );
}

/** A child of these turns by id, also a child of a child (its own timeline holds it). */
export function findChild(turns: readonly ChatTurn[], childId: string): ChildPart | null {
  for (const turn of turns) {
    for (const part of turn.parts) {
      if (part.type !== "child") continue;
      if (part.id === childId) return part;
      const nested = part.turn === undefined ? null : findInWire(part.turn.parts, childId);
      if (nested !== null) return nested;
    }
  }
  return null;
}

function findInWire(parts: NonNullable<ChildPart["turn"]>["parts"], childId: string): ChildPart | null {
  for (const part of parts) {
    if (part.type !== "child") continue;
    if (part.id === childId) return part;
    const nested = part.turn === undefined ? null : findInWire(part.turn.parts, childId);
    if (nested !== null) return nested;
  }
  return null;
}

/** Tests only. */
export function resetOpenChildForTest(): void { set(null); }

// ---------------------------------------------------------------------------
// The turns of the chat on screen, for the lineage panel. The transcript
// publishes them; only the panel and its button read them, so the app shell
// does not render again on every streamed change.

/** The turns of each chat shown in this app run (the latest 30 chats), so a tree keeps a chat left behind. */
let shownTurns: Readonly<Record<string, readonly ChatTurn[]>> = {};
const turnListeners = new Set<() => void>();
const KEPT_CHATS = 30;

export function publishChatTurns(sessionId: string | undefined, turns: readonly ChatTurn[]): void {
  if (sessionId === undefined || shownTurns[sessionId] === turns) return;
  const { [sessionId]: _previous, ...rest } = shownTurns;
  const kept = Object.entries(rest).slice(-(KEPT_CHATS - 1));
  shownTurns = { ...Object.fromEntries(kept), [sessionId]: turns };
  for (const listener of turnListeners) listener();
}

export function useShownChatTurns(): Readonly<Record<string, readonly ChatTurn[]>> {
  return useSyncExternalStore(
    (listener) => { turnListeners.add(listener); return () => turnListeners.delete(listener); },
    () => shownTurns,
    () => shownTurns,
  );
}

// ---------------------------------------------------------------------------
// A child that is a chat of its own (Core lists a spawned agent as a session
// with a parent thread): the app says how to open it, by the child's id.

type SessionOpener = (childSessionId: string) => (() => void) | null;
let sessionOpener: SessionOpener | null = null;

export function registerChildSessionOpener(opener: SessionOpener | null): void {
  sessionOpener = opener;
}

/** What opens the child's own chat, or null when there is none to open. */
export function childSessionAction(childSessionId: string | undefined): (() => void) | null {
  if (childSessionId === undefined || sessionOpener === null) return null;
  try { return sessionOpener(childSessionId); } catch { return null; }
}
