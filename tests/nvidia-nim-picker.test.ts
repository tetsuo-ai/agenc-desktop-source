import { expect, it } from "vitest";
import { isModelUnavailable, modelsForProvider, usableProviderDefault } from "../src/renderer/src/modelCatalog.js";

// NVIDIA's hosted API answers HTTP 410 "has reached its end of life" for each
// of these (a chat call without a key, 2026-11-20); served models answer 401.
const ENDED = [
  "moonshotai/kimi-k3",
  "moonshotai/kimi-k2.6",
  "deepseek-ai/deepseek-v4-pro-0813",
  "deepseek-ai/deepseek-v4-flash-0731",
  "minimaxai/minimax-m3",
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b",
  "nvidia/nemotron-3-super-120b-a12b",
];

it("offers only models NVIDIA still serves, so the first NIM row answers", () => {
  const rows = modelsForProvider("nvidia-nim").map((row) => row.model);
  // Nemotron 3 Ultra is Desktop's own row; the rest are Core's reviewed NIM tool rows.
  expect(rows).toEqual([
    "nvidia/nemotron-3-ultra-550b-a55b",
    "nvidia/nemotron-3.5-super-vl-120b-a12b",
    "moonshotai/kimi-k3.1-pro",
    "mistralai/mistral-large-4-1t-a52b",
    "stepfun-ai/step-5-preview",
    "meta/muse-glimmer-30b",
    "nvidia/nemotron-3.5-bolt-e4b",
  ]);
  for (const model of ENDED) {
    expect(rows).not.toContain(model);
    // Kept as unavailable so a saved choice that names one is caught.
    expect(isModelUnavailable(model, "nvidia-nim")).toBe(true);
  }
});

it("keeps Core's NIM default, which NVIDIA serves", () => {
  expect(usableProviderDefault("nvidia-nim", "nvidia/nemotron-3.5-super-vl-120b-a12b"))
    .toBe("nvidia/nemotron-3.5-super-vl-120b-a12b");
});

it("lands a provider switch on the first served row when Core's default has ended", () => {
  // Core 0.19.38 names Nemotron 3 Super, which NVIDIA ended on 2026-10-03.
  expect(usableProviderDefault("nvidia-nim", "nvidia/nemotron-3-super-120b-a12b")).toBeUndefined();
  expect(usableProviderDefault("grok", "grok-composer-2.5-fast")).toBeUndefined();
  expect(usableProviderDefault("qwen", "qwen3.8-max")).toBe("qwen3.8-max");
  expect(usableProviderDefault("grok", " grok-4.6 ")).toBe("grok-4.6");
  expect(usableProviderDefault("nvidia-nim", null)).toBeUndefined();
  expect(usableProviderDefault("nvidia-nim", "")).toBeUndefined();
});
