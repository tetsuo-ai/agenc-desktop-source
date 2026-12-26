import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GitPanelStatus } from "../src/shared/gitPanel.js";
import { installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";

const PLAIN = "/fixture/worktrees/fix-1";
const SPACED = "/fixture/My  work trees/fix 2 ";
const status: GitPanelStatus = {
  cwd: PLAIN, root: PLAIN, projectRoot: "/fixture/project", projectName: "project", branch: "agenc/fix-1", head: "abc1234", headSubject: "Start",
  isolated: true, upstream: null, ahead: 0, behind: 0, remotes: [], truncated: false,
  files: [{ path: "a.ts", kind: "modified", added: 1, removed: 0, staged: false }],
  worktrees: [
    { path: PLAIN, branch: "agenc/fix-1", current: true, ours: true },
    { path: SPACED, branch: null, current: false, ours: true },
  ],
  setup: { script: null },
} as unknown as GitPanelStatus;

let dom: MiniDom;
let stop = (): void => {};
/** Every call to the bridge, by name. */
let calls: { readonly name: string; readonly args: readonly unknown[] }[];
let write: (text: string) => Promise<void>;

beforeEach(async () => {
  vi.resetModules();
  calls = [];
  write = async () => {};
  dom = installMiniDom();
  Object.assign(dom.document, { visibilityState: "visible", getElementById: () => null });
  const answers: Record<string, (...args: never[]) => Promise<unknown>> = {
    gitPanelStatus: async () => status,
    gitPanelEditors: async () => [],
    clipboardWrite: (text: string) => write(text),
  };
  dom.window.agenc = new Proxy({}, { get: (_target, name) => (...args: never[]) => {
    calls.push({ name: String(name), args });
    return answers[String(name)]?.(...args) ?? new Promise(() => {});
  } });
  dom.window.setInterval = () => 0;
  dom.window.clearInterval = () => {};
  const { GitPanel } = await import("../src/renderer/src/components/GitPanel.js");
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body as unknown as Element);
  stop = () => root.unmount();
  await act(async () => { root.render(createElement(GitPanel, { cwd: PLAIN, keepFolders: [], onClose() {}, onOpenUrl() {} })); });
  calls = [];
});
afterEach(async () => {
  await act(async () => stop());
  vi.unstubAllGlobals();
});

const rows = (): MiniElement[] => dom.document.querySelector("ul.gitp-worktrees")!.querySelectorAll("li");
const said = (): string[] => rows().map(row => row.querySelector('[role="status"]')!.textContent);
const copy = (path: string) => act(async () => {
  const button = dom.document.querySelectorAll("button").find(node => node.getAttribute("aria-label") === `Copy path ${path}`)!;
  button.dispatchEvent(new MiniEvent("click"));
});

it("copies the exact path of each row, spaces included, and says so in that row only", async () => {
  const picked = () => dom.document.querySelectorAll('input[type="checkbox"]').map(box => (box as unknown as HTMLInputElement).checked);
  const before = picked();
  expect(rows().map(row => row.querySelector("button")!.textContent)).toEqual(["Copy path", "Copy path"]);
  expect(said()).toEqual(["", ""]);
  await copy(SPACED);
  expect(said()).toEqual(["", "Copied"]);
  await copy(PLAIN);
  expect(said()).toEqual(["Copied", ""]);
  // The clipboard is the only thing touched: no cleanup, no git command, no other read.
  expect(calls).toEqual([{ name: "clipboardWrite", args: [SPACED] }, { name: "clipboardWrite", args: [PLAIN] }]);
  expect(picked()).toEqual(before);
  expect(dom.document.querySelector(".gitp-cleanup")).toBeNull();
});

it("says in its own row that a copy failed, and a second try can work", async () => {
  write = async () => { throw new Error("clipboard refused"); };
  await copy(SPACED);
  expect(said()).toEqual(["", "Could not copy"]);
  write = async () => {};
  await copy(SPACED);
  expect(said()).toEqual(["", "Copied"]);
  expect(calls.map(call => call.name)).toEqual(["clipboardWrite", "clipboardWrite"]);
});

it("ignores a late answer for a row that is no longer the last one copied", async () => {
  let refuse = (): void => {};
  write = () => new Promise((_done, reject) => { refuse = () => reject(new Error("late")); });
  await copy(PLAIN);
  expect(said()).toEqual(["", ""]);
  write = async () => {};
  await copy(SPACED);
  await act(async () => refuse());
  expect(said()).toEqual(["", "Copied"]);
});
