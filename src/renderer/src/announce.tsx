/**
 * Short messages for screen readers, such as "Copied" after a copy button.
 * The app has one hidden live region for them, <Announcer /> at the App
 * root, outside the chat, so chat and Markdown markup stay as they are.
 * Anything calls announce(); the region reads the latest message.
 */
import { useSyncExternalStore, type ReactNode } from "react";

/**
 * How long the region stays empty before the message goes in. Screen
 * readers read a live region when its text changes, so "Copied" after
 * "Copied" says nothing. Emptying the region first makes each message a
 * change. The gap is a timer, not the next frame: Chromium sends the
 * accessibility tree in batches, and an empty state that lasts less than
 * one batch never reaches VoiceOver or Orca.
 */
export const ANNOUNCE_GAP_MS = 100;
/** Then the message leaves, so a person reading the page later does not find an old "Copied". Removal is not read. */
export const ANNOUNCE_CLEAR_MS = 5_000;

let message = "";
let gap: ReturnType<typeof setTimeout> | undefined;
let clear: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function show(text: string): void {
  if (text === message) return;
  message = text;
  for (const listener of listeners) listener();
}

/** Says a short message to screen readers, once. A newer message replaces one not yet read. */
export function announce(text: string): void {
  clearTimeout(gap);
  clearTimeout(clear);
  show("");
  gap = setTimeout(() => {
    show(text);
    clear = setTimeout(() => show(""), ANNOUNCE_CLEAR_MS);
  }, ANNOUNCE_GAP_MS);
}

/**
 * Runs a clipboard write and says "Copied" or "Copy failed" when it ends.
 * Resolves true when the write worked. Never rejects: the failure is said.
 */
export async function announceCopy(write: () => Promise<unknown>): Promise<boolean> {
  try {
    await write();
  } catch {
    announce("Copy failed");
    return false;
  }
  announce("Copied");
  return true;
}

export function subscribeAnnouncements(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The region's text now. */
export function announcement(): string {
  return message;
}

/** The app's one hidden live region. Render it once, at the App root. */
export function Announcer(): ReactNode {
  const text = useSyncExternalStore(subscribeAnnouncements, announcement, announcement);
  return <div className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">{text}</div>;
}
