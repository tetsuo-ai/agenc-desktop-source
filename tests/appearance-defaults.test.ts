import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

import { applyTheme, CHAT_WIDTHS, LINE_SPACINGS, loadSettings, resolveDark, saveSettings } from "../src/renderer/src/settings.js";
import { CARET_STYLES } from "../src/renderer/src/caretStyle.js";

function setup(saved: Record<string, string> = {}, systemDark = false) {
  const values = new Map(Object.entries(saved));
  const localStorage = {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { values.set(key, value); }),
  };
  const matchMedia = vi.fn(() => ({ matches: systemDark }));
  const agenc = { setNativeTheme: vi.fn(), setZoomFactor: vi.fn() };
  const root = { classList: { toggle: vi.fn() }, dataset: {} as Record<string, string>, style: { setProperty: vi.fn(), removeProperty: vi.fn() } };
  vi.stubGlobal("window", { localStorage, matchMedia, agenc });
  vi.stubGlobal("document", { documentElement: root });
  return { localStorage, matchMedia, agenc, root };
}

afterEach(() => vi.unstubAllGlobals());

describe("Desktop appearance defaults", () => {
  it("defaults to the third approved writing cursor without changing other saved preferences", () => {
    const h = setup({ "agenc-desktop:app-theme": "light" });
    expect(CARET_STYLES[2].value).toBe("underline");
    expect(loadSettings().caretStyle).toBe("underline");
    expect(loadSettings().appTheme).toBe("light");
    applyTheme(loadSettings());
    expect(h.root.dataset.caretStyle).toBe("underline");
  });

  it.each(CARET_STYLES)("persists and applies the $label writing cursor", ({ value }) => {
    const h = setup();
    expect(saveSettings({ ...loadSettings(), caretStyle: value })).toBe(true);
    expect(loadSettings().caretStyle).toBe(value);
    applyTheme(loadSettings());
    expect(h.root.dataset.caretStyle).toBe(value);
  });

  it("defaults chat width and line spacing to today's column and line height", () => {
    const h = setup();
    expect(loadSettings()).toMatchObject({ chatWidth: "default", lineSpacing: "default" });
    applyTheme(loadSettings());
    expect(h.root.dataset.chatWidth).toBe("default");
    expect(h.root.dataset.lineSpacing).toBe("default");
  });

  it.each(CHAT_WIDTHS)("persists and applies the $label chat width", ({ value }) => {
    const h = setup();
    expect(saveSettings({ ...loadSettings(), chatWidth: value })).toBe(true);
    expect(loadSettings().chatWidth).toBe(value);
    applyTheme(loadSettings());
    expect(h.root.dataset.chatWidth).toBe(value);
  });

  it.each(LINE_SPACINGS)("persists and applies the $label line spacing", ({ value }) => {
    const h = setup();
    expect(saveSettings({ ...loadSettings(), lineSpacing: value })).toBe(true);
    expect(loadSettings().lineSpacing).toBe(value);
    applyTheme(loadSettings());
    expect(h.root.dataset.lineSpacing).toBe(value);
  });

  it.each(["", "unknown", "720"])("falls back to default for invalid chat width %s", value => {
    setup({ "agenc-desktop:chat-width": value });
    expect(loadSettings().chatWidth).toBe("default");
  });

  it.each(["", "unknown", "22"])("falls back to default for invalid line spacing %s", value => {
    setup({ "agenc-desktop:line-spacing": value });
    expect(loadSettings().lineSpacing).toBe("default");
  });

  it.each(["", "unknown", "3"])("falls back to underline for invalid cursor %s", value => {
    setup({ "agenc-desktop:caret-style": value });
    expect(loadSettings().caretStyle).toBe("underline");
  });

  it("applies appearance before awaiting native startup state", () => {
    const entry = readFileSync(new URL("../src/renderer/index.tsx", import.meta.url), "utf8");
    const apply = entry.indexOf("applyTheme(loadSettings());");
    expect(apply).toBeGreaterThan(-1);
    expect(apply).toBeLessThan(entry.indexOf("await window.agenc.windowFullscreen()"));
    expect(apply).toBeLessThan(entry.indexOf("await window.agenc.firstRunState()"));
  });

  it("lets the isolated Whisper preview use the same appearance defaults", () => {
    const entry = readFileSync(new URL("../src/renderer/whisper-preview.tsx", import.meta.url), "utf8");
    for (const key of ["app-theme", "theme-glass", "palette", "ui-font-size"]) {
      expect(entry).not.toContain(`localStorage.setItem("agenc-desktop:${key}"`);
    }
  });

  it.each([false, true])("starts dark with forest and glass off at 13px when system dark is %s", systemDark => {
    const h = setup({}, systemDark);
    const settings = loadSettings();
    expect(settings).toMatchObject({ appTheme: "dark", glassTheme: false, palette: "forest", uiFontSize: 13, codeFontSize: 12 });
    expect(h.localStorage.setItem).not.toHaveBeenCalled();
    applyTheme(settings);
    expect(h.root.classList.toggle).toHaveBeenCalledWith("theme-dark", true);
    expect(h.root.classList.toggle).toHaveBeenCalledWith("theme-glass", false);
    expect(h.root.dataset.palette).toBe("forest");
    expect(h.agenc.setNativeTheme).toHaveBeenCalledExactlyOnceWith("dark");
    expect(h.agenc.setZoomFactor).toHaveBeenCalledExactlyOnceWith(13 / 14);
    expect(h.matchMedia).not.toHaveBeenCalled();
  });

  it.each(["system", "light", "dark"] as const)("keeps saved %s appearance and explicit flat surfaces after reload", appTheme => {
    setup();
    const chosen = { ...loadSettings(), appTheme, glassTheme: false, palette: "ocean" as const, uiFontSize: 16 };
    saveSettings(chosen);
    expect(loadSettings()).toEqual(chosen);
  });

  it("fills only missing preferences without replacing a saved palette or size", () => {
    setup({ "agenc-desktop:palette": "sunset", "agenc-desktop:ui-font-size": "14" });
    expect(loadSettings()).toMatchObject({ appTheme: "dark", glassTheme: false, palette: "sunset", uiFontSize: 14 });
  });

  it.each(["", "garbage", "NaN", "Infinity", "11", "19"])("uses the new defaults for invalid stored values including UI size %s", size => {
    setup({ "agenc-desktop:app-theme": "invalid", "agenc-desktop:palette": "invalid", "agenc-desktop:ui-font-size": size });
    expect(loadSettings()).toMatchObject({ appTheme: "dark", glassTheme: false, palette: "forest", uiFontSize: 13 });
  });

  it.each([["0", "system"], ["1", "dark"]] as const)("preserves legacy toggle %s as %s", (legacy, appTheme) => {
    setup({ "agenc-desktop:theme-dark": legacy });
    expect(loadSettings().appTheme).toBe(appTheme);
  });

  it("prefers a saved modern choice over a legacy toggle", () => {
    setup({ "agenc-desktop:app-theme": "light", "agenc-desktop:theme-dark": "1" });
    expect(loadSettings().appTheme).toBe("light");
  });

  it.each([false, true])("still follows the OS when System is deliberately selected: %s", systemDark => {
    setup({ "agenc-desktop:app-theme": "system" }, systemDark);
    expect(resolveDark(loadSettings().appTheme)).toBe(systemDark);
  });

  it("uses the new appearance if browser storage is unavailable", () => {
    const h = setup();
    h.localStorage.getItem.mockImplementation(() => { throw Error("Storage unavailable"); });
    expect(loadSettings()).toMatchObject({ appTheme: "dark", glassTheme: false, palette: "forest", uiFontSize: 13 });
  });
});
