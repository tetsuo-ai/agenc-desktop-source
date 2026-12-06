import { expect, it } from "vitest";
import { resolvedEffort } from "../src/renderer/src/effort.js";
import { coreSessionEffort } from "../src/shared/sessionEffort.js";

it("resolves each model independently, including unknown selections and the NIM contract", () => {
  expect(resolvedEffort("deepseek-v4-pro", "max", "deepseek")).toBe("max");
  expect(resolvedEffort("grok-4.6", "max", "grok")).toBe("xhigh");
  expect(resolvedEffort("deepseek-v4-pro", "not-an-effort", "deepseek")).toBe("high");
  expect(resolvedEffort("openai/gpt-oss-120b", "max", "nvidia-nim")).toBe("high");
  expect(resolvedEffort("unverified", "max", "nvidia-nim")).toBeNull();
});
it.each([
  { reasoningEffort: "max" },
  { config: { reasoning_effort: "max" } },
  { config: { collaborationMode: { reasoningEffort: "max" } } },
  { sessionConfiguration: { collaborationMode: { reasoningEffort: "max" } } },
  { metadata: { runtimeSettings: { reasoningEffort: "max" } } },
])("reads actual Core effort from %j", snapshot => {
  expect(coreSessionEffort(snapshot)).toBe("max");
});
it("does not turn process defaults or a missing Core value into session authority", () => {
  expect(coreSessionEffort({ defaults: { reasoningEffort: "max" } })).toBeUndefined();
  expect(coreSessionEffort({ config: { reasoningEffort: null } })).toBeUndefined();
});

it("prefers canonical runtime settings within a compatibility snapshot", () => {
  expect(coreSessionEffort({ reasoningEffort: "low", config: { reasoningEffort: "medium" }, runtimeSettings: { reasoningEffort: "max" } })).toBe("max");
});
