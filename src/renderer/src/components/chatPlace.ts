/*
 * Where the person left each chat, so opening it again starts there and not
 * at its end. Kept in memory only: the app forgets every place when it
 * closes.
 *
 * A place is a row, not a pixel offset: the first message row on screen and
 * how far its top sat from the top of the view. New text at the end, or rows
 * drawn again with other heights above, then move nothing the person sees.
 * The pixel offset is kept as well, only as a fallback when that row is no
 * longer in the chat (a restore took the turns after it away).
 */

/** How near the end still counts as at the end: the transcript's own "near the bottom". */
export const AT_END_DISTANCE = 90;

export type ChatPlace =
  | { readonly atEnd: true }
  | {
      readonly atEnd: false;
      /** The first message row on screen; null when none was (a chat drawn without rows). */
      readonly anchorId: string | null;
      /** Its top under the top of the view, in the scroller's pixels (negative once it starts above). */
      readonly offset: number;
      /** The scroll offset itself, for when the row is gone. */
      readonly scrollTop: number;
    };

/** A message row: its id and its top and bottom under the top of the view, in the scroller's pixels. */
export interface PlaceRow {
  readonly id: string;
  readonly top: number;
  readonly bottom: number;
}

/** The scroller's own numbers. */
export interface PlaceView {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}

/** What opening a chat again does with its place. */
export type PlaceRestore =
  /** Today's opening: at the end, following new text. */
  | { readonly kind: "end" }
  /** The rows are not drawn yet (the chat is still loading): try again when they are. */
  | { readonly kind: "wait" }
  /** Scroll here; `exact` when the row was found, so later frames can align it again. */
  | { readonly kind: "scroll"; readonly scrollTop: number; readonly exact: boolean };

const places = new Map<string, ChatPlace>();

export function rememberChatPlace(sessionKey: string, place: ChatPlace): void {
  places.set(sessionKey, place);
}

export function chatPlaceOf(sessionKey: string): ChatPlace | undefined {
  return places.get(sessionKey);
}

/** Tests only: start with no places. */
export function forgetChatPlaces(): void {
  places.clear();
}

const distanceToEnd = (view: PlaceView): number => view.scrollHeight - view.scrollTop - view.clientHeight;

/**
 * The first row still on screen: the first whose bottom is under the top of
 * the view. Rows come in document order; the walk stops there, so a long
 * chat measures only the rows above the view.
 */
export function firstRowOnScreen(rows: Iterable<PlaceRow>): PlaceRow | undefined {
  for (const row of rows) if (row.bottom > 0) return row;
  return undefined;
}

/** The place to keep for a chat as it is on screen now. `following`: the view follows new text. */
export function placeFrom(view: PlaceView, following: boolean, rows: Iterable<PlaceRow>): ChatPlace {
  if (following || distanceToEnd(view) < AT_END_DISTANCE) return { atEnd: true };
  const row = firstRowOnScreen(rows);
  return { atEnd: false, anchorId: row?.id ?? null, offset: row?.top ?? 0, scrollTop: view.scrollTop };
}

/**
 * Where to scroll a chat opened again. `anchorTop` is the kept row's top under
 * the top of the view now (null when the chat has no such row); `loading`
 * while the chat's rows are still coming.
 */
export function restorePlace(place: ChatPlace, view: PlaceView, anchorTop: number | null, loading: boolean): PlaceRestore {
  if (place.atEnd) return { kind: "end" };
  const last = Math.max(0, view.scrollHeight - view.clientHeight);
  const to = (scrollTop: number, exact: boolean): PlaceRestore => {
    const clamped = Math.min(last, Math.max(0, scrollTop));
    // The chat got shorter than the place: what is left of it is its end.
    return last - clamped < AT_END_DISTANCE ? { kind: "end" } : { kind: "scroll", scrollTop: clamped, exact };
  };
  if (anchorTop !== null) return to(view.scrollTop + anchorTop - place.offset, true);
  if (loading) return { kind: "wait" };
  // The row is gone: the same distance from the top, the nearest the chat still has.
  return to(place.scrollTop, false);
}

/* The transcript's DOM. Message rows carry data-item-id. */

const ROWS = "[data-item-id]";

function viewTop(scroller: HTMLElement): { top: number; scale: number } {
  const box = scroller.getBoundingClientRect();
  // Scroll offsets are the scroller's own pixels; rectangles are the page's (a zoomed preview differs).
  return { top: box.top + scroller.clientTop, scale: box.height > 0 ? scroller.offsetHeight / box.height : 1 };
}

function* rowsIn(scroller: HTMLElement): Generator<PlaceRow> {
  const { top, scale } = viewTop(scroller);
  for (const element of scroller.querySelectorAll<HTMLElement>(ROWS)) {
    const id = element.dataset.itemId;
    if (id === undefined) continue;
    const rect = element.getBoundingClientRect();
    // Rows drawn as nothing (display: contents, hidden) say nothing about the place.
    if (rect.height === 0 && rect.width === 0) continue;
    yield { id, top: (rect.top - top) * scale, bottom: (rect.bottom - top) * scale };
  }
}

export function readChatPlace(scroller: HTMLElement, following: boolean): ChatPlace {
  return placeFrom(scroller, following, rowsIn(scroller));
}

/** The kept row's top under the top of the view now, or null when the chat has no such row. */
export function anchorTopIn(scroller: HTMLElement, id: string | null): number | null {
  if (id === null) return null;
  for (const row of rowsIn(scroller)) if (row.id === id) return row.top;
  return null;
}

export function hasRows(scroller: HTMLElement): boolean {
  return scroller.querySelector(ROWS) !== null;
}
