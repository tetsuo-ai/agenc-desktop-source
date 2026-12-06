import { beforeEach, describe, expect, it, vi } from "vitest";
import { lightModeRuntimeOptions, newSessionLightModeOptions } from "../src/main/sessionLightMode.js";
import { existingSessionLightMode, recoverySessionRequest } from "../src/renderer/src/sessionRecovery.js";
import { hasSessionPresentation, loadSessionMeta, saveSessionMeta, updateSessionMeta } from "../src/renderer/src/sessionMeta.js";

const store = new Map<string, string>();
const storage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => void store.set(key, value),
  removeItem: (key: string) => void store.delete(key),
};
vi.stubGlobal("window", { localStorage: storage, matchMedia: () => ({ matches: false }) });
const { loadSettings, saveSettings } = await import("../src/renderer/src/settings.js");
beforeEach(() => store.clear());

describe("Light mode defaults and session identity", () => {
  it("defaults on and persists both choices across reloads", () => {
    expect(loadSettings().defaultLightMode).toBe(true);
    for (const defaultLightMode of [true, false]) {
      expect(saveSettings({ ...loadSettings(), defaultLightMode })).toBe(true);
      expect(loadSettings().defaultLightMode).toBe(defaultLightMode);
    }
    store.set("agenc-desktop:light-mode-default", "true");
    expect(loadSettings().defaultLightMode).toBe(true);
    store.set("agenc-desktop:light-mode-default", "0");
    expect(loadSettings().defaultLightMode).toBe(false);
    // The old key was saved as off with any setting, so it no longer decides.
    store.clear();
    store.set("agenc-desktop:default-light-mode", "0");
    expect(loadSettings().defaultLightMode).toBe(true);
  });

  it("keeps simultaneous Light and standard sessions independent of changed defaults", () => {
    let sessions = updateSessionMeta({}, "light", { lightMode: true });
    sessions = updateSessionMeta(sessions, "standard", { lightMode: false });
    expect(saveSessionMeta(sessions)).toBe(true);
    const defaults = { cwd: "/work", model: "test", provider: "test", permissionMode: "default" as const };
    for (const defaultLightMode of [true, false]) {
      saveSettings({ ...loadSettings(), defaultLightMode });
      const restored = loadSessionMeta();
      for (const [id, lightMode] of [["light", true], ["standard", false]] as const) {
        expect(existingSessionLightMode(undefined, restored[id])).toBe(lightMode);
        expect(recoverySessionRequest(undefined, restored[id], undefined, defaults).lightMode).toBe(lightMode);
      }
      expect(recoverySessionRequest(undefined, undefined, undefined, defaults).lightMode).toBe(false);
    }
  });

  it("prefers actual Core state, including false, over saved and remembered settings", () => {
    expect(existingSessionLightMode({ lightMode: false }, { lightMode: true }, { lightMode: true })).toBe(false);
    expect(existingSessionLightMode({ lightMode: true }, { lightMode: false })).toBe(true);
    expect(existingSessionLightMode(undefined, { lightMode: false }, { lightMode: true })).toBe(false);
    expect(existingSessionLightMode(undefined, undefined, { lightMode: true })).toBe(true);
    expect(hasSessionPresentation({ lightMode: true, model: "test" })).toBe(false);
  });
});

describe("Light mode daemon compatibility", () => {
  it.each([undefined, "1.18.0", "1.15.0", "1.9.9", "invalid"])("refuses Light mode on %s without disabling standard sessions", version => {
    expect(() => lightModeRuntimeOptions(true, version)).toThrow("Light mode requires Core protocol 1.19");
    expect(lightModeRuntimeOptions(false, version)).toEqual({});
    expect(lightModeRuntimeOptions(undefined, version)).toEqual({});
  });

  it.each(["1.19.0", "1.20.0", "1.100.0"])("explicitly forwards either profile on %s", version => {
    expect(lightModeRuntimeOptions(true, version)).toEqual({ lightMode: true });
    expect(lightModeRuntimeOptions(false, version)).toEqual({ lightMode: false });
    expect(lightModeRuntimeOptions(undefined, version)).toEqual({ lightMode: false });
  });

  it.each(["true", 1, null, {}])("refuses malformed IPC preference %j", value => {
    expect(() => lightModeRuntimeOptions(value, "1.19.0")).toThrow("Invalid Light mode setting");
  });

  it("starts a standard new session on a Core too old for Light, but never downgrades an existing one", () => {
    expect(newSessionLightModeOptions(true, "1.19.0")).toEqual({ lightMode: true });
    expect(newSessionLightModeOptions(false, "1.19.0")).toEqual({ lightMode: false });
    expect(newSessionLightModeOptions(true, "1.18.4")).toEqual({});
    expect(newSessionLightModeOptions(true, undefined)).toEqual({});
    expect(() => newSessionLightModeOptions("yes", "1.19.0")).toThrow("Invalid Light mode setting.");
    expect(() => lightModeRuntimeOptions(true, "1.18.4")).toThrow("Light mode requires Core protocol 1.19");
  });
});
