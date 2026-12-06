import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SubagentLimitLine } from "../src/renderer/src/components/SubagentLimitLine.js";
import {
  loadSubagentLimits,
  parseSubagentLimits,
  saveSubagentLimit,
  SUBAGENT_LIMITS_KEY,
  subagentEffortLevels,
  subagentOffersFast,
} from "../src/renderer/src/subagentLimits.js";

function configAccess(value = "") {
  const calls: string[] = [];
  return {
    calls,
    configGet: vi.fn(async (key: string) => (key === SUBAGENT_LIMITS_KEY ? value : "")),
    configSet: vi.fn(async (key: string, next: string) => { calls.push(`set ${key}=${next}`); }),
    configUnset: vi.fn(async (key: string) => { calls.push(`unset ${key}`); }),
  };
}

describe("sub-agent limits", () => {
  it("reads the tables Core prints, nothing as no limits, and refuses anything else", () => {
    expect(parseSubagentLimits("")).toEqual({});
    expect(parseSubagentLimits('{\n  "deepseek": {\n    "effort": "high"\n  },\n  "openai": {\n    "speed": "fast"\n  }\n}'))
      .toEqual({ deepseek: { effort: "high" }, openai: { speed: "fast" } });
    expect(parseSubagentLimits("[]")).toBeNull();
    expect(parseSubagentLimits('{"deepseek": "high"}')).toBeNull();
    expect(parseSubagentLimits('{"deepseek": {"effort": 3}}')).toBeNull();
    expect(parseSubagentLimits("not json")).toBeNull();
  });

  it("fails a load it cannot read instead of showing no limits", async () => {
    await expect(loadSubagentLimits(configAccess('{"deepseek":{"effort":"max"}}'))).resolves.toEqual({ deepseek: { effort: "max" } });
    await expect(loadSubagentLimits(configAccess("[1]"))).rejects.toThrow("cannot read");
  });

  it("stores a limit, and removes it for Core's default: the lowest effort and standard speed", async () => {
    const config = configAccess();
    await saveSubagentLimit(config, "deepseek", "effort", "high");
    await saveSubagentLimit(config, "deepseek", "effort", "lowest");
    await saveSubagentLimit(config, "openai", "speed", "fast");
    await saveSubagentLimit(config, "openai", "speed", "standard");
    expect(config.calls).toEqual([
      "set agents.subagent_limits.deepseek.effort=high",
      "unset agents.subagent_limits.deepseek.effort",
      "set agents.subagent_limits.openai.speed=fast",
      "unset agents.subagent_limits.openai.speed",
    ]);
  });

  it("offers the efforts a provider's models list, without none, and fast only where a model sells it", () => {
    expect(subagentEffortLevels("deepseek").map((level) => level.value)).toEqual(["low", "high", "max"]);
    expect(subagentEffortLevels("not-a-provider")).toEqual([]);
    expect(subagentOffersFast("openai")).toBe(true);
    expect(subagentOffersFast("deepseek")).toBe(false);
  });
});

describe("a provider card's sub-agent line", () => {
  const line = (provider: string, limit: { effort?: string; speed?: string } = {}) => renderToStaticMarkup(createElement(SubagentLimitLine, {
    provider, providerName: provider, limit, saving: false, error: null, onChange: () => {},
  }));

  it("shows the lowest effort and standard speed when no limit is set", () => {
    const markup = line("openai");
    expect(markup).toContain("Sub-agents");
    expect(markup).toMatch(/aria-label="Sub-agent effort on openai"/);
    expect(markup).toMatch(/aria-label="Sub-agent speed on openai"/);
    expect(markup).toContain(subagentEffortLevels("openai")[0]!.label);
    expect(markup).toContain("Standard");
  });

  it("shows a stored limit, and no speed control where no model sells a fast tier", () => {
    const markup = line("deepseek", { effort: "max" });
    expect(markup).toContain("Max");
    expect(markup).not.toMatch(/Sub-agent speed on deepseek/);
  });

  it("is absent for a provider with no effort setting and no fast tier", () => {
    expect(line("not-a-provider")).toBe("");
  });
});
