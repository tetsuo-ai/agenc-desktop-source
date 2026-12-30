import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CheckpointConflict, CheckpointPreview } from "../src/shared/checkpoints.js";
import { buttonNamed, installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";

let dom: MiniDom;
let root: Root;
let preview: CheckpointPreview;
const restore = vi.fn(async (_turn: string, _selected: readonly CheckpointConflict[]): Promise<string | null> => null);

const loaded = (over: Partial<CheckpointPreview> = {}): CheckpointPreview =>
  ({ ok: true, files: [], skipped: [], conversation: true, ...over });
const conflict = (path: string): CheckpointConflict => ({ path, change: "restore", version: `v-${path}` });

beforeEach(async () => {
  restore.mockClear();
  preview = loaded();
  dom = installMiniDom();
  const { createRoot } = await import("react-dom/client");
  const { RestoreTurn } = await import("../src/renderer/src/components/timeline/RestoreTurn.js");
  const host = dom.document.body.appendChild(dom.document.createElement("div"));
  root = createRoot(host as unknown as Element);
  await act(async () => root.render(createElement(RestoreTurn, { turn: "t1", preview: async () => preview, restore })));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const press = (node: MiniElement) => act(async () => { node.dispatchEvent(new MiniEvent("click")); });
const open = () => press(dom.document.querySelector('button[aria-label="Restore"]')!);
const summary = () => dom.document.querySelector('[role="status"]')?.textContent;
const boxes = () => dom.document.querySelectorAll("input") as (MiniElement & { checked: boolean })[];
const tick = (index: number) => {
  const box = boxes()[index]!;
  box.checked = !box.checked;
  return press(box);
};

describe("restore preview counts", () => {
  it("counts nothing when there are no file changes", async () => {
    await open();
    expect(summary()).toBe("0 paths will change · 0 paths will be kept");
  });

  it("counts skipped paths as kept when they are all there is", async () => {
    preview = loaded({ skipped: ["big.bin"] });
    await open();
    expect(summary()).toBe("0 paths will change · 1 path will be kept");
  });

  it("moves a conflict between the two counts as it is ticked and unticked", async () => {
    preview = loaded({
      files: [{ path: "a.ts", change: "restore" }],
      conflicts: [conflict("mine.ts"), conflict("other.ts")],
      skipped: ["big.bin"],
    });
    await open();
    expect(boxes().map(box => box.checked)).toEqual([false, false]);
    expect(summary()).toBe("1 path will change · 3 paths will be kept");
    await tick(0);
    expect(summary()).toBe("2 paths will change · 2 paths will be kept");
    await tick(1);
    expect(summary()).toBe("3 paths will change · 1 path will be kept");
    await tick(0);
    expect(summary()).toBe("2 paths will change · 2 paths will be kept");
    expect(restore).not.toHaveBeenCalled();
  });

  it("counts restored, removed and returning files as changes, and sends only the ticked conflicts", async () => {
    preview = loaded({
      files: [{ path: "a.ts", change: "restore" }, { path: "b.ts", change: "remove" }, { path: "c.ts", change: "add" }],
      conflicts: [conflict("mine.ts"), conflict("other.ts")],
    });
    await open();
    expect(summary()).toBe("3 paths will change · 2 paths will be kept");
    await tick(1);
    expect(summary()).toBe("4 paths will change · 1 path will be kept");
    await press(buttonNamed(dom, "Restore")!);
    expect(restore.mock.calls).toEqual([["t1", [conflict("other.ts")]]]);
  });

  it("starts from the defaults again when reopened", async () => {
    preview = loaded({ conflicts: [conflict("mine.ts")] });
    await open();
    await tick(0);
    expect(summary()).toBe("1 path will change · 0 paths will be kept");
    await press(buttonNamed(dom, "Cancel")!);
    await open();
    expect(summary()).toBe("0 paths will change · 1 path will be kept");
  });

  it("shows no counts for a checkpoint that could not be read", async () => {
    preview = loaded({ ok: false, message: "The checkpoint could not be read." });
    await open();
    expect(summary()).toBeUndefined();
  });
});
