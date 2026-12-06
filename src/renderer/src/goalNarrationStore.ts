/**
 * A Goal run's words in its chat, kept on this machine.
 *
 * The run lives in Core, but what it says in the chat it was sent from (the
 * goal the user typed, each stage's message, the closing message with its
 * Apply button) is written only by this app. Core's transcript of that chat
 * never holds it, so a restart used to leave the chat without any of it: no
 * trace of the run, and no way to apply its change from the chat. The items
 * are kept per chat and put back when the chat's transcript loads.
 */

import type { GoalApplyTarget, TranscriptItem } from "./sessionProjection.js";

export const GOAL_NARRATION_KEY = "agenc-desktop:goal-narration:v1";
/** Chats kept, most recently narrated last; older ones drop off. */
export const GOAL_NARRATION_MAX_SESSIONS = 30;
/** Items kept per chat, newest last. */
export const GOAL_NARRATION_MAX_ITEMS = 60;

export type RememberedGoalItem =
  | { readonly kind: "user"; readonly id: string; readonly text: string }
  | {
      readonly kind: "assistant";
      readonly id: string;
      readonly text: string;
      readonly goalApply?: GoalApplyTarget;
    };

interface StoredNarration {
  readonly version: 1;
  readonly sessions: readonly {
    readonly sessionId: string;
    readonly items: readonly RememberedGoalItem[];
  }[];
}

type NarrationStorage = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): NarrationStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function isGoalApplyTarget(value: unknown): value is GoalApplyTarget {
  if (value === null || typeof value !== "object") return false;
  const target = value as Record<string, unknown>;
  return typeof target.runId === "string" &&
    typeof target.cwd === "string" &&
    (target.commit === null || typeof target.commit === "string");
}

function readItem(value: unknown): RememberedGoalItem | null {
  if (value === null || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  if (typeof item.id !== "string" || typeof item.text !== "string") return null;
  if (item.kind === "user") return { kind: "user", id: item.id, text: item.text };
  if (item.kind !== "assistant") return null;
  return {
    kind: "assistant",
    id: item.id,
    text: item.text,
    ...(isGoalApplyTarget(item.goalApply) ? { goalApply: item.goalApply } : {}),
  };
}

function read(storage: NarrationStorage): StoredNarration {
  try {
    const raw = storage.getItem(GOAL_NARRATION_KEY);
    if (raw === null) return { version: 1, sessions: [] };
    const parsed = JSON.parse(raw) as { version?: unknown; sessions?: unknown };
    if (parsed.version !== 1 || !Array.isArray(parsed.sessions)) return { version: 1, sessions: [] };
    const sessions: { sessionId: string; items: RememberedGoalItem[] }[] = [];
    for (const entry of parsed.sessions) {
      if (entry === null || typeof entry !== "object") continue;
      const { sessionId, items } = entry as { sessionId?: unknown; items?: unknown };
      if (typeof sessionId !== "string" || !Array.isArray(items)) continue;
      sessions.push({
        sessionId,
        items: items.map(readItem).filter((item): item is RememberedGoalItem => item !== null),
      });
    }
    return { version: 1, sessions };
  } catch {
    return { version: 1, sessions: [] };
  }
}

/** Keeps a chat's Goal items. Items the chat already holds (by id) replace their earlier copy. */
export function rememberGoalItems(
  sessionId: string,
  items: readonly TranscriptItem[],
  storage: NarrationStorage | null = defaultStorage(),
): boolean {
  if (storage === null) return false;
  const kept = items
    .map((item) => readItem(item))
    .filter((item): item is RememberedGoalItem => item !== null);
  if (kept.length === 0) return true;
  const stored = read(storage);
  const previous = stored.sessions.find((entry) => entry.sessionId === sessionId)?.items ?? [];
  const ids = new Set(kept.map((item) => item.id));
  const merged = [...previous.filter((item) => !ids.has(item.id)), ...kept].slice(-GOAL_NARRATION_MAX_ITEMS);
  const sessions = [
    ...stored.sessions.filter((entry) => entry.sessionId !== sessionId),
    { sessionId, items: merged },
  ].slice(-GOAL_NARRATION_MAX_SESSIONS);
  try {
    storage.setItem(GOAL_NARRATION_KEY, JSON.stringify({ version: 1, sessions } satisfies StoredNarration));
    return true;
  } catch {
    // Keep the active run's recovery pointer when its result cannot be saved.
    return false;
  }
}

/** A chat's kept Goal items, oldest first. */
export function rememberedGoalItems(
  sessionId: string,
  storage: NarrationStorage | null = defaultStorage(),
): readonly RememberedGoalItem[] {
  if (storage === null) return [];
  return read(storage).sessions.find((entry) => entry.sessionId === sessionId)?.items ?? [];
}

/** The kept items a loaded chat does not show yet, to put back in order. */
export function missingGoalItems(
  remembered: readonly RememberedGoalItem[],
  shown: readonly TranscriptItem[],
): readonly RememberedGoalItem[] {
  const present = new Set(shown.map((item) => item.id));
  return remembered.filter((item) => !present.has(item.id));
}
