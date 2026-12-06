import { roomLaunch } from "../../../tests/fixtures/roomLaunch.js";
// A stranger's paid job runs only on the seller's own API key, never on a
// subscription sign-in (OpenAI's Sign in with ChatGPT terms 3.1, xAI's terms).
// The person's own jobs and chats are unchanged.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { choosePaidJobModel, coreModelDefaults, NOT_FOR_PAID_JOBS, paidJobModelLine } from "./paidJobModel.js";
import { keysForProvider, readJobKeys } from "./jobRoom/jobKeysClient.js";
import { serveJobKeys } from "./jobKeys.js";
import { jobEnvironment, KEY_REFUSED_EXIT, paidJobKeyProblem } from "./jobRoom/job.js";

const OPENAI_DEFAULT = 'model_provider = "openai"\nmodel = "gpt-6"\n';
const GROK_DEFAULT = 'model_provider = "grok"\nmodel = "grok-4.6"\n';
const REPO = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");

describe("a stranger's paid job and sign-ins", () => {
  it("never picks a seller with only a ChatGPT sign-in", () => {
    expect(choosePaidJobModel({ env: { OPENAI_AUTH_MODE: "oauth" }, ...coreModelDefaults(OPENAI_DEFAULT) })).toBeNull();
  });

  it("never picks a seller with only an X sign-in", () => {
    expect(choosePaidJobModel({ env: { GROK_AUTH_MODE: "oauth" }, ...coreModelDefaults(GROK_DEFAULT) })).toBeNull();
  });

  it("goes past a signed-in default to a provider with a key", () => {
    expect(choosePaidJobModel({ env: { GROK_AUTH_MODE: "oauth", DEEPSEEK_API_KEY: "sk-d" }, ...coreModelDefaults(GROK_DEFAULT) }))
      .toEqual({ provider: "deepseek", model: null });
  });

  it("still counts the person's own sign-in for their own work and chats", () => {
    expect(choosePaidJobModel({ env: { GROK_AUTH_MODE: "oauth" }, ...coreModelDefaults(GROK_DEFAULT), signIns: true })?.provider).toBe("grok");
  });

  it("keeps providers whose terms were not read out of paid jobs", () => {
    expect([...NOT_FOR_PAID_JOBS].sort()).toEqual(["github", "qwen-token-plan", "zai-coding-plan"]);
    for (const env of [{ GITHUB_TOKEN: "gh" }, { ZAI_CODING_PLAN_API_KEY: "z" }, { QWEN_TOKEN_PLAN_API_KEY: "q" }] as Record<string, string>[]) {
      expect(choosePaidJobModel({ env, defaultProvider: null, defaultModel: null })).toBeNull();
    }
    expect(choosePaidJobModel({ env: { GITHUB_TOKEN: "gh" }, defaultProvider: "github", defaultModel: "gpt-6" })).toBeNull();
    expect(choosePaidJobModel({ env: { GITHUB_TOKEN: "gh" }, defaultProvider: null, defaultModel: null, signIns: true })?.provider).toBe("github");
  });

  it("never puts a stranger's job on a Grok composer model", () => {
    const composer = 'model_provider = "grok"\nmodel = "grok-composer-2.5-fast"\n';
    expect(choosePaidJobModel({ env: { XAI_API_KEY: "xai" }, ...coreModelDefaults(composer) })).toBeNull();
    expect(choosePaidJobModel({ env: { XAI_API_KEY: "xai", DEEPSEEK_API_KEY: "sk-d" }, ...coreModelDefaults(composer) })?.provider).toBe("deepseek");
    const providerDefault = '[providers.grok]\ndefault_model = "grok-composer-2.5-fast"\n';
    expect(choosePaidJobModel({ env: { XAI_API_KEY: "xai" }, ...coreModelDefaults(providerDefault) })).toBeNull();
  });

  it("hands a stranger's job the key with its sign-in choice set to the key", () => {
    const env = { OPENAI_API_KEY: "sk-o", OPENAI_AUTH_MODE: "oauth" };
    expect(keysForProvider(env, "openai")).toEqual({ OPENAI_API_KEY: "sk-o", OPENAI_AUTH_MODE: "api-key" });
    expect(keysForProvider({ XAI_API_KEY: "xai" }, "grok")).toEqual({ XAI_API_KEY: "xai", GROK_AUTH_MODE: "api-key" });
    expect(keysForProvider(env, "openai", true)).toEqual({ OPENAI_API_KEY: "sk-o", OPENAI_AUTH_MODE: "oauth" });
  });

  it("forces every sign-in mode to the key in a stranger's job environment, written last", () => {
    const env = jobEnvironment({ OPENAI_API_KEY: "sk-o", OPENAI_AUTH_MODE: "oauth", GROK_AUTH_MODE: "oauth" });
    expect(env).toMatchObject({ OPENAI_API_KEY: "sk-o", OPENAI_AUTH_MODE: "api-key", GROK_AUTH_MODE: "api-key", GEMINI_AUTH_MODE: "api-key" });
    expect(jobEnvironment({ OPENAI_AUTH_MODE: "oauth" }, true)).toEqual({ OPENAI_AUTH_MODE: "oauth", WEB_SEARCH_PROVIDER: "native" });
  });

  it("requires authorization for every job and an API key for external jobs", () => {
    expect(paidJobKeyProblem(null, "external")).toMatch(/key door did not answer/);
    expect(paidJobKeyProblem({ model: null }, "external")).toMatch(/no API key/);
    expect(paidJobKeyProblem({ model: { provider: "deepseek", model: null } }, "external")).toBeNull();
    expect(paidJobKeyProblem(null, "own")).toMatch(/could not authorize/);
    expect(paidJobKeyProblem({ model: null }, "own")).toBeNull();
  });

  it("the key door names no model for a signed-in seller without a key, and the person's own job still may", async () => {
    const folder = await mkdtemp(join(tmpdir(), "paid-job-key-only-"));
    let ownLaunch = false;
    const door = await serveJobKeys({ readLaunch: async () => roomLaunch("core", ownLaunch),
      folder,
      sessionEnv: () => ({ OPENAI_AUTH_MODE: "oauth" }),
      jobModel: (env, own) => choosePaidJobModel({ env, ...coreModelDefaults(OPENAI_DEFAULT), signIns: own }),
    });
    try {
      const stranger = await readJobKeys(join(folder, "agent"));
      expect(stranger?.model).toBeNull();
      expect(stranger?.env).toEqual({});
      ownLaunch = true;
      const own = await readJobKeys(join(folder, "agent"), undefined, true);
      expect(own?.model?.provider).toBe("openai");
      expect(own?.env).toEqual({ OPENAI_AUTH_MODE: "oauth" });
    } finally {
      await door.close();
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("says in Settings > Market that paid jobs need an API key, and which", () => {
    expect(paidJobModelLine(null)).toBe(
      "Paid jobs need an API key for AgenC, or a connected agent with its own sign-in: Claude Code, Codex, Grok Build, OpenCode, Hermes, Antigravity or Pi. Add a key in Settings > Providers or connect an agent in Settings > Market.",
    );
    expect(paidJobModelLine({ provider: "deepseek", model: "deepseek-v4.1-flash" })).toBe("Paid jobs run on your DeepSeek API key, model deepseek v4.1 flash.");
  });
});

describe("the job program with no key door", () => {
  it("refuses a stranger's job before it starts and exits as for a refused key, so the claim is given back", () => {
    const work = mkdtempSync(join(tmpdir(), "job-room-no-door-"));
    try {
      const program = join(work, "job-room.mjs");
      const built = spawnSync(process.execPath, [join(REPO, "scripts/build-job-room.mjs"), "--out", program], { cwd: REPO, encoding: "utf8" });
      expect(built.status, built.stderr).toBe(0);
      const roomDir = join(work, "rooms", "agent");
      mkdirSync(roomDir, { recursive: true, mode: 0o700 });
      const ran = spawnSync(process.execPath, [program, "job", roomDir, "/nonexistent/agenc", "60", work, "", "", "", "Write one line."], {
        cwd: work, encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: work }, timeout: 60_000,
      });
      expect(ran.status).toBe(KEY_REFUSED_EXIT);
      expect(ran.stderr).toContain("no delivery: Desktop's key door did not answer, and a paid job runs only on the seller's own API key");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }, 120_000);
});
