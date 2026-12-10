import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { marketPresence, startMarketPresence, watchMarketScreen } from "./marketPresence.js";

const sent: Array<[boolean, boolean]> = [];
let nativeVisible = true;

/** The two globals the module reads, as a plain event target each (the suite runs in node). */
function makeWindow() {
  const target = new EventTarget();
  const doc = Object.assign(new EventTarget(), { hidden: false, visibilityState: "visible" });
  Object.assign(globalThis, { window: Object.assign(target, {}), document: doc });
  return target as EventTarget & { agenc?: unknown };
}
let window: ReturnType<typeof makeWindow>;

beforeEach(() => {
  vi.useFakeTimers();
  sent.length = 0;
  nativeVisible = true;
  window = makeWindow();
  (window as unknown as { agenc: unknown }).agenc = {
    windowVisible: () => nativeVisible,
    onWindowVisibility: () => () => {},
    marketPresence: async (visible: boolean, looking: boolean) => { sent.push([visible, looking]); },
  };
});
afterEach(() => { vi.useRealTimers(); Reflect.deleteProperty(globalThis, "window"); Reflect.deleteProperty(globalThis, "document"); });

describe("market presence", () => {
  it("says looking only while a Market screen is mounted in a visible window", async () => {
    const stop = startMarketPresence(10);
    await vi.advanceTimersByTimeAsync(20);
    expect(sent.at(-1)).toEqual([true, false]);
    const unwatch = watchMarketScreen();
    await vi.advanceTimersByTimeAsync(20);
    expect(sent.at(-1)).toEqual([true, true]);
    nativeVisible = false;
    window.dispatchEvent(new Event("blur"));
    await vi.advanceTimersByTimeAsync(20);
    expect(sent.at(-1)).toEqual([false, false]);
    nativeVisible = true;
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(20);
    expect(sent.at(-1)).toEqual([true, true]);
    unwatch();
    await vi.advanceTimersByTimeAsync(20);
    expect(sent.at(-1)).toEqual([true, false]);
    stop();
  });

  it("sends nothing when nothing changed, and folds a burst into one message", async () => {
    const stop = startMarketPresence(10);
    await vi.advanceTimersByTimeAsync(20);
    const before = sent.length;
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(20);
    expect(sent.length).toBe(before);
    const a = watchMarketScreen();
    const b = watchMarketScreen();
    await vi.advanceTimersByTimeAsync(20);
    expect(sent.length).toBe(before + 1);
    a();
    await vi.advanceTimersByTimeAsync(20);
    expect(marketPresence().looking).toBe(true);
    b();
    stop();
  });

  it("a screen that closes twice counts once", () => {
    const stop = watchMarketScreen();
    stop();
    stop();
    expect(marketPresence().looking).toBe(false);
  });
});
