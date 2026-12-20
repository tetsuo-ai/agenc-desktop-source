import { describe, expect, it } from "vitest";

import { nextSidebarRow, type SidebarListRow } from "../src/renderer/src/chatKeyboard.js";

/**
 * Visible rows only. A closed project's chats, and chats in a closed
 * Recents or Archived section, are not in this list, so they are skipped.
 */
const rows: readonly SidebarListRow[] = [
  { kind: "chat" },
  { kind: "project", open: false },
  { kind: "project", open: true },
  { kind: "chat" },
  { kind: "chat" },
  { kind: "project", open: true },
  { kind: "chat" },
];

describe("nextSidebarRow", () => {
  it("moves up and down the visible rows and stops at the ends", () => {
    expect(nextSidebarRow(rows, 0, "ArrowDown")).toEqual({ index: 1 });
    expect(nextSidebarRow(rows, 1, "ArrowDown")).toEqual({ index: 2 });
    expect(nextSidebarRow(rows, 2, "ArrowUp")).toEqual({ index: 1 });
    expect(nextSidebarRow(rows, 0, "ArrowUp")).toBeNull();
    expect(nextSidebarRow(rows, rows.length - 1, "ArrowDown")).toBeNull();
  });

  it("jumps to the first and last visible row", () => {
    expect(nextSidebarRow(rows, rows.length - 1, "Home")).toEqual({ index: 0 });
    expect(nextSidebarRow(rows, 0, "End")).toEqual({ index: rows.length - 1 });
    expect(nextSidebarRow(rows, 0, "Home")).toBeNull();
    expect(nextSidebarRow(rows, rows.length - 1, "End")).toBeNull();
  });

  it("skips a closed project's chats because they are not visible rows", () => {
    const visible: readonly SidebarListRow[] = [
      { kind: "project", open: false },
      { kind: "project", open: true },
      { kind: "chat" },
    ];
    expect(nextSidebarRow(visible, 0, "ArrowDown")).toEqual({ index: 1 });
    expect(nextSidebarRow(visible, 0, "End")).toEqual({ index: 2 });
  });

  it("opens a closed project with Right and closes an open one with Left", () => {
    expect(nextSidebarRow(rows, 1, "ArrowRight")).toEqual({ project: "open" });
    expect(nextSidebarRow(rows, 1, "ArrowLeft")).toBeNull();
    expect(nextSidebarRow(rows, 2, "ArrowLeft")).toEqual({ project: "close" });
    expect(nextSidebarRow(rows, 2, "ArrowRight")).toBeNull();
    expect(nextSidebarRow(rows, 3, "ArrowLeft")).toBeNull();
    expect(nextSidebarRow(rows, 3, "ArrowRight")).toBeNull();
  });

  it("leaves Enter and F2 to the row, and ignores keys that are not in the list", () => {
    expect(nextSidebarRow(rows, 3, "Enter")).toBeNull();
    expect(nextSidebarRow(rows, 3, "F2")).toBeNull();
    expect(nextSidebarRow(rows, 3, "Tab")).toBeNull();
    expect(nextSidebarRow(rows, 3, "ArrowUp")).toEqual({ index: 2 });
    expect(nextSidebarRow([], 0, "ArrowDown")).toBeNull();
    expect(nextSidebarRow(rows, -1, "Home")).toBeNull();
    expect(nextSidebarRow(rows, rows.length, "End")).toBeNull();
  });
});
