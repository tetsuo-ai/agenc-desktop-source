import { describe, expect, it } from "vitest";

import {
  SHORTCUT_ROWS, newlineKeys, sheetAndNewlineChords, sheetKeys, shortcutGroups,
} from "../src/renderer/src/keyboardShortcuts.js";

const settings = {
  shortcutNewSession: "CommandOrControl+Shift+J",
  shortcutReconnect: "Alt+F12",
  shortcutModelPicker: "CmdOrCtrl+Alt+7",
};

describe("sheet and newline display keys", () => {
  it.each(["darwin", "linux"] as const)("keeps helper key order and shortcut-row chords on %s", platform => {
    const primary = platform === "darwin" ? "Cmd" : "Ctrl";
    expect(sheetKeys(platform)).toEqual([primary, "/"]);
    for (const modifiedSend of [true, false]) {
      expect(newlineKeys(modifiedSend)).toEqual(modifiedSend ? ["Enter"] : ["Shift", "Enter"]);
      const displayed = sheetAndNewlineChords(platform, modifiedSend);
      expect(displayed.all).toEqual([[primary, "/"]]);
      expect(displayed.newline).toEqual([modifiedSend ? ["Enter"] : ["Shift", "Enter"]]);
      const entries = shortcutGroups({ ...settings, modifiedSend }, platform).flatMap(group => group.shortcuts);
      const keys = new Map(entries.map(item => [item.name, item.chords]));
      expect(keys.get(SHORTCUT_ROWS.all.name)).toEqual(displayed.all);
      expect(keys.get(SHORTCUT_ROWS.newline.name)).toEqual(displayed.newline);
    }
  });
});
