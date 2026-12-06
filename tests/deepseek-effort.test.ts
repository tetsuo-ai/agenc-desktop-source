import { expect, it } from "vitest";
import { effortLevelsFor, clampEffortToModel, resolvedEffort } from "../src/renderer/src/effort.js";
import { catalogLabel, catalogVision, catalogContextWindow, modelsForProvider } from "../src/renderer/src/modelCatalog.js";

it.each(["deepseek-flash", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp", "deepseek-v4-pro"])("%s offers the native API's efforts without changing other routes", (model) => {
  expect(effortLevelsFor(model, "deepseek").map(row => row.value)).toEqual(["low", "high", "max"]);
  expect(clampEffortToModel(model, null, "deepseek")).toBe("high");
  expect(clampEffortToModel(model, "max", "deepseek")).toBeNull();
  expect(effortLevelsFor(model, "openrouter")).toEqual([]);
  expect(catalogLabel(model, "deepseek")).toBe(model === "deepseek-v4-pro" ? "DeepSeek V4 Pro" : "DeepSeek V4.1 Flash");
  expect(catalogContextWindow(model, "deepseek")).toBe(1_048_576);
  expect(catalogVision(model, "deepseek")).toBe(model !== "deepseek-v4-pro");
});

it.each(["deepseek-flash", "deepseek-v4-pro"])("runs %s at DeepSeek's own default when the stored effort is not one of its levels", (model) => {
  // Core reports medium when no effort was ever set. Core sends no effort the
  // model does not list, so DeepSeek runs its default, high, in the CLI and
  // the TUI; Desktop must show and send the same, never clamp down to low.
  expect(clampEffortToModel(model, "medium", "deepseek")).toBe("high");
  expect(resolvedEffort(model, "medium", "deepseek")).toBe("high");
  expect(resolvedEffort(model, "minimal", "deepseek")).toBe("high");
  expect(resolvedEffort(model, "xhigh", "deepseek")).toBe("high");
  // A level the model lists is the person's choice and stays.
  expect(resolvedEffort(model, "low", "deepseek")).toBe("low");
  expect(resolvedEffort(model, "max", "deepseek")).toBe("max");
});

it("still clamps an unlisted effort down on routes whose default is not DeepSeek's", () => {
  expect(clampEffortToModel("deepseek-ai/deepseek-v4-pro-0813", "medium", "nvidia-nim")).toBe("high");
  expect(clampEffortToModel("moonshotai/kimi-k3", "medium", "nvidia-nim")).toBe("low");
});

it("offers the canonical V4.1 API id once while retaining V4 Pro", () => {
  const models = modelsForProvider("deepseek");
  expect(models.map(row => row.model)).toEqual(["deepseek-flash", "deepseek-v4-pro"]);
  expect(models[0]).toMatchObject({ label: "DeepSeek V4.1 Flash", contextWindow: 1_048_576, maxOutputTokens: 64_000, maxOutputTokensUpperLimit: 393_216 });
});

it("lists nothing under the AgenC account's provider, which Desktop no longer offers", () => {
  expect(modelsForProvider("agenc")).toEqual([]);
});
