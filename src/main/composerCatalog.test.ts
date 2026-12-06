import { describe, expect, it, vi } from "vitest";
import { composerProjectCwd, loadComposerSkills, parseComposerSkills } from "./composerCatalog.js";

describe("Core skill discovery", () => {
  it("keeps invocable registered names, namespaces and descriptions", () => {
    expect(parseComposerSkills({ skills: [
      { name: "project-review", description: "Review this project", userInvocable: true, origin: "project" },
      { name: "pkg:review", description: "Plugin review" },
      { name: "hidden", userInvocable: false }, { name: "bad name" }, { name: "project-review" },
    ] })).toEqual([
      { name: "project-review", description: "Review this project", origin: "project" },
      { name: "pkg:review", description: "Plugin review" },
    ]);
    expect(() => parseComposerSkills({})).toThrow();
  });
  it("uses the chat's authoritative project and rejects stale sessions", () => {
    const sessions = [{ sessionId: "one", cwd: "/project" }];
    expect(composerProjectCwd({ sessionId: "one", cwd: "/project" }, sessions)).toBe("/project");
    expect(() => composerProjectCwd({ sessionId: "one", cwd: "/other" }, sessions)).toThrow();
    expect(() => composerProjectCwd({ sessionId: "gone", cwd: "/project" }, sessions)).toThrow();
  });
  it("shares an in-flight lookup without crossing project roots", async () => {
    const run = vi.fn(async () => JSON.stringify({ skills: [{ name: "review" }] }));
    const first = loadComposerSkills("/project/cache-a", run);
    expect(loadComposerSkills("/project/cache-a", run)).toBe(first);
    await first;
    await loadComposerSkills("/project/cache-b", run);
    expect(run.mock.calls).toEqual([["/project/cache-a"], ["/project/cache-b"]]);
  });
});
