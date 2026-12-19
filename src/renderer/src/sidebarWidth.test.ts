import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  clampSidebarWidth,
  readSidebarWidth,
  saveSidebarWidth,
  sidebarMaxFor,
  sidebarWidthForKey,
  SIDEBAR_WIDTH_KEY,
} from "./sidebarWidth.js";

const store = new Map<string, string>();

beforeEach(() => {
  store.clear();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("keeps widths between 220 and 480", () => {
  expect(clampSidebarWidth(100)).toBe(220);
  expect(clampSidebarWidth(300.4)).toBe(300);
  expect(clampSidebarWidth(900)).toBe(480);
  expect(clampSidebarWidth(470, 400)).toBe(400);
  expect(clampSidebarWidth(300, 100)).toBe(220);
});

it("leaves the chat 520px of the window", () => {
  expect(sidebarMaxFor(1600)).toBe(480);
  expect(sidebarMaxFor(960)).toBe(440);
  expect(sidebarMaxFor(600)).toBe(220);
});

it("moves 16px per arrow and jumps to the limits with Home and End", () => {
  expect(sidebarWidthForKey("ArrowLeft", 376)).toBe(360);
  expect(sidebarWidthForKey("ArrowRight", 376)).toBe(392);
  expect(sidebarWidthForKey("ArrowRight", 472)).toBe(480);
  expect(sidebarWidthForKey("ArrowLeft", 230)).toBe(220);
  expect(sidebarWidthForKey("Home", 376)).toBe(220);
  expect(sidebarWidthForKey("End", 376)).toBe(480);
  expect(sidebarWidthForKey("End", 376, 440)).toBe(440);
  expect(sidebarWidthForKey("ArrowUp", 376)).toBeNull();
  expect(sidebarWidthForKey("Enter", 376)).toBeNull();
});

it("stores nothing until a width is saved, and forgets it on reset", () => {
  expect(readSidebarWidth()).toBeNull();
  saveSidebarWidth(333.6);
  expect(store.get(SIDEBAR_WIDTH_KEY)).toBe("334");
  expect(readSidebarWidth()).toBe(334);
  saveSidebarWidth(null);
  expect(store.has(SIDEBAR_WIDTH_KEY)).toBe(false);
  expect(readSidebarWidth()).toBeNull();
});

it("reads a stored width back inside the limits and ignores junk", () => {
  store.set(SIDEBAR_WIDTH_KEY, "9000");
  expect(readSidebarWidth()).toBe(480);
  store.set(SIDEBAR_WIDTH_KEY, "abc");
  expect(readSidebarWidth()).toBeNull();
  store.set(SIDEBAR_WIDTH_KEY, "");
  expect(readSidebarWidth()).toBeNull();
});

it("treats storage that throws as no stored width", () => {
  vi.stubGlobal("window", {
    localStorage: {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); },
      removeItem: () => { throw new Error("blocked"); },
    },
  });
  expect(readSidebarWidth()).toBeNull();
  expect(() => saveSidebarWidth(300)).not.toThrow();
  expect(() => saveSidebarWidth(null)).not.toThrow();
});
