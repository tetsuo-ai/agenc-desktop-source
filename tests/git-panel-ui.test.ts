import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FileRow, GitPanel } from "../src/renderer/src/components/GitPanel.js";
import { changesForCall } from "../src/renderer/src/components/GitDiffPane.js";
import type { ChangesPart, StepPart } from "../src/renderer/src/turnModel.js";
import { WorktreeStartToggle } from "../src/renderer/src/components/WorktreeStartToggle.js";
import {
  changeLabel, cleanupReason, pushState, rememberEditor, rememberedEditor, splitPath, syncLine, worktreeName,
} from "../src/renderer/src/gitPanelModel.js";
import { gitPanelEnabled, GIT_PANEL_CHANNELS } from "../src/main/gitPanelIpc.js";
import type { GitChangeKind } from "../src/shared/gitPanel.js";

import { DiffView, diffLineRefs, parseApplyPatch } from "../src/renderer/src/components/DiffView.js";
import { DiffReviewProvider, reviewMessage } from "../src/renderer/src/components/DiffReview.js";
import { changedFilePatch, filePatch } from "../src/renderer/src/components/timeline/changesDiff.js";

const base = { branch: "feature", upstream: null, ahead: 0, behind: 0, remotes: ["origin"], head: "abc1234" };

describe("git panel words", () => {
  it("says where the branch stands", () => {
    expect(syncLine(base)).toBe("Unpublished");
    expect(syncLine({ ...base, remotes: [] })).toBe("Local only");
    expect(syncLine({ ...base, upstream: "origin/feature" })).toBe("Up to date with origin/feature");
    expect(syncLine({ ...base, upstream: "origin/feature", ahead: 1, behind: 2 })).toBe("1 commit to push, 2 new on origin/feature");
    expect(syncLine({ ...base, branch: null })).toBe("Detached HEAD");
    expect(syncLine({ ...base, head: null })).toBe("No commits");
  });

  it("enables Push only when there is something to push somewhere", () => {
    expect(pushState(base)).toEqual({ enabled: true });
    expect(pushState({ ...base, upstream: "origin/feature" })).toEqual({ enabled: false, reason: "Nothing new to push." });
    expect(pushState({ ...base, upstream: "origin/feature", ahead: 2 })).toEqual({ enabled: true });
    expect(pushState({ ...base, remotes: [] }).enabled).toBe(false);
    expect(pushState({ ...base, branch: null }).enabled).toBe(false);
  });

  it("uses lowercase chip labels and no long dashes", () => {
    const kinds: GitChangeKind[] = ["added", "modified", "deleted", "renamed", "untracked", "conflicted", "typechange"];
    for (const kind of kinds) {
      expect(changeLabel(kind)).toBe(changeLabel(kind).toLowerCase());
      expect(changeLabel(kind)).not.toMatch(/[–—]/);
    }
    for (const reason of ["merged", "old", "uncommitted", "terminal", "in-use", "recent"] as const) {
      expect(cleanupReason({ path: "/x", branch: null, reason } as never)).not.toMatch(/[–—]/);
    }
    expect(splitPath("src/a/b.ts")).toEqual({ folder: "src/a/", name: "b.ts" });
    expect(splitPath("b.ts")).toEqual({ folder: "", name: "b.ts" });
    expect(worktreeName({ path: "/w/fix-1", branch: null })).toBe("fix-1");
  });

  it("remembers the editor only while it is still installed", () => {
    const memory = new Map<string, string>();
    const storage = { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => { memory.set(key, value); } };
    const editors = [{ id: "vscode", label: "VS Code" }, { id: "zed", label: "Zed" }] as const;
    expect(rememberedEditor(editors, storage)?.id).toBe("vscode");
    rememberEditor("zed", storage);
    expect(rememberedEditor(editors, storage)?.id).toBe("zed");
    expect(rememberedEditor([editors[0]], storage)?.id).toBe("vscode");
    expect(rememberedEditor([], storage)).toBeNull();
  });
});

