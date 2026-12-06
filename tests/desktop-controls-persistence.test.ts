import { afterEach, describe, expect, it, vi } from "vitest";
import { loadSettings, saveSettings } from "../src/renderer/src/settings.js";
import { loadSessionMeta, saveSessionMeta, updateSessionMeta } from "../src/renderer/src/sessionMeta.js";
import { executeDesktopUiCommand, type DesktopUiPorts } from "../src/renderer/src/desktopControl.js";

function storageFixture() {
  const values = new Map<string, string>();
  const storage = { getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { values.set(key, value); }) };
  vi.stubGlobal("window", { localStorage: storage });
  return { values, storage };
}
afterEach(() => vi.unstubAllGlobals());

describe("canonical persistence acknowledgments", () => {
  it("confirms settings and metadata only after durable readback", () => {
    storageFixture();
    const settings = { ...loadSettings(), palette: "mono" as const, uiFontSize: 16 };
    expect(saveSettings(settings)).toBe(true);
    expect(loadSettings()).toMatchObject({ palette: "mono", uiFontSize: 16 });
    expect(saveSessionMeta({ one: { title: "Saved" } })).toBe(true);
    expect(loadSessionMeta()).toEqual({ one: { title: "Saved" } });
  });
  it("returns false on unavailable storage while retaining the normal in-memory metadata update", () => {
    const { storage } = storageFixture();
    const settings = loadSettings();
    storage.setItem.mockImplementation(() => { throw new Error("Quota exceeded"); });
    expect(saveSettings(settings)).toBe(false);
    expect(saveSessionMeta({ one: { pinned: true } })).toBe(false);
    expect(updateSessionMeta({ one: { title: "Preserved" } }, "one", { pinned: true }))
      .toEqual({ one: { title: "Preserved", pinned: true } });
  });
  it("continues later writes after a partial failure and never claims the whole settings save succeeded", () => {
    const { values, storage } = storageFixture();
    const settings = loadSettings();
    storage.setItem.mockImplementation((key, value) => {
      if (key === "agenc-desktop:last-cwd") throw new Error("Blocked key");
      values.set(key, value);
    });
    expect(saveSettings({ ...settings, goalMaxHours: 9 })).toBe(false);
    expect(values.get("agenc-desktop:goal-max-hours")).toBe("9");
  });
  it("does not confirm silently dropped writes or unavailable readback", () => {
    const { storage } = storageFixture();
    const settings = loadSettings();
    storage.setItem.mockImplementation(() => {});
    expect(saveSettings(settings)).toBe(false);
    expect(saveSessionMeta({ one: { title: "Not saved" } })).toBe(false);
    storage.getItem.mockImplementation(() => { throw new Error("Read denied"); });
    expect(saveSettings(settings)).toBe(false);
    expect(saveSessionMeta({})).toBe(false);
  });
});

describe("Desktop mutation receipts", () => {
  function ports(): DesktopUiPorts {
    return { settings: loadSettings(), sessions: [{ sessionId: "one", cwd: "/project" }],
      meta: { one: { title: "Original" } }, activeSessionId: "one", projects: ["/project"],
      changeSettings: next => saveSettings(next),
      changeSession: (id, patch) => saveSessionMeta({ [id]: { title: "Original", ...patch } }),
      selectProject: cwd => saveSettings({ ...loadSettings(), defaultCwd: cwd, defaultProjectMode: "project" }),
      openSession: () => {}, openSettings: () => {}, openRoutines: () => {} };
  }
  const commands = [
    { action: "settings.update", patch: { palette: "mono" } },
    { action: "session.update", sessionId: "one", patch: { title: "Renamed" } },
    { action: "project.select", cwd: "/project" },
  ];
  it.each(commands)("reports saved after confirmed canonical writes: %j", command => {
    storageFixture();
    expect(executeDesktopUiCommand(command, ports())).toMatchObject({ persistence: "saved" });
  });
  it.each(commands)("reports memory-only application when storage fails: %j", command => {
    const { storage } = storageFixture();
    const api = ports();
    storage.setItem.mockImplementation(() => { throw new Error("Quota exceeded"); });
    expect(executeDesktopUiCommand(command, api)).toMatchObject({ persistence: "unavailable", note: expect.stringContaining("may not survive restart") });
  });
  it("does not infer persistence from a legacy void callback", () => {
    storageFixture();
    expect(executeDesktopUiCommand(commands[0], { ...ports(), changeSettings: () => {} }))
      .toMatchObject({ persistence: "unavailable" });
  });
});
