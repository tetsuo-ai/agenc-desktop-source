/**
 * Installing a local model has to move the provider with it.
 *
 * The flow's own session was always created correctly, so a local model
 * appeared to work exactly once. Every session after it was created on the
 * previous provider with the local model's name still showing in the composer,
 * and on a machine with no subscription each of those died on
 * "Hosted AgenC model routing requires an active AgenC subscription".
 */
import { describe, expect, it } from "vitest";

import {
  LOCAL_MODEL_PROVIDER,
  defaultsForInstalledLocalModel,
} from "../src/renderer/src/localModelDefaults.js";
import type { AppSettings } from "../src/renderer/src/settings.js";

/** A machine that has been talking to the hosted provider until now. */
const hosted = {
  defaultProvider: "agenc",
  defaultModel: "agenc-fast",
  defaultCwd: "/Users/someone/code",
  defaultPermissionMode: "default",
  quickStart: true,
} as unknown as AppSettings;

describe("defaults after installing a local model", () => {
  it("moves the provider, not only the model", () => {
    const next = defaultsForInstalledLocalModel(hosted, "qwen2.5-coder:7b");
    expect(next.defaultModel).toBe("qwen2.5-coder:7b");
    expect(next.defaultProvider).toBe(LOCAL_MODEL_PROVIDER);
  });

  it("never leaves a local model sitting under a hosted provider", () => {
    // The exact shape of the bug: the model changed, the provider did not.
    const next = defaultsForInstalledLocalModel(hosted, "qwen2.5-coder:7b");
    expect(next.defaultProvider).not.toBe(hosted.defaultProvider);
  });

  it("leaves every other setting alone", () => {
    // Choosing a model is not a moment to reset someone's working directory
    // or their permission mode.
    const next = defaultsForInstalledLocalModel(hosted, "deepseek-r1:7b");
    expect(next.defaultCwd).toBe(hosted.defaultCwd);
    expect(next.defaultPermissionMode).toBe(hosted.defaultPermissionMode);
    expect(next.quickStart).toBe(hosted.quickStart);
  });

  it("is the same answer whatever the machine was on before", () => {
    for (const provider of ["agenc", "grok", "anthropic", "", "ollama"]) {
      const from = { ...hosted, defaultProvider: provider } as AppSettings;
      const next = defaultsForInstalledLocalModel(from, "yi:6b");
      expect(next.defaultProvider).toBe(LOCAL_MODEL_PROVIDER);
      expect(next.defaultModel).toBe("yi:6b");
    }
  });

  it("does not mutate the settings it was handed", () => {
    const before = { ...hosted };
    defaultsForInstalledLocalModel(hosted, "qwen2.5-coder:7b");
    expect(hosted).toEqual(before);
  });
});
