import { describe, expect, it } from "vitest";
import type { JobView, Money } from "../../../../vendor/agenc-wallet/types.js";
import { firstRecordSentence } from "./turnDown.js";

const cost = (usdCents: number | null): Money => ({ lamports: "2000000", usdCents });
const buyer = (over: Partial<JobView> = {}): JobView => ({ role: "buying", kind: "hire", firstRecordCost: cost(25), ...over }) as JobView;
const count = (text: string, part: string): number => text.split(part).length - 1;

describe("firstRecordSentence: the first marketplace record notice", () => {
  it("names a cancel for a buyer cancellation", () => {
    expect(firstRecordSentence(buyer(), "cancel")).toBe(
      "Your first cancel also starts your marketplace record, which costs $0.25 once and does not come back.",
    );
  });

  it("names a turn-down for a turn-down", () => {
    expect(firstRecordSentence(buyer(), "turn-down")).toBe(
      "Your first turn-down also starts your marketplace record, which costs $0.25 once and does not come back.",
    );
  });

  it("names either action when both are possible", () => {
    expect(firstRecordSentence(buyer(), "either")).toBe(
      "Your first cancel or turn-down also starts your marketplace record, which costs $0.25 once and does not come back.",
    );
  });

  it("shows the right action and the cost exactly once", () => {
    const cancel = firstRecordSentence(buyer(), "cancel")!;
    expect(count(cancel, "cancel")).toBe(1);
    expect(cancel).not.toContain("turn-down");
    expect(count(cancel, "$0.25")).toBe(1);

    const turnDown = firstRecordSentence(buyer(), "turn-down")!;
    expect(count(turnDown, "turn-down")).toBe(1);
    expect(turnDown).not.toContain("cancel");
    expect(count(turnDown, "$0.25")).toBe(1);

    const either = firstRecordSentence(buyer(), "either")!;
    expect(count(either, "cancel")).toBe(1);
    expect(count(either, "turn-down")).toBe(1);
    expect(count(either, "$0.25")).toBe(1);
    expect(count(either, "once")).toBe(1);
  });

  it("uses the job's own record cost", () => {
    expect(firstRecordSentence(buyer({ firstRecordCost: cost(123) }), "cancel")).toContain("which costs $1.23 once");
  });

  it("returns null when the cost is missing", () => {
    for (const action of ["cancel", "turn-down", "either"] as const) {
      expect(firstRecordSentence(buyer({ firstRecordCost: null }), action)).toBeNull();
      expect(firstRecordSentence(buyer({ firstRecordCost: undefined as unknown as Money }), action)).toBeNull();
      expect(firstRecordSentence(buyer({ firstRecordCost: cost(null) }), action)).toBeNull();
    }
  });

  it("returns null for a worker's job", () => {
    for (const action of ["cancel", "turn-down", "either"] as const) {
      expect(firstRecordSentence(buyer({ role: "working" } as Partial<JobView>), action)).toBeNull();
    }
  });
});
