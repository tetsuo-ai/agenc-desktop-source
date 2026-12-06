import { describe, expect, it } from "vitest";

import { textAsksForPlan } from "../src/renderer/src/components/planIntent.js";

describe("plan intent from typed text", () => {
  it("arms only when the message starts with a plan word", () => {
    for (const text of [
      "plan this refactor",
      "Plan: add caching to the API",
      "  planning the rollout",
      "planea la migracion",
      "Planifica el despliegue",
    ]) {
      expect(textAsksForPlan(text), text).toBe(true);
    }
  });

  it("leaves the word alone when it is the subject of the message", () => {
    for (const text of [
      "write docs/PLAN.md",
      "the pricing plans table needs a column",
      "we do planning poker on Fridays",
      "update the plan section of the README",
      "plans for the API?",
      "planetary data import",
      "",
    ]) {
      expect(textAsksForPlan(text), text).toBe(false);
    }
  });
});
