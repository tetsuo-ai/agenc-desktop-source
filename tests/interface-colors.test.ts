import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { CODE_COLORS, INTERFACE_COLORS, applyInterfaceColors, resolveInterfaceColors } from "../src/renderer/src/interfaceColors.js";
import { loadSettings, saveSettings } from "../src/renderer/src/settings.js";
import { messagesBackground, messagesTheme } from "../src/shared/messages.js";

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

afterEach(() => vi.unstubAllGlobals());

it("offers four distinct color pairs with readable text, including tinted glass on extreme backdrops", () => {
  const presets = INTERFACE_COLORS.filter(preset => preset.id !== "original");
  expect(presets.map(preset => preset.id)).toEqual(["midnight", "violet", "moss", "mocha"]);
  for (const mode of ["dark", "light"] as const) {
    expect(new Set(presets.map(preset => preset[mode].sidebar)).size).toBe(presets.length);
    for (const preset of presets) {
      const colors = preset[mode];
      for (const surface of [colors.chat, colors.sidebar, colors.raised]) {
        for (const ink of [colors.text, colors.muted, colors.accent]) {
          expect(contrast(ink, rgb(surface)), `${preset.id}/${mode}/${ink}/${surface}`).toBeGreaterThanOrEqual(4.5);
        }
      }
      expect(contrast(colors.link, rgb(colors.chat)), `${preset.id}/${mode}/link`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colors.code, rgb(colors.sidebar)), `${preset.id}/${mode}/code`).toBeGreaterThanOrEqual(4.5);
      const code = CODE_COLORS[preset.id][mode];
      expect(code.border).toBe(colors.border);
      expect(code.headerBg).toBe(code.bg);
      for (const [role, ink] of Object.entries(code)) {
        if (["bg", "border", "headerBg"].includes(role)) continue;
        expect(contrast(ink, rgb(code.bg)), `${preset.id}/${mode}/${role}`).toBeGreaterThanOrEqual(4.5);
      }
      for (const backdrop of [0, 255]) {
        const glass = rgb(colors.sidebar).map(channel => channel * .94 + backdrop * .06);
        expect(contrast(colors.text, glass), `${preset.id}/${mode} glass text`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(colors.muted, glass), `${preset.id}/${mode} glass muted`).toBeGreaterThanOrEqual(4.5);
      }
    }
  }
});

it("knows the page of every palette ahead of the private page of Messages, so its pane opens in the same color", () => {
  const pages = [...readFileSync(new URL("../src/renderer/src/look/tokens.css", import.meta.url), "utf8").matchAll(/--look-page: (#\w{6});/g)].map(match => match[1]);
  expect(pages).toHaveLength(2);
  for (const [at, mode] of (["light", "dark"] as const).entries()) for (const { id, ...colors } of INTERFACE_COLORS)
    for (const layout of ["look", "classic"]) for (const material of ["flat", "glass"]) {
      const theme = messagesTheme(`${mode}:${id}:${layout}:${material}:pill:aurora:balanced`);
      expect(theme).toContain(id);
      expect(messagesBackground(theme), theme).toBe(id === "original" && layout === "look" ? pages[at] : colors[mode].chat);
    }
  expect(messagesBackground(messagesTheme("nothing known"))).toBe(INTERFACE_COLORS[0]!.dark.chat);
});

it("persists color choices independently of theme and backdrop, and restores Original without stale overrides", () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("window", { localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  } });
  const properties = new Map<string, string>();
  const root = { dataset: {}, style: {
    setProperty: (key: string, value: string) => properties.set(key, value),
    removeProperty: (key: string) => properties.delete(key),
  } } as unknown as HTMLElement;
  expect(loadSettings().interfaceColors).toBe("original");
  for (const preset of INTERFACE_COLORS) {
    const settings = { ...loadSettings(), interfaceColors: preset.id, appTheme: "system" as const, glassTheme: true, palette: "sunset" as const };
    expect(saveSettings(settings)).toBe(true);
    expect(loadSettings()).toEqual(settings);
    for (const dark of [true, false]) {
      applyInterfaceColors(root, preset.id, dark);
      expect(root.dataset.interfaceColors).toBe(preset.id);
      if (preset.id !== "original") {
        const colors = preset[dark ? "dark" : "light"];
        const code = CODE_COLORS[preset.id][dark ? "dark" : "light"];
        expect(Object.fromEntries(properties)).toEqual({
          "--ui-surface-0": colors.chat,
          "--ui-surface-1": colors.sidebar,
          "--ui-surface-2": colors.raised,
          "--ui-text": colors.text,
          "--ui-text-muted": colors.muted,
          "--ui-border": colors.border,
          "--ui-border-strong": colors.borderStrong,
          "--ui-accent": colors.accent,
          "--ui-accent-soft": `color-mix(in srgb, ${colors.accent} 14%, ${colors.chat})`,
          "--menu-surface": colors.menu,
          "--link": colors.link,
          "--code-inline": colors.code,
          "--code-bg": code.bg,
          "--code-fg": code.fg,
          "--code-border": code.border,
          "--code-header-bg": code.headerBg,
          "--code-header-fg": code.fg,
          "--code-header-border": code.border,
          "--syn-comment": code.comment,
          "--syn-keyword": code.keyword,
          "--syn-string": code.string,
          "--syn-number": code.number,
          "--syn-title": code.title,
          "--syn-type": code.type,
          "--syn-attr": code.attr,
          "--syn-deletion": code.deletion,
        });
      }
    }
  }
  for (const invalid of ["original", "invalid", "constructor", "__proto__", null, undefined, {}, "url(https://example.test)"]) {
    applyInterfaceColors(root, invalid, false);
    expect(root.dataset.interfaceColors).toBe("original");
    expect(properties.size).toBe(0);
    expect(resolveInterfaceColors(invalid)).toBe("original");
  }
  storage.set("agenc-desktop:interface-colors", "invalid");
  expect(loadSettings().interfaceColors).toBe("original");
});

it.each([
  ["harbor", "midnight"], ["slate", "midnight"], ["plum", "violet"],
  ["grove", "moss"], ["ember", "mocha"],
] as const)("migrates stored %s to %s", (oldId, newId) => {
  const storage = new Map<string, string>([["agenc-desktop:interface-colors", oldId]]);
  vi.stubGlobal("window", { localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  } });
  expect(resolveInterfaceColors(oldId)).toBe(newId);
  expect(loadSettings().interfaceColors).toBe(newId);
  expect(storage.get("agenc-desktop:interface-colors")).toBe(newId);
});
