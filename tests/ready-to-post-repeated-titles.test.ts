import { act, createElement } from "react";
import { expect, it, vi } from "vitest";
import type { PreparedPost } from "../src/renderer/src/components/market/postList.js";
import type { PostList } from "../src/renderer/src/components/market/ReadyToPost.js";
import { installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

it("compares whole first lines for 54 requests only when the list changes, excluding every held request", async () => {
  const dom = installMiniDom();
  const { createRoot } = await import("react-dom/client");
  const { ReadyToPost } = await import("../src/renderer/src/components/market/ReadyToPost.js");
  const root = createRoot(dom.document.body as unknown as Element);
  const titles = ["  One  \r\nmore", "ONE\nnotes", "Two", "two", "TWO", "  \nignored", "\nalso blank", "Three", "three"];
  const receipt = (i: number) => ({ id: "p" + i, jobId: "job" + i, revision: String(i) });
  const read = vi.fn((i: number) => titles[i] ?? "Request " + i);
  const rows: PreparedPost[] = Array.from({ length: 54 }, (_, i) => ({
    revision: String(i), at: 1, last: receipt(i), posted: i === 8,
    fields: { get request() { return read(i); }, criteria: "", date: "", days: "1", reviewText: "1", reviewUnit: "86400", reward: "1" },
    cost: { reward: "1", usdc: "0", sol: "2", back: "1", usdCents: 100 },
  }));
  const pending = { ...receipt(3), more: [receipt(4)] };
  const remove = vi.fn();
  const draw = (held: PostList["pending"], onRemove = vi.fn()) => act(async () => root.render(createElement(ReadyToPost, {
    list: { rows, ready: true, pending: held, remove: onRemove } as unknown as PostList,
    disabled: false, connectionPaused: false, canEdit: true,
  })));
  const warnings = () => dom.document.querySelectorAll("li").flatMap((node, i) => node.textContent.includes("Repeated title") ? [i] : []);
  try {
    await draw(pending);
    expect(warnings()).toEqual([0, 1]);
    read.mockClear();
    await draw(pending, remove);
    expect(read).not.toHaveBeenCalled();
    const last = dom.document.querySelectorAll("button").filter(b => b.textContent === "Remove").at(-1)!;
    await act(async () => { last.dispatchEvent(new MiniEvent("click")); });
    expect(remove).toHaveBeenCalledWith(53);
    await draw(undefined);
    expect(warnings()).toEqual([0, 1, 2, 3, 4]);

    // The form updates the expiry of a quote every second. Its list stays put.
    const { PostRequestForm } = await import("../src/renderer/src/components/market/MarketHire.js");
    vi.useFakeTimers();
    const marketCall = vi.fn();
    dom.window.agenc = { marketCall };
    await act(async () => root.render(createElement(PostRequestForm, {
      list: { rows, ready: true } as PostList, initial: "", confirm: vi.fn(), onPosted() {}, onCancel() {}, refresh() {},
    })));
    read.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(read).not.toHaveBeenCalled();
    expect(marketCall).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
