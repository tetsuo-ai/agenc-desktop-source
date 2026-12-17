export interface Recall {
  readonly messages: readonly string[];
  readonly index: number;
}

/** Freeze the list for one walk so streaming updates cannot move the cursor. */
export function recalledMessage(key: "ArrowUp" | "ArrowDown", value: string, current: Recall | null,
  read: () => readonly string[]): Recall | null {
  if (!value && key === "ArrowUp") {
    const messages = read().filter(text => text.trim().length > 0);
    return messages.length ? { messages, index: messages.length - 1 } : null;
  }
  if (!current || current.messages[current.index] !== value) return null;
  // The position after the newest message represents the empty composer.
  return { messages: current.messages, index: Math.max(0, current.index + (key === "ArrowUp" ? -1 : 1)) };
}
