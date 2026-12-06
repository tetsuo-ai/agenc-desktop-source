import { describe, expect, it } from "vitest";

import {
  ensureZeroDataRetentionDefault,
  parseStoredSwitch,
} from "../src/renderer/src/zeroDataRetentionDefault.js";

function fakeConfig(stored: Record<string, string>) {
  const writes: Array<[string, string]> = [];
  return {
    writes,
    configGet: (key: string) => Promise.resolve(stored[key] ?? `not set: ${key}`),
    configSet: (key: string, value: string) => {
      writes.push([key, value]);
      stored[key] = value;
      return Promise.resolve();
    },
  };
}

describe("zero data retention default", () => {
  it("reads the stored switch and treats anything else as never set", () => {
    expect(parseStoredSwitch("true")).toBe(true);
    expect(parseStoredSwitch(" False\n")).toBe(false);
    expect(parseStoredSwitch("")).toBeNull();
    expect(parseStoredSwitch("not set: providers.openrouter.zero_data_retention")).toBeNull();
  });

  it("turns an unset switch on the moment OpenRouter is connected", async () => {
    const config = fakeConfig({});
    await expect(ensureZeroDataRetentionDefault("openrouter", config)).resolves.toBe(true);
    expect(config.writes).toEqual([["providers.openrouter.zero_data_retention", "true"]]);
  });

  it("leaves an explicit choice alone", async () => {
    const off = fakeConfig({ "providers.openrouter.zero_data_retention": "false" });
    await expect(ensureZeroDataRetentionDefault("openrouter", off)).resolves.toBe(false);
    expect(off.writes).toEqual([]);
    const on = fakeConfig({ "providers.openrouter.zero_data_retention": "true" });
    await expect(ensureZeroDataRetentionDefault("openrouter", on)).resolves.toBe(true);
    expect(on.writes).toEqual([]);
  });

  it("writes nothing for providers without a request-level switch", async () => {
    for (const id of ["openai", "anthropic", "cerebras", "ollama-cloud", "deepseek", "ollama"]) {
      const config = fakeConfig({});
      await expect(ensureZeroDataRetentionDefault(id, config)).resolves.toBeNull();
      expect(config.writes).toEqual([]);
    }
  });
});
