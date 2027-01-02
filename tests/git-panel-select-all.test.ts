/**
 * The git panel's header checkbox speaks only for the files that can be
 * committed: a conflicted file is never picked, never counted and never
 * keeps Select all from clearing.
 */
import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { GitChangedFile, GitChangeKind, GitPanelStatus } from "../src/shared/gitPanel.js";
import { installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";

let unmount: (() => void) | undefined;

afterEach(async () => {
  await act(async () => { unmount?.(); });
  unmount = undefined;
  vi.unstubAllGlobals();
});

const file = (path: string, kind: GitChangeKind = "modified", staged = false): GitChangedFile =>
  ({ path, kind, staged, added: 1, removed: 0 });

async function mount(initial: readonly GitChangedFile[]) {
  let files = initial;
  const dom = installMiniDom();
  const store = { getItem: () => null, setItem() {}, removeItem() {} };
  const commit = vi.fn(async (_request: { paths: readonly string[] }) => ({ ok: true, message: "Committed." }));
  Object.assign(dom.window, {
    localStorage: store,
    setInterval: () => 0,
    clearInterval: () => {},
    agenc: {
      gitPanelStatus: async (): Promise<GitPanelStatus> => ({
        cwd: "/w/demo", root: "/w/demo", projectRoot: "/w/demo", projectName: "demo", branch: "feature",
        head: "abc1234", headSubject: "Start", isolated: false, upstream: null, ahead: 0, behind: 0,
        remotes: [], files, truncated: false, worktrees: [], setup: { script: null, run: null },
      }),
      gitPanelEditors: async () => [],
      gitPanelGenerateMessage: async () => ({ message: "Update the demo", stagedRevision: "rev-1" }),
      gitPanelCommit: commit,
      gitPrs: async () => ({ prs: [] }),
    },
  });
  vi.stubGlobal("localStorage", store);
  Object.assign(dom.document, { getElementById: () => null });
  const { createRoot } = await import("react-dom/client");
  const { GitPanel } = await import("../src/renderer/src/components/GitPanel.js");
  const host = dom.document.createElement("div");
  dom.document.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  unmount = () => root.unmount();
  await act(async () => {
    root.render(createElement(GitPanel, { cwd: "/w/demo", keepFolders: [], onClose: () => {}, onOpenUrl: () => {} }));
  });

  const boxes = () => host.querySelectorAll("input").filter((node) =>
    node.getAttribute("type") === "checkbox" || (node as unknown as { type?: string }).type === "checkbox");
  const state = (box: MiniElement) => box as unknown as { checked: boolean; indeterminate: boolean };
  const off = (node: MiniElement) => node.hasAttribute("disabled") || (node as unknown as { disabled?: boolean }).disabled === true;
  const header = () => boxes()[0]!;
  const click = async (node: MiniElement) => { await act(async () => { node.dispatchEvent(new MiniEvent("click")); }); };
  const button = (label: string) => host.querySelectorAll("button").find((node) => node.textContent === label);
  return {
    commit, click, button, off,
    header: () => ({
      // The mini DOM has no default for `indeterminate`; a browser's is false.
      checked: state(header()).checked, mixed: state(header()).indeterminate === true,
      disabled: off(header()), label: header().getAttribute("aria-label"),
    }),
    toggleAll: () => click(header()),
    row: (path: string) => {
      const box = boxes().find((node) => node.getAttribute("aria-label") === `Pick ${path}`)!;
      return { box, checked: state(box).checked, disabled: off(box) };
    },
    /** A later read of the project, as when the window is focused again. */
    refresh: async (next: readonly GitChangedFile[]) => {
      files = next;
      await act(async () => { dom.window.dispatchEvent(new MiniEvent("focus")); });
    },
    commitWith: async (message: string) => {
      const field = host.querySelector("textarea")!;
      await act(async () => {
        field.value = message;
        field.dispatchEvent(new MiniEvent("input"));
      });
      await click(button("Commit 1 file")!);
    },
    text: () => host.textContent,
  };
}

const mixedProject = [file("a.ts"), file("b.ts"), file("clash.ts", "conflicted")];

describe("Select all with conflicted files", () => {
  it("is checked from the eligible files alone and shows mixed when some are picked", async () => {
    const panel = await mount(mixedProject);
    expect(panel.header()).toEqual({ checked: true, mixed: false, disabled: false, label: "Unpick all files" });

    await panel.click(panel.row("b.ts").box);
    expect(panel.header()).toEqual({ checked: false, mixed: true, disabled: false, label: "Pick all files" });
    expect(panel.text()).toContain("Commit 1 file");

    await panel.click(panel.row("b.ts").box);
    expect(panel.header()).toEqual({ checked: true, mixed: false, disabled: false, label: "Unpick all files" });

    // From mixed, the header picks the rest and leaves the conflicted file alone.
    await panel.click(panel.row("a.ts").box);
    await panel.toggleAll();
    expect(panel.header()).toMatchObject({ checked: true, mixed: false });
    expect(panel.row("a.ts").checked).toBe(true);
    expect(panel.row("clash.ts")).toMatchObject({ checked: false, disabled: true });
  });

  it("selects and then clears every eligible path on two clicks", async () => {
    const panel = await mount(mixedProject);
    await panel.toggleAll();
    expect(panel.header()).toMatchObject({ checked: false, mixed: false });

    await panel.toggleAll();
    expect(panel.header()).toMatchObject({ checked: true, mixed: false, label: "Unpick all files" });
    expect([panel.row("a.ts").checked, panel.row("b.ts").checked]).toEqual([true, true]);
    expect(panel.row("clash.ts")).toMatchObject({ checked: false, disabled: true });
    expect(panel.text()).toContain("Commit 2 files");

    await panel.toggleAll();
    expect(panel.header()).toMatchObject({ checked: false, mixed: false, label: "Pick all files" });
    expect([panel.row("a.ts").checked, panel.row("b.ts").checked]).toEqual([false, false]);
    expect(panel.row("clash.ts")).toMatchObject({ checked: false, disabled: true });
    expect(panel.text()).not.toMatch(/Commit \d/);
  });

  it("does not count or commit a picked file that has since become conflicted", async () => {
    const panel = await mount([file("a.ts"), file("b.ts")]);
    await panel.refresh([file("a.ts"), file("b.ts", "conflicted")]);
    expect(panel.header()).toMatchObject({ checked: true, mixed: false });
    expect(panel.row("b.ts")).toMatchObject({ checked: false, disabled: true });
    await panel.commitWith("Fix the demo");
    expect(panel.commit.mock.calls.map(([request]) => request.paths)).toEqual([["a.ts"]]);

    // Resolved without the header having been used: the earlier pick is back.
    await panel.refresh([file("a.ts"), file("b.ts")]);
    expect(panel.row("b.ts")).toMatchObject({ checked: true, disabled: false });
  });

  it("is disabled and unchecked when every file is conflicted", async () => {
    const panel = await mount([file("one.ts", "conflicted"), file("two.ts", "conflicted")]);
    expect(panel.header()).toEqual({ checked: false, mixed: false, disabled: true, label: "Pick all files" });
    for (const path of ["one.ts", "two.ts"]) expect(panel.row(path)).toMatchObject({ checked: false, disabled: true });
  });

  it("is disabled and unchecked when the status is empty", async () => {
    const panel = await mount([]);
    expect(panel.text()).toContain("No changes");
    expect(panel.header()).toEqual({ checked: false, mixed: false, disabled: true, label: "Pick all files" });
  });

  it.each([
    { name: "every eligible file is staged", staged: true, checked: true, mixed: false },
    { name: "some eligible files are staged", staged: false, checked: false, mixed: true },
  ])("stays read-only in revision mode when $name", async ({ staged, checked, mixed }) => {
    const panel = await mount([file("a.ts", "modified", true), file("b.ts", "modified", staged), file("clash.ts", "conflicted")]);
    await act(async () => { panel.button("Draft from staged files")!.dispatchEvent(new MiniEvent("click")); });
    expect(panel.text()).toContain("Staged files");
    expect(panel.header()).toMatchObject({ checked, mixed, disabled: true });
    expect(panel.row("a.ts")).toMatchObject({ checked: true, disabled: true });
    expect(panel.row("b.ts")).toMatchObject({ checked: staged, disabled: true });
    expect(panel.row("clash.ts")).toMatchObject({ checked: false, disabled: true });

    // Leaving revision mode gives the picks back.
    await panel.click(panel.button("Use selected files")!);
    expect(panel.header()).toMatchObject({ checked: true, mixed: false, disabled: false });
  });
});
