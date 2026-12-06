import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  applyTheme,
  loadSettings,
  PALETTES,
  saveSettings,
} from "../src/renderer/src/settings.js";

const settingsViewSource = readFileSync(
  new URL(
    "../src/renderer/src/components/SettingsView.tsx",
    import.meta.url,
  ),
  "utf8",
);
const styles = readFileSync(
  new URL("../src/renderer/styles.css", import.meta.url),
  "utf8",
);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("backdrop palette", () => {
  it("persists every palette and applies it to the document root", () => {
    const storage = new Map<string, string>();
    const dataset: Record<string, string> = {};
    const root = {
      classList: { toggle: vi.fn() },
      dataset,
      style: { setProperty: vi.fn(), removeProperty: vi.fn() },
    };
    const localStorage = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    };

    vi.stubGlobal("document", { documentElement: root });
    vi.stubGlobal("window", {
      agenc: {
        setNativeTheme: vi.fn(),
        setZoomFactor: vi.fn(),
      },
      localStorage,
      matchMedia: () => ({ matches: true }),
    });

    for (const palette of PALETTES) {
      const settings = { ...loadSettings(), palette: palette.id };
      saveSettings(settings);
      applyTheme(settings);

      expect(storage.get("agenc-desktop:palette")).toBe(palette.id);
      expect(loadSettings().palette).toBe(palette.id);
      expect(dataset.palette).toBe(palette.id);
    }
  });

  it("exposes each swatch as a pressed-state button", () => {
    expect(settingsViewSource).toContain('type="button"');
    expect(settingsViewSource).toContain("aria-label={palette.label}");
    expect(settingsViewSource).toContain(
      "aria-pressed={settings.palette === palette.id}",
    );
  });

  it("previews the palette through glass settings without tinting the reading pane", () => {
    expect(styles).toMatch(
      /html\.theme-glass\.theme-dark \.settings-panel\s*\{[^}]*background:\s*rgba\(16, 17, 20, 0\.78\)[^}]*backdrop-filter:\s*var\(--glass-blur\)/s,
    );
    expect(styles).toMatch(
      /html\.theme-glass:not\(\.theme-dark\) \.settings-panel\s*\{[^}]*background:\s*rgba\(251, 251, 252, 0\.78\)[^}]*backdrop-filter:\s*var\(--glass-blur\)/s,
    );
    expect(styles).toMatch(
      /html\.theme-glass\.theme-dark \.panel\s*\{[^}]*background:\s*var\(--chat-surface\)[^}]*backdrop-filter:\s*none/s,
    );
  });
});
