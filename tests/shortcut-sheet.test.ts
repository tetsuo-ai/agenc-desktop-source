import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  SHORTCUT_CATALOG,
  SHORTCUT_ROWS,
  SHORTCUT_SHEET_CLOSE_KEY,
  acceleratorKeys,
  isShortcutSheetChord,
  isShortcutSheetClose,
  shortcutSheetGroups,
  shortcutSheetKeys,
} from "../src/renderer/src/shortcutCatalog.js";

const linux = {
  platform: "linux",
  shortcutNewSession: "CommandOrControl+Shift+N",
  shortcutReconnect: "Alt+R",
  shortcutModelPicker: "Control+M",
  modifiedSend: true,
};

const chords = (platformChoices: typeof linux) =>
  Object.fromEntries(shortcutSheetGroups(platformChoices).flatMap((group) => group.items).map((item) => [item.id, item.chords]));

describe("keyboard shortcuts sheet", () => {
  it("feeds the sheet and the settings rows from the same catalog", () => {
    const settingsIds = Object.keys(SHORTCUT_ROWS);
    const sheet = shortcutSheetGroups(linux).flatMap((group) => group.items);
    const fromCatalog = SHORTCUT_CATALOG.filter((item) => item.inSettings).map((item) => item.id);
    expect([...settingsIds].sort()).toEqual([...fromCatalog].sort());
    expect(settingsIds).toEqual(["newSession", "reconnect", "modelPicker", "history", "send", "newline", "searchSessions", "searchSettings"]);
    expect(sheet.map((item) => item.id)).toEqual(SHORTCUT_CATALOG.map((item) => item.id));
    for (const id of settingsIds) {
      const row = SHORTCUT_ROWS[id as keyof typeof SHORTCUT_ROWS];
      expect(sheet.find((item) => item.id === id)?.name).toBe(row.name);
    }
    const settingsView = readFileSync(resolve(import.meta.dirname, "../src/renderer/src/components/SettingsView.tsx"), "utf8");
    expect(settingsView).toContain("shortcutCatalog.js");
    expect(settingsView).not.toContain("Ctrl/Cmd");
    expect(settingsView).not.toContain("FIXED_SHORTCUTS");
  });

  it("uses Cmd+/ on macOS and Ctrl+/ elsewhere", () => {
    expect(shortcutSheetKeys("darwin")).toEqual(["Cmd", "/"]);
    expect(shortcutSheetKeys("linux")).toEqual(["Ctrl", "/"]);
    expect(shortcutSheetKeys("win32")).toEqual(["Ctrl", "/"]);
    const slash = { key: "/", code: "Slash", altKey: false, shiftKey: false, repeat: false, isComposing: false };
    expect(isShortcutSheetChord({ ...slash, metaKey: true, ctrlKey: false }, "darwin")).toBe(true);
    expect(isShortcutSheetChord({ ...slash, metaKey: false, ctrlKey: true }, "darwin")).toBe(false);
    expect(isShortcutSheetChord({ ...slash, metaKey: false, ctrlKey: true }, "linux")).toBe(true);
    expect(isShortcutSheetChord({ ...slash, metaKey: true, ctrlKey: false }, "linux")).toBe(false);
    expect(isShortcutSheetChord({ ...slash, metaKey: false, ctrlKey: true }, "win32")).toBe(true);
    expect(isShortcutSheetChord({ ...slash, metaKey: false, ctrlKey: true, shiftKey: true }, "linux")).toBe(false);
    expect(isShortcutSheetChord({ ...slash, metaKey: false, ctrlKey: true, altKey: true }, "linux")).toBe(false);
    expect(chords({ ...linux, platform: "darwin" }).openSheet).toEqual([["Cmd", "/"]]);
    expect(chords(linux).openSheet).toEqual([["Ctrl", "/"]]);
  });

  it("closes on Escape", () => {
    expect(SHORTCUT_SHEET_CLOSE_KEY).toBe("Escape");
    expect(isShortcutSheetClose({ key: "Escape" })).toBe(true);
    expect(isShortcutSheetClose({ key: "Enter" })).toBe(false);
    expect(chords(linux).close).toEqual([["Escape"]]);
  });

  it("shows the person's shortcuts and the send key they chose", () => {
    const mac = chords({ ...linux, platform: "darwin", modifiedSend: false, shortcutReconnect: "Alt+Shift+R" });
    expect(mac.newSession).toEqual([["Cmd", "Shift", "N"]]);
    expect(mac.reconnect).toEqual([["Option", "Shift", "R"]]);
    expect(mac.modelPicker).toEqual([["Ctrl", "M"]]);
    expect(mac.send).toEqual([["Enter"]]);
    expect(mac.newline).toEqual([["Shift", "Enter"]]);
    expect(mac.searchSessions).toEqual([["Cmd", "K"]]);
    const chosen = chords(linux);
    expect(chosen.send).toEqual([["Ctrl", "Enter"]]);
    expect(chosen.newline).toEqual([["Enter"]]);
    expect(chosen.reconnect).toEqual([["Alt", "R"]]);
    expect(chosen.searchSettings).toEqual([["Ctrl", "F"]]);
    expect(acceleratorKeys("CommandOrControl+Alt+J", "darwin")).toEqual(["Cmd", "Option", "J"]);
    expect(acceleratorKeys("CommandOrControl+Alt+J", "linux")).toEqual(["Ctrl", "Alt", "J"]);
  });
});
