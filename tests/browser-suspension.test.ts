import { describe, expect, it, vi } from "vitest";
import { createBrowserSuspensionController } from "../src/renderer/src/browserSuspension.js";

const settle = async (): Promise<void> => { await Promise.resolve(); await Promise.resolve(); };

describe("native browser cover ownership", () => {
  it("starts uncovered and restores the page after the last cover closes", async () => {
    const send = vi.fn();
    const cover = createBrowserSuspensionController(send);
    cover.sync(); await settle();
    const close = cover.acquire(); await settle();
    close(); await settle();
    expect(send.mock.calls).toEqual([[false], [true], [false]]);
  });

  it("does not let Sites closing release Session context or Settings", async () => {
    const send = vi.fn();
    const cover = createBrowserSuspensionController(send);
    const closeSites = cover.acquire();
    const closeContext = cover.acquire(); await settle();
    closeSites(); closeSites(); cover.sync(); await settle();
    expect(send.mock.calls).toEqual([[true]]);
    const closeSettings = cover.acquire();
    closeContext(); await settle();
    expect(send.mock.calls).toEqual([[true]]);
    closeSettings(); await settle();
    expect(send.mock.calls).toEqual([[true], [false]]);
  });

  it("coalesces modal-to-settings handoff and StrictMode cleanup/setup", async () => {
    const send = vi.fn();
    const cover = createBrowserSuspensionController(send);
    const closeFirst = cover.acquire(); await settle();
    closeFirst();
    const closeSecond = cover.acquire(); await settle();
    expect(send.mock.calls).toEqual([[true]]);
    closeSecond(); await settle();
    expect(send.mock.calls).toEqual([[true], [false]]);
  });

  it("does not hide the page for a cover removed before the commit settles", async () => {
    const send = vi.fn();
    const cover = createBrowserSuspensionController(send);
    cover.acquire()(); await settle();
    expect(send.mock.calls).toEqual([[false]]);
  });

  it("can retry an unavailable bridge on the next lifecycle change", async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error("disconnected")).mockResolvedValue(undefined);
    const cover = createBrowserSuspensionController(send);
    const close = cover.acquire(); await settle();
    cover.sync(); await settle();
    expect(send.mock.calls).toEqual([[true], [true]]);
    close(); await settle();
    expect(send.mock.calls.at(-1)).toEqual([false]);
  });

  it("contains synchronous bridge failures without dropping the cover", async () => {
    let fails = true;
    const send = vi.fn(() => { if (fails) throw Error("bridge not ready"); });
    const cover = createBrowserSuspensionController(send);
    const close = cover.acquire(); await settle();
    fails = false;
    cover.sync(); await settle();
    expect(send.mock.calls).toEqual([[true], [true]]);
    close(); await settle();
    expect(send.mock.calls.at(-1)).toEqual([false]);
  });
});
