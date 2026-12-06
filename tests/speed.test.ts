import { describe, expect, it } from "vitest";

import { serviceTierForSpeed, speedFromServiceTier, speedLevelsFor } from "../src/renderer/src/speed.js";
import { catalogSpeedTiers, modelsForProvider } from "../src/renderer/src/modelCatalog.js";

describe("Speed (service_tier) catalog", () => {
  it("offers Standard and Fast only on models whose API sells a fast tier", () => {
    for (const model of ["gpt-5.5", "gpt-5.4", "gpt-5.4-mini", "gpt-5.3-codex", "gpt-5.2", "gpt-5", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-sol"]) {
      expect(catalogSpeedTiers(model, "openai")).toEqual(["fast"]);
      expect(speedLevelsFor(model, "openai").map((level) => level.value)).toEqual(["standard", "priority"]);
    }
    for (const model of ["claude-opus-5-5", "claude-opus-5", "claude-opus-4-8"]) {
      expect(speedLevelsFor(model, "anthropic").map((level) => level.label)).toEqual(["Standard", "Fast"]);
    }
    // xAI priority processing, on API-key billing (grok-fast-speed.test.ts
    // covers the signed-in case).
    for (const model of ["grok-4.7", "grok-4.6"]) {
      expect(speedLevelsFor(model, "grok").map((level) => level.label)).toEqual(["Standard", "Fast"]);
    }
    // No fast mode: Sonnet 5, Fable, Opus 4.7, Codex Spark, older Grok, every other provider.
    for (const [model, provider] of [
      ["claude-sonnet-5", "anthropic"],
      ["claude-fable-5-1", "anthropic"],
      ["claude-opus-4-7", "anthropic"],
      ["gpt-5.3-codex-spark", "openai"],
      ["grok-4.5", "grok"],
      ["deepseek-v4-pro", "deepseek"],
      ["deepseek-v4.1-flash", "ollama-cloud"],
    ] as const) {
      expect(speedLevelsFor(model, provider)).toEqual([]);
    }
    expect(speedLevelsFor(null, "openai")).toEqual([]);
    expect(speedLevelsFor("gpt-5.5", "unverified-provider")).toEqual([]);
  });

  it("keeps the fast-tier rows on the listed models only", () => {
    const fastOpenAi = modelsForProvider("openai").filter((row) => (row.speedTiers ?? []).length > 0).map((row) => row.model);
    expect(fastOpenAi).toEqual(expect.arrayContaining(["gpt-5.5", "gpt-5.4", "gpt-5.2", "gpt-6-astra"]));
    expect(fastOpenAi).not.toContain("gpt-5.3-codex-spark");
    const fastAnthropic = modelsForProvider("anthropic").filter((row) => (row.speedTiers ?? []).length > 0).map((row) => row.model);
    expect(fastAnthropic).toEqual(["claude-opus-5-5", "claude-opus-5", "claude-opus-4-8"]);
  });

  it("maps the stored service_tier to a speed and back", () => {
    expect(speedFromServiceTier("priority")).toBe("priority");
    expect(speedFromServiceTier("flex")).toBe("standard");
    expect(speedFromServiceTier(null)).toBe("standard");
    expect(serviceTierForSpeed("priority")).toBe("priority");
    // Standard clears the key instead of storing a second default spelling.
    expect(serviceTierForSpeed("standard")).toBeNull();
    expect(serviceTierForSpeed("anything-else")).toBeNull();
  });
});
