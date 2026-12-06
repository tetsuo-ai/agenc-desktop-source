import { expect, it } from "vitest";
import {
  catalogContextWindow,
  catalogDefaultEffort,
  catalogEfforts,
  catalogSpeedTiers,
  catalogVision,
  compactComposerModelLabel,
  modelsForProvider,
} from "../src/renderer/src/modelCatalog.js";
import { clampEffortToModel } from "../src/renderer/src/effort.js";
import { modelsForPicker } from "../src/renderer/src/modelPickerModels.js";

it("offers verified Sonnet 5.5 capabilities and preserves the existing provider default", () => {
  const rows = modelsForProvider("anthropic");
  expect(rows[0]?.model).toBe("claude-opus-5-5");
  expect(rows.find(row => row.model === "claude-sonnet-5-5")).toMatchObject({
    label: "Claude Sonnet 5.5", contextWindow: 1_000_000,
    maxOutputTokens: 64_000, maxOutputTokensUpperLimit: 128_000,
  });
  expect(compactComposerModelLabel("anthropic", "claude-sonnet-5-5")).toBe("claude sonnet 5.5");
  expect(catalogEfforts("claude-sonnet-5-5", "anthropic")?.levels).toEqual(["low", "medium", "high", "xhigh", "max"]);
  expect(catalogDefaultEffort("claude-sonnet-5-5", "anthropic")).toBe("high");
  expect(clampEffortToModel("claude-sonnet-5-5", null, "anthropic")).toBe("high");
  expect(catalogVision("claude-sonnet-5-5", "anthropic")).toBe(true);
  expect(catalogSpeedTiers("claude-sonnet-5-5", "anthropic")).toEqual([]);
  expect(catalogContextWindow("claude-sonnet-5-5", "openai")).toBeNull();
});

it("shows Haiku 4.5 without an unsupported effort control", () => {
  const model = "claude-haiku-4-5-20251001";
  expect(modelsForProvider("anthropic").find(row => row.model === model)).toMatchObject({
    label: "Claude Haiku 4.5", contextWindow: 200_000, maxOutputTokens: 64_000,
  });
  expect(catalogEfforts(model, "anthropic")?.levels).toEqual([]);
  expect(catalogDefaultEffort(model, "anthropic")).toBeNull();
  expect(catalogVision(model, "anthropic")).toBe(true);
});

it("retains reviewed labels and context after live discovery without duplicate rows", () => {
  const curated = modelsForProvider("anthropic").map(row => ({
    id: row.model, label: row.label, contextWindow: row.contextWindow,
  }));
  const rows = modelsForPicker({
    providerId: "anthropic", curated,
    discovered: ["claude-sonnet-5-5", "claude-haiku-4-5-20251001"],
    discoveryCurrent: true,
  });
  expect(rows.filter(row => row.id === "claude-sonnet-5-5")).toEqual([
    { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", contextWindow: 1_000_000 },
  ]);
});
