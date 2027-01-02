import { describe, expect, it } from "vitest";
import type { JobView, WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import { submitWaitingFor } from "./roomResultWords.js";

const NOW = 1_800_000_000_000;
const job = { role: "working", task: "task1", agentId: "a1" } as Pick<JobView, "role" | "task" | "agentId">;
const quote = (over: Partial<WorkerQuote> & { task?: string } = {}): WorkerQuote => {
  const { task = "task1", ...rest } = over;
  return { id: "q", action: "submit", agentId: "a1", expiresAt: NOW + 60_000, job: { task }, ...rest } as unknown as WorkerQuote;
};

describe("submitWaitingFor: matching a submission to an open job room", () => {
  const valid = quote({ id: "valid" });

  it("finds the valid Submit quote among wrong-agent, wrong-task, expired and non-submit quotes", () => {
    const asks = [
      quote({ id: "wrong-agent", agentId: "a2" }),
      quote({ id: "wrong-task", task: "task2" }),
      quote({ id: "expired", expiresAt: NOW - 1 }),
      quote({ id: "non-submit", action: "claim" }),
      valid,
    ];
    expect(submitWaitingFor(job, asks, NOW)).toBe(valid);
  });

  it("returns null when every quote is wrong-agent, wrong-task, expired or not a Submit", () => {
    const asks = [
      quote({ agentId: "a2" }),
      quote({ task: "task2" }),
      quote({ expiresAt: NOW - 1 }),
      quote({ action: "claim" }),
      quote({ action: "release" as WorkerQuote["action"] }),
    ];
    expect(submitWaitingFor(job, asks, NOW)).toBeNull();
  });

  it("treats a quote that expires exactly at the fixed time as expired, and one a millisecond later as waiting", () => {
    expect(submitWaitingFor(job, [quote({ expiresAt: NOW })], NOW)).toBeNull();
    const later = quote({ expiresAt: NOW + 1 });
    expect(submitWaitingFor(job, [later], NOW)).toBe(later);
  });

  it("skips an expired matching quote and takes a later valid one", () => {
    expect(submitWaitingFor(job, [quote({ expiresAt: NOW - 5 }), valid], NOW)).toBe(valid);
  });

  it("returns the first valid quote when several match", () => {
    const second = quote({ id: "second" });
    expect(submitWaitingFor(job, [valid, second], NOW)).toBe(valid);
  });

  it("returns null for a buyer's job, even with a matching quote", () => {
    expect(submitWaitingFor({ ...job, role: "buying" } as typeof job, [valid], NOW)).toBeNull();
  });

  it("returns null when the job has no task", () => {
    expect(submitWaitingFor({ ...job, task: null } as typeof job, [valid], NOW)).toBeNull();
    expect(submitWaitingFor({ ...job, task: null } as typeof job, [quote({ task: null as unknown as string })], NOW)).toBeNull();
  });

  it("returns null when there are no quotes", () => {
    expect(submitWaitingFor(job, undefined, NOW)).toBeNull();
    expect(submitWaitingFor(job, [], NOW)).toBeNull();
  });
});
