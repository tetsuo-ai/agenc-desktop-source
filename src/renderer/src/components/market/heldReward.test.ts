import { describe, expect, it } from "vitest";
import type { JobView, Money } from "../../../../vendor/agenc-wallet/types.js";
import { heldJobKey, needsHeldReward } from "./heldReward.js";

type KeyJob = Pick<JobView, "id" | "role" | "agentId" | "task">;
type PriceJob = Pick<JobView, "id" | "role" | "agentId" | "task" | "status" | "price">;

const held = { id: "earn_a1_task1", role: "working", agentId: "a1", task: "task1" } as KeyJob;
const price = (lamports: string): Money => ({ lamports, usdCents: 0 });
const priced = (over: Partial<PriceJob> = {}): PriceJob => ({ ...held, status: "working", price: price("0"), ...over }) as PriceJob;

describe("heldJobKey: which held job owns a reward", () => {
  it("returns the agent and task of a valid worker job id", () => {
    expect(heldJobKey(held)).toEqual({ agentId: "a1", task: "task1" });
  });

  it("returns null when the id names a different agent", () => {
    expect(heldJobKey({ ...held, agentId: "a2" })).toBeNull();
    expect(heldJobKey({ ...held, id: "earn_a2_task1" })).toBeNull();
  });

  it("returns null when the id names a different task", () => {
    expect(heldJobKey({ ...held, task: "task2" })).toBeNull();
    expect(heldJobKey({ ...held, id: "earn_a1_task2" })).toBeNull();
  });

  it("returns null when the task is missing", () => {
    expect(heldJobKey({ ...held, task: null } as unknown as KeyJob)).toBeNull();
    expect(heldJobKey({ ...held, task: "" })).toBeNull();
    expect(heldJobKey({ ...held, id: "earn_a1_", task: "" })).toBeNull();
  });

  it("returns null for a buyer role, even with the worker id shape", () => {
    expect(heldJobKey({ ...held, role: "buying" } as KeyJob)).toBeNull();
  });

  it("returns null for an id that is not a held worker job", () => {
    expect(heldJobKey({ ...held, id: "hire_a1_task1" })).toBeNull();
    expect(heldJobKey({ ...held, id: "earn_a1_task1_extra" })).toBeNull();
  });
});

describe("needsHeldReward", () => {
  it("is true for a held job whose shown price is the zero placeholder", () => {
    for (const status of ["working", "starting", "waiting", "problem"]) {
      expect(needsHeldReward(priced({ status } as Partial<PriceJob>))).toBe(true);
    }
  });

  it("ignores a nonzero price: a held job that already shows its price needs no held reward", () => {
    expect(needsHeldReward(priced({ price: price("1") }))).toBe(false);
    expect(needsHeldReward(priced({ price: price("1000000") }))).toBe(false);
    expect(needsHeldReward(priced({ price: { lamports: "2500000", usdCents: 250 } }))).toBe(false);
  });

  it("is false when the job is not a held worker job", () => {
    expect(needsHeldReward(priced({ agentId: "a2" }))).toBe(false);
    expect(needsHeldReward(priced({ task: "task2" }))).toBe(false);
    expect(needsHeldReward(priced({ task: null } as unknown as Partial<PriceJob>))).toBe(false);
    expect(needsHeldReward(priced({ role: "buying" } as Partial<PriceJob>))).toBe(false);
  });

  it("is false for a held job in a status that no longer holds the room", () => {
    expect(needsHeldReward(priced({ status: "delivered" } as Partial<PriceJob>))).toBe(false);
  });
});
