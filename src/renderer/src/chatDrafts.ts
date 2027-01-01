/** Only agent chat and New session text. Files stay with the composer. */
import { useSyncExternalStore, type SetStateAction } from "react";
import type { SessionMetaMap } from "./sessionMeta.js";

// Session ids are nonempty. Only the New session composer opts into this slot.
export const WELCOME = "";
const KEY = "agenc-desktop:chat-drafts";
const MAX_TEXT = 65536;
const MAX_RECORDS = 100;
const MAX_STORAGE = 1048576;
const MISSING_GRACE = 7 * 86400000;
type Draft = { text: string; missingSince: number | null };
const texts = new Map<string, Draft>();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;

try {
  const raw = window.localStorage.getItem(KEY);
  if (raw && raw.length <= MAX_STORAGE) {
    const saved = JSON.parse(raw);
    if (saved?.version === 1 && Array.isArray(saved.entries) && saved.entries.length <= MAX_RECORDS) {
      for (const row of saved.entries) {
        if (!Array.isArray(row) || row.length !== 3) continue;
        const [id, text, missingSince] = row;
        if (typeof id !== "string" || id.length > 512 || typeof text !== "string" || !text || text.length > MAX_TEXT) continue;
        if (missingSince !== null && (!Number.isSafeInteger(missingSince) || missingSince < 0 || missingSince > Date.now())) continue;
        texts.set(id, { text, missingSince });
      }
    }
  }
} catch { /* An unreadable profile starts with empty boxes. */ }

function flush(): void {
  if (timer === undefined) return;
  clearTimeout(timer);
  timer = undefined;
  // Newest first for the budget. Keep whole messages, including whitespace.
  const entries: string[] = [];
  let remaining = MAX_STORAGE - 32;
  for (const [id, { text, missingSince }] of [...texts].reverse()) {
    if (entries.length === MAX_RECORDS) break;
    if (text.length > MAX_TEXT || id.length > 512) continue;
    const entry = JSON.stringify([id, text, missingSince]);
    if (entry.length + 1 > remaining) continue;
    entries.push(entry);
    remaining -= entry.length + 1;
  }
  try {
    if (entries.length) window.localStorage.setItem(KEY, '{"version":1,"entries":[' + entries.reverse().join(",") + "]}");
    else window.localStorage.removeItem(KEY);
  } catch {
    // A full store must not resurrect a message that has already gone out.
    try { window.localStorage.removeItem(KEY); } catch { /* Memory only. */ }
  }
}

if (typeof window !== "undefined") {
  for (const event of ["pagehide", "beforeunload", "agenc:save-drafts"]) window.addEventListener?.(event, flush);
}

function changed(immediate = false): void {
  // A fixed interval from the first edit also saves during continuous typing.
  timer ??= setTimeout(flush, 500);
  if (immediate) flush();
  for (const listener of listeners) listener();
}

export function readChatDraft(chat: string): string {
  return texts.get(chat)?.text ?? "";
}

// The initial list can be incomplete while Core and outside chats reconnect.
// Age only absent rows, never a draft just because it has not been edited.
export function pruneChatDrafts(ids: readonly string[], meta: SessionMetaMap): void {
  if (!texts.size) return;
  const listed = new Set(ids);
  const now = Date.now();
  let dirty = false;
  for (const [id, draft] of texts) {
    if (id === WELCOME) continue;
    const missing = listed.has(id) ? null : draft.missingSince ?? now;
    if (meta[id]?.deleted || (missing !== null && now - missing >= MISSING_GRACE)) {
      texts.delete(id);
    } else if (missing !== draft.missingSince) draft.missingSince = missing;
    else continue;
    dirty = true;
  }
  if (dirty) changed(true);
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export function setChatDraft(chat: string, update: SetStateAction<string>, source?: "typing"): void {
  const before = readChatDraft(chat);
  const text = typeof update === "function" ? update(before) : update;
  if (text === before) {
    if (!text && source !== "typing") flush();
    return;
  }
  texts.delete(chat);
  if (text) texts.set(chat, { text, missingSince: null });
  // Backspacing to empty is still typing. Sending and deleting clear now.
  changed(!text && source !== "typing");
}

const pendingMoves = new Set<(from: string, to: string) => void>();
export function onPendingChatCreated(move: (from: string, to: string) => void) {
  pendingMoves.add(move);
  return () => { pendingMoves.delete(move); };
}

/** A chat that goes on under a new id (Core made it, another agent took it over, or its agent ended) keeps what was typed. */
export function moveChatDraft(from: string, to: string, reason?: "created"): void {
  // Same chat, new ID. Do not send files along on a transfer to another agent.
  if (reason === "created") for (const move of pendingMoves) move(from, to);
  const text = readChatDraft(from);
  if (!text || from === to) return;
  texts.delete(from);
  texts.delete(to);
  texts.set(to, { text, missingSince: null });
  changed(true);
}

export function useChatDraft(chat: string | undefined): string {
  const read = (): string => chat === undefined ? "" : readChatDraft(chat);
  return useSyncExternalStore(subscribe, read, read);
}
