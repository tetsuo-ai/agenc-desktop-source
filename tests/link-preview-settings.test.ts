import { afterEach, describe, expect, it, vi } from "vitest";
import { loadSettings, saveSettings } from "../src/renderer/src/settings.js";

const entries = new Map<string, string>();
const storage = { getItem: (key: string) => entries.get(key) ?? null, setItem: (key: string, value: string) => { entries.set(key, value); }, removeItem: (key: string) => { entries.delete(key); } };
afterEach(() => { entries.clear(); vi.unstubAllGlobals(); });

describe("link preview preference", () => {
  it("defaults off, and a person who turns them on keeps them on", () => {
    vi.stubGlobal("window", { localStorage: storage, agenc: { platform: "darwin" } });
    const current = loadSettings();
    expect(current.linkPreviews).toBe(false);
    expect(saveSettings({ ...current, linkPreviews: true })).toBe(true);
    expect(loadSettings().linkPreviews).toBe(true);
    expect(saveSettings({ ...loadSettings(), notifications: false })).toBe(true);
    expect(loadSettings().linkPreviews).toBe(true);
    expect(saveSettings({ ...loadSettings(), linkPreviews: false })).toBe(true);
    expect(loadSettings().linkPreviews).toBe(false);
  });

  it("turns off a profile that only carried the old default on", () => {
    // Every save wrote the old key, so its "1" was the default and not a choice.
    vi.stubGlobal("window", { localStorage: storage, agenc: { platform: "darwin" } });
    storage.setItem("agenc-desktop:link-previews", "1");
    expect(loadSettings().linkPreviews).toBe(false);
  });
});
