import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { GitSetupRun } from "../src/shared/gitPanel.js";

interface HookSlot {
  value?: unknown;
  deps?: readonly unknown[];
  cleanup?: (() => void) | void;
}

const hookState = {
  slots: [] as HookSlot[],
  index: 0,
  pendingEffects: [] as Array<{ slot: HookSlot; deps?: readonly unknown[]; effect: () => (() => void) | void }>,
};

function depsEqual(a: readonly unknown[] | undefined, b: readonly unknown[] | undefined): boolean {
  if (!a || !b || a.length !== b.length) return false;
  return a.every((item, i) => Object.is(item, b[i]));
}

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] => {
      const i = hookState.index++;
      if (!hookState.slots[i]) {
        hookState.slots[i] = { value: typeof initial === "function" ? (initial as () => T)() : initial };
      }
      const slot = hookState.slots[i];
      const setState = (next: T | ((prev: T) => T)) => {
        slot.value = typeof next === "function" ? (next as (prev: T) => T)(slot.value as T) : next;
      };
      return [slot.value as T, setState];
    },
    useEffect: (effect: () => (() => void) | void, deps?: readonly unknown[]) => {
      const i = hookState.index++;
      const slot = hookState.slots[i] ?? (hookState.slots[i] = {});
      if (!depsEqual(slot.deps, deps)) {
        hookState.pendingEffects.push({ slot, deps, effect });
      }
    },
  };
});

import { WorktreeSetupStep } from "../src/renderer/src/components/WorktreeSetupStep.js";

const STARTED_AT = "2026-12-24T10:00:00.000Z";

