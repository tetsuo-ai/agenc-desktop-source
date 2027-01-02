import { act, createElement } from "react";
import { expect, it, vi } from "vitest";
import { GitDiffPane } from "../src/renderer/src/components/GitDiffPane.js";
import { buttonNamed, installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

it("narrows paths without refetching or closing the diff and starts fresh on a new comparison", async ({ onTestFinished }) => {
  const dom = installMiniDom();
  vi.stubGlobal("getComputedStyle", (node: Element) => {
    Object.assign(node, { offsetTop: 0, offsetLeft: 0 });
    return { width: "100px", height: "80px" };
  });
  const { createRoot } = await import("react-dom/client");
  const box = dom.document.body.appendChild(dom.document.createElement("div"));
  const root = createRoot(box as unknown as Element);
  onTestFinished(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  const paths = ["app/One File.ts", "spec/One File.ts", "docs/My Notes.md"];
  const gitPanelComparison = vi.fn()
    .mockResolvedValueOnce({ paths, base: "base", tip: "first", label: "Feature", truncated: true })
    .mockResolvedValueOnce({ paths: ["README.md"], base: "base", tip: "next", label: "Updated" });
  const gitPanelHistoryDiff = vi.fn(async () => ({ binary: true, diff: "" }));
  dom.window.agenc = {
    gitPanelComparison, gitPanelHistoryDiff,
    gitPanelLog: async () => [{ id: "alpha", subject: "First" }, { id: "bravo", subject: "Second" }],
  };
  const show = (head: string) => act(async () => root.render(createElement(GitDiffPane, {
    head, cwd: "/demo", running: false, children: null,
  })));
  const click = (name: string) => act(async () => {
    const target = box.querySelector(`[aria-label="${name}"]`) ?? buttonNamed(dom, name);
    target!.dispatchEvent(new MiniEvent("click"));
  });
  const listed = () => box.querySelectorAll(".review-path").map(link => link.textContent);
  const filter = (value: string) => act(() => {
    const input = box.querySelector('input[aria-label="Filter changed files"]')!;
    input.value = value;
    input.dispatchEvent(new MiniEvent("input"));
  });

  await show("first");
  await click("Diff scope");
  await click("branch against base");
  expect(listed()).toEqual(paths);
  await click(paths[0]!);
  filter("ONE file");
  expect(listed()).toEqual(paths.slice(0, 2));
  expect(box.textContent).toContain("2 of 3 files");
  filter("sPeC/");
  expect(listed()).toEqual([paths[1]]);
  filter("absent");
  expect(listed()).toEqual([]);
  expect(box.textContent).toContain("No matching files");
  expect(box.textContent).toContain("first 500 files");
  expect(box.textContent).toContain("Binary file");
  await click("Clear");
  expect(listed()).toEqual(paths);
  expect(buttonNamed(dom, paths[0]!)!.getAttribute("aria-expanded")).toBe("true");
  filter("notes");
  expect(gitPanelComparison).toHaveBeenCalledTimes(1);
  expect(gitPanelHistoryDiff.mock.calls).toEqual([["/demo", "base", "first", paths[0]]]);

  await show("next");
  expect(gitPanelComparison).toHaveBeenCalledTimes(2);
  expect(listed()).toEqual(["README.md"]);
  expect(box.querySelector("input")!.value).toBe("");
  expect(box.textContent).not.toContain("Binary file");

  gitPanelComparison.mockResolvedValueOnce({ paths, label: "First" })
    .mockResolvedValueOnce({ paths: ["other.txt"], label: "Second" });
  await click("Diff scope");
  await click("one commit");
  filter("docs");
  expect(listed()).toEqual(["docs/My Notes.md"]);
  await click("Commit to review");
  await click("bravo Second");
  expect(gitPanelComparison).toHaveBeenLastCalledWith("/demo", { commit: "bravo" });
  expect(listed()).toEqual(["other.txt"]);
  expect(box.querySelector("input")!.value).toBe("");
});
