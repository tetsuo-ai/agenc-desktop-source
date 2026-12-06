import { describe, expect, it } from "vitest";
import { newChatAheadOptions } from "../src/renderer/src/newChatAhead.js";

// The welcome composer's request for a session made ahead of a new chat's first message.
const base = {
  creating: false, projectMode: "project" as const, cwd: "/work/project",
  model: "deepseek-flash", provider: "deepseek", permissionMode: "acceptEdits" as const, lightMode: true,
  timeline: true, worktreeNext: false,
};

describe("a session made ahead of a new chat", () => {
  it("asks for the options a quick start with these settings sends", () => {
    expect(newChatAheadOptions(base)).toEqual({
      cwd: "/work/project", worktree: { hint: "", ifConfigured: true }, model: "deepseek-flash", provider: "deepseek",
      permissionMode: "acceptEdits", lightMode: true, origin: "settings-default",
    });
    expect(newChatAheadOptions({ ...base, timeline: false, model: "", provider: "" })).toEqual({
      cwd: "/work/project", permissionMode: "acceptEdits", lightMode: true, origin: "settings-default",
    });
  });

  it.each([
    ["a no-project chat, whose send creates its folder", { projectMode: "none" as const, cwd: null }],
    ["a worktree asked for, named from the first message", { worktreeNext: true }],
    ["a create already running", { creating: true }],
    ["no project chosen yet", { cwd: null }],
  ])("is not asked for with %s", (_label, change) => {
    expect(newChatAheadOptions({ ...base, ...change })).toBeNull();
  });
});
