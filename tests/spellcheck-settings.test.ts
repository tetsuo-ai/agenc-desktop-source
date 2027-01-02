import { expect, it, vi } from "vitest";
import { loadSettings, saveSettings } from "../src/renderer/src/settings.js";

it("enables spelling by default and remembers either explicit choice", () => {
  const keys = new Map<string, string>();
  vi.stubGlobal("window", { agenc: { platform: "linux" }, localStorage: {
    getItem: (key: string) => keys.get(key) ?? null,
    setItem: (key: string, value: string) => { keys.set(key, value); },
  } });
  try {
    expect(loadSettings().spellcheck).toBe(true);
    expect(saveSettings({ ...loadSettings(), spellcheck: false })).toBe(true);
    expect(loadSettings().spellcheck).toBe(false);
    expect(saveSettings({ ...loadSettings(), spellcheck: true })).toBe(true);
    expect(loadSettings().spellcheck).toBe(true);
  } finally { vi.unstubAllGlobals(); }
});
