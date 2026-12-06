import { describe, expect, it } from "vitest";
import { delegateToolShapes } from "./delegateTools.js";

describe("market_delegate's agents", () => {
  it("offers AgenC and the person's own agents, but not the retired Gemini CLI", () => {
    const agents: readonly string[] = delegateToolShapes.market_delegate.agent.options;
    expect(agents).toEqual(expect.arrayContaining(["agenc", "claude-code", "codex", "antigravity"]));
    expect(agents).not.toContain("gemini");
  });

  it("offers Hermes Agent, which runs from a home of Desktop's own (its start says why when it cannot)", () => {
    expect(delegateToolShapes.market_delegate.agent.options).toContain("hermes");
  });
});
