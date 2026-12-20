import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";

import { INTERFACE_COLORS, applyInterfaceColors, contrastPaint } from "../src/renderer/src/interfaceColors.js";
import { applyTheme, loadSettings, saveSettings } from "../src/renderer/src/settings.js";

function rgb(hex: string): number[] {
  return [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16));
}
function luminance(rgb: number[]): number {
  const [r, g, b] = rgb.map(value => value / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
  return r! * .2126 + g! * .7152 + b! * .0722;
}
function contrast(foreground: string, background: number[]): number {
  const a = luminance(rgb(foreground)), b = luminance(background);
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
}

const LOOK = {
  light: ["#ffffff", "#f9f9f9", "#f2f2f2"],
  dark: ["#171717", "#212121", "#2b2b2b", "#303030"],
} as const;

function surfaces(colors: { chat: string; sidebar: string; raised: string; menu: string }, dark: boolean): string[] {
  return [colors.chat, colors.sidebar, colors.raised, colors.menu, ...LOOK[dark ? "dark" : "light"]];
}

function fakeRoot(): { root: HTMLElement; properties: Map<string, string> } {
  const properties = new Map<string, string>();
  const root = {
    dataset: {} as Record<string, string>,
    style: {
      setProperty: (key: string, value: string) => properties.set(key, value),
      removeProperty: (key: string) => properties.delete(key),
    },
  } as unknown as HTMLElement;
  return { root, properties };
}

afterEach(() => vi.unstubAllGlobals());

it("raises text to 7:1 and borders and focus outlines to 3:1 for every preset", () => {
  const { root, properties } = fakeRoot();
  for (const preset of INTERFACE_COLORS) {
    for (const dark of [false, true]) {
      const colors = preset[dark ? "dark" : "light"];
      const paint = contrastPaint(colors, true, dark);
      const backs = surfaces(colors, dark);
      for (const background of backs) {
        const bg = rgb(background);
        expect(contrast(paint.text, bg), `${preset.id}/${dark}/text/${background}`).toBeGreaterThanOrEqual(7);
        expect(contrast(paint.muted, bg), `${preset.id}/${dark}/muted/${background}`).toBeGreaterThanOrEqual(7);
        expect(contrast(paint.ink3, bg), `${preset.id}/${dark}/ink3/${background}`).toBeGreaterThanOrEqual(7);
        expect(contrast(paint.border, bg), `${preset.id}/${dark}/border/${background}`).toBeGreaterThanOrEqual(3);
        expect(contrast(paint.borderStrong, bg), `${preset.id}/${dark}/borderStrong/${background}`).toBeGreaterThanOrEqual(3);
        expect(contrast(paint.heavy, bg), `${preset.id}/${dark}/heavy/${background}`).toBeGreaterThanOrEqual(3);
        expect(contrast(paint.focus, bg), `${preset.id}/${dark}/focus/${background}`).toBeGreaterThanOrEqual(3);
      }
      applyInterfaceColors(root, preset.id, dark, true);
      expect(properties.get("--ui-text-muted")).toBe(paint.muted);
      expect(properties.get("--ui-border")).toBe(paint.border);
      expect(properties.get("--ui-border-strong")).toBe(paint.borderStrong);
      expect(properties.get("--ui-focus")).toBe(paint.focus);
      expect(properties.get("--ui-input-focus")).toBe(paint.muted);
      expect(properties.get("--look-ink-2")).toBe(paint.muted);
      expect(properties.get("--look-ink-3")).toBe(paint.ink3);
      expect(properties.get("--look-line")).toBe(paint.border);
      expect(properties.get("--look-line-strong")).toBe(paint.borderStrong);
      expect(properties.get("--look-line-heavy")).toBe(paint.heavy);
      if (preset.id !== "original" || paint.text !== colors.text) {
        expect(properties.get("--ui-text")).toBe(paint.text);
      } else {
        expect(properties.has("--ui-text")).toBe(false);
      }
      expect(contrast("#989898", rgb("#000000")), "terminal muted").toBeGreaterThanOrEqual(7);
      expect(contrast("#5e5e5e", rgb("#000000")), "terminal border").toBeGreaterThanOrEqual(3);
      expect(contrast("#767676", rgb("#000000")), "terminal border strong").toBeGreaterThanOrEqual(3);
    }
  }
});

it("does not change tokens when higher contrast is off", () => {
  const { root, properties } = fakeRoot();
  for (const preset of INTERFACE_COLORS) {
    for (const dark of [false, true]) {
      const colors = preset[dark ? "dark" : "light"];
      const off = contrastPaint(colors, false, dark);
      expect(off.text).toBe(colors.text);
      expect(off.muted).toBe(colors.muted);
      expect(off.border).toBe(colors.border);
      expect(off.borderStrong).toBe(colors.borderStrong);
      expect(off.focus).toBe(colors.accent);
      expect(off.ink3).toBe("#8f8f8f");
      applyInterfaceColors(root, preset.id, dark, false);
      const first = Object.fromEntries(properties);
      if (preset.id === "original") {
        expect(properties.size).toBe(0);
      } else {
        expect(first["--ui-text"]).toBe(colors.text);
        expect(first["--ui-text-muted"]).toBe(colors.muted);
        expect(first["--ui-border"]).toBe(colors.border);
        expect(first["--ui-border-strong"]).toBe(colors.borderStrong);
        expect(first["--ui-accent"]).toBe(colors.accent);
      }
      expect(first["--ui-focus"]).toBeUndefined();
      expect(first["--look-ink-3"]).toBeUndefined();
      expect(first["--look-line"]).toBeUndefined();
      expect(first["--ui-input-focus"]).toBeUndefined();
      applyInterfaceColors(root, preset.id, dark, true);
      applyInterfaceColors(root, preset.id, dark, false);
      expect(Object.fromEntries(properties)).toEqual(first);
    }
  }
  const css = readFileSync(new URL("../src/renderer/styles.css", import.meta.url), "utf8");
  expect(css).toContain("outline: 2px solid var(--ui-focus, rgba(0, 0, 0, 0.35))");
  expect(css).toContain("html.contrast-more .tcore");
});

it("saves the switch and follows it or prefers-contrast without resting changes", async () => {
  const storage = new Map<string, string>();
  const properties = new Map<string, string>();
  const classes = new Set<string>();
  let moreContrast = false;
  const root = {
    classList: { toggle: (name: string, on: boolean) => { if (on) classes.add(name); else classes.delete(name); } },
    dataset: {} as Record<string, string>,
    style: {
      setProperty: (key: string, value: string) => properties.set(key, value),
      removeProperty: (key: string) => properties.delete(key),
    },
  };
  vi.stubGlobal("document", { documentElement: root });
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
    matchMedia: (query: string) => ({ matches: query === "(prefers-contrast: more)" ? moreContrast : false, addEventListener() {}, removeEventListener() {} }),
    agenc: { platform: "darwin", setNativeTheme: () => {}, setZoomFactor: () => {} },
    location: { search: "" },
  });
  expect(loadSettings().higherContrast).toBe(false);
  expect(saveSettings({ ...loadSettings(), higherContrast: true })).toBe(true);
  expect(loadSettings().higherContrast).toBe(true);
  expect(storage.get("agenc-desktop:higher-contrast")).toBe("1");
  expect(saveSettings({ ...loadSettings(), higherContrast: false })).toBe(true);
  expect(loadSettings().higherContrast).toBe(false);
  expect(storage.get("agenc-desktop:higher-contrast")).toBe("0");

  const base = { ...loadSettings(), interfaceColors: "mocha" as const, appTheme: "light" as const, higherContrast: false };
  applyTheme(base);
  const resting = Object.fromEntries(properties);
  expect(classes.has("contrast-more")).toBe(false);
  expect(resting["--ui-text"]).toBe(INTERFACE_COLORS.find(preset => preset.id === "mocha")!.light.text);
  expect(resting["--ui-text-muted"]).toBe(INTERFACE_COLORS.find(preset => preset.id === "mocha")!.light.muted);
  expect(resting["--look-ink-3"]).toBeUndefined();

  applyTheme({ ...base, higherContrast: true });
  expect(classes.has("contrast-more")).toBe(true);
  expect(contrast(properties.get("--ui-text-muted")!, rgb("#fffcf8"))).toBeGreaterThanOrEqual(7);
  expect(contrast(properties.get("--ui-border")!, rgb("#f1eae6"))).toBeGreaterThanOrEqual(3);
  expect(contrast(properties.get("--ui-focus")!, rgb("#fffcf8"))).toBeGreaterThanOrEqual(3);

  moreContrast = true;
  applyTheme(base);
  expect(classes.has("contrast-more")).toBe(true);
  moreContrast = false;
  applyTheme(base);
  expect(classes.has("contrast-more")).toBe(false);
  expect(Object.fromEntries(properties)).toEqual(resting);

  const { SETTINGS_SEARCH_ROWS, settingsSearchEntries } = await import("../src/renderer/src/components/SettingsView.js");
  const { searchSettings } = await import("../src/renderer/src/settingsSearch.js");
  const appearance = settingsSearchEntries([{ id: "appearance", label: "Appearance" }]);
  expect(searchSettings(appearance, "contrast").some(entry => entry.name === "Higher contrast")).toBe(true);
  expect(searchSettings(appearance, "higher contrast").some(entry => entry.name === "Higher contrast")).toBe(true);
  expect(SETTINGS_SEARCH_ROWS.appearance.some(row => row.key === "appearance.higherContrast" && row.name === "Higher contrast")).toBe(true);
});
