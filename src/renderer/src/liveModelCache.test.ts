import { describe, expect, it } from "vitest";
import type { LocalModelDetail } from "../../shared/types.js";
import { cachedLiveModels, liveModelKey, storeLiveModels } from "./liveModelCache.js";

// One provider ("alpha") with two endpoint URLs, and another provider
// ("beta") sharing one of those URLs. Every test uses its own provider ids
// so the module-level cache cannot leak listings between tests.
const urlA = "https://alpha.example/v1";
const urlB = "https://alpha.example/v2";

const detail = (quantization: string): LocalModelDetail => ({ quantization, state: "loaded" });

describe("liveModelKey", () => {
  it("is stable for the same provider and URL", () => {
    expect(liveModelKey("alpha-key", urlA)).toBe(liveModelKey("alpha-key", urlA));
  });

  it("differs when one provider is reached through two URLs", () => {
    expect(liveModelKey("alpha-key", urlA)).not.toBe(liveModelKey("alpha-key", urlB));
  });

  it("differs when another provider shares the same URL", () => {
    expect(liveModelKey("alpha-key", urlA)).not.toBe(liveModelKey("beta-key", urlA));
  });
});

describe("cachedLiveModels with storeLiveModels", () => {
  it("returns undefined for a listing that was never stored", () => {
    expect(cachedLiveModels(liveModelKey("never-stored", urlA))).toBeUndefined();
  });

  it("keeps each provider-and-URL listing separate", () => {
    const alphaA = liveModelKey("alpha-store", urlA);
    const alphaB = liveModelKey("alpha-store", urlB);
    const betaA = liveModelKey("beta-store", urlA);

    storeLiveModels(alphaA, ["alpha-a-1", "alpha-a-2"], { "alpha-a-1": detail("Q4_K_M") }, 1_000);
    storeLiveModels(alphaB, ["alpha-b-1"], { "alpha-b-1": detail("Q8_0") }, 2_000);
    storeLiveModels(betaA, ["beta-1"], { "beta-1": detail("IQ1_S") }, 3_000);

    expect(cachedLiveModels(alphaA)).toEqual({
      models: ["alpha-a-1", "alpha-a-2"],
      details: { "alpha-a-1": detail("Q4_K_M") },
      at: 1_000,
    });
    expect(cachedLiveModels(alphaB)).toEqual({
      models: ["alpha-b-1"],
      details: { "alpha-b-1": detail("Q8_0") },
      at: 2_000,
    });
    // Same URL as alphaA, different provider: its own listing, not alpha's.
    expect(cachedLiveModels(betaA)).toEqual({
      models: ["beta-1"],
      details: { "beta-1": detail("IQ1_S") },
      at: 3_000,
    });
  });

  it("an update only replaces its own listing", () => {
    const alphaA = liveModelKey("alpha-update", urlA);
    const alphaB = liveModelKey("alpha-update", urlB);
    const betaA = liveModelKey("beta-update", urlA);

    storeLiveModels(alphaA, ["before-a"], { "before-a": detail("Q4_K_M") }, 1_000);
    storeLiveModels(alphaB, ["before-b"], { "before-b": detail("Q4_K_M") }, 1_000);
    storeLiveModels(betaA, ["beta-keep"], { "beta-keep": detail("Q4_K_M") }, 1_000);

    // Refresh only alpha's second endpoint.
    storeLiveModels(alphaB, ["after-b-1", "after-b-2"], { "after-b-1": detail("Q8_0") }, 9_999);

    expect(cachedLiveModels(alphaB)).toEqual({
      models: ["after-b-1", "after-b-2"],
      details: { "after-b-1": detail("Q8_0") },
      at: 9_999,
    });
    // The same provider's other endpoint and the other provider sharing
    // the first URL are untouched by the update.
    expect(cachedLiveModels(alphaA)).toEqual({
      models: ["before-a"],
      details: { "before-a": detail("Q4_K_M") },
      at: 1_000,
    });
    expect(cachedLiveModels(betaA)).toEqual({
      models: ["beta-keep"],
      details: { "beta-keep": detail("Q4_K_M") },
      at: 1_000,
    });
  });

  it("stamps a listing stored without a time with the current time", () => {
    const key = liveModelKey("alpha-default-at", urlA);
    const before = Date.now();
    storeLiveModels(key, ["timed"], {});
    const listing = cachedLiveModels(key);
    expect(listing?.models).toEqual(["timed"]);
    expect(listing?.at).toBeGreaterThanOrEqual(before);
    expect(listing?.at).toBeLessThanOrEqual(Date.now());
  });
});
