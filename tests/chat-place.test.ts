/**
 * Where each chat was left (src/renderer/src/components/chatPlace.ts): the
 * place kept as the person scrolls and what opening the chat again does with
 * it. The real transcript doing it is tests/chat-place-behavior.test.ts.
 */
import { beforeEach, describe, expect, it } from "vitest";

import {
  AT_END_DISTANCE,
  chatPlaceOf,
  firstRowOnScreen,
  forgetChatPlaces,
  placeFrom,
  rememberChatPlace,
  restorePlace,
  type ChatPlace,
  type PlaceRow,
} from "../src/renderer/src/components/chatPlace.js";

const view = (scrollTop: number, scrollHeight = 5000, clientHeight = 600) => ({ scrollTop, scrollHeight, clientHeight });
const rows: PlaceRow[] = [
  { id: "user-1", top: -900, bottom: -700 },
  { id: "answer-1", top: -700, bottom: -40 },
  { id: "user-2", top: -40, bottom: 60 },
  { id: "answer-2", top: 60, bottom: 900 },
];
const above: ChatPlace = { atEnd: false, anchorId: "user-2", offset: -40, scrollTop: 2000 };

beforeEach(() => forgetChatPlaces());

describe("keeping a chat's place", () => {
  it("keeps the first row still on screen and where its top sat", () => {
    expect(firstRowOnScreen(rows)?.id).toBe("user-2");
    expect(placeFrom(view(2000), false, rows)).toEqual(above);
  });

  it("stops at the first row on screen instead of measuring the rest", () => {
    const measured: string[] = [];
    function* lazy(): Generator<PlaceRow> {
      for (const row of rows) { measured.push(row.id); yield row; }
    }
    placeFrom(view(2000), false, lazy());
    expect(measured).toEqual(["user-1", "answer-1", "user-2"]);
  });

  it("keeps a chat that follows new text, or sits near its end, as at its end", () => {
    expect(placeFrom(view(2000), true, rows)).toEqual({ atEnd: true });
    expect(placeFrom(view(5000 - 600 - (AT_END_DISTANCE - 1)), false, rows)).toEqual({ atEnd: true });
    expect(placeFrom(view(5000 - 600 - AT_END_DISTANCE), false, rows).atEnd).toBe(false);
  });

  it("keeps the offset alone when no row is on screen", () => {
    expect(placeFrom(view(300), false, [])).toEqual({ atEnd: false, anchorId: null, offset: 0, scrollTop: 300 });
  });

  it("keeps one place per chat, the newest", () => {
    rememberChatPlace("chat-a", above);
    rememberChatPlace("chat-b", { atEnd: true });
    rememberChatPlace("chat-a", { ...above, scrollTop: 1200 });
    expect(chatPlaceOf("chat-a")).toEqual({ ...above, scrollTop: 1200 });
    expect(chatPlaceOf("chat-b")).toEqual({ atEnd: true });
    expect(chatPlaceOf("chat-c")).toBeUndefined();
  });
});

describe("opening a chat again", () => {
  it("puts the kept row back at the same height, whatever moved above or after it", () => {
    // Opened elsewhere in a longer chat: the row is 2960 px under the top of the view.
    expect(restorePlace(above, view(6400, 12000), 2960, false)).toEqual({ kind: "scroll", scrollTop: 6400 + 2960 + 40, exact: true });
    // Already there: nothing moves.
    expect(restorePlace(above, view(2000), -40, false)).toEqual({ kind: "scroll", scrollTop: 2000, exact: true });
  });

  it("opens a chat left at its end, or with no place, at its end", () => {
    expect(restorePlace({ atEnd: true }, view(0), null, false)).toEqual({ kind: "end" });
  });

  it("waits for the row while the chat is still loading", () => {
    expect(restorePlace(above, view(0, 600), null, true)).toEqual({ kind: "wait" });
  });

  it("falls back to the same distance from the top when the row is gone", () => {
    expect(restorePlace(above, view(4400), null, false)).toEqual({ kind: "scroll", scrollTop: 2000, exact: false });
  });

  it("opens at the end when what is left of the chat ends before the place", () => {
    expect(restorePlace(above, view(1000, 1600), null, false)).toEqual({ kind: "end" });
    expect(restorePlace(above, view(0, 700), 100, false)).toEqual({ kind: "end" });
  });
});
