/**
 * The Market approvals hook re-reads the chats' cards 1.5 s after each read of the service requests. That timer, and
 * the end of a read that was still running, must do nothing once the screen is gone: the read asks the window, and
 * a window that no longer exists made the timer throw (the unhandled error that turned the public CI run red).
 */
import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installMiniDom, type MiniDom } from "./helpers/mini-dom.js";
import type { MarketHostState } from "../src/shared/market.js";

let dom: MiniDom;
const roots: Array<{ unmount: () => void }> = [];

beforeEach(() => {
  vi.resetModules();
  dom = installMiniDom();
});
afterEach(async () => {
  const mounted = roots.splice(0);
  await act(async () => { for (const root of mounted) root.unmount(); });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the approvals hook after its screen is gone", () => {
  it("does not read the chats' cards again, or touch the window, when its 1.5 s timer fires after unmount", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const ready = { status: "ready", network: "mainnet" } as unknown as MarketHostState;
    const chatReads = vi.fn(async () => ({}));
    dom.window.agenc = {
      timeline: true,
      marketState: async () => ready,
      onMarketState: () => () => {},
      onMarketEvent: () => () => {},
      marketOfferAsks: async () => [],
      marketChatCards: chatReads,
      marketOfferOutcome: async () => null,
      marketCall: () => Promise.resolve({ ok: true, result: {} }),
    };
    Object.assign(dom.window, { setInterval: (callback: () => void, ms?: number) => setInterval(callback, ms), clearInterval: (handle: ReturnType<typeof setInterval>) => clearInterval(handle) });
    const { useMarketApprovals } = await import("../src/renderer/src/market.js");
    const { createRoot } = await import("react-dom/client");
    const container = dom.document.createElement("div");
    dom.document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    roots.push(root);
    function Screen(): ReactNode { useMarketApprovals(true); return null; }
    await act(async () => { root.render(createElement(Screen)); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(chatReads).toHaveBeenCalled();
    // The screen goes, and the window goes with it, before the timer set by the last read fires.
    await act(async () => { root.unmount(); });
    roots.splice(0);
    const readsBefore = chatReads.mock.calls.length;
    vi.unstubAllGlobals();
    expect(() => vi.advanceTimersByTime(2_000)).not.toThrow();
    expect(chatReads.mock.calls.length).toBe(readsBefore);
  });
});
