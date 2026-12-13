import { describe, expect, it } from "vitest";
import { findOffsets, isFindShortcut, keyBelongsToPane, locate, matchCountLabel, stepMatch } from "./chatFind.js";

const key = (over: Partial<Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">>) =>
  ({ key: "f", ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...over });

describe("find in chat", () => {
  it("opens on Cmd+F on macOS and Ctrl+F elsewhere, nothing else", () => {
    expect(isFindShortcut(key({ metaKey: true }), "darwin")).toBe(true);
    expect(isFindShortcut(key({ ctrlKey: true }), "darwin")).toBe(false);
    expect(isFindShortcut(key({ ctrlKey: true }), "linux")).toBe(true);
    expect(isFindShortcut(key({ ctrlKey: true, key: "F" }), "win32")).toBe(true);
    expect(isFindShortcut(key({ metaKey: true }), "linux")).toBe(false);
    expect(isFindShortcut(key({ ctrlKey: true, shiftKey: true }), "linux")).toBe(false);
    expect(isFindShortcut(key({ ctrlKey: true, altKey: true }), "linux")).toBe(false);
    expect(isFindShortcut(key({ ctrlKey: true, key: "g" }), "linux")).toBe(false);
  });

  it("leaves Cmd+F to the browser pane and the terminal", () => {
    const inside = (selector: string) => ({ closest: (asked: string) => asked.split(", ").includes(selector) ? {} : null }) as unknown as EventTarget;
    expect(keyBelongsToPane(inside(".terminal-pane"))).toBe(true);
    expect(keyBelongsToPane(inside(".browser-pane"))).toBe(true);
    expect(keyBelongsToPane({ closest: () => null } as unknown as EventTarget)).toBe(false);
    expect(keyBelongsToPane(null)).toBe(false);
  });

  it("finds every match, ignoring case, without overlaps", () => {
    expect(findOffsets("Harbor, harbor and HARBOR", "harbor")).toEqual([[0, 6], [8, 14], [19, 25]]);
    expect(findOffsets("aaaa", "aa")).toEqual([[0, 2], [2, 4]]);
    expect(findOffsets("anything", "")).toEqual([]);
    expect(findOffsets("anything", "   ")).toEqual([]);
    expect(findOffsets("nothing here", "missing")).toEqual([]);
  });

  it("maps a match that spans text pieces back to each piece", () => {
    // "bold " + "harbor" + " text": pieces start at 0, 5 and 11.
    const starts = [0, 5, 11];
    expect(locate(starts, 5)).toEqual([1, 0]);
    expect(locate(starts, 11, true)).toEqual([1, 6]);
    expect(locate(starts, 3)).toEqual([0, 3]);
    expect(locate(starts, 13, true)).toEqual([2, 2]);
    expect(locate([0], 0, true)).toEqual([0, 0]);
  });

  it("steps forward and back, wrapping round", () => {
    expect(stepMatch(0, 3, false)).toBe(1);
    expect(stepMatch(2, 3, false)).toBe(0);
    expect(stepMatch(0, 3, true)).toBe(2);
    expect(stepMatch(-1, 3, true)).toBe(2);
    expect(stepMatch(-1, 3, false)).toBe(0);
    expect(stepMatch(0, 0, false)).toBe(-1);
  });

  it("counts as the bar shows it", () => {
    expect(matchCountLabel(2, 12, "harbor")).toBe("3 of 12");
    expect(matchCountLabel(-1, 0, "harbor")).toBe("No results");
    expect(matchCountLabel(-1, 0, "")).toBe("");
  });
});
