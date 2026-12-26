import { describe, expect, it } from "vitest";
import { matchesShortcut, shortcutConflict } from "../src/renderer/src/shortcutValidation.js";
import { buildApplicationMenuTemplate } from "../src/main/app-menu.js";

const defaults = { shortcutNewSession: "CommandOrControl+N", shortcutReconnect: "CommandOrControl+R", shortcutModelPicker: "CommandOrControl+M" };
describe("Settings shortcuts", () => {
  it("rejects duplicate actions, aliases and reserved native editing/search keys", () => {
    expect(shortcutConflict(defaults, "shortcutNewSession", "CmdOrCtrl+R")).toContain("Reconnect");
    for (const key of ["K", "C", "V", "X", "Z", "W", "Q", "=", "Plus", "-", "0"]) {
      expect(shortcutConflict(defaults, "shortcutNewSession", `CommandOrControl+${key}`)).toContain("Reserved");
    }
    expect(shortcutConflict(defaults, "shortcutNewSession", "CommandOrControl+Shift+N")).toBeNull();
    expect(shortcutConflict(defaults, "shortcutNewSession", defaults.shortcutNewSession)).toBeNull();
    expect(shortcutConflict(defaults, "shortcutNewSession", "Control+M", "darwin")).toBeNull();
    expect(shortcutConflict(defaults, "shortcutNewSession", "Control+M", "linux")).toContain("Model picker");
  });
  it("matches exact native modifiers on each platform", () => {
    const base = { key: "m", ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };
    expect(matchesShortcut(defaults.shortcutModelPicker, { ...base, metaKey: true }, "darwin")).toBe(true);
    expect(matchesShortcut(defaults.shortcutModelPicker, { ...base, ctrlKey: true }, "darwin")).toBe(false);
    expect(matchesShortcut(defaults.shortcutModelPicker, { ...base, ctrlKey: true }, "linux")).toBe(true);
    expect(matchesShortcut(defaults.shortcutModelPicker, { ...base, ctrlKey: true, altKey: true }, "linux")).toBe(false);
    expect(matchesShortcut(defaults.shortcutModelPicker, { ...base, metaKey: true, shiftKey: true }, "darwin")).toBe(false);
    expect(matchesShortcut("Control+M", { ...base, ctrlKey: true }, "darwin")).toBe(true);
  });
  it("does not assign native reload a shortcut that competes with reconnect", () => {
    const noop = () => {};
    for (const platform of ["darwin", "linux", "win32"] as const) {
      const menu = buildApplicationMenuTemplate({ platform, appName: "AgenC", actions: {
        newSession: noop, modelPicker: noop, reconnect: noop, reloadDaemon: noop, openAbout: noop,
      } });
      const view = menu.find(item => item.label === "View")?.submenu;
      if (!Array.isArray(view)) throw Error("View menu missing");
      expect(view.filter(item => item.role === "reload" || item.role === "forceReload").map(item => item.accelerator)).toEqual(["", ""]);
    }
  });
});
