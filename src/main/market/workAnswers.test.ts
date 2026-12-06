import { describe, expect, it } from "vitest";

import { WorkAnswers, noteWorkAnswer } from "./workAnswers.js";

/** Real test 4: market_work answered "waiting" and the agent could never learn the answer. */
describe("what became of a chat's worker cards", () => {
  it("says waiting, then approved once, for the agent that asked", () => {
    const book = new WorkAnswers(() => 1000);
    book.asked("work_1", "agent_a", "claim", "Take job: Sea", 5000);
    expect(book.report("agent_a")).toEqual([{ card: "Take job: Sea", outcome: "waiting", message: expect.stringContaining("has not answered its card") }]);
    expect(book.report("agent_b")).toEqual([]);
    noteWorkAnswer({ id: "work_1", approve: true }, { ok: true }, book);
    expect(book.report("agent_a")).toEqual([{ card: "Take job: Sea", outcome: "approved", message: expect.stringContaining("the job is taken") }]);
    expect(book.report("agent_a")).toEqual([]);
  });

  it("says a no, a refused yes and a lapse", () => {
    let now = 1000;
    const book = new WorkAnswers(() => now);
    book.asked("work_1", "a", "submit", "Submit: Sea", 5000);
    book.asked("work_2", "a", "claim", "Take job: Moon", 5000);
    book.asked("fund_1", "a", "setup", "Set up A", null);
    noteWorkAnswer({ id: "work_1", approve: false }, { ok: true }, book);
    noteWorkAnswer({ id: "work_2", approve: true }, { ok: false, error: { message: "Not enough money." } }, book);
    now = 6000;
    book.asked("work_3", "a", "release", "Give back: Sun", 5500);
    const said = book.report("a");
    expect(said.map((entry) => entry.outcome)).toEqual(["declined", "failed", "waiting", "lapsed"]);
    expect(said[1]!.message).toContain("Not enough money.");
  });
});
