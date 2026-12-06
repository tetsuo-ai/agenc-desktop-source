import { roomLaunch } from "../../../tests/fixtures/roomLaunch.js";
// Which provider and model a paid job runs on: one the seller has a key for.
import { describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { choosePaidJobModel, coreModelDefaults, paidJobModelLine } from "./paidJobModel.js";
import { readJobKeys, readPaidJobModel } from "./jobRoom/jobKeysClient.js";
import { serveJobKeys } from "./jobKeys.js";

const GROK_DEFAULT = 'model_provider = "grok"\nmodel = "grok-4.6"\n\n[providers.deepseek]\ndefault_model = "deepseek-v4.1-flash"\n';

describe("the paid-job model", () => {
  it("does not take Core's default provider when the seller has no key for it (the Grok bug)", () => {
    const choice = choosePaidJobModel({ env: { DEEPSEEK_API_KEY: "sk-d" }, ...coreModelDefaults(GROK_DEFAULT) });
    expect(choice).toEqual({ provider: "deepseek", model: "deepseek-v4.1-flash" });
  });

  it("takes Core's default provider and model when there is a key for it", () => {
    const choice = choosePaidJobModel({ env: { DEEPSEEK_API_KEY: "sk-d", XAI_API_KEY: "xai" }, ...coreModelDefaults(GROK_DEFAULT) });
    expect(choice).toEqual({ provider: "grok", model: "grok-4.6" });
  });

  it("takes a default provider the person signed in to without a key only for their own work", () => {
    expect(choosePaidJobModel({ env: { GROK_AUTH_MODE: "oauth" }, ...coreModelDefaults(GROK_DEFAULT) })).toBeNull();
    const choice = choosePaidJobModel({ env: { GROK_AUTH_MODE: "oauth" }, ...coreModelDefaults(GROK_DEFAULT), signIns: true });
    expect(choice?.provider).toBe("grok");
  });

  it("takes the first provider with a key, with its default model, when there is no default", () => {
    expect(choosePaidJobModel({ env: { DEEPSEEK_API_KEY: "sk-d" }, defaultProvider: null, defaultModel: null }))
      .toEqual({ provider: "deepseek", model: null });
    expect(choosePaidJobModel({ env: { DEEPSEEK_API_KEY: "  " }, defaultProvider: null, defaultModel: null })).toBeNull();
  });

  it("never names a provider without a key", () => {
    expect(choosePaidJobModel({ env: {}, ...coreModelDefaults(GROK_DEFAULT) })).toBeNull();
  });

  it("reads Core's config the way Settings does, and leaves a top-level model to the top-level provider", () => {
    expect(coreModelDefaults('[providers]\ndefault = "deepseek"\n')).toMatchObject({ defaultProvider: "deepseek", defaultModel: null });
    expect(coreModelDefaults('model = "x"\n')).toMatchObject({ defaultProvider: null, defaultModel: null });
    expect(coreModelDefaults("")).toMatchObject({ defaultProvider: null, defaultModel: null });
  });

  it("says it in plain words", () => {
    expect(paidJobModelLine({ provider: "deepseek", model: "deepseek-v4.1-flash" })).toBe("Paid jobs run on your DeepSeek API key, model deepseek v4.1 flash.");
    expect(paidJobModelLine({ provider: "deepseek", model: null })).toBe("Paid jobs run on your DeepSeek API key, with its default model.");
    expect(paidJobModelLine(null)).toBe("Paid jobs need an API key for AgenC, or a connected agent with its own sign-in: Claude Code, Codex, Grok Build, OpenCode, Hermes, Antigravity or Pi. Add a key in Settings > Providers or connect an agent in Settings > Market.");
    for (const line of [paidJobModelLine(null), paidJobModelLine({ provider: "grok", model: "grok-4.6" })]) expect(line).not.toMatch(/—/);
  });

  it("checks the choice again on the job program's side", () => {
    expect(readPaidJobModel({ provider: "deepseek", model: "deepseek-v4.1-flash" })).toEqual({ provider: "deepseek", model: "deepseek-v4.1-flash" });
    expect(readPaidJobModel({ provider: "deepseek" })).toEqual({ provider: "deepseek", model: null });
    expect(readPaidJobModel({ provider: "Deep Seek" })).toBeNull();
    expect(readPaidJobModel({ provider: "deepseek", model: "a\nb" })).toBeNull();
    expect(readPaidJobModel(null)).toBeNull();
  });

  it("goes through the key door with the keys", async () => {
    const folder = await mkdtemp(join(tmpdir(), "paid-job-model-"));
    const door = await serveJobKeys({ readLaunch: async () => roomLaunch(),
      folder,
      sessionEnv: () => ({ DEEPSEEK_API_KEY: "sk-d" }),
      jobModel: (env) => choosePaidJobModel({ env, ...coreModelDefaults(GROK_DEFAULT) }),
    });
    try {
      const answer = await readJobKeys(join(folder, "agent"));
      expect(answer?.model).toEqual({ provider: "deepseek", model: "deepseek-v4.1-flash" });
      expect(answer?.env).toEqual({ DEEPSEEK_API_KEY: "sk-d" });
    } finally {
      await door.close();
      await rm(folder, { recursive: true, force: true });
    }
  });
});
