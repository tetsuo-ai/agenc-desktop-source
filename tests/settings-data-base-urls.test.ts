import { beforeEach, describe, expect, it, vi } from "vitest";

const config = new Map<string, string>();
const agenc = {
  providerStatus: vi.fn(async () => []),
  providerKeys: vi.fn(async () => []),
  configGet: vi.fn(async (key: string) => config.get(key) ?? `not set: ${key}`),
};
vi.stubGlobal("window", { agenc });

const { configuredServerUrl, refreshProvidersData, settingsCache } = await import("../src/renderer/src/settingsData.js");

describe("local server URLs read back from config", () => {
  beforeEach(() => {
    config.clear();
    settingsCache.compatBaseUrl = "stale";
    settingsCache.localBaseUrls = { ollama: "stale" };
  });

  it("accepts only http(s) URLs without credentials", () => {
    expect(configuredServerUrl(" http://127.0.0.1:11434 ")).toBe("http://127.0.0.1:11434");
    expect(configuredServerUrl("https://api.venice.ai/api/v1")).toBe("https://api.venice.ai/api/v1");
    expect(configuredServerUrl("not set: providers.ollama.base_url")).toBeNull();
    expect(configuredServerUrl("ftp://nowhere")).toBeNull();
    expect(configuredServerUrl("http://user:secret@host/v1")).toBeNull();
    expect(configuredServerUrl("")).toBeNull();
  });

  it("leaves unset keys out of the cache instead of caching the not-set line", async () => {
    await refreshProvidersData();
    expect(settingsCache.localBaseUrls).toEqual({});
    expect(settingsCache.compatBaseUrl).toBeNull();
  });

  it("caches the URLs that are set and drops anything that is not a server address", async () => {
    config.set("providers.ollama.base_url", "http://127.0.0.1:11434");
    config.set("providers.lmstudio.base_url", "definitely not a url");
    config.set("providers.openai-compatible.base_url", "https://api.venice.ai/api/v1");
    await refreshProvidersData();
    expect(settingsCache.localBaseUrls).toEqual({
      ollama: "http://127.0.0.1:11434",
      "openai-compatible": "https://api.venice.ai/api/v1",
    });
    expect(settingsCache.compatBaseUrl).toBe("https://api.venice.ai/api/v1");
  });
});
