import { afterEach, describe, expect, it, vi } from "vitest";
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";

/**
 * Offline regression tests for askedBySelf / lookedAtAsked / forgetAsked
 * (AgenC task EfWXUzekSj2TRNYW1hLo1PHQLbhmM2PJTSgLnRTn4x6X).
 *
 * The module caches what the person has seen in module state backed by
 * localStorage, so each scenario stubs an isolated in-memory storage and
 * re-imports the module fresh (vi.resetModules) before exercising the
 * real exports.
 */
const KEY = "agenc.market.askedSeen.v1";
const NOTICE_A = "Missing required file: report.md";
const NOTICE_B = "Missing required file: evidence.txt";

type AskedModule = typeof import("./askedBySelf.js");
type Job = Pick<JobView, "id" | "role" | "status" | "requiredFileNotice">;

function fakeStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
    clear: () => map.clear(),
    key: () => null,
    get length() { return map.size; },
  } as Storage;
}

const buying = (id: string, notice: string | undefined, status: JobView["status"] = "changes_requested"): Job => ({
  id, role: "buying", status, requiredFileNotice: notice,
});

async function freshModule(storage: Storage): Promise<AskedModule> {
  vi.resetModules();
  vi.stubGlobal("localStorage", storage);
  return import("./askedBySelf.js");
}

afterEach(() => { vi.unstubAllGlobals(); });

describe("askedBySelf reminders", () => {
  it("shows a first notice for a buying job in changes_requested", async () => {
    const { askedBySelf } = await freshModule(fakeStorage());
    expect(askedBySelf(buying("job-1", NOTICE_A))).toBe(NOTICE_A);
  });

  it("hides the same notice once it has been looked at, and keeps it hidden after a relaunch", async () => {
    const storage = fakeStorage();
    const first = await freshModule(storage);
    const job = buying("job-1", NOTICE_A);
    expect(first.askedBySelf(job)).toBe(NOTICE_A);
    first.lookedAtAsked(job);
    expect(first.askedBySelf(job)).toBeNull();
    // The mark was persisted to the isolated storage…
    expect(storage.getItem(KEY)).toContain(NOTICE_A);
    // …so a fresh module reading the same storage still does not re-show it.
    const relaunched = await freshModule(storage);
    expect(relaunched.askedBySelf(job)).toBeNull();
  });

  it("shows the notice again when its text changes after it was seen", async () => {
    const { askedBySelf, lookedAtAsked } = await freshModule(fakeStorage());
    lookedAtAsked(buying("job-1", NOTICE_A));
    expect(askedBySelf(buying("job-1", NOTICE_A))).toBeNull();
    expect(askedBySelf(buying("job-1", NOTICE_B))).toBe(NOTICE_B);
    lookedAtAsked(buying("job-1", NOTICE_B));
    expect(askedBySelf(buying("job-1", NOTICE_B))).toBeNull();
  });

  it("reappears after the job leaves changes_requested and a later notice arrives", async () => {
    const { askedBySelf, lookedAtAsked, forgetAsked } = await freshModule(fakeStorage());
    const job = buying("job-1", NOTICE_A);
    lookedAtAsked(job);
    expect(askedBySelf(job)).toBeNull();
    // While the job still waits on the change, forgetting must not clear the mark.
    forgetAsked([buying("job-1", NOTICE_A)]);
    expect(askedBySelf(job)).toBeNull();
    // Once the job no longer waits on a change, the mark is forgotten…
    forgetAsked([{ id: "job-1", status: "working" }]);
    // …so the same notice on a later changes_requested round is told again.
    expect(askedBySelf(job)).toBe(NOTICE_A);
  });

  it("says nothing for jobs that are not a buying changes_requested job with a notice", async () => {
    const { askedBySelf } = await freshModule(fakeStorage());
    expect(askedBySelf({ ...buying("job-1", NOTICE_A), role: "working" })).toBeNull();
    expect(askedBySelf(buying("job-1", NOTICE_A, "delivered"))).toBeNull();
    expect(askedBySelf(buying("job-1", undefined))).toBeNull();
  });

  it("keeps notices for different jobs independent", async () => {
    const { askedBySelf, lookedAtAsked } = await freshModule(fakeStorage());
    lookedAtAsked(buying("job-1", NOTICE_A));
    expect(askedBySelf(buying("job-1", NOTICE_A))).toBeNull();
    expect(askedBySelf(buying("job-2", NOTICE_A))).toBe(NOTICE_A);
  });
});