describe("git panel components", () => {
  it("draws a changed file with its pick box, chip and counts, and a binary file without counts", () => {
    const noop = () => {};
    const html = renderToStaticMarkup(createElement(FileRow, {
      file: { path: "src/auth/login.ts", kind: "modified", added: 3, removed: 1, staged: false },
      picked: true, open: false, onPick: noop, onOpen: noop, diff: null,
    }));
    for (const text of ['type="checkbox"', "checked", "login.ts", "src/auth", ">edited<", "+3", "−1", 'aria-expanded="false"', 'aria-label="Pick src/auth/login.ts"']) {
      expect(html).toContain(text);
    }
    const binary = renderToStaticMarkup(createElement(FileRow, {
      file: { path: "logo.png", kind: "untracked", added: null, removed: null, staged: false },
      picked: false, open: true, onPick: noop, onOpen: noop, diff: { path: "logo.png", diff: "", binary: true, truncated: false },
    }));
    expect(binary).toContain(">binary<");
    expect(binary).toContain(">new<");
    expect(binary).toContain(">Binary file</p>");
    expect(binary).not.toContain("innerHTML");
  });

  it("shows a quiet loading line before the project is read, and the welcome switch stays hidden until it knows the folder", () => {
    const panel = renderToStaticMarkup(createElement(GitPanel, { cwd: "/p/demo", keepFolders: [], onClose: () => {}, onOpenUrl: () => {} }));
    expect(panel).toContain('aria-label="Workspace and git"');
    expect(panel).toContain("Reading project…");
    expect(panel).toContain('aria-label="Close the git panel"');
    expect(renderToStaticMarkup(createElement(WorktreeStartToggle, { cwd: "/p/demo", on: false, onChange: () => {} }))).toBe("");
  });
});

describe("the switch", () => {
  it("is off unless AGENC_DESKTOP_TIMELINE is 1", () => {
    expect(gitPanelEnabled({})).toBe(false);
    expect(gitPanelEnabled({ AGENC_DESKTOP_TIMELINE: "0" })).toBe(false);
    expect(gitPanelEnabled({ AGENC_DESKTOP_TIMELINE: "1" })).toBe(true);
    expect(new Set(GIT_PANEL_CHANNELS).size).toBe(GIT_PANEL_CHANNELS.length);
  });

  it("offers no branch summary: only the chat strip asked for it, and the chat look has none", async () => {
    const { readFileSync } = await import("node:fs");
    expect(GIT_PANEL_CHANNELS as readonly string[]).not.toContain("agenc:gitBranchSummary");
    for (const file of ["src/preload/index.ts", "src/shared/gitPanel.ts", "src/main/gitPanel.ts", "src/renderer/src/devMockGitPanel.ts"]) {
      expect(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), file).not.toMatch(/gitBranchSummary|GitBranchSummary/);
    }
  });
});

