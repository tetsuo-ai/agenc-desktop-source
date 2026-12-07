import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { followEarning } from "./earningFollow.js";

const source = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const pending = { pending: true } as never;

describe("the earning row while the window is hidden (0.1.28)", () => {
  it("reads nothing on its timer while hidden and once when the window is shown", async () => {
    vi.useFakeTimers();
    let visible = true;
    let shownNow: (() => void) | undefined;
    const read = vi.fn(async () => pending);
    const follower = followEarning({
      read, show: () => {}, unreadable: () => {}, everyMs: 5_000,
      visible: () => visible,
      onShown: (listener) => { shownNow = listener; return () => { shownNow = undefined; }; },
    });
    await vi.advanceTimersByTimeAsync(0);
    const first = read.mock.calls.length;
    follower.seen(pending);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(read.mock.calls.length).toBe(first + 1);
    visible = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read.mock.calls.length).toBe(first + 1);
    visible = true;
    shownNow?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(read.mock.calls.length).toBe(first + 2);
    follower.stop();
    expect(shownNow).toBeUndefined();
  });
});

describe("window shown helper", () => {
  it("calls back for focus and for a visible page, not for a hidden one", async () => {
    const listeners = new Map<string, Set<() => void>>();
    const add = (type: string, fn: () => void) => { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn); };
    const del = (type: string, fn: () => void) => { listeners.get(type)?.delete(fn); };
    const fire = (type: string) => listeners.get(type)?.forEach((fn) => fn());
    const doc = { hidden: false, visibilityState: "visible", addEventListener: add, removeEventListener: del };
    vi.stubGlobal("document", doc);
    vi.stubGlobal("window", { addEventListener: add, removeEventListener: del, agenc: undefined });
    const { onWindowShown } = await import("../../windowVisibility.js");
    const listener = vi.fn();
    const off = onWindowShown(listener);
    fire("focus");
    expect(listener).toHaveBeenCalledTimes(1);
    doc.hidden = true; doc.visibilityState = "hidden";
    fire("visibilitychange");
    fire("focus");
    expect(listener).toHaveBeenCalledTimes(1);
    doc.hidden = false; doc.visibilityState = "visible";
    fire("visibilitychange");
    expect(listener).toHaveBeenCalledTimes(2);
    off();
    fire("focus");
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe("Market timers are gated on the window (source contract)", () => {
  it("Settings > Market has no interval and reads on events and shown", () => {
    const text = source("./ServiceNeedsMoney.tsx");
    const live = text.slice(text.indexOf("export function ServiceNeedsMoneyLive"));
    expect(live).not.toMatch(/setInterval/);
    expect(live).toMatch(/onMarketEvent/);
    expect(live).toMatch(/onWindowShown/);
    expect(live).toMatch(/isWindowVisible\(\)/);
  });
  it("the Market panel timer sleeps while hidden and reads once when shown", () => {
    const text = source("../../market.ts");
    expect(text).toMatch(/if \(resting\(\)\) \{\s*sleeping = true;\s*return;/);
    expect(text).toMatch(/onWindowShown\(/);
  });
  it("About names its two buttons apart and labels them", () => {
    const text = source("../SettingsView.tsx");
    expect(text).not.toMatch(/Open GitHub/);
    expect(text).toMatch(/aria-label="Open the AgenC Core repository on GitHub"[\s\S]{0,120}Open Core/);
    expect(text).toMatch(/aria-label="Open the AgenC Desktop source repository on GitHub"[\s\S]{0,120}Open source/);
  });
  it("view open, window shown and Refresh ask the wallet for fresh figures; the timer does not (0.1.28)", () => {
    const text = source("../../market.ts");
    expect(text).toMatch(/marketCall\("overview", fresh \? \{ fresh: true \} : \{\}\)/);
    expect(text).toMatch(/refreshWith\(true\);\s*else next\(\)/);
    expect(text).toMatch(/if \(ready\.current\) refreshWith\(false\);/);
    expect(text).toMatch(/const refresh = useCallback\(\(\) => refreshWith\(true\)/);
    const note = source("./ServiceNeedsMoney.tsx");
    expect(note).toMatch(/marketCall\("overview", fresh \? \{ fresh: true \} : \{\}\)/);
    expect(note).toMatch(/read\(true\);\s*return \(\) =>/);
    expect(note).toMatch(/stale = false; read\(true\)/);
  });
});
