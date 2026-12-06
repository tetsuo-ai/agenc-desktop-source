import { describe, expect, it } from "vitest";

import { defaultProviderChangeBlockedReason } from "../src/renderer/src/providerDefaultGate.js";
import type { ProviderStatusEntry } from "../src/shared/types.js";

const entries: readonly ProviderStatusEntry[] = [
  { provider: "grok", status: "ready", usable: true },
  {
    provider: "cerebras",
    status: "missing_key",
    usable: false,
    keyEnvVar: "CEREBRAS_API_KEY",
    detail: "no API key configured",
  },
  { provider: "ollama", status: "unreachable", usable: false },
];

describe("default provider gate", () => {
  it("lets a usable provider with a model through", () => {
    expect(defaultProviderChangeBlockedReason("grok", "grok-4.6", entries)).toBeNull();
  });

  it("refuses a provider Core reports as not usable, naming the key to add", () => {
    const reason = defaultProviderChangeBlockedReason("cerebras", "qwen-3-coder", entries);
    expect(reason).toContain("cerebras is not usable yet (no API key configured)");
    expect(reason).toContain("CEREBRAS_API_KEY");
    expect(reason).toContain("The current default stays.");
  });

  it("falls back to the status when there is no detail or key name", () => {
    expect(defaultProviderChangeBlockedReason("ollama", "llama3.3", entries)).toContain(
      "ollama is not usable yet (unreachable). Sign in or configure it first.",
    );
  });

  it("requires a model", () => {
    expect(defaultProviderChangeBlockedReason("grok", "  ", entries)).toContain("Pick a model first");
  });

  it("allows a provider Core does not list, and everything while status is unknown", () => {
    expect(defaultProviderChangeBlockedReason("newprovider", "m", entries)).toBeNull();
    expect(defaultProviderChangeBlockedReason("cerebras", "m", null)).toBeNull();
  });
});