describe("line review", () => {
  const step = (id: string): StepPart => ({
    type: "step", id, kind: "edit", tool: "edit", title: "Edited files", state: "done",
    item: { kind: "tool", id, requestId: id, toolName: "edit", settled: true, state: "done" },
  });

  it.each(["outside", "core"] as const)("lists a file under every recorded %s call even without a diff or tool input", source => {
    const part: ChangesPart = { type: "changes", id: "changes", from: "tools", files: [
      { path: "notes", op: "write", added: 0, removed: 0, linesUnknown: true, stepIds: ["write", "patch"] },
      { path: "index", op: "add", added: 1, removed: 0, stepIds: ["patch"] },
    ] };
    expect(changesForCall(source, step("write"), part)?.files).toEqual([part.files[0]]);
    expect(changesForCall(source, step("patch"), part)?.files).toEqual(part.files);
    expect(changesForCall(source, step("other"), part)).toBeUndefined();
  });

  it("reads step IDs from diff sections for older files, including moves", () => {
    const part: ChangesPart = { type: "changes", id: "older", from: "tools", files: [
      { path: "new", op: "update", added: 2, removed: 2 },
      { path: "notes", op: "write", added: 0, removed: 0, linesUnknown: true },
      { path: "old", op: "add", added: 1, removed: 0 },
    ], diff: "*** Begin Patch\n*** Update File: old\n*** Move to: new\n-a\n+b\n*** Update File: new\n-b\n+c\n*** Add File: old\n+replacement\n*** End Patch",
    sectionSteps: ["move", "edit", "create"] };
    for (const id of ["move", "edit"]) {
      expect(changesForCall("outside", step(id), part)?.files).toEqual([part.files[0]]);
    }
    expect(changedFilePatch(part, part.files[0]!, "move")).toContain("*** Move to: new");
    expect(changedFilePatch(part, part.files[0]!, "edit")).not.toContain("*** Move to: new");
    expect(changedFilePatch(part, part.files[2]!)).toBe("*** Begin Patch\n*** Add File: old\n+replacement\n*** End Patch");
    expect(changesForCall("outside", step("write"), part)).toBeUndefined();
  });

  it("keeps the two calls on a file distinct when opening their diffs", () => {
    const file = { path: "a", op: "update", added: 2, removed: 2, stepIds: ["first", "second"] };
    for (const diff of [
      "*** Begin Patch\n*** Update File: a\n@@\n-x\n+y\n*** Update File: a\n@@\n-y\n+z\n*** End Patch",
      "--- a/a\n+++ b/a\n@@ -1 +1 @@\n-x\n+y\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-y\n+z",
    ]) {
      const part = { diff, sectionSteps: ["first", "second"] };
      expect(changedFilePatch(part, file, "second")).toContain("-y\n+z");
      expect(changedFilePatch(part, file, "second")).not.toContain("-x");
      expect(changedFilePatch({ diff }, file, "second")).toBeUndefined();
      expect(changedFilePatch({ diff }, file)).toContain("-x");
      expect(changedFilePatch(part, { ...file, linesUnknown: true })).toBeUndefined();
    }
  });

  it("uses old and new coordinates across multiple hunks, a rename and header-looking content", () => {
    const diff = "--- a/from.txt\n+++ b/to.txt\n@@ -8,2 +13,2 @@\n keep\n--- a/code\n+++ b/code\n@@ -40 +72 @@\n-last\n+next\n";
    const patch = filePatch({ id: "c", diff, files: [], from: "checkpoint" }, "to.txt")!;
    expect(diffLineRefs(parseApplyPatch(patch)![0])).toEqual([
      null, { path: "to.txt", side: "new", number: 13 }, { path: "from.txt", side: "old", number: 9 },
      { path: "to.txt", side: "new", number: 14 }, null, { path: "from.txt", side: "old", number: 40 },
      { path: "to.txt", side: "new", number: 72 },
    ]);
    const html = renderToStaticMarkup(createElement(DiffReviewProvider, {
      sessionId: "one", onSend: () => true, onReview: () => {}, children: createElement(DiffView, { patch }),
    }));
    expect(html).toContain('aria-label="new line 14: ++ b/code"');
    expect(html).toContain("Old line 8 · New line 13");
    expect(html).not.toContain("@@ -8,2");
    expect(renderToStaticMarkup(createElement(DiffView, { patch }))).not.toContain("review-line");
  });

  it("identifies snippet coordinates as patch lines and retains repeated edits to the same path", () => {
    const diff = "*** Begin Patch\n*** Update File: a\n@@\n-x\n+y\n*** Update File: a\n@@\n-y\n+z\n*** End Patch";
    const part = { id: "edits", diff, files: [], from: "tools" as const };
    const all = parseApplyPatch(filePatch(part, "a")!)!;
    expect(all.length).toBe(2);
    expect(diffLineRefs(all[1])[1]).toEqual({ path: "a", side: "patch", number: 2 });
    const second = filePatch(part, "a", index => index === 1)!;
    expect(second).toContain("-y\n+z");
    expect(second).not.toContain("-x");
    expect(reviewMessage([
      { reference: "a:13-14 [new]", scope: "commit abcd", excerpt: "+code", text: "Cover the empty input." },
      { reference: "a:2 [patch]", scope: "call second", excerpt: "-y", text: "Keep this." },
    ])).toBe("Diff review\n\na:13-14 [new] (commit abcd)\n> +code\nCover the empty input.\n\na:2 [patch] (call second)\n> -y\nKeep this.");
  });
});
