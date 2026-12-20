import { describe, expect, it } from "vitest";
import { windowTitle } from "../src/renderer/src/windowTitle.js";

const chat = { sessionId: "sample-chat", cwd: "/fixture/project", title: "First line\nMore detail" };

describe("window title", () => {
  it("follows the visible sidebar label through a rename and a return to the start screen", () => {
    expect(windowTitle("main", chat, {}, true)).toBe("First line");
    const renamed = { [chat.sessionId]: { title: "Notes & ideas" } };
    expect(windowTitle("main", chat, renamed, true)).toBe("Notes & ideas");
    expect(windowTitle("main", { sessionId: "another-chat", objective: "Next task" }, renamed, true)).toBe("Next task");
    expect(windowTitle("main", null, renamed, true)).toBe("AgenC");
  });

  it("uses the same fallback and title formatting as the non-compact sidebar", () => {
    expect(windowTitle("main", chat, {}, false)).toBe("project");
    expect(windowTitle("main", chat, { [chat.sessionId]: { title: "Notes…" } }, false)).toBe("Notes");
  });

  it.each([
    ["settings", "Settings"],
    ["market", "Market"],
    ["routines", "Routines"],
    ["plugins", "Plugins"],
  ] as const)("uses only the section name in %s, even with a chat selected", (view, expected) => {
    expect(windowTitle(view, chat, {}, true)).toBe(expected);
  });
});
