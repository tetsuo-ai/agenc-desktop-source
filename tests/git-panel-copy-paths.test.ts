import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitChangedFile, GitPanelStatus } from "../src/shared/gitPanel.js";
import { buttonNamed, installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

const backendStatus = (files: readonly GitChangedFile[]): GitPanelStatus => ({
  cwd: "/project", root: "/project", projectRoot: "/project", projectName: "Repo",
  branch: "feature", head: "abc", headSubject: null, isolated: false,
  upstream: null, ahead: 0, behind: 0, remotes: [], files, truncated: false,
  worktrees: [], setup: { script: null, run: null },
});
const file = (path: string, kind: GitChangedFile["kind"] = "modified", staged = false): GitChangedFile =>
  ({ path, kind, staged, added: 1, removed: 0 });

async function mountPanel(files: readonly GitChangedFile[]) {
  const dom = installMiniDom();
  vi.stubGlobal("HTMLButtonElement", class {});
  Object.assign(dom.document, { getElementById: (id: string) => dom.document.querySelector(`[id="${id}"]`) });
  Object.assign(dom.window, { setInterval, clearInterval });
  let status = backendStatus(files);
  const clipboardWrite = vi.fn(async (_text: string) => {});
  const gitPanelStatus = vi.fn(async () => status);
  const gitPanelCommit = vi.fn();
  const gitPanelDiff = vi.fn();
  dom.window.agenc = {
    clipboardWrite, gitPanelStatus, gitPanelCommit, gitPanelDiff,
    gitPanelEditors: async () => [],
    gitPrs: async () => ({ prs: [] }),
    gitPanelGenerateMessage: async () => ({ message: "Draft", stagedRevision: "revision" }),
  };
  const { createRoot } = await import("react-dom/client");
  const { GitPanel } = await import("../src/renderer/src/components/GitPanel.js");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  await act(async () => root.render(createElement(GitPanel, {
    cwd: "/project", keepFolders: [], onClose() {}, onOpenUrl() {},
  })));
  const button = () => buttonNamed(dom, "Copy selected paths");
  const click = async (label: string) => act(async () => { buttonNamed(dom, label)!.dispatchEvent(new MiniEvent("click")); });
  const pick = async (path: string) => act(async () => {
    const box = dom.document.querySelector(`input[aria-label="Pick ${path}"]`)! as unknown as HTMLInputElement;
    // MiniDom does not synthesize the browser's native checkbox toggle.
    box.checked = !box.checked;
    box.dispatchEvent(new MiniEvent("click") as unknown as Event);
  });
  return {
    button, click, pick, clipboardWrite, gitPanelStatus, gitPanelCommit, gitPanelDiff,
    text: () => dom.document.body.textContent,
    feedback: () => Array.from(dom.document.querySelectorAll('[role="status"]'), node => node.textContent),
    refresh: async (files: readonly GitChangedFile[]) => act(async () => {
      status = backendStatus(files);
      dom.window.dispatchEvent(new MiniEvent("focus", { bubbles: false }));
    }),
    close: async () => act(async () => root.unmount()),
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("Copy selected paths in Files to commit", () => {
  it("copies only picked eligible paths in displayed order, preserving Unicode and spaces", async () => {
    const files = [file("z folder/日本語.txt", "renamed", true), file("a.txt", "untracked"), file("conflict.txt", "conflicted"), file("unpicked.txt")];
    const ui = await mountPanel(files);
    try {
      await ui.pick("unpicked.txt");
      expect(ui.text()).toContain("Files to commit");
      expect(ui.button()?.hasAttribute("disabled")).toBe(false);
      expect(ui.clipboardWrite).not.toHaveBeenCalled();
      await ui.click("Copy selected paths");
      expect(ui.clipboardWrite).toHaveBeenCalledExactlyOnceWith("z folder/日本語.txt\na.txt");
      expect(ui.feedback()).toContain("Copied 2 selected paths.");
      expect(ui.gitPanelStatus).toHaveBeenCalledTimes(1);
      expect(ui.gitPanelCommit).not.toHaveBeenCalled();
      expect(ui.gitPanelDiff).not.toHaveBeenCalled();
    } finally { await ui.close(); }
  });

  it("drops stale picks and newly conflicted picks after a refresh, leaving new rows unpicked", async () => {
    const stale = file("gone.txt");
    const changing = file("changing.txt");
    const keep = file("keep me.ts");
    const ui = await mountPanel([stale, changing, keep]);
    try {
      await ui.refresh([file("new.ts"), { ...changing, kind: "conflicted" }, keep]);
      await ui.click("Copy selected paths");
      expect(ui.clipboardWrite).toHaveBeenCalledExactlyOnceWith("keep me.ts");
      expect(ui.feedback()).toContain("Copied 1 selected path.");
      await ui.refresh([file("new.ts"), { ...changing, kind: "conflicted" }]);
      expect(ui.button()?.hasAttribute("disabled")).toBe(true);
      await ui.click("Copy selected paths");
      expect(ui.clipboardWrite).toHaveBeenCalledTimes(1);
    } finally { await ui.close(); }
  });

  it("is disabled for no files, and hidden for a staged revision without dropping the selection", async () => {
    const empty = await mountPanel([]);
    try {
      expect(empty.button()?.hasAttribute("disabled")).toBe(true);
      await empty.click("Copy selected paths");
      expect(empty.clipboardWrite).not.toHaveBeenCalled();
    } finally { await empty.close(); }
    const ui = await mountPanel([file("staged.ts", "modified", true)]);
    try {
      await ui.click("Draft from staged files");
      expect(ui.text()).toContain("Staged files");
      expect(ui.button()).toBeUndefined();
      expect(ui.clipboardWrite).not.toHaveBeenCalled();
      await ui.click("Use selected files");
      await ui.click("Copy selected paths");
      expect(ui.clipboardWrite).toHaveBeenCalledExactlyOnceWith("staged.ts");
    } finally { await ui.close(); }
  });

  it("announces clipboard rejection without claiming success and allows a retry", async () => {
    const ui = await mountPanel([file("keep.ts")]);
    try {
      ui.clipboardWrite.mockRejectedValueOnce(new Error("Unavailable"));
      await ui.click("Copy selected paths");
      expect(ui.feedback()).toContain("Could not copy selected paths.");
      expect(ui.feedback()).not.toContain("Copied 1 selected path.");
      expect(ui.button()?.hasAttribute("disabled")).toBe(false);
      await ui.click("Copy selected paths");
      expect(ui.feedback()).toContain("Copied 1 selected path.");
      expect(ui.feedback()).not.toContain("Could not copy selected paths.");
    } finally { await ui.close(); }
  });
});
