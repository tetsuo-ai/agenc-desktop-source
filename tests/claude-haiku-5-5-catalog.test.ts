import { expect, it } from "vitest";
import {
  catalogContextWindow,
  catalogDefaultEffort,
  catalogEfforts,
  catalogLabel,
  catalogSpeedTiers,
  catalogVision,
  compactComposerModelLabel,
  modelsForProvider,
} from "../src/renderer/src/modelCatalog.js";
import { clampEffortToModel, effortLevelsFor, resolvedEffort } from "../src/renderer/src/effort.js";
import { REVIEWED_MODEL_METADATA } from "../src/shared/reviewedModelMetadata.js";

it("adds Claude Haiku 5.5 once, just above Haiku 4.5, without moving the other Anthropic rows", () => {
  const rows = modelsForProvider("anthropic").map((row) => row.model);
  expect(rows.filter((model) => model === "claude-haiku-5-5")).toHaveLength(1);
  expect(rows.indexOf("claude-haiku-5-5")).toBe(rows.indexOf("claude-haiku-4-5-20251001") - 1);
  expect(rows).toEqual(Object.keys(REVIEWED_MODEL_METADATA.anthropic));
  expect(rows[0]).toBe("claude-opus-5-5");
});

it("exposes the reviewed Core contract for Claude Haiku 5.5", () => {
  expect(catalogLabel("claude-haiku-5-5", "anthropic")).toBe("Claude Haiku 5.5");
  expect(compactComposerModelLabel("anthropic", "claude-haiku-5-5")).toBe("claude haiku 5.5");
  expect(catalogContextWindow("claude-haiku-5-5", "anthropic")).toBe(1_000_000);
  expect(catalogVision("claude-haiku-5-5", "anthropic")).toBe(true);
  expect(modelsForProvider("anthropic").find((row) => row.model === "claude-haiku-5-5")?.maxOutputTokensUpperLimit).toBe(128_000);
  expect(catalogEfforts("claude-haiku-5-5", "anthropic")?.levels).toEqual(["low", "medium", "high", "xhigh", "max"]);
  // Haiku 5.5 has no Fast mode or Priority Tier.
  expect(catalogSpeedTiers("claude-haiku-5-5", "anthropic")).toEqual([]);
  expect(effortLevelsFor("claude-haiku-5-5", "unknown")).toEqual([]);
});

it("pins medium, the Haiku 5.5 API default, and leaves Haiku 4.5 without an effort dial", () => {
  expect(catalogDefaultEffort("claude-haiku-5-5", "anthropic")).toBe("medium");
  expect(clampEffortToModel("claude-haiku-5-5", null, "anthropic")).toBe("medium");
  expect(resolvedEffort("claude-haiku-5-5", null, "anthropic")).toBe("medium");
  expect(resolvedEffort("claude-haiku-5-5", "max", "anthropic")).toBe("max");
  expect(catalogEfforts("claude-haiku-4-5-20251001", "anthropic")?.levels ?? []).toEqual([]);
});

it("draws the row from the reviewed Core metadata, now that the pin includes it", () => {
  const reviewed = REVIEWED_MODEL_METADATA.anthropic["claude-haiku-5-5"];
  expect(modelsForProvider("anthropic").find((row) => row.model === "claude-haiku-5-5")).toEqual(reviewed);
  expect(Object.hasOwn(reviewed, "speedTiers")).toBe(false);
  expect(reviewed.defaultEffort).toBe("medium");
});
