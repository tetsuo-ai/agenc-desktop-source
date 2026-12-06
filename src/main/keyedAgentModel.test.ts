import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { keyedAgentModel } from "./keyedAgentModel.js";

const homes: string[] = [];
const home = (config?: string) => {
  const dir = mkdtempSync(join(tmpdir(), "keyed-model-"));
  homes.push(dir);
  if (config !== undefined) writeFileSync(join(dir, "config.toml"), config);
  return dir;
};
afterEach(() => { for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("an agent Desktop makes without a provider", () => {
  it("runs on the provider that has a key, not Core's default", () => {
    expect(keyedAgentModel({}, { DEEPSEEK_API_KEY: "fixture-key" }, home())).toEqual({ provider: "deepseek" });
  });

  it("keeps Core's default when it has a key, with its model", () => {
    const config = 'model_provider = "grok"\nmodel = "grok-4"\n';
    expect(keyedAgentModel({}, { XAI_API_KEY: "a", DEEPSEEK_API_KEY: "b" }, home(config))).toEqual({ provider: "grok", model: "grok-4" });
  });

  it("leaves a named provider or model, or no key at all, to Core", () => {
    expect(keyedAgentModel({ provider: "grok" }, { DEEPSEEK_API_KEY: "k" }, home())).toEqual({});
    expect(keyedAgentModel({ model: "deepseek-chat" }, { DEEPSEEK_API_KEY: "k" }, home())).toEqual({});
    expect(keyedAgentModel({ provider: " ", model: "" }, {}, home())).toEqual({});
  });
});
