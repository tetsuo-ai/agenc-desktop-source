import { afterEach, describe, expect, it } from "vitest";
import { settingsCache } from "../src/renderer/src/settingsData.js";
import { SPEED_LEVELS, speedLevelsFor } from "../src/renderer/src/speed.js";
import { subagentOffersFast } from "../src/renderer/src/subagentLimits.js";

afterEach(() => { settingsCache.grokAccount = null; });

describe("Grok's Fast speed", () => {
  it("is offered for Grok 4.7 and 4.6 on an API key", () => {
    settingsCache.grokAccount = null;
    expect(speedLevelsFor("grok-4.7", "grok")).toEqual(SPEED_LEVELS);
    expect(speedLevelsFor("grok-4.6", "grok")).toEqual(SPEED_LEVELS);
    expect(subagentOffersFast("grok")).toBe(true);
  });

  it("is not offered for other Grok models", () => {
    expect(speedLevelsFor("grok-4.5", "grok")).toEqual([]);
  });

  it("is not offered while Grok is signed in with X, which Core never sends at Fast", () => {
    settingsCache.grokAccount = "xAI account";
    expect(speedLevelsFor("grok-4.7", "grok")).toEqual([]);
    expect(subagentOffersFast("grok")).toBe(false);
    // Other providers keep their Fast.
    expect(subagentOffersFast("openai")).toBe(true);
  });
});
