import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  SHORTCUT_ROWS, acceleratorParts, fixedShortcuts, isShortcutSheetKey, shortcutGroups,
} from "../src/renderer/src/keyboardShortcuts.js";
import { ShortcutKeys } from "../src/renderer/src/components/ShortcutSheet.js";
import { sendKeys } from "../src/renderer/src/sendShortcut.js";

const choices = {
  shortcutNewSession: "CommandOrControl+Shift+J",
  shortcutReconnect: "Alt+F12",
  shortcutModelPicker: "CmdOrCtrl+Alt+7",
  modifiedSend: true,
};
const event = {
  key: "/", code: "Slash", ctrlKey: false, metaKey: false, shiftKey: false, altKey: false,
  isComposing: false, repeat: false, defaultPrevented: false,
};

describe("Keyboard shortcuts", () => {
  it.each(["darwin", "win32", "linux"])("opens only for the primary modifier and slash on %s", platform => {
    const mac = platform === "darwin";
    const open = { ...event, ctrlKey: !mac, metaKey: mac };
    expect(isShortcutSheetKey(open, platform)).toBe(true);
    for (const other of [
      event, { ...event, ctrlKey: mac, metaKey: !mac }, { ...open, ctrlKey: true, metaKey: true },
      { ...open, shiftKey: true }, { ...open, altKey: true }, { ...open, key: "k" },
      { ...open, defaultPrevented: true }, { ...open, isComposing: true }, { ...open, repeat: true },
    ]) expect(isShortcutSheetKey(other, platform)).toBe(false);
  });

  it.each(["darwin", "win32", "linux"])("accepts a German Shift+7 slash with the primary modifier on %s", platform => {
    const mac = platform === "darwin";
    const slash = { ...event, code: "Digit7", shiftKey: true, ctrlKey: !mac, metaKey: mac };
    expect(isShortcutSheetKey(slash, platform)).toBe(true);
    for (const other of [
      { ...slash, key: "&" }, { ...slash, key: "7", shiftKey: false }, { ...slash, key: "?", code: "Slash" },
      { ...slash, ctrlKey: false, metaKey: false }, { ...slash, ctrlKey: mac, metaKey: !mac },
      { ...slash, ctrlKey: true, metaKey: true }, { ...slash, altKey: true },
      { ...slash, repeat: true }, { ...slash, isComposing: true }, { ...slash, defaultPrevented: true },
    ]) expect(isShortcutSheetKey(other, platform)).toBe(false);
  });

  it.each(["darwin", "win32", "linux"])("shows the current Settings values and platform labels on %s", platform => {
    const [primary, alt] = platform === "darwin" ? ["Cmd", "Option"] : ["Ctrl", "Alt"];
    for (const modifiedSend of [true, false]) {
      const groups = shortcutGroups({ ...choices, modifiedSend }, platform);
      const entries = groups.flatMap(group => group.shortcuts);
      const keys = new Map(entries.map(item => [item.name, item.chords]));
      expect(keys.size).toBe(entries.length);
      for (const row of Object.values(SHORTCUT_ROWS)) expect(keys.has(row.name), row.name).toBe(true);
      for (const { row, chords } of Object.values(fixedShortcuts(platform))) expect(keys.get(row.name)).toEqual(chords);
      expect(keys.get(SHORTCUT_ROWS.all.name)).toEqual([[primary, "/"]]);
      expect(keys.get(SHORTCUT_ROWS.zoomIn.name)).toEqual([[primary, "+"], [primary, "="]]);
      expect(keys.get(SHORTCUT_ROWS.zoomOut.name)).toEqual([[primary, "-"]]);
      expect(keys.get(SHORTCUT_ROWS.actualSize.name)).toEqual([[primary, "0"]]);
      expect(keys.get(SHORTCUT_ROWS.newSession.name)).toEqual([[primary, "Shift", "J"]]);
      expect(keys.get(SHORTCUT_ROWS.reconnect.name)).toEqual([[alt, "F12"]]);
      expect(keys.get(SHORTCUT_ROWS.modelPicker.name)).toEqual([[primary, alt, "7"]]);
      expect(keys.get(SHORTCUT_ROWS.send.name)).toEqual([sendKeys(modifiedSend, platform)]);
      expect(keys.get(SHORTCUT_ROWS.newline.name)).toEqual([modifiedSend ? ["Enter"] : ["Shift", "Enter"]]);
    }
  });

  it("distinguishes an explicit Control key from the Mac primary modifier", () => {
    expect(acceleratorParts("CommandOrControl+Control+Alt+F2", "darwin")).toEqual(["Cmd", "Ctrl", "Option", "F2"]);
    expect(acceleratorParts("Control+Alt+F2", "win32")).toEqual(["Ctrl", "Alt", "F2"]);
  });

  it("covers contextual actions alongside the app-wide keys", () => {
    const groups = shortcutGroups(choices, "linux");
    expect(groups.every(group => group.title && group.shortcuts.length > 0)).toBe(true);
    const chords = groups.flatMap(group => group.shortcuts.flatMap(item => item.chords.map(chord => chord.join("+"))));
    expect(chords).toEqual(expect.arrayContaining([
      "Ctrl+K", "Ctrl+F", "Shift+F10", "ContextMenu", "Escape", "Backspace", "Home", "End",
      "Shift+Enter", "Shift+Tab", "PageUp", "/", "@", "$", "Tab", "1–9", "Space",
      "←", "→", "↑", "↓", "Delete", "Ctrl+F6", "Ctrl+Enter", "Ctrl+C", "Ctrl+S",
      "Shift+Arrow keys", "+", "=", "-", "0",
    ]));
  });

  it("separates alternative keys from simultaneous combinations", () => {
    const html = renderToStaticMarkup(createElement(ShortcutKeys, { chords: [["Shift", "Tab"], ["Escape"]] }));
    expect(html).toContain("<kbd>Shift</kbd><kbd>Tab</kbd>");
    expect(html).toContain(">or<");
    expect(html).toContain("<kbd>Escape</kbd>");
  });
});
