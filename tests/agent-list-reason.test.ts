import { describe, expect, it } from "vitest";

import { AGENT_REASON_MAX, agentReasonShort } from "../src/renderer/src/components/agentReasons.js";
import { ANTIGRAVITY_NEEDS_KEY } from "../src/main/outsideAgents/antigravityKey.js";
import { REASONS } from "./helpers/agent-reasons.js";

describe("the one-line reason under an unavailable agent", () => {
  it("starts with Antigravity's: Needs a Gemini API key., the full text on hover", () => {
    expect(ANTIGRAVITY_NEEDS_KEY).toBe("Antigravity needs a Gemini API key in Settings > Providers.");
    expect(agentReasonShort(ANTIGRAVITY_NEEDS_KEY)).toBe("Needs a Gemini API key.");
  });
  it("shortens every reason the list can show, the important words first, with no long dash", () => {
    for (const full of REASONS.slice(0, -1)) {
      const short = agentReasonShort(full);
      expect(short.length, full).toBeLessThanOrEqual(AGENT_REASON_MAX);
      expect(short, full).not.toMatch(/[—–]/);
      expect(short.endsWith("."), full).toBe(true);
    }
    expect(REASONS.map(agentReasonShort)).toMatchInlineSnapshot(`
      [
        "Hermes has it switched off.",
        "Hermes has it switched off.",
        "Hermes uses its own endpoint.",
        "Provider settings unreadable.",
        "Choose a Hermes provider.",
        "No DeepSeek key to use.",
        "No Kimi key to use.",
        "Needs a Gemini API key.",
        "Cannot start here.",
        "Runs on macOS only for now.",
        "Reinstall Hermes Agent.",
        "Choose its model first.",
        "No key here for its provider.",
        "Its provider needs an account.",
        "Needs a Kimi key.",
        "Needs a DeepSeek key.",
        "Needs an environment key.",
        "Its provider has no key here.",
        "Needs a Kimi key.",
        "A reason nobody wrote a short form for: it goes on and on about things that do not fit in one line of the agent list at all.",
      ]
    `);
  });
  it("cuts a reason it does not know to its first sentence", () => {
    expect(agentReasonShort("Something is wrong. And here is more.")).toBe("Something is wrong.");
    expect(agentReasonShort("No full stop at all")).toBe("No full stop at all");
  });
});
