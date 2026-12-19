import { describe, expect, it, vi } from "vitest";
import {
  REPORT_PROBLEM_URL,
  acceleratorKeys,
  matchPaletteActions,
  paletteActions,
  toggledTheme,
  type PaletteActionId,
  type PaletteHandlers,
} from "./paletteActions.js";
import { askToPost, postAskedFor, resetOpenJobsMemoryForTest } from "./components/market/openJobsMemory.js";

const IDS: readonly PaletteActionId[] = [
  "new-chat", "open-market", "open-market-jobs", "post-request", "open-settings",
  "open-shortcuts", "open-plugins", "toggle-theme", "report-problem",
];

function handlers(): PaletteHandlers & Record<PaletteActionId, ReturnType<typeof vi.fn>> {
  return Object.fromEntries(IDS.map((id) => [id, vi.fn()])) as never;
}

describe("Cmd+K palette actions", () => {
  it("lists the nine actions in a fixed order, each running its own handler", () => {
    const bound = handlers();
    const actions = paletteActions(bound);
    expect(actions.map((action) => action.label)).toEqual([
      "New chat", "Open Market", "Open Market jobs", "Post a request", "Open Settings",
      "Open Shortcuts", "Open Plugins", "Switch light and dark", "Report a problem",
    ]);
    for (const action of actions) {
      action.run();
      expect(bound[action.id]).toHaveBeenCalledTimes(1);
      for (const other of IDS.filter((id) => id !== action.id)) {
        expect(bound[other].mock.calls.length).toBeLessThanOrEqual(1);
      }
    }
    expect(IDS.every((id) => bound[id].mock.calls.length === 1)).toBe(true);
  });

  it("shows New chat's configured keys and none for actions without a shortcut", () => {
    const actions = paletteActions(handlers(), { newSession: "CommandOrControl+N" });
    expect(actions.find((action) => action.id === "new-chat")?.keys).toEqual(["Ctrl/Cmd", "N"]);
    expect(actions.filter((action) => action.keys !== undefined).map((action) => action.id)).toEqual(["new-chat"]);
    expect(paletteActions(handlers(), { newSession: "Alt+Shift+J" })[0]?.keys).toEqual(["Alt", "Shift", "J"]);
    expect(paletteActions(handlers(), { newSession: "" })[0]?.keys).toBeUndefined();
    expect(acceleratorKeys(undefined)).toBeUndefined();
  });

  it("matches typed words the way chats do: case-insensitive, contained in the name or its other words", () => {
    const actions = paletteActions(handlers());
    const labels = (query: string) => matchPaletteActions(actions, query).map((action) => action.label);
    expect(labels("")).toHaveLength(9);
    expect(labels("   ")).toHaveLength(9);
    expect(labels("SETTINGS")).toEqual(["Open Settings"]);
    expect(labels("market")).toEqual(["Open Market", "Open Market jobs"]);
    expect(labels("dark")).toEqual(["Switch light and dark"]);
    expect(labels("theme")).toEqual(["Switch light and dark"]);
    expect(labels("bug")).toEqual(["Report a problem"]);
    expect(labels("shortcut")).toEqual(["Open Shortcuts"]);
    expect(labels("plug")).toEqual(["Open Plugins"]);
    expect(labels("new chat")).toEqual(["New chat"]);
    expect(labels("zzz-no-such-thing")).toEqual([]);
  });

  it("switches to the opposite of the theme on screen, and reports problems on the bug template", () => {
    expect(toggledTheme(true)).toBe("light");
    expect(toggledTheme(false)).toBe("dark");
    expect(REPORT_PROBLEM_URL).toBe(
      "https://github.com/tetsuo-ai/agenc-desktop-source/issues/new?template=bug_report.yml",
    );
  });

  it("keeps Post a request's ask as a plain flag until Hire reads it", () => {
    resetOpenJobsMemoryForTest();
    expect(postAskedFor()).toBe(false);
    askToPost(true);
    expect(postAskedFor()).toBe(true);
    askToPost(false);
    expect(postAskedFor()).toBe(false);
    askToPost(true);
    resetOpenJobsMemoryForTest();
    expect(postAskedFor()).toBe(false);
  });
});
