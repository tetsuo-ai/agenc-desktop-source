// Settings > Appearance > Reset to defaults: every Appearance and Code setting
// goes back to its new-install value, from the one list in settings.ts, and
// nothing else moves.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it, vi } from "vitest";

const stored = new Map<string, string>();
const storage = {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => { stored.set(key, value); },
  removeItem: (key: string) => { stored.delete(key); },
};
const agenc = new Proxy({ platform: "darwin", timeline: true } as Record<string, unknown>, {
  get: (target, name: string) => (name in target ? target[name] : async () => undefined),
});
vi.stubGlobal("window", {
  agenc,
  location: { search: "" },
  localStorage: storage,
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
});
vi.stubGlobal("localStorage", storage);
afterAll(() => vi.unstubAllGlobals());

const { APPEARANCE_DEFAULTS, loadSettings, resetAppearance, saveSettings } = await import("../src/renderer/src/settings.js");
const { SettingsView, SECTIONS, settingsSearchEntries } = await import("../src/renderer/src/components/SettingsView.js");
const { searchSettings } = await import("../src/renderer/src/settingsSearch.js");

const APPEARANCE_KEYS = Object.keys(APPEARANCE_DEFAULTS).sort();

/** Every setting a person can change in Appearance, set away from its default. */
const CHANGED = {
  appTheme: "light",
  showCostInGoals: true,
  caretStyle: "block",
  uiFontSize: 16,
  glassTheme: true,
  palette: "ocean",
  interfaceColors: "midnight",
  codeFontSize: 15,
  codeLineNumbers: true,
  codeWrap: true,
} as const;

describe("Reset Appearance settings to defaults", () => {
  it("covers every Appearance and Code control, and a new install reads exactly those values", () => {
    expect(APPEARANCE_KEYS).toEqual(Object.keys(CHANGED).sort());
    stored.clear();
    const fresh = loadSettings();
    expect(Object.fromEntries(APPEARANCE_KEYS.map((key) => [key, fresh[key as keyof typeof fresh]])))
      .toEqual(APPEARANCE_DEFAULTS);
  });

  it("puts every Appearance and Code setting back and keeps the others", () => {
    stored.clear();
    const mine = {
      ...loadSettings(),
      ...CHANGED,
      personName: "Ada",
      defaultCwd: "/work",
      notifications: false,
      linkPreviews: true,
      modifiedSend: true,
      shortcutNewSession: "CommandOrControl+Shift+N",
      goalMaxHours: 3,
    };
    expect(saveSettings(mine)).toBe(true);
    const changed = loadSettings();
    for (const key of APPEARANCE_KEYS) expect(changed[key as keyof typeof changed]).not.toEqual(APPEARANCE_DEFAULTS[key as keyof typeof APPEARANCE_DEFAULTS]);

    const reset = resetAppearance(changed);
    expect(reset).toEqual({ ...changed, ...APPEARANCE_DEFAULTS });
    expect(saveSettings(reset)).toBe(true);
    const reloaded = loadSettings();
    expect(reloaded).toEqual(reset);
    expect(reloaded).toMatchObject({ personName: "Ada", defaultCwd: "/work", notifications: false, linkPreviews: true,
      modifiedSend: true, shortcutNewSession: "CommandOrControl+Shift+N", goalMaxHours: 3 });
  });

  it("does not change the settings it is given", () => {
    stored.clear();
    const mine = Object.freeze({ ...loadSettings(), ...CHANGED });
    resetAppearance(mine);
    expect(mine).toMatchObject(CHANGED);
  });

  it("is the last row of Appearance, a button that only asks", () => {
    stored.clear();
    const html = renderToStaticMarkup(createElement(SettingsView, {
      snapshot: { appVersion: "0.0.0", sessions: [], providers: [] } as never,
      settings: loadSettings(),
      avatarChoice: { kind: "default", index: 0 } as never,
      initialSection: "appearance",
      onChangeSettings: () => { throw new Error("a render must not change settings"); },
      onChangeAvatar: () => {},
      onReconnect: async () => {},
      onReloadDaemon: async () => {},
      onOpenPlugins: () => {},
      onBack: () => {},
      openaiAuthMode: null,
      openaiAuthModeKnown: true,
      credentialGeneration: 0,
      openaiCredentialGeneration: 0,
      onProviderCredentialChanged: () => {},
      onOpenAiAuthRefresh: async () => {},
    }));
    const rows = [...html.matchAll(/data-setting="(appearance\.[^"]+)"/g)].map((match) => match[1]);
    expect(rows.at(-1)).toBe("appearance.reset");
    const row = html.slice(html.indexOf('data-setting="appearance.reset"'));
    expect(row).toContain("Reset to defaults");
    expect(row).toContain(">Reset to defaults…</button>");
    expect(row).not.toContain("btn-danger");
  });

  it.each(["reset", "defaults", "restore appearance"])("is found by Settings search for %j", (query) => {
    const results = searchSettings(settingsSearchEntries(SECTIONS.filter((entry) => entry.id !== "whisper") as never), query);
    expect(results.map((entry) => entry.key)).toContain("appearance.reset");
  });
});
