import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const coreService = vi.hoisted(() => ({ directory: "", help: vi.fn(), run: vi.fn() }));
vi.mock("electron", () => ({ app: { getPath: () => coreService.directory } }));
vi.mock("../src/main/daemon/cli.js", () => ({
  runAgencCli: coreService.help,
  agencSpawnEnv: () => ({ PATH: "/test/bin", OPENAI_API_KEY: "test-byok", XAI_API_KEY: "test-xai" }),
  resolveAgencCommand: () => "/test/agenc",
  runCommand: coreService.run,
}));
import { createProviderAuthController, getProviderAuthState, parseProviderAuthState, providerAuthEnvOverrides, setProviderAuthPreference } from "../src/main/providerAuth.js";
import type { ProviderAuthPreference, SelectableAuthProvider } from "../src/shared/providerAuth.js";

let directory = "";
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "agenc-auth-selection-test-"));
  coreService.directory = directory;
  coreService.help.mockReset().mockResolvedValue("openai-auth-status grok-auth-status");
  coreService.run.mockReset().mockImplementation(async (_command: string, args: readonly string[], env: Record<string, string>) =>
    response(env[args[0]?.startsWith("openai") ? "OPENAI_AUTH_MODE" : "GROK_AUTH_MODE"] as ProviderAuthPreference));
});
afterEach(() => { rmSync(directory, { recursive: true, force: true }); });
const response = (preference: ProviderAuthPreference, available = { oauth: true, apiKey: true }) => JSON.stringify({
  ok: true, signedIn: true, account: "safe-label", accessToken: "must-never-cross-boundary",
  authSelection: { version: 1, preference, available, effectiveMode: preference === "auto"
    ? available.oauth ? "oauth" : available.apiKey ? "api-key" : null
    : preference === "oauth" ? available.oauth ? "oauth" : null : available.apiKey ? "api-key" : null },
});
const envName = (provider: SelectableAuthProvider) => provider === "openai" ? "OPENAI_AUTH_MODE" : "GROK_AUTH_MODE";

