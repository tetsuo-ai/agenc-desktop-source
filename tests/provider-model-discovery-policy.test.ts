import { describe, expect, it } from "vitest";

import { resolveProviderModelDiscoveryTarget } from "../src/main/provider-model-discovery-policy.js";
import { PROVIDER_CATALOG } from "../src/renderer/src/providerCatalog.js";

describe("provider model discovery trust boundary", () => {
  it("covers every credentialed hosted discovery row in the UI catalog", () => {
    const hosted = PROVIDER_CATALOG.filter(
      (entry) => entry.listModelsUrl !== undefined && entry.envVar !== undefined,
    );

    expect(hosted.length).toBeGreaterThan(0);
    for (const entry of hosted) {
      expect(entry.listModelsUrl).toMatch(/^https:\/\//);
      expect(
        resolveProviderModelDiscoveryTarget(
          entry.id,
          entry.listModelsUrl ?? "",
          entry.envVar,
        ),
      ).toEqual({
        provider: entry.id,
        baseUrl: entry.listModelsUrl,
        authEnvVar: entry.envVar,
      });
    }
  });

  it("derives a hosted provider's exact endpoint and secret in main", () => {
    expect(
      resolveProviderModelDiscoveryTarget(
        "meta",
        "https://api.meta.ai/v1/",
      ),
    ).toEqual({
      provider: "meta",
      baseUrl: "https://api.meta.ai/v1",
      authEnvVar: "MODEL_API_KEY",
    });
  });

  it("rejects sending an allowlisted secret to a renderer-selected host", () => {
    expect(() =>
      resolveProviderModelDiscoveryTarget(
        "meta",
        "https://attacker.example/v1",
        "MODEL_API_KEY",
      ),
    ).toThrow("endpoint is not allowed");
  });

  it("rejects a renderer-selected secret even on the right hosted endpoint", () => {
    expect(() =>
      resolveProviderModelDiscoveryTarget(
        "meta",
        "https://api.meta.ai/v1",
        "OPENAI_API_KEY",
      ),
    ).toThrow("credential is not allowed");
  });

  it("keeps custom local discovery available without any secret", () => {
    expect(
      resolveProviderModelDiscoveryTarget(
        "openai-compatible",
        "http://192.168.1.20:8000/v1/",
      ),
    ).toEqual({
      provider: "openai-compatible",
      baseUrl: "http://192.168.1.20:8000/v1",
      authEnvVar: null,
    });
  });

  it("keeps Copilot separate from the retired GitHub Models service", () => {
    expect(PROVIDER_CATALOG.find(entry => entry.id === "github")).toMatchObject({
      name: "GitHub Copilot", envVar: "GITHUB_TOKEN",
    });
    expect(PROVIDER_CATALOG.find(entry => entry.id === "github")?.listModelsUrl).toBeUndefined();
    expect(() => resolveProviderModelDiscoveryTarget(
      "github", "https://models.github.ai", "GITHUB_TOKEN",
    )).toThrow("does not support model discovery");
  });

  it("never lets local or unknown providers name a secret", () => {
    expect(() =>
      resolveProviderModelDiscoveryTarget(
        "openai-compatible",
        "http://127.0.0.1:8000/v1",
        "MODEL_API_KEY",
      ),
    ).toThrow("cannot read provider credentials");
    expect(() =>
      resolveProviderModelDiscoveryTarget(
        "unknown-provider",
        "https://attacker.example",
        "MODEL_API_KEY",
      ),
    ).toThrow("does not support model discovery");
  });
});
