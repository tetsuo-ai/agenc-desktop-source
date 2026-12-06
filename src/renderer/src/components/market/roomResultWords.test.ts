import { describe, expect, it } from "vitest";
import type { JobView, WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import { ROOM_RESULT_READY, workingJobText } from "./roomResultWords.js";

const job = { role: "working", task: "task1", agentId: "a1" } as JobView;
const submit = { action: "submit", agentId: "a1", job: { task: "task1" } } as WorkerQuote;

describe("a held job says its room result is ready (rt14-a bug 1)", () => {
  it("reads ready while its Submit card waits, and the wallet's words otherwise", () => {
    expect(workingJobText(job, [submit], "Your agent is working on this job.")).toBe(ROOM_RESULT_READY);
    expect(workingJobText(job, [], "Your agent is working on this job.")).toBe("Your agent is working on this job.");
    expect(workingJobText(job, [{ ...submit, action: "claim" } as WorkerQuote], "x")).toBe("x");
    expect(workingJobText({ ...job, role: "buying" } as JobView, [submit], "x")).toBe("x");
    expect(ROOM_RESULT_READY).not.toMatch(/—/);
  });
});

describe("a worker's contest entry reads as the worker's (rt14-a 2)", () => {
  it("does not tell the worker that entries are ready to review", () => {
    const entry = { role: "working", task: "t", agentId: "a1", status: "delivered", terms: { contest: { maxEntries: 2 } } } as unknown as JobView;
    expect(workingJobText(entry, [], "Contest entries are ready to review.")).toBe("Your agent's entry is in. The buyer picks the winner.");
    expect(workingJobText({ ...entry, role: "buying" } as JobView, [], "Contest entries are ready to review.")).toBe("Contest entries are ready to review.");
  });
});