describe("provider authentication preference service", () => {
  it("runs the actual default service through guarded read-only CLI status, persistence and session env", async () => {
    await expect(getProviderAuthState("openai")).resolves.toMatchObject({ preference: "api-key", effectiveMode: "api-key" });
    await expect(setProviderAuthPreference("openai", "api-key")).resolves.toMatchObject({ effectiveMode: "api-key" });
    expect(providerAuthEnvOverrides()).toEqual({ OPENAI_AUTH_MODE: "api-key" });
    await expect(getProviderAuthState("openai")).resolves.toMatchObject({ preference: "api-key" });
    expect(coreService.help).toHaveBeenCalledWith(["--help"], { timeoutMs: 10_000 });
    expect(coreService.run).toHaveBeenLastCalledWith("/test/agenc", ["openai-auth-status", "--json"],
      expect.objectContaining({ OPENAI_AUTH_MODE: "api-key", OPENAI_API_KEY: "test-byok" }), undefined,
      { timeoutMs: 10_000, fileBackedOutput: true });
    for (const [, args] of coreService.run.mock.calls) expect(args).toEqual(["openai-auth-status", "--json"]);
  });

  function setup(available = { oauth: true, apiKey: true }) {
    const readCore = vi.fn(async (provider: SelectableAuthProvider, env: Readonly<Record<string, string>>) =>
      response(env[envName(provider)] as ProviderAuthPreference, available));
    const options = { filePath: () => join(directory, "provider-auth.json"), readCore };
    return { readCore, options, controller: createProviderAuthController(options) };
  }

  it("preserves automatic precedence for Grok until explicitly chosen, and pins OpenAI to its key", async () => {
    const { controller } = setup();
    expect(controller.environment()).toEqual({ OPENAI_AUTH_MODE: "api-key" });
    await expect(controller.status("grok")).resolves.toMatchObject({ preference: "auto", effectiveMode: "oauth", appliesTo: "new-sessions" });
    expect(() => statSync(join(directory, "provider-auth.json"))).toThrow();
  });

  it("serves OpenAI on its API key even for a person who signed in with ChatGPT", async () => {
    const { controller, readCore } = setup({ oauth: true, apiKey: true });
    // An earlier Desktop saved "auto" or "oauth": Core must still get api-key.
    for (const saved of ["auto", "oauth"] as const) {
      writeFileSync(join(directory, "provider-auth.json"), JSON.stringify({ version: 1, preferences: { openai: saved, grok: "auto" } }));
      expect(controller.environment()).toEqual({ OPENAI_AUTH_MODE: "api-key" });
      await expect(controller.status("openai")).resolves.toMatchObject({ preference: "api-key", effectiveMode: "api-key" });
      expect(readCore).toHaveBeenLastCalledWith("openai", expect.objectContaining({ OPENAI_AUTH_MODE: "api-key" }));
    }
    // Signed in with ChatGPT and no key: nothing serves OpenAI.
    const signedInOnly = setup({ oauth: true, apiKey: false });
    await expect(signedInOnly.controller.status("openai")).resolves.toMatchObject({ preference: "api-key", effectiveMode: null });
  });

  it.each(["oauth", "auto"] as const)("refuses to put OpenAI on %s, with the plain reason", async preference => {
    const { controller, readCore, options } = setup();
    await expect(controller.set("openai", preference)).rejects.toThrow("OpenAI needs an API key in AgenC Desktop for now.");
    expect(readCore).not.toHaveBeenCalled();
    expect(() => statSync(options.filePath())).toThrow();
    expect(controller.environment()).toEqual({ OPENAI_AUTH_MODE: "api-key" });
  });

  it("never starts Core's ChatGPT sign-in", async () => {
    const source = readFileSync(new URL("../src/main/daemon/cli.ts", import.meta.url), "utf8");
    const login = source.slice(source.indexOf("export async function openaiOauthLogin("));
    expect(login.indexOf("throw new Error(OPENAI_API_KEY_ONLY)")).toBeGreaterThan(-1);
    expect(login.indexOf("throw new Error(OPENAI_API_KEY_ONLY)")).toBeLessThan(login.indexOf('"openai-login"'));
  });

  it.each(["grok"] as const)("persists %s selection atomically across controller recreation and retains credentials", async provider => {
    const { controller, options, readCore } = setup();
    const previousSnapshot = controller.environment();
    await expect(controller.set(provider, "api-key")).resolves.toMatchObject({ provider, preference: "api-key", effectiveMode: "api-key" });
    expect(controller.environment()).toEqual({ OPENAI_AUTH_MODE: "api-key", [envName(provider)]: "api-key" });
    expect(previousSnapshot).toEqual({ OPENAI_AUTH_MODE: "api-key" });
    expect(createProviderAuthController(options).environment()).toEqual(controller.environment());
    const saved = readFileSync(options.filePath(), "utf8");
    expect(saved).not.toContain("must-never-cross-boundary");
    expect(saved).not.toContain("account");
    expect(statSync(options.filePath()).mode & 0o777).toBe(0o600);
    expect(readCore).toHaveBeenCalledWith(provider, expect.objectContaining({ [envName(provider)]: "api-key" }));
    await controller.set(provider, "oauth");
    expect(controller.environment()).toEqual({ OPENAI_AUTH_MODE: "api-key", [envName(provider)]: "oauth" });
    await controller.set(provider, "auto");
    expect(controller.environment()).toEqual({ OPENAI_AUTH_MODE: "api-key" });
  });

  it("serializes concurrent updates without losing another provider preference", async () => {
    const { controller } = setup();
    await Promise.all([controller.set("openai", "api-key"), controller.set("grok", "oauth")]);
    expect(controller.environment()).toEqual({ OPENAI_AUTH_MODE: "api-key", GROK_AUTH_MODE: "oauth" });
  });

  it.each(["oauth", "api-key"] as const)("rejects unavailable %s without changing preference", async preference => {
    const { controller, options } = setup({ oauth: false, apiKey: false });
    await expect(controller.set("grok", preference)).rejects.toThrow(preference === "oauth" ? /sign in/i : /readable API key/i);
    expect(controller.environment()).toEqual({ OPENAI_AUTH_MODE: "api-key" });
    expect(() => statSync(options.filePath())).toThrow();
  });

  it("fails closed on old Core, invalid mode, or mismatched effective credential", async () => {
    const { controller, options, readCore } = setup();
    readCore.mockResolvedValueOnce('{"ok":true,"signedIn":true}');
    await expect(controller.set("openai", "api-key")).rejects.toThrow(/Update AgenC Core/);
    await expect(controller.set("meta" as SelectableAuthProvider, "oauth")).rejects.toThrow(/Invalid/);
    await expect(controller.set("grok", "anything" as ProviderAuthPreference)).rejects.toThrow(/Invalid/);
    expect(() => parseProviderAuthState("openai", "api-key", response("oauth"))).toThrow(/invalid authentication/);
    expect(() => statSync(options.filePath())).toThrow();
  });

  it("does not silently revert to automatic billing when the preference file is corrupt", () => {
    const { controller, options } = setup();
    writeFileSync(options.filePath(), "broken-json");
    expect(() => controller.environment()).toThrow(/preferences could not be read/);
    writeFileSync(options.filePath(), " ".repeat(8_193));
    expect(() => controller.environment()).toThrow(/preferences could not be read/);
  });

  it("returns only the secret-free allowlisted status fields", () => {
    expect(parseProviderAuthState("grok", "oauth", response("oauth"))).toEqual({
      provider: "grok", preference: "oauth", effectiveMode: "oauth", available: { oauth: true, apiKey: true }, appliesTo: "new-sessions",
    });
  });

  it("forwards the persisted preference in both fresh and canonical cold-resume session creation", () => {
    const source = readFileSync(new URL("../src/main/daemon.ts", import.meta.url), "utf8");
    const environments = [...source.matchAll(/const envOverrides: Record<string, string> = \{([\s\S]*?)\n    \};/g)];
    expect(environments).toHaveLength(2);
    for (const [, body] of environments) {
      expect(body).toContain("...providerAuthEnvOverrides()");
      expect(body).toContain("...providerEnvOverrides(process.env, storedKeys, storedKeyNames)");
    }
    expect(source).toContain("resumeSessionId: resumeId");
    expect(source).toContain("deferInitialTurn: true");
    const setter = source.slice(source.indexOf("async setProviderAuthMode("), source.indexOf("async setProviderAuthMode(") + 650);
    expect(setter).toContain("setProviderAuthPreference(provider, mode)");
    expect(setter).not.toMatch(/\.setModel\(|\.abort\(|\.terminate\(|\.reconnect\(|\.restart\(/);
  });
});
