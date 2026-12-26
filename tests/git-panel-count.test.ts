import { act, createElement } from "react";
import { expect, it, vi } from "vitest";
import { GitPanel } from "../src/renderer/src/components/GitPanel.js";
import { buttonNamed, installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

it("counts the same files as Commit through picks, a refresh and a staged draft", async ({ onTestFinished }) => {
  const dom = installMiniDom();
  Object.assign(dom.window, { setInterval, clearInterval });
  const { createRoot } = await import("react-dom/client");
  Object.assign(dom.document, { getElementById: () => null });
  const box = dom.document.body.appendChild(dom.document.createElement("div"));
  const root = createRoot(box as unknown as Element);
  onTestFinished(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  const renamed = { from: "old.ts", path: "new.ts", kind: "renamed", added: 0, removed: 0, staged: true };
  const edited = { path: "notes.md", kind: "modified", added: 1, removed: 0, staged: false };
  let files = [renamed, edited];
  let truncated = false;
  const gitPanelCommit = vi.fn();
  dom.window.agenc = {
    gitPanelStatus: async () => ({ files, truncated, branch: "demo", head: "abc", remotes: [], worktrees: [], setup: {} }),
    gitPanelEditors: async () => [],
    gitPrs: async () => ({ prs: [] }),
    gitPanelGenerateMessage: async () => ({ message: "Rename file", stagedRevision: "draft" }),
    gitPanelCommit,
  };
  await act(async () => root.render(createElement(GitPanel, {
    cwd: "/demo", keepFolders: [], onClose: () => {}, onOpenUrl: () => {},
  })));

  const count = () => box.querySelector(".gitp-count")!;
  const pick = (label: string) => act(() => {
    box.querySelector(`input[aria-label="${label}"]`)!.dispatchEvent(new MiniEvent("click"));
  });
  const click = (label: string) => act(async () => { buttonNamed(dom, label)!.dispatchEvent(new MiniEvent("click")); });
  expect(count().textContent).toBe("2 of 2 files");
  expect(count().getAttribute("aria-label")).toBe("2 of 2 files selected for commit");
  expect(buttonNamed(dom, "Commit 2 files")).toBeDefined();
  pick("Pick notes.md");
  expect(count().textContent).toBe("1 of 2 files");
  expect(buttonNamed(dom, "Commit 1 file")).toBeDefined();
  pick("Pick all files");
  pick("Unpick all files");
  expect(count().textContent).toBe("0 of 2 files");
  await click("Draft from staged files");
  expect(count().getAttribute("aria-label")).toBe("1 of 2 files staged");
  await click("Use selected files");
  expect(count().textContent).toBe("0 of 2 files");
  pick("Pick all files");
  files = [edited];
  await act(async () => { dom.window.dispatchEvent(new MiniEvent("focus")); });
  expect(count().textContent).toBe("1 of 1 file");
  expect(buttonNamed(dom, "Commit 1 file")).toBeDefined();
  files = Array.from({ length: 500 }, (_, i) => ({ ...edited, path: `note-${i}.md` }));
  truncated = true;
  await act(async () => { dom.window.dispatchEvent(new MiniEvent("focus")); });
  expect(count().textContent).toBe("0 of 500+ files");
  expect(box.textContent).toContain("First 500 files");
  expect(gitPanelCommit).not.toHaveBeenCalled();
});
