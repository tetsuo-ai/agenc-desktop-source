import { expect, it, vi } from "vitest";
import { saveBeforeExit, saveWhileTyping } from "./saveBeforeExit.js";

it("waits for the renderer's last write before flushing Chromium storage without a close event", async () => {
  const events: string[] = [];
  const saving = saveBeforeExit({
    executeJavaScript: async source => {
      expect(source).toContain("agenc:save-drafts");
      await Promise.resolve();
      events.push("saved");
    },
    session: { flushStorageData: () => { events.push("flushed"); } },
  });
  expect(events).toEqual([]);
  await saving;
  expect(events).toEqual(["saved", "flushed"]);
});

it("does not hold quit for an unresponsive renderer", async () => {
  vi.useFakeTimers();
  try {
    const flushStorageData = vi.fn();
    const saving = saveBeforeExit({ executeJavaScript: () => new Promise(() => {}), session: { flushStorageData } });
    await vi.advanceTimersByTimeAsync(1500);
    await saving;
    expect(flushStorageData).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

it("brings typed text to the disk without a quit, at most once a second, and rests afterwards", async () => {
  vi.useFakeTimers();
  try {
    const flushStorageData = vi.fn();
    let gone = false, type = (_kind: string): void => {};
    saveWhileTyping({
      on: (_event, listener) => { type = kind => listener({}, { type: kind }); },
      isDestroyed: () => gone,
      session: { flushStorageData },
    });
    type("mouseMove");
    await vi.advanceTimersByTimeAsync(5000);
    expect(flushStorageData).not.toHaveBeenCalled();
    // One letter.
    type("char");
    await vi.advanceTimersByTimeAsync(1000);
    expect(flushStorageData).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(flushStorageData).toHaveBeenCalledTimes(1);
    // Ten seconds of typing, the last letter at 9.9 s: a write a second, the last one at least half a second after that letter.
    for (let letter = 0; letter < 100; letter++) { type("char"); await vi.advanceTimersByTimeAsync(100); }
    expect(flushStorageData.mock.calls.length - 1).toBeLessThanOrEqual(10);
    const during = flushStorageData.mock.calls.length;
    await vi.advanceTimersByTimeAsync(600);
    await vi.advanceTimersByTimeAsync(1400);
    expect(flushStorageData.mock.calls.length).toBe(during + 1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(flushStorageData.mock.calls.length).toBe(during + 1);
    // A window that is gone has nothing to save.
    type("keyDown");
    gone = true;
    await vi.advanceTimersByTimeAsync(5000);
    expect(flushStorageData.mock.calls.length).toBe(during + 1);
  } finally { vi.useRealTimers(); }
});
