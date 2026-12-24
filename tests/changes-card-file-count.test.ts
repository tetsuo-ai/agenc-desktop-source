import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent, type MiniDom } from "./helpers/mini-dom.js";
import type { ChangesPart } from "../src/renderer/src/components/timeline/types.js";

type File = ChangesPart["files"][number];
const file = (path: string, more: Partial<File> = {}): File => ({ path, op: "update", added: 1, removed: 0, ...more });
const change = (files: readonly File[], more: Partial<ChangesPart> = {}): ChangesPart => ({ id: "changes", from: "tools", files, ...more });
/** Core kept a diff the card can ask for, so opening a file asks and nothing else may. */
const asked = (files: readonly File[]) => change(files, { from: "checkpoint", diffAvailable: true });

let dom: MiniDom;
let unmount: () => Promise<void>;
beforeEach(() => { dom = installMiniDom(); });
afterEach(async () => {
  await unmount();
  vi.unstubAllGlobals();
});

async function mount(part: ChangesPart, props: { embedded?: boolean } = {}) {
  const loadDiff = vi.fn(async (path: string): Promise<string | null> => `--- a/${path}\n+++ b/${path}\n@@ -0,0 +1 @@\n+${path}`);
  const { createRoot } = await import("react-dom/client");
  const { ChangesCard } = await import("../src/renderer/src/components/timeline/ChangesCard.js");
  const host = dom.document.createElement("div");
  dom.document.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  unmount = () => act(async () => root.unmount());
  const show = (next: ChangesPart) => act(async () => root.render(createElement(ChangesCard, { part: next, loadDiff, ...props })));
  await show(part);
  const rows = () => [...host.querySelectorAll(".tl-file")];
  return {
    host, loadDiff, show, rows,
    paths: () => rows().map(row => row.querySelector(".tl-path")!.textContent),
    name: () => host.querySelector("section")!.getAttribute("aria-label"),
    count: () => host.querySelector(".tl-changes-note")?.textContent ?? null,
    press: (index: number) => act(async () => { rows()[index]!.dispatchEvent(new MiniEvent("click")); }),
  };
}

it("says one file in the singular, on screen and in the card's name", async () => {
  const card = await mount(change([file("a.ts")]));
  expect(card.count()).toBe("1 file");
  expect(card.name()).toBe("Changed files, 1 file");
});

it("counts the listed entries, whatever each one shows, and keeps their order and line totals", async () => {
  const card = await mount(change([
    file("z.ts", { added: 3, removed: 2 }), file("a.ts", { op: "delete", added: 0, removed: 7 }),
    file("logo.png", { op: "add", added: 0, binary: true }), file("m.ts", { linesUnknown: true }),
  ]));
  expect(card.count()).toBe("4 files");
  expect(card.name()).toBe("Changed files, 4 files");
  expect(card.paths()).toEqual(["z.ts", "a.ts", "logo.png", "m.ts"]);
  expect(card.rows()).toHaveLength(4);
  expect(card.host.querySelectorAll(".tl-added").map(node => node.textContent)).toEqual(["+3", "+0"]);
  expect(card.host.querySelectorAll(".tl-removed").map(node => node.textContent)).toEqual(["−2", "−7"]);
});

it("follows updated entries without asking for a diff", async () => {
  const card = await mount(asked([file("a.ts")]));
  expect(card.count()).toBe("1 file");
  await card.show(asked([file("a.ts"), file("b.ts"), file("c.ts")]));
  expect(card.count()).toBe("3 files");
  expect(card.name()).toBe("Changed files, 3 files");
  await card.show(asked([file("b.ts")]));
  expect(card.count()).toBe("1 file");
  await card.show(asked([]));
  expect(card.count()).toBeNull();
  expect(card.loadDiff).not.toHaveBeenCalled();
});

it("keeps the open file and its diff when the count changes, and does not ask again", async () => {
  const card = await mount(asked([file("a.ts"), file("b.ts")]));
  await card.press(1);
  expect(card.loadDiff.mock.calls).toEqual([["b.ts"]]);
  await card.show(asked([file("new.ts"), file("a.ts"), file("b.ts")]));
  expect(card.count()).toBe("3 files");
  expect(card.rows().map(row => row.getAttribute("aria-expanded"))).toEqual(["false", "false", "true"]);
  expect(card.host.querySelector(".tl-diff")!.getAttribute("aria-label")).toBe("Diff for b.ts");
  expect(card.loadDiff).toHaveBeenCalledTimes(1);
});

it("leaves the empty and unknown states as they were", async () => {
  const card = await mount(change([]));
  expect(card.name()).toBe("Changed files");
  expect(card.count()).toBeNull();
  expect(card.host.textContent).toContain("No changed files reported.");
  await card.show(change([], { from: "checkpoint", skipped: true }));
  expect(card.name()).toBe("Changed files");
  expect(card.count()).toBeNull();
  expect(card.host.textContent).toContain("so its changes are not known.");
});

it("adds no line to an embedded card, whose name still says the count", async () => {
  const card = await mount(change([file("a.ts"), file("b.ts")], { note: "brought in" }), { embedded: true });
  expect(card.host.querySelector("header")).toBeNull();
  expect(card.host.querySelectorAll(".tl-changes-note").map(node => node.textContent)).toEqual(["brought in"]);
  expect(card.host.querySelector("section")!.getAttribute("class")).toBe("tl-job-files");
  expect(card.name()).toBe("Changed files, 2 files");
});