function makeRun(state: GitSetupRun["state"], tail: string, holds?: boolean): GitSetupRun {
  return {
    state,
    startedAt: STARTED_AT,
    ...(state !== "running" ? { endedAt: "2026-12-24T10:00:05.000Z" } : {}),
    tail,
    ...(holds !== undefined ? { holds } : {}),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function mountWorktreeSetupStep(initialCwd: string) {
  hookState.slots = [];
  hookState.index = 0;
  hookState.pendingEffects = [];

  const render = (cwd: string): string => {
    hookState.index = 0;
    hookState.pendingEffects = [];
    return renderToStaticMarkup(WorktreeSetupStep({ cwd }));
  };

  const flushEffects = () => {
    const queue = hookState.pendingEffects.splice(0);
    for (const item of queue) {
      if (typeof item.slot.cleanup === "function") item.slot.cleanup();
      item.slot.deps = item.deps;
      item.slot.cleanup = item.effect();
    }
  };

  let html = render(initialCwd);
  flushEffects();

  return {
    getHtml: () => html,
    rerender: (cwd: string) => {
      html = render(cwd);
      flushEffects();
      return html;
    },
    renderWithoutEffects: (cwd: string) => {
      html = render(cwd);
      return html;
    },
    unmount: () => {
      for (const slot of hookState.slots) {
        if (typeof slot.cleanup === "function") {
          slot.cleanup();
          slot.cleanup = undefined;
        }
      }
    },
  };
}

async function flushMicrotasks(turns = 4) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

describe("WorktreeSetupStep", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("hides previous setup run immediately on slow cwd switch, ignores late old response, and polls only current folder", async () => {
    const calls: string[] = [];
    const first = deferred<GitSetupRun | null>();
    const firstInFlightPoll = deferred<GitSetupRun | null>();
    const second = deferred<GitSetupRun | null>();
    const secondPoll = deferred<GitSetupRun | null>();
    const gitPanelSetupRun = vi.fn((cwd: string) => {
      calls.push(cwd);
      if (calls.length === 1) return first.promise;
      if (calls.length === 2) return firstInFlightPoll.promise;
      if (calls.length === 3) return second.promise;
      return secondPoll.promise;
    });

    vi.stubGlobal("window", {
      agenc: { gitPanelSetupRun },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });

    const view = mountWorktreeSetupStep("/work/a");
    expect(view.getHtml()).toBe("");
    expect(calls).toEqual(["/work/a"]);

    first.resolve(makeRun("running", "setup output from A", true));
    await flushMicrotasks();
    expect(view.renderWithoutEffects("/work/a")).toContain("setup output from A");
    expect(view.getHtml()).toContain("your message waits for it");

    // Start a poll for /work/a that stays pending across the folder switch.
    await vi.advanceTimersByTimeAsync(1500);
    expect(calls).toEqual(["/work/a", "/work/a"]);

    // Slow switch to /work/b: previous run/output hides immediately before effects or resolution.
    expect(view.renderWithoutEffects("/work/b")).toBe("");
    view.rerender("/work/b");
    expect(view.getHtml()).toBe("");
    expect(calls).toEqual(["/work/a", "/work/a", "/work/b"]);

    // No extra polling runs while /work/b's initial request is pending.
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toEqual(["/work/a", "/work/a", "/work/b"]);

    // Late in-flight poll response for /work/a must never reappear or restart /work/a polling.
    firstInFlightPoll.resolve(makeRun("running", "LATE STALE A"));
    await flushMicrotasks();
    expect(view.renderWithoutEffects("/work/b")).toBe("");
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toEqual(["/work/a", "/work/a", "/work/b"]);

    // Resolve /work/b as running, then verify polling continues only for /work/b.
    second.resolve(makeRun("running", "setup output from B"));
    await flushMicrotasks();
    expect(view.renderWithoutEffects("/work/b")).toContain("setup output from B");
    expect(view.getHtml()).not.toContain("setup output from A");
    expect(view.getHtml()).not.toContain("LATE STALE A");

    await vi.advanceTimersByTimeAsync(1500);
    expect(calls).toEqual(["/work/a", "/work/a", "/work/b", "/work/b"]);

    secondPoll.resolve(makeRun("passed", "finished B"));
    await flushMicrotasks();
    expect(view.renderWithoutEffects("/work/b")).toContain("finished B");

    // Passed run stops polling.
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toEqual(["/work/a", "/work/a", "/work/b", "/work/b"]);
    view.unmount();
  });

  it("ignores a late first response and cancels timers when switching to a folder with no run", async () => {
    const first = deferred<GitSetupRun | null>();
    const second = deferred<GitSetupRun | null>();
    const gitPanelSetupRun = vi.fn((cwd: string) => (cwd === "/work/a" ? first.promise : second.promise));

    vi.stubGlobal("window", {
      agenc: { gitPanelSetupRun },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });

    const view = mountWorktreeSetupStep("/work/a");
    view.rerender("/work/empty");
    expect(view.getHtml()).toBe("");

    second.resolve(null);
    first.resolve(makeRun("running", "STALE A OUTPUT"));
    await flushMicrotasks();
    expect(view.renderWithoutEffects("/work/empty")).toBe("");

    // Missing next run must not schedule polling.
    await vi.advanceTimersByTimeAsync(5000);
    expect(gitPanelSetupRun).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it("cancels polling timer and ignores late responses on unmount", async () => {
    const first = deferred<GitSetupRun | null>();
    const second = deferred<GitSetupRun | null>();
    const gitPanelSetupRun = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    vi.stubGlobal("window", {
      agenc: { gitPanelSetupRun },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });

    const view = mountWorktreeSetupStep("/work/a");
    first.resolve(makeRun("running", "running A"));
    await flushMicrotasks();
    expect(view.renderWithoutEffects("/work/a")).toContain("running A");

    view.unmount();

    await vi.advanceTimersByTimeAsync(5000);
    expect(gitPanelSetupRun).toHaveBeenCalledTimes(1);

    // Late resolution after unmount must not throw or schedule work.
    second.resolve(makeRun("running", "LATE AFTER UNMOUNT"));
    await flushMicrotasks();
    expect(gitPanelSetupRun).toHaveBeenCalledTimes(1);
  });
});
