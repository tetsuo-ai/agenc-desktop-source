import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoutineOwnerReconciler, establishRoutineOwner, type RoutineOwnerRecord } from "../src/renderer/src/routineOwner.js";

function owner(n: number): RoutineOwnerRecord {
  return {
    liveSessionId: `live_${n}`, durableSessionId: `conv_${n}`,
    routineId: `routine_${n}`, runId: `run_${n}`,
    session: { sessionId: `conv_${n}`, cwd: "/workspace", status: "active" } as RoutineOwnerRecord["session"],
  };
}

afterEach(() => { vi.useRealTimers(); });

describe("routine owner reconciliation queue", () => {
  it("bounds a reconnect sweep overlapping 40 run invalidations and coalesces each routine", async () => {
    const owners = new Map<string, RoutineOwnerRecord>();
    for (let n = 0; n < 40; n += 1) establishRoutineOwner(owner(n), `live_${n}`, owners);
    let active = 0;
    let peak = 0;
    let started = 0;
    let releaseInitial!: () => void;
    const initialGate = new Promise<void>(resolve => { releaseInitial = resolve; });
    const calls = new Map<string, number>();
    const read = vi.fn(async ({ id }: { id: string; limit: number }) => {
      active += 1;
      peak = Math.max(peak, active);
      started += 1;
      const ordinal = started;
      calls.set(id, (calls.get(id) ?? 0) + 1);
      try {
        if (ordinal <= 4) await initialGate;
        else await new Promise(resolve => setTimeout(resolve, 10));
        return { runs: [{ id: `run_${id.slice("routine_".length)}`, status: "running" }] };
      } finally { active -= 1; }
    });
    const reconciler = createRoutineOwnerReconciler(owners, read);
    try {
      const sweep = reconciler.enqueue();
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(4));
      const invalidations = Array.from({ length: 40 }, (_, n) => [
        reconciler.enqueue(`routine_${n}`), reconciler.enqueue(`routine_${n}`),
      ]).flat();
      releaseInitial();
      await Promise.all([sweep, ...invalidations]);
      expect(peak).toBeLessThanOrEqual(4);
      expect(calls.size).toBe(40);
      expect([...calls.values()].filter(count => count === 2)).toHaveLength(4);
      expect([...calls.values()].filter(count => count === 1)).toHaveLength(36);
      expect([...calls.values()].every(count => count <= 2)).toBe(true);
    } finally { releaseInitial(); reconciler.stop(); }
  });

  it("retries after three failed reads and releases an owner without another event", async () => {
    vi.useFakeTimers();
    const owners = new Map<string, RoutineOwnerRecord>();
    establishRoutineOwner(owner(0), "live_0", owners);
    let attempts = 0;
    const read = vi.fn(async () => {
      attempts += 1;
      if (attempts <= 3) throw Error("Core is busy. Try again in a moment.");
      return { runs: [] };
    });
    const reconciler = createRoutineOwnerReconciler(owners, read, { retryDelayMs: 250, retryBackoffMs: 1000 });
    try {
      const first = reconciler.enqueue();
      await vi.advanceTimersByTimeAsync(500);
      await first;
      expect(read).toHaveBeenCalledTimes(3);
      expect(owners.get("live_0")).toBeDefined();
      await vi.advanceTimersByTimeAsync(999);
      expect(read).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(1);
      expect(read).toHaveBeenCalledTimes(4);
      expect(owners.has("live_0")).toBe(false);
      expect(owners.has("conv_0")).toBe(false);
    } finally { reconciler.stop(); }
  });

  it("keeps a retry scheduled when an invalidation pump crosses its deadline", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const owners = new Map<string, RoutineOwnerRecord>();
    establishRoutineOwner(owner(0), "live_0", owners);
    const read = vi.fn()
      .mockRejectedValueOnce(Error("busy"))
      .mockRejectedValueOnce(Error("busy"))
      .mockRejectedValueOnce(Error("busy"))
      .mockResolvedValue({ runs: [] });
    const reconciler = createRoutineOwnerReconciler(owners, read, { retryDelayMs: 0, retryBackoffMs: 1_000 });
    try {
      const first = reconciler.enqueue();
      await vi.advanceTimersByTimeAsync(2);
      await first;
      expect(read).toHaveBeenCalledTimes(3);
      const beforeDeadline = Date.now() + 500;
      vi.setSystemTime(beforeDeadline);
      const clock = vi.spyOn(Date, "now").mockReturnValueOnce(beforeDeadline).mockReturnValueOnce(beforeDeadline + 1_500);
      try {
        const invalidation = reconciler.enqueue("routine_0");
        expect(vi.getTimerCount()).toBeGreaterThan(0);
        await vi.advanceTimersByTimeAsync(501);
        await invalidation;
        expect(read).toHaveBeenCalledTimes(4);
        expect(owners.has("live_0")).toBe(false);
      } finally { clock.mockRestore(); }
    } finally { reconciler.stop(); }
  });

  it("restarts pending owner checks on reconnect", async () => {
    vi.useFakeTimers();
    const owners = new Map<string, RoutineOwnerRecord>();
    establishRoutineOwner(owner(0), "live_0", owners);
    const failedRead = vi.fn(async () => { throw Error("Core is busy. Try again in a moment."); });
    const disconnected = createRoutineOwnerReconciler(owners, failedRead, { retryDelayMs: 250 });
    const first = disconnected.enqueue();
    await vi.advanceTimersByTimeAsync(500);
    await first;
    expect(failedRead).toHaveBeenCalledTimes(3);
    disconnected.stop();
    const recoveredRead = vi.fn(async () => ({ runs: [] }));
    const reconnected = createRoutineOwnerReconciler(owners, recoveredRead);
    try {
      await reconnected.enqueue();
      expect(recoveredRead).toHaveBeenCalledTimes(1);
      expect(owners.has("live_0")).toBe(false);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(failedRead).toHaveBeenCalledTimes(3);
    } finally { reconnected.stop(); }
  });

  it("keeps the read limit across reconnect while old requests finish", async () => {
    const owners = new Map<string, RoutineOwnerRecord>();
    for (let n = 0; n < 8; n += 1) establishRoutineOwner(owner(n), `live_${n}`, owners);
    let active = 0;
    let peak = 0;
    let started = 0;
    const release: Array<() => void> = [];
    const read = vi.fn(async ({ id }: { id: string; limit: number }) => {
      active += 1;
      peak = Math.max(peak, active);
      started += 1;
      try {
        if (started <= 4) await new Promise<void>(resolve => { release.push(resolve); });
        return { runs: [{ id: `run_${id.slice("routine_".length)}`, status: "running" }] };
      } finally { active -= 1; }
    });
    const disconnected = createRoutineOwnerReconciler(owners, read);
    const first = disconnected.enqueue();
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(4));
    disconnected.stop();
    await first;
    const reconnected = createRoutineOwnerReconciler(owners, read);
    try {
      const second = reconnected.enqueue();
      await Promise.resolve();
      expect(peak).toBeLessThanOrEqual(4);
      release.forEach(resolve => resolve());
      await second;
      expect(peak).toBeLessThanOrEqual(4);
    } finally {
      release.forEach(resolve => resolve());
      reconnected.stop();
    }
  });
});
