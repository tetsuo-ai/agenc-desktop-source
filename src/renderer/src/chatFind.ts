/**
 * Find in chat: the pure parts. The bar (ChatFind.tsx) reads the open chat's
 * text, and these helpers find the matches, step between them and decide
 * which key presses open the bar.
 */

type FindKey = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">;

/** Cmd+F on macOS, Ctrl+F on Linux and Windows. */
export function isFindShortcut(event: FindKey, platform: string): boolean {
  if (event.altKey || event.shiftKey || event.key.toLowerCase() !== "f") return false;
  return platform === "darwin" ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

/** Panes that keep their own Cmd+F: the browser pane and the terminal. */
export const OWN_FIND_PANES = ".browser-pane, .terminal-pane, #chat-browser-pane, #chat-terminal-pane";

/** The key press came from a pane that keeps its own Cmd+F, so the chat leaves it alone. */
export function keyBelongsToPane(target: EventTarget | null): boolean {
  const element = target as { closest?: (selector: string) => unknown } | null;
  return typeof element?.closest === "function" && element.closest(OWN_FIND_PANES) !== null;
}

/** Where each match starts and ends in the text. Case is ignored. Matches do not overlap. */
export function findOffsets(text: string, query: string): Array<readonly [number, number]> {
  const needle = query.toLowerCase();
  if (needle.trim().length === 0) return [];
  const haystack = text.toLowerCase();
  const found: Array<readonly [number, number]> = [];
  for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + needle.length)) {
    found.push([at, at + needle.length]);
  }
  return found;
}

/**
 * The text piece that holds an offset in the joined text, and the offset inside it.
 * `starts` holds each piece's first offset, in order. An end offset that falls on
 * a boundary stays in the earlier piece, so a range never ends at a piece's start.
 */
export function locate(starts: readonly number[], offset: number, end = false): readonly [number, number] {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const start = starts[middle] ?? 0;
    if (start < offset || (!end && start === offset)) low = middle;
    else high = middle - 1;
  }
  return [low, offset - (starts[low] ?? 0)];
}

/** The next match (Enter) or the one before (Shift+Enter), wrapping round. -1 with no matches. */
export function stepMatch(current: number, total: number, back: boolean): number {
  if (total <= 0) return -1;
  if (current < 0 || current >= total) return back ? total - 1 : 0;
  return (current + (back ? total - 1 : 1)) % total;
}

/** The count the bar shows: "3 of 12", "No results", or nothing before any word is typed. */
export function matchCountLabel(current: number, total: number, query: string): string {
  if (query.trim().length === 0) return "";
  if (total === 0) return "No results";
  return `${Math.min(Math.max(current, 0), total - 1) + 1} of ${total}`;
}
