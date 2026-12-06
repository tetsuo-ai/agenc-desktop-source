import { describe, expect, it } from "vitest";

import {
  PROVIDER_CATALOG,
  providerDataRetention,
  zeroDataRetentionConfigKey,
} from "../src/renderer/src/providerCatalog.js";
import { retentionStateText, retentionSwitchLabel } from "../src/renderer/src/components/ProviderRetentionLine.js";

describe("provider zero data retention facts", () => {
  it("states a retention policy for every provider on the cards", () => {
    for (const meta of PROVIDER_CATALOG) {
      const retention = providerDataRetention(meta.id);
      expect(retention, meta.id).toBeDefined();
      expect(retention?.note.length ?? 0, meta.id).toBeGreaterThan(20);
      expect(retention?.note, meta.id).not.toContain("\u2014");
    }
  });

  it("offers a switch only where the API takes zero data retention per request", () => {
    const toggles = PROVIDER_CATALOG.filter((meta) => providerDataRetention(meta.id)?.kind === "toggle").map((meta) => meta.id);
    expect(toggles).toEqual(["openrouter"]);
    expect(zeroDataRetentionConfigKey("openrouter")).toBe("providers.openrouter.zero_data_retention");
    for (const id of ["openai", "anthropic", "grok", "gemini", "groq", "mistral", "deepseek", "cerebras", "ollama-cloud", "ollama"]) {
      expect(zeroDataRetentionConfigKey(id)).toBeNull();
    }
  });

  it("classifies the documented policies", () => {
    expect(providerDataRetention("cerebras")?.kind).toBe("always");
    expect(providerDataRetention("ollama-cloud")?.kind).toBe("always");
    expect(providerDataRetention("agenc")).toBeUndefined();
    for (const id of ["openai", "anthropic", "grok", "gemini", "groq", "mistral"]) {
      expect(providerDataRetention(id)?.kind, id).toBe("account");
      expect(providerDataRetention(id)?.url, id).toMatch(/^https:\/\//u);
    }
    expect(providerDataRetention("deepseek")?.kind).toBe("none");
    expect(providerDataRetention("ollama")?.kind).toBe("local");
  });
});

describe("provider zero data retention row", () => {
  it("shows a switch only for OpenRouter and words everywhere else", () => {
    for (const meta of PROVIDER_CATALOG) {
      const retention = providerDataRetention(meta.id);
      if (retention === undefined || retention.kind === "local") continue;
      const text = retentionStateText(retention);
      if (retention.kind === "toggle") {
        expect(text, meta.id).toBe("");
      } else {
        expect(text.length, meta.id).toBeGreaterThan(0);
        expect(text, meta.id).not.toMatch(/switch|toggle/iu);
      }
    }
    expect(retentionStateText({ kind: "always" })).toBe("always on");
    expect(retentionStateText({ kind: "account" })).toBe("set on the provider's console");
    expect(retentionStateText({ kind: "none" })).toBe("not offered");
    expect(retentionSwitchLabel("DeepSeek", { kind: "none" })).toContain("not offered");
  });
});
