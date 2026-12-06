import { describe, expect, it } from "vitest";

import {
  modelsForPicker,
  preferredAvailableModel,
  providerHasAuthoritativeModelDiscovery,
} from "../src/renderer/src/modelPickerModels.js";

const curated = [
  { id: "gpt-5.3-codex", label: "GPT-5.3 Codex", contextWindow: 400_000 },
  { id: "gpt-4.1", label: "GPT-4.1", contextWindow: 1_000_000 },
];

const localDetail = {
  quantization: "Q4_K_M",
  state: "loaded",
  contextWindow: 131_072,
  publisher: "lmstudio-community",
  vision: true,
} as const;

describe("modelsForPicker", () => {
  it("identifies account-authoritative discovery providers", () => {
    expect(providerHasAuthoritativeModelDiscovery("openai")).toBe(true);
    expect(providerHasAuthoritativeModelDiscovery(" CEREBRAS ")).toBe(true);
    expect(providerHasAuthoritativeModelDiscovery("zai")).toBe(true);
    expect(providerHasAuthoritativeModelDiscovery("ZAI-CODING-PLAN")).toBe(
      true,
    );
    expect(providerHasAuthoritativeModelDiscovery("anthropic")).toBe(false);
  });

  it("treats a successful OpenAI listing as authoritative", () => {
    expect(
      modelsForPicker({
        providerId: "openai",
        curated,
        discovered: ["gpt-5.3-codex", "gpt-new"],
        discoveryCurrent: true,
      }),
    ).toEqual([
      {
        id: "gpt-5.3-codex",
        label: "GPT-5.3 Codex",
        contextWindow: 400_000,
      },
      { id: "gpt-new", label: "gpt-new", live: true },
    ]);
  });

  it("does not reintroduce a platform-only curated model for ChatGPT OAuth", () => {
    const rows = modelsForPicker({
      providerId: "openai",
      curated,
      discovered: ["gpt-5.3-codex"],
      discoveryCurrent: true,
    });

    expect(rows.map((row) => row.id)).toEqual(["gpt-5.3-codex"]);
    expect(rows.some((row) => row.id === "gpt-4.1")).toBe(false);
  });

  it("treats Cerebras' account listing as authoritative and keeps dedicated ids", () => {
    const rows = modelsForPicker({
      providerId: "cerebras",
      curated: [
        { id: "gpt-oss-120b", label: "GPT-OSS 120B" },
        { id: "gemma-4-31b", label: "Gemma 4 31B" },
      ],
      discovered: [
        "gpt-oss-120b",
        " dedicated/account-model ",
        "dedicated/account-model",
      ],
      discoveredDetails: {
        "dedicated/account-model": {
          contextWindow: 262_144,
          vision: true,
        },
      },
      discoveryCurrent: true,
    });

    expect(rows).toEqual([
      { id: "gpt-oss-120b", label: "GPT-OSS 120B" },
      {
        id: "dedicated/account-model",
        label: "dedicated/account-model",
        live: true,
        detail: { contextWindow: 262_144, vision: true },
      },
    ]);
    expect(rows.some((row) => row.id === "gemma-4-31b")).toBe(false);
  });

  it("keeps Cerebras' curated fallback until discovery succeeds", () => {
    expect(
      modelsForPicker({
        providerId: "cerebras",
        curated,
        discovered: [],
        discoveryCurrent: false,
      }).map((row) => row.id),
    ).toEqual(["gpt-5.3-codex", "gpt-4.1"]);
  });

  it("treats both Z.AI product listings as account-authoritative", () => {
    for (const providerId of ["zai", "zai-coding-plan"]) {
      expect(
        modelsForPicker({
          providerId,
          curated,
          discovered: ["gpt-4.1"],
          discoveryCurrent: true,
        }).map((row) => row.id),
      ).toEqual(["gpt-4.1"]);
    }
  });

  it("keeps additive discovery behavior for other providers", () => {
    expect(
      modelsForPicker({
        providerId: "anthropic",
        curated,
        discovered: ["claude-live"],
        discoveryCurrent: true,
      }).map((row) => row.id),
    ).toEqual(["gpt-5.3-codex", "gpt-4.1", "claude-live"]);
  });

  it("attaches live metadata to a discovered local model", () => {
    expect(
      modelsForPicker({
        providerId: "lmstudio",
        curated: [],
        discovered: ["local/model"],
        discoveredDetails: { "local/model": localDetail },
        discoveryCurrent: true,
      }),
    ).toEqual([
      {
        id: "local/model",
        label: "local/model",
        live: true,
        detail: localDetail,
      },
    ]);
  });

  it("keeps curated labels while attaching metadata for an overlapping id", () => {
    expect(
      modelsForPicker({
        providerId: "lmstudio",
        curated: [
          {
            id: "local/model",
            label: "Local Model",
            contextWindow: 32_768,
          },
        ],
        discovered: ["local/model"],
        discoveredDetails: { "local/model": localDetail },
        discoveryCurrent: true,
      }),
    ).toEqual([
      {
        id: "local/model",
        label: "Local Model",
        contextWindow: 32_768,
        detail: localDetail,
      },
    ]);
  });

  it("does not attach metadata from a stale provider discovery", () => {
    expect(
      modelsForPicker({
        providerId: "lmstudio",
        curated: [{ id: "local/model", label: "Local Model" }],
        discovered: ["local/model", "old/provider-model"],
        discoveredDetails: {
          "local/model": localDetail,
          "old/provider-model": localDetail,
        },
        discoveryCurrent: false,
      }),
    ).toEqual([{ id: "local/model", label: "Local Model" }]);
  });

  it("keeps curated OpenAI rows until a successful current listing exists", () => {
    expect(
      modelsForPicker({
        providerId: "openai",
        curated,
        discovered: [],
        discoveryCurrent: false,
      }).map((row) => row.id),
    ).toEqual(["gpt-5.3-codex", "gpt-4.1"]);
  });

  it("replaces an unavailable default with the first preferred authorized model", () => {
    expect(
      preferredAvailableModel({
        current: "gpt-unavailable",
        preferred: ["gpt-preferred", "gpt-other"],
        available: ["gpt-random", "gpt-other", "gpt-preferred"],
      }),
    ).toBe("gpt-preferred");
  });
});
