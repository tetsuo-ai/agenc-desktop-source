/**
 * Saved prompts: text a person sends often, kept on this computer.
 * Settings edits them, the composer lists them, and a sent message can
 * become one. One localStorage key and one live list, so every surface
 * sees the same prompts without a restart.
 */

import { useSyncExternalStore } from "react";

export interface SavedPrompt {
  readonly id: string;
  readonly name: string;
  readonly text: string;
}

const KEY = "agenc-desktop:saved-prompts";

/** App asks for this event to open Settings > Prompts on a new draft. */
export const SAVED_PROMPT_DRAFT_EVENT = "agenc:saved-prompt-draft";

/** A name a person did not type: the text's first line, kept short. */
export function promptNameFromText(text: string): string {
  const line = text.split("\n").map((part) => part.trim()).find((part) => part.length > 0) ?? "";
  return line.length > 48 ? `${line.slice(0, 47)}…` : line;
}

let idCounter = 0;
export function newPromptId(): string {
  idCounter += 1;
  const random = globalThis.crypto?.randomUUID?.();
  return random ?? `prompt-${Date.now()}-${idCounter}`;
}

/**
 * What was stored, made safe to draw: a list of prompts with a name and
 * text. Anything else is dropped, so a damaged key loses the damage,
 * not the app.
 */
export function sanitizeSavedPrompts(raw: unknown): SavedPrompt[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: SavedPrompt[] = [];
  for (const entry of raw) {
    if (entry === null || typeof entry !== "object") continue;
    const { id, name, text } = entry as Record<string, unknown>;
    if (typeof text !== "string" || text.trim().length === 0) continue;
    const cleanName = typeof name === "string" && name.trim().length > 0
      ? name.trim()
      : promptNameFromText(text);
    let cleanId = typeof id === "string" && id.length > 0 ? id : newPromptId();
    while (seen.has(cleanId)) cleanId = newPromptId();
    seen.add(cleanId);
    out.push({ id: cleanId, name: cleanName, text });
  }
  return out;
}

function readStored(): SavedPrompt[] {
  try {
    const raw = window.localStorage.getItem(KEY);
    return raw === null ? [] : sanitizeSavedPrompts(JSON.parse(raw));
  } catch {
    return [];
  }
}

function writeStored(prompts: readonly SavedPrompt[]): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(prompts));
  } catch {
    // non-fatal: the list still works until the app closes
  }
}

let prompts: readonly SavedPrompt[] = readStored();
const listeners = new Set<() => void>();

function set(next: readonly SavedPrompt[]): void {
  prompts = next;
  writeStored(next);
  for (const listener of listeners) listener();
}

export function savedPromptsNow(): readonly SavedPrompt[] {
  return prompts;
}

export function useSavedPrompts(): readonly SavedPrompt[] {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => prompts,
    () => prompts,
  );
}

/** Adds a prompt at the end and returns it. Empty text adds nothing. */
export function addSavedPrompt(name: string, text: string): SavedPrompt | null {
  if (text.trim().length === 0) return null;
  const prompt: SavedPrompt = {
    id: newPromptId(),
    name: name.trim().length > 0 ? name.trim() : promptNameFromText(text),
    text,
  };
  set([...prompts, prompt]);
  return prompt;
}

/** Renames or rewrites one prompt. Empty text changes nothing. */
export function updateSavedPrompt(id: string, name: string, text: string): void {
  if (text.trim().length === 0) return;
  set(prompts.map((prompt) => prompt.id === id
    ? { ...prompt, name: name.trim().length > 0 ? name.trim() : promptNameFromText(text), text }
    : prompt));
}

export function deleteSavedPrompt(id: string): void {
  set(prompts.filter((prompt) => prompt.id !== id));
}

/** The list with one prompt moved a step up or down. Pure, for tests. */
export function movedPrompt(
  list: readonly SavedPrompt[],
  id: string,
  step: -1 | 1,
): readonly SavedPrompt[] {
  const at = list.findIndex((prompt) => prompt.id === id);
  const to = at + step;
  if (at < 0 || to < 0 || to >= list.length) return list;
  const next = [...list];
  const [moved] = next.splice(at, 1);
  if (moved === undefined) return list;
  next.splice(to, 0, moved);
  return next;
}

export function moveSavedPrompt(id: string, step: -1 | 1): void {
  const next = movedPrompt(prompts, id, step);
  if (next !== prompts) set(next);
}

/**
 * The composer's list for what was typed: name matches first, then
 * matches in the text. No query keeps the person's own order.
 */
export function filterSavedPrompts(
  list: readonly SavedPrompt[],
  query: string,
): readonly SavedPrompt[] {
  const wanted = query.trim().toLowerCase();
  if (wanted.length === 0) return list;
  const byName = list.filter((prompt) => prompt.name.toLowerCase().includes(wanted));
  const byText = list.filter((prompt) =>
    !prompt.name.toLowerCase().includes(wanted) && prompt.text.toLowerCase().includes(wanted));
  return [...byName, ...byText];
}

/**
 * Puts a prompt's text where the cursor is, replacing any selection.
 * Returns the new draft and where the cursor lands: after the text.
 */
export function insertPromptText(
  value: string,
  start: number,
  end: number,
  text: string,
): { readonly value: string; readonly caret: number } {
  const from = Math.max(0, Math.min(start, value.length));
  const to = Math.max(from, Math.min(end, value.length));
  return {
    value: value.slice(0, from) + text + value.slice(to),
    caret: from + text.length,
  };
}

/**
 * "Save as prompt" under a sent message: Settings > Prompts opens on a
 * new, unsaved draft filled with the message. Nothing is kept until
 * the person saves it there.
 */
export function requestPromptDraft(text: string): void {
  window.dispatchEvent(new CustomEvent(SAVED_PROMPT_DRAFT_EVENT, { detail: { text } }));
}
