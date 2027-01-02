import { describe, expect, it } from "vitest";
import { changedFacts } from "./quoteChanges.js";

const facts = { costs: "c1", payer: "p1", recipient: "r1", deadline: "d1", delivery: "v1" };

describe("changedFacts: the wording when quote terms change", () => {
  it("says nothing when the facts are unchanged", () => {
    expect(changedFacts(facts, { ...facts })).toBe("");
  });

  it("says nothing when only the recipient is absent on both sides", () => {
    const { recipient: _r, ...noRecipient } = facts;
    expect(changedFacts(noRecipient, { ...noRecipient })).toBe("");
  });

  it("names each single change", () => {
    expect(changedFacts(facts, { ...facts, costs: "c2" })).toBe("Costs changed.");
    expect(changedFacts(facts, { ...facts, payer: "p2" })).toBe("Payer changed.");
    expect(changedFacts(facts, { ...facts, recipient: "r2" })).toBe("Recipient changed.");
    expect(changedFacts(facts, { ...facts, deadline: "d2" })).toBe("Deadline changed.");
    expect(changedFacts(facts, { ...facts, delivery: "v2" })).toBe("Delivery changed.");
  });

  it("names several simultaneous changes in a stable order", () => {
    const all = { costs: "c2", payer: "p2", recipient: "r2", deadline: "d2", delivery: "v2" };
    expect(changedFacts(facts, all)).toBe("Costs changed. Payer changed. Recipient changed. Deadline changed. Delivery changed.");
    // The order of the keys in the objects does not change the wording.
    const reordered = { delivery: "v2", deadline: "d2", recipient: "r2", payer: "p2", costs: "c2" };
    expect(changedFacts({ delivery: "v1", recipient: "r1", costs: "c1", deadline: "d1", payer: "p1" }, reordered)).toBe(
      "Costs changed. Payer changed. Recipient changed. Deadline changed. Delivery changed.",
    );
    expect(changedFacts(facts, { ...facts, delivery: "v2", payer: "p2" })).toBe("Payer changed. Delivery changed.");
    expect(changedFacts(facts, { ...facts, deadline: "d2", costs: "c2", recipient: "r2" })).toBe("Costs changed. Recipient changed. Deadline changed.");
  });

  it("uses a custom price message in place of the cost notice, without repeating it", () => {
    const text = changedFacts(facts, { ...facts, costs: "c2" }, "The price went up to $1.20.");
    expect(text).toBe("The price went up to $1.20.");
    expect(text).not.toContain("Costs changed.");
    const many = changedFacts(facts, { ...facts, costs: "c2", payer: "p2", delivery: "v2" }, "The price went up to $1.20.");
    expect(many).toBe("The price went up to $1.20. Payer changed. Delivery changed.");
    expect(many.split("The price went up to $1.20.").length - 1).toBe(1);
    expect(many).not.toContain("Costs changed.");
  });

  it("keeps a custom price message first when the costs read the same", () => {
    expect(changedFacts(facts, { ...facts, payer: "p2" }, "The price message changed.")).toBe("The price message changed. Payer changed.");
  });

  it("keeps no stale warnings: each call reports only the changes between its own two facts", () => {
    const changed = { ...facts, costs: "c2", payer: "p2" };
    expect(changedFacts(facts, changed)).toBe("Costs changed. Payer changed.");
    expect(changedFacts(changed, { ...changed })).toBe("");
    expect(changedFacts(changed, { ...changed, deadline: "d2" })).toBe("Deadline changed.");
    expect(changedFacts(changed, { ...facts })).toBe("Costs changed. Payer changed.");
  });
});
