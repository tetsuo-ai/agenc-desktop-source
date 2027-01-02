import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DEFAULT_AVATARS, DEFAULT_AVATAR_INDEX, loadAvatarChoice } from "./avatar.js";

/** The persistence key avatar.ts reads (module-private, so the test names it literally). */
const AVATAR_KEY = "agenc-desktop:avatar";

/** In-memory localStorage stand-in: only the surface loadAvatarChoice touches. */
class MockLocalStorage {
  private readonly data = new Map<string, string>();

  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.data.set(key, String(value));
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }

  clear(): void {
    this.data.clear();
  }
}

let storage: MockLocalStorage;
let hadWindow: boolean;
let originalWindow: unknown;

beforeEach(() => {
  storage = new MockLocalStorage();
  hadWindow = "window" in globalThis;
  originalWindow = (globalThis as { window?: unknown }).window;
  Object.assign(globalThis, { window: { localStorage: storage } });
});

afterEach(() => {
  // Restore globals after each test.
  if (hadWindow) {
    Object.assign(globalThis, { window: originalWindow });
  } else {
    Reflect.deleteProperty(globalThis, "window");
  }
});

describe("loadAvatarChoice with mock local storage", () => {
  it("returns the default avatar when storage is empty", () => {
    expect(storage.getItem(AVATAR_KEY)).toBeNull();
    expect(loadAvatarChoice()).toEqual({ kind: "default", index: DEFAULT_AVATAR_INDEX });
  });

  it("restores a valid saved preset", () => {
    storage.setItem(AVATAR_KEY, JSON.stringify({ kind: "default", index: 4 }));
    expect(loadAvatarChoice()).toEqual({ kind: "default", index: 4 });
  });

  it("restores the boundary presets 0 and the last index", () => {
    storage.setItem(AVATAR_KEY, JSON.stringify({ kind: "default", index: 0 }));
    expect(loadAvatarChoice()).toEqual({ kind: "default", index: 0 });
    storage.setItem(
      AVATAR_KEY,
      JSON.stringify({ kind: "default", index: DEFAULT_AVATARS.length - 1 }),
    );
    expect(loadAvatarChoice()).toEqual({
      kind: "default",
      index: DEFAULT_AVATARS.length - 1,
    });
  });

  it("falls back to the default when the saved value is malformed JSON", () => {
    storage.setItem(AVATAR_KEY, "{not valid json");
    expect(loadAvatarChoice()).toEqual({ kind: "default", index: DEFAULT_AVATAR_INDEX });
  });

  it("falls back to the default for an out-of-range preset index", () => {
    storage.setItem(
      AVATAR_KEY,
      JSON.stringify({ kind: "default", index: DEFAULT_AVATARS.length }),
    );
    expect(loadAvatarChoice()).toEqual({ kind: "default", index: DEFAULT_AVATAR_INDEX });
    storage.setItem(AVATAR_KEY, JSON.stringify({ kind: "default", index: 99 }));
    expect(loadAvatarChoice()).toEqual({ kind: "default", index: DEFAULT_AVATAR_INDEX });
    storage.setItem(AVATAR_KEY, JSON.stringify({ kind: "default", index: -1 }));
    expect(loadAvatarChoice()).toEqual({ kind: "default", index: DEFAULT_AVATAR_INDEX });
  });
});
