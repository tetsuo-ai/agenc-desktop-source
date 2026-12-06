/**
 * Hermes Agent's homes of Desktop's own: the model read by name from the person's settings and nothing else, a
 * config with no messaging platform and no sign-in, the configured provider's key only, and a home that keeps no key
 * once its gateway stopped. All against a made-up home folder; nothing here reads the person's own files.
 */
import { afterEach, describe, expect, it } from "vitest";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { providerMeta } from "../../renderer/src/providerCatalog.js";
import { goalProviderEnvOverrides, PROVIDER_ENV_GROUPS, PROVIDER_SECRET_ENV_NAMES } from "../providerEnvOverrides.js";
import { HERMES_PROVIDER_ALIASES, HERMES_PROVIDER_VARIABLES, HERMES_PROVIDERS, HERMES_PROVIDERS_SOURCE } from "./hermesProviders.js";
import { HERMES_DESKTOP_PROVIDERS, HERMES_PLATFORM_PREFIXES, hermesProviderId, PrivateHermes, privateHermesConfig, privateHermesEnv,
  readHermesModel, type PrivateHermesDeps } from "./privateHermes.js";

const cleanup: string[] = [];
afterEach(() => { for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true }); });
const temp = () => { const dir = realpathSync(mkdtempSync(join(tmpdir(), "private-hermes-"))); cleanup.push(dir); return dir; };

/** A person's Hermes as its installer leaves it, with made-up files where its keys would be. */
function personHome(config: string | null = "model:\n  default: deepseek-v4-pro\n  provider: deepseek\n") {
  const home = temp();
  for (const folder of ["hermes-agent", "tools", join("installs", "26abdf72d0b632d8")]) mkdirSync(join(home, ".hermes", folder), { recursive: true });
  if (config !== null) writeFileSync(join(home, ".hermes", "config.yaml"), config);
  writeFileSync(join(home, ".hermes", ".env"), "TELEGRAM_BOT_TOKEN=made-up\n");
  writeFileSync(join(home, ".hermes", "auth.json"), "{\"made\":\"up\"}\n");
  return home;
}

function hermes(home: string, over: Partial<PrivateHermesDeps> = {}) {
  return new PrivateHermes({
    home, userDataPath: join(home, "ud"), platform: "darwin", uid: process.getuid!(), runtimeRoot: join(home, "run"),
    environment: () => ({ PATH: "/usr/bin" }),
    savedKeyNames: () => [],
    savedKey: () => undefined,
    providerEnv: (provider, environment, saved, names) => goalProviderEnvOverrides(provider, environment, saved, names),
    ...over,
  });
}

describe("the model a person's Hermes settings name", () => {
  it("is read from the top-level model block's provider and default only", () => {
    expect(readHermesModel("model:\n  default: deepseek-v4-pro\n  provider: deepseek\n")).toEqual({ provider: "deepseek", model: "deepseek-v4-pro" });
    expect(readHermesModel([
      "# comment", "toolsets: [a]", "model:", "  # the main model", '  provider: "openrouter"  ', "  default: 'anthropic/claude-sonnet-4' # pick",
      "  options:", "    provider: nested-is-not-read", "telegram:", "  provider: not-a-model",
    ].join("\n"))).toEqual({ provider: "openrouter", model: "anthropic/claude-sonnet-4" });
  });

  it("is nothing when a name is missing or is not one plain token", () => {
    expect(readHermesModel("")).toBeNull();
    expect(readHermesModel("model:\n  provider: deepseek\n")).toBeNull();
    expect(readHermesModel("model: anthropic/claude\n")).toBeNull();
    expect(readHermesModel("model:\n  provider: deepseek\n  default: \"x\\ny\"\n")).toBeNull();
    expect(readHermesModel("model:\n  provider: deep seek\n  default: v4\n")).toBeNull();
    expect(readHermesModel("model:\n  provider: '{evil: 1}'\n  default: v4\n")).toBeNull();
  });
});

describe("a home of Desktop's own", () => {
  it("has a config with the model only: no messaging platform, no sign-in", () => {
    const config = privateHermesConfig({ provider: "deepseek", model: "deepseek-v4-pro" });
    expect(config).toContain('model:\n  provider: "deepseek"\n  default: "deepseek-v4-pro"\n');
    expect(readHermesModel(config)).toEqual({ provider: "deepseek", model: "deepseek-v4-pro" });
    for (const word of ["telegram", "discord", "slack", "matrix", "mattermost", "platforms", "auth", "api_key", "mcp_servers", "hooks"]) {
      expect(config).not.toContain(`${word}:`);
    }
  });

  it("is made 0700 beside Desktop's data, links the person's install, and keeps no key a stopped gateway left", () => {
    const home = personHome();
    const desktop = hermes(home);
    const made = desktop.prepareHome("oa-123", { provider: "deepseek", model: "deepseek-v4-pro" });
    expect(made).toBe(join(home, "ud-hermes", "oa-123"));
    expect(statSync(join(home, "ud-hermes")).mode & 0o777).toBe(0o700);
    expect(statSync(made).mode & 0o777).toBe(0o700);
    expect(readFileSync(join(made, "config.yaml"), "utf8")).toBe(privateHermesConfig({ provider: "deepseek", model: "deepseek-v4-pro" }));
    expect(statSync(join(made, "config.yaml")).mode & 0o777).toBe(0o600);
    expect(readlinkSync(join(made, "installs"))).toBe(join(home, ".hermes", "installs"));
    expect(readlinkSync(join(made, "tools"))).toBe(join(home, ".hermes", "tools"));
    expect(existsSync(join(made, ".env"))).toBe(false);
    expect(existsSync(join(made, "auth.json"))).toBe(false);
    // Its runtime folder: short, its own (0700), one per chat.
    const runtime = desktop.runtime(made);
    expect(runtime).toMatch(new RegExp(`^${join(home, "run")}/[0-9a-f]{12}$`));
    expect(statSync(runtime).mode & 0o777).toBe(0o700);
    expect(desktop.runtime(join(home, "ud-hermes", "oa-124"))).not.toBe(runtime);
    // What Hermes wrote last time: the key it kept from its environment, its launch file, a socket of a stopped gateway.
    writeFileSync(join(made, "auth.json"), "{\"credential_pool\":{\"deepseek\":[]}}");
    mkdirSync(join(made, "logs"), { recursive: true });
    writeFileSync(join(made, "logs", ".com.nousresearch.hermes.runtime.abc.plist"), "<plist/>");
    writeFileSync(join(made, "logs", "gateway.log"), "kept");
    writeFileSync(join(made, "gateway.sock"), "");
    writeFileSync(join(made, "gateway.sock.path"), join(runtime, "hermes-gw-0a1b/control.sock"));
    desktop.prepareHome("oa-123", { provider: "deepseek", model: "deepseek-v4-pro" });
    expect(existsSync(join(made, "gateway.sock.path"))).toBe(false);
    expect(existsSync(join(made, "auth.json"))).toBe(false);
    expect(existsSync(join(made, "logs", ".com.nousresearch.hermes.runtime.abc.plist"))).toBe(false);
    expect(existsSync(join(made, "gateway.sock"))).toBe(false);
    expect(readFileSync(join(made, "logs", "gateway.log"), "utf8")).toBe("kept");
    // The person's own files are untouched, and a deleted chat's home goes without following its links.
    desktop.removeHome("oa-123");
    expect(existsSync(made)).toBe(false);
    expect(existsSync(join(home, ".hermes", "installs", "26abdf72d0b632d8"))).toBe(true);
    expect(readFileSync(join(home, ".hermes", "auth.json"), "utf8")).toBe("{\"made\":\"up\"}\n");
    expect(() => desktop.prepareHome("../escape", { provider: "deepseek", model: "x" })).toThrow();
  });

  it("is walled to itself, with the install read only but for Hermes's lock and lease files", () => {
    const home = personHome();
    const desktop = hermes(home);
    const made = desktop.prepareHome("oa-1", { provider: "deepseek", model: "deepseek-v4-pro" });
    const rules = desktop.wall(made);
    expect(rules.home).toBe(made);
    expect(rules.runtime).toBe(desktop.runtime(made));
    expect(rules.installRead).toEqual(["hermes-agent", "tools", "installs"].map(folder => join(home, ".hermes", folder)));
    const [lock, leases] = rules.installLocks.map(pattern => new RegExp(pattern)) as [RegExp, RegExp];
    const installs = join(home, ".hermes", "installs");
    expect(lock.test(`${installs}/26abdf72d0b632d8/.install.lock`)).toBe(true);
    expect(leases.test(`${installs}/26abdf72d0b632d8/environments/feb91f0986554fb09fc13ede214933f9/.leases`)).toBe(true);
    expect(leases.test(`${installs}/26abdf72d0b632d8/environments/feb91f0986554fb09fc13ede214933f9/.leases/0a1b`)).toBe(true);
    for (const other of [`${installs}/26abdf72d0b632d8/facts.json`, `${installs}/26abdf72d0b632d8/environments/feb9/venv/bin/python`,
      `${installs}X/26abdf72d0b632d8/.install.lock`, join(home, ".hermes", "auth.json")]) {
      expect(lock.test(other) || leases.test(other)).toBe(false);
    }
  });
});

describe("whether a Hermes chat can start, in the person's words", () => {
  it("says what is missing, reading names only", () => {
    expect(hermes(personHome(), { platform: "linux" }).readiness()).toEqual({ ok: false,
      reason: "Hermes Agent runs in Desktop on macOS for now. Use it in your own terminal." });
    const noInstall = temp();
    expect(hermes(noInstall).readiness()).toMatchObject({ ok: false, reason: expect.stringContaining("Reinstall Hermes Agent with its installer") });
    // No provider named: Hermes chooses for itself, and Desktop does not (R19-1). A provider with no model name still asks for the model.
    expect(hermes(personHome(null)).readiness()).toEqual({ ok: false, reason: "Choose a provider with hermes model." });
    expect(hermes(personHome("model:\n  default: deepseek-v4-pro\n")).readiness()).toEqual({ ok: false, reason: "Choose a provider with hermes model." });
    expect(hermes(personHome("model:\n  provider: deepseek\n")).readiness()).toEqual({ ok: false,
      reason: "Choose Hermes Agent's model first: run hermes model in your terminal." });
    expect(hermes(personHome("model:\n  provider: nous\n  default: hermes-5\n")).readiness()).toEqual({ ok: false,
      reason: "Hermes Agent signs in to Nous Portal with an account here, and Desktop gives it a key only. Choose another provider with hermes model in your terminal." });
    expect(hermes(personHome()).readiness()).toEqual({ ok: false, reason: "Hermes Agent has no DeepSeek key Desktop can use. Set it up in Hermes, or add a DeepSeek key in Settings > Providers." });
    expect(hermes(personHome(), { environment: () => ({ DEEPSEEK_API_KEY: "made-up" }) }).readiness())
      .toEqual({ ok: true, model: { provider: "deepseek", model: "deepseek-v4-pro" } });
    expect(hermes(personHome(), { savedKeyNames: () => ["DEEPSEEK_API_KEY"] }).readiness())
      .toEqual({ ok: true, model: { provider: "deepseek", model: "deepseek-v4-pro" } });
  });

  it("hands the gateway its provider's key only, from Desktop's environment or its saved keys", () => {
    const home = personHome();
    const model = { provider: "deepseek", model: "deepseek-v4-pro" };
    const deepseek = "https://api.deepseek.com/v1";
    expect(hermes(home, { environment: () => ({ DEEPSEEK_API_KEY: "from-env", OPENROUTER_API_KEY: "other" }) }).keyEnv(model))
      .toEqual({ ok: true, env: { DEEPSEEK_API_KEY: "from-env", DEEPSEEK_BASE_URL: deepseek } });
    expect(hermes(home, { savedKeyNames: () => ["DEEPSEEK_API_KEY", "OPENROUTER_API_KEY"],
      savedKey: name => (name === "DEEPSEEK_API_KEY" ? "saved" : "other") }).keyEnv(model))
      .toEqual({ ok: true, env: { DEEPSEEK_API_KEY: "saved", DEEPSEEK_BASE_URL: deepseek } });
    // A saved key that cannot be read counts as none.
    expect(hermes(home, { savedKeyNames: () => ["DEEPSEEK_API_KEY"], savedKey: () => { throw new Error("locked"); } }).keyEnv(model))
      .toEqual({ ok: false, reason: "Hermes Agent has no DeepSeek key Desktop can use. Set it up in Hermes, or add a DeepSeek key in Settings > Providers." });
  });
});

/** A Hermes config naming `provider`, and a Desktop with these keys in its environment and in Settings > Providers. */
function withKeys(provider: string, environment: Record<string, string> = {}, saved: Record<string, string> = {}) {
  return hermes(personHome(`model:\n  provider: ${provider}\n  default: some-model\n`), {
    environment: () => ({ PATH: "/usr/bin", ...environment }),
    savedKeyNames: () => Object.keys(saved),
    savedKey: name => saved[name],
  });
}

/** What the gateway of a chat starting now would get, or why it would not start. */
function keyFor(provider: string, environment: Record<string, string> = {}, saved: Record<string, string> = {}) {
  const desktop = withKeys(provider, environment, saved);
  const ready = desktop.readiness();
  return ready.ok ? desktop.keyEnv(ready.model) : ready;
}

describe("every provider Hermes reads a key for", () => {
  it("is the one Hermes runs for the configured name, and the home's config names it Hermes's way", () => {
    expect(hermesProviderId("grok")).toBe("xai");
    expect(hermesProviderId("Kimi")).toBe("kimi-coding");
    expect(hermesProviderId("moonshot")).toBe("kimi-coding");
    expect(hermesProviderId("glm")).toBe("zai");
    expect(hermesProviderId("deepseek")).toBe("deepseek");
    // Names Hermes itself refuses, and the ones a plain object would answer.
    for (const name of ["openai", "constructor", "__proto__", "custom:my-proxy"]) expect(hermesProviderId(name)).toBeUndefined();
    const desktop = withKeys("grok", { XAI_API_KEY: "made-up" });
    const ready = desktop.readiness();
    expect(ready).toEqual({ ok: true, model: { provider: "xai", model: "some-model" } });
    const made = desktop.prepareHome("oa-grok", ready.ok ? ready.model : { provider: "", model: "" });
    expect(readFileSync(join(made, "config.yaml"), "utf8")).toContain('  provider: "xai"\n');
  });

  it("gets a Desktop provider's key with the endpoint Core pairs it with, under the names Hermes reads", () => {
    // Saved keys carry no endpoint: Hermes gets its own default one, on the host Core sends the key to.
    expect(keyFor("anthropic", { ANTHROPIC_TOKEN: "sign-in", CLAUDE_CODE_OAUTH_TOKEN: "sign-in" }, { ANTHROPIC_API_KEY: "saved" }))
      .toEqual({ ok: true, env: { ANTHROPIC_API_KEY: "saved", ANTHROPIC_BASE_URL: "https://api.anthropic.com" } });
    expect(keyFor("kimi", {}, { MOONSHOT_API_KEY: "saved" }))
      .toEqual({ ok: true, env: { KIMI_API_KEY: "saved", KIMI_BASE_URL: "https://api.moonshot.ai/v1" } });
    expect(keyFor("openai-api", {}, { OPENAI_API_KEY: "saved" }))
      .toEqual({ ok: true, env: { OPENAI_API_KEY: "saved", OPENAI_BASE_URL: "https://api.openai.com/v1" } });
    expect(keyFor("gemini", { GEMINI_API_KEY: "from-env" }))
      .toEqual({ ok: true, env: { GEMINI_API_KEY: "from-env", GEMINI_BASE_URL: "https://generativelanguage.googleapis.com/v1beta" } });
    // Z.AI's endpoint is set, so Hermes does not try its other three (two in China) with the key.
    expect(keyFor("glm", {}, { ZAI_API_KEY: "saved" })).toEqual({ ok: true, env: { ZAI_API_KEY: "saved", GLM_BASE_URL: "https://api.z.ai/api/paas/v4" } });
    // A key from Desktop's environment goes with the endpoint set beside it, renamed to Hermes's variables.
    expect(keyFor("zai", { ZAI_API_KEY: "from-env", ZAI_BASE_URL: "https://proxy.example/v4" }))
      .toEqual({ ok: true, env: { ZAI_API_KEY: "from-env", GLM_BASE_URL: "https://proxy.example/v4" } });
    expect(keyFor("grok", { GROK_API_KEY: "from-env", GROK_BASE_URL: "https://proxy.example/x" }))
      .toEqual({ ok: true, env: { XAI_API_KEY: "from-env", XAI_BASE_URL: "https://proxy.example/x" } });
    expect(keyFor("dashscope", { QWEN_API_KEY: "from-env", QWEN_BASE_URL: "https://proxy.example/qwen" }))
      .toEqual({ ok: true, env: { DASHSCOPE_API_KEY: "from-env", DASHSCOPE_BASE_URL: "https://proxy.example/qwen" } });
    // An endpoint under Hermes's own name never takes a saved key elsewhere.
    expect(keyFor("zai", { GLM_BASE_URL: "https://proxy.example/v4" }, { ZAI_API_KEY: "saved" }))
      .toEqual({ ok: true, env: { ZAI_API_KEY: "saved", GLM_BASE_URL: "https://api.z.ai/api/paas/v4" } });
    // Nor one Core reads: Core keeps a saved key from an endpoint the environment sets, and so does Hermes.
    expect(keyFor("deepseek", { DEEPSEEK_BASE_URL: "https://proxy.example/ds" }, { DEEPSEEK_API_KEY: "saved" }))
      .toEqual({ ok: false, reason: "Hermes Agent has no DeepSeek key Desktop can use. Set it up in Hermes, or add a DeepSeek key in Settings > Providers." });
    // A key Hermes does not read for the provider is named, not renamed into one.
    expect(keyFor("anthropic", { ANTHROPIC_AUTH_TOKEN: "gateway-token", ANTHROPIC_BASE_URL: "https://proxy.example/a" })).toEqual({ ok: false,
      reason: "Hermes Agent has no Anthropic key Desktop can use. Set it up in Hermes, or add an Anthropic key in Settings > Providers." });
    expect(keyFor("minimax")).toEqual({ ok: false, reason: "Hermes Agent has no MiniMax key Desktop can use. Set it up in Hermes, or add a MiniMax key in Settings > Providers." });
    expect(keyFor("nvidia")).toEqual({ ok: false, reason: "Hermes Agent has no NVIDIA NIM key Desktop can use. Set it up in Hermes, or add an NVIDIA NIM key in Settings > Providers." });
  });

  it("gets any other provider's key from Desktop's environment only, with the endpoint set beside it there", () => {
    expect(keyFor("fireworks", { FIREWORKS_API_KEY: "from-env", OPENROUTER_API_KEY: "other" }))
      .toEqual({ ok: true, env: { FIREWORKS_API_KEY: "from-env" } });
    expect(keyFor("novita", { NOVITA_API_KEY: "from-env", NOVITA_BASE_URL: "https://proxy.example/n" }))
      .toEqual({ ok: true, env: { NOVITA_API_KEY: "from-env", NOVITA_BASE_URL: "https://proxy.example/n" } });
    // A key only Hermes reads for one of Desktop's providers, when Desktop has none of its own.
    expect(keyFor("zai", { GLM_API_KEY: "from-env" })).toEqual({ ok: true, env: { GLM_API_KEY: "from-env" } });
    // Saved keys are Desktop's providers' only, and a placeholder never stands in for one.
    expect(keyFor("fireworks", {}, { FIREWORKS_API_KEY: "saved" })).toEqual({ ok: false,
      reason: "Hermes Agent has no Fireworks AI key Desktop can use. Set it up in Hermes." });
    expect(keyFor("hf")).toEqual({ ok: false, reason: "Hermes Agent has no Hugging Face key Desktop can use. Set it up in Hermes." });
    // DashScope's China endpoint reads QwenCloud's key name, and Desktop's QwenCloud key goes to Core's endpoint only.
    expect(keyFor("alibaba-cn", { DASHSCOPE_API_KEY: "from-env" }, { DASHSCOPE_API_KEY: "saved" })).toEqual({ ok: false,
      reason: "Hermes Agent uses Alibaba Cloud DashScope (China) here, and Desktop sends DASHSCOPE_API_KEY to QwenCloud only. Choose another provider with hermes model in your terminal." });
  });

  it("is never an account sign-in, and a provider Desktop has no key for says so", () => {
    expect(keyFor("anthropic", { CLAUDE_CODE_OAUTH_TOKEN: "sign-in", ANTHROPIC_TOKEN: "sign-in" }))
      .toEqual({ ok: false, reason: "Hermes Agent has no Anthropic key Desktop can use. Set it up in Hermes, or add an Anthropic key in Settings > Providers." });
    expect(keyFor("openai-codex", { OPENAI_API_KEY: "made-up" })).toEqual({ ok: false,
      reason: "Hermes Agent signs in to ChatGPT or Codex Subscription with an account here, and Desktop gives it a key only. Choose another provider with hermes model in your terminal." });
    expect(keyFor("bedrock", { AWS_ACCESS_KEY_ID: "made-up" })).toMatchObject({ ok: false, reason: expect.stringContaining("with an account here") });
    expect(keyFor("openai", { OPENAI_API_KEY: "made-up" })).toEqual({ ok: false,
      reason: "Hermes Agent uses openai here, which Desktop has no key for. Choose another provider with hermes model in your terminal." });
    expect(keyFor("moa")).toEqual({ ok: false,
      reason: "Hermes Agent uses Mixture of Agents here, which Desktop has no key for. Choose another provider with hermes model in your terminal." });
  });
});

/** Core's endpoint for each of Desktop's providers (agenc-core runtime/src/llm/registry/provider-info.ts at the pinned f69f0003b). */
const CORE_ENDPOINTS: Readonly<Record<string, string>> = {
  openrouter: "https://openrouter.ai/api/v1", anthropic: "https://api.anthropic.com/v1", openai: "https://api.openai.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta", grok: "https://api.x.ai/v1", deepseek: "https://api.deepseek.com/v1",
  qwen: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
  "qwen-token-plan": "https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1", zai: "https://api.z.ai/api/paas/v4",
  kimi: "https://api.moonshot.ai/v1", minimax: "https://api.minimax.io/v1", "nvidia-nim": "https://integrate.api.nvidia.com/v1",
  "ollama-cloud": "https://ollama.com/v1", meta: "https://api.meta.ai/v1",
};

describe("the mapping of Hermes's providers to Desktop's", () => {
  it("comes from Hermes's own tables", () => {
    expect(HERMES_PROVIDERS_SOURCE).toBe("hermes-agent 0.23.2 (95b7386)");
    for (const target of Object.values(HERMES_PROVIDER_ALIASES)) expect(HERMES_PROVIDERS[target]).toBeDefined();
    for (const entry of Object.values(HERMES_PROVIDERS)) {
      expect(entry.keys.length > 0).toBe(entry.signIn === "key");
      for (const name of [...entry.keys, ...(entry.baseUrl !== null ? [entry.baseUrl] : [])]) expect(HERMES_PROVIDER_VARIABLES).toContain(name);
      for (const token of ["ANTHROPIC_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"]) expect(entry.keys).not.toContain(token);
    }
  });

  it("pairs each of Desktop's providers with the Hermes provider on Core's host, reading all of Core's keys for it", () => {
    for (const [id, desktop] of Object.entries(HERMES_DESKTOP_PROVIDERS)) {
      const entry = HERMES_PROVIDERS[id]!;
      expect(entry.signIn, id).toBe("key");
      expect(entry.baseUrl, id).not.toBeNull();
      expect(new URL(entry.endpoint).host, id).toBe(new URL(CORE_ENDPOINTS[desktop.desktop]!).host);
      expect(desktop.name, id).toBe(providerMeta(desktop.desktop)!.name);
      expect(desktop.article, id).toBe(/^(?:[AEIOU]|xAI|NVIDIA)/.test(desktop.name) ? "an" : "a");
      const group = PROVIDER_ENV_GROUPS.find(candidate => candidate.provider === desktop.desktop)!;
      const unread = group.keys.filter(name => !entry.keys.includes(desktop.renamed?.[name] ?? name));
      // Anthropic's gateway token is the only Core key Hermes cannot read; where a provider pairs keys with their own
      // endpoints, Hermes reads them all, so it takes the very key Core takes.
      expect(unread, id).toEqual(id === "anthropic" ? ["ANTHROPIC_AUTH_TOKEN"] : []);
      if (group.families !== undefined) expect(unread, id).toEqual([]);
    }
  });

  it("leaves no Hermes provider that reads one of Core's keys undecided", () => {
    // Same key name, another host: Desktop's key does not go there.
    const elsewhere = ["alibaba-cn", "alibaba-coding-plan", "alibaba-coding-plan-cn"];
    for (const [id, entry] of Object.entries(HERMES_PROVIDERS)) {
      if (!entry.keys.some(name => PROVIDER_SECRET_ENV_NAMES.includes(name))) continue;
      expect(Object.hasOwn(HERMES_DESKTOP_PROVIDERS, id) || elsewhere.includes(id), id).toBe(true);
    }
    for (const id of elsewhere) expect(new URL(HERMES_PROVIDERS[id]!.endpoint).host).not.toBe(new URL(CORE_ENDPOINTS.qwen!).host);
  });
});

describe("the gateway's environment", () => {
  it("keeps the ordinary variables, drops every Hermes setting, provider key and messaging platform, and names the home", () => {
    const agentEnv = { PATH: "/usr/bin", HOME: "/h", LANG: "en_US.UTF-8", TERM: "xterm",
      HERMES_HOME: "/h/.hermes", HERMES_ACCEPT_HOOKS: "1", OPENROUTER_API_KEY: "other", ANTHROPIC_API_KEY: "other", EXA_API_KEY: "tool",
      TELEGRAM_BOT_TOKEN: "bot", DISCORD_BOT_TOKEN: "bot", SLACK_APP_TOKEN: "bot", NTFY_TOPIC: "t", MATRIX_HOMESERVER: "https://m",
      GATEWAY_ALLOW_ALL_USERS: "true", WHATSAPP_ENABLED: "true" };
    const env = privateHermesEnv(agentEnv, "/d/ud-hermes/oa-1", "/private/tmp/agenc-hermes-501/0a1b2c3d4e5f", { DEEPSEEK_API_KEY: "the-key" });
    expect(env).toEqual({ PATH: "/usr/bin", HOME: "/h", LANG: "en_US.UTF-8", TERM: "xterm", DEEPSEEK_API_KEY: "the-key",
      HERMES_HOME: "/d/ud-hermes/oa-1", HERMES_GATEWAY_LOCK_DIR: "/d/ud-hermes/oa-1/locks",
      XDG_RUNTIME_DIR: "/private/tmp/agenc-hermes-501/0a1b2c3d4e5f", HERMES_DISABLE_LAZY_INSTALLS: "1" });
    for (const prefix of ["TELEGRAM_", "DISCORD_", "SLACK_", "MATTERMOST_", "MATRIX_"]) expect(HERMES_PLATFORM_PREFIXES).toContain(prefix);
  });

  it("has no key or endpoint of any provider Hermes reads but the one Desktop hands it, nor a side task's model", () => {
    // Names Hermes reads for a provider that no other agent's docs name: an endpoint here would take the key elsewhere.
    const agentEnv = { PATH: "/usr/bin", GLM_BASE_URL: "https://proxy.example/v4", KIMI_BASE_URL: "https://proxy.example/kimi",
      XIAOMI_BASE_URL: "https://proxy.example/mimo", COMMANDCODE_API_KEY: "other", CUSTOM_BASE_URL: "https://proxy.example/v1",
      AUXILIARY_VISION_PROVIDER: "openrouter", AUXILIARY_VISION_API_KEY: "other", AUXILIARY_APPROVAL_BASE_URL: "https://proxy.example" };
    const env = privateHermesEnv(agentEnv, "/d/ud-hermes/oa-1", "/private/tmp/agenc-hermes-501/0a1b2c3d4e5f",
      { ZAI_API_KEY: "the-key", GLM_BASE_URL: "https://api.z.ai/api/paas/v4" });
    expect(env).toEqual({ PATH: "/usr/bin", ZAI_API_KEY: "the-key", GLM_BASE_URL: "https://api.z.ai/api/paas/v4",
      HERMES_HOME: "/d/ud-hermes/oa-1", HERMES_GATEWAY_LOCK_DIR: "/d/ud-hermes/oa-1/locks",
      XDG_RUNTIME_DIR: "/private/tmp/agenc-hermes-501/0a1b2c3d4e5f", HERMES_DISABLE_LAZY_INSTALLS: "1" });
    for (const name of ["GLM_BASE_URL", "KIMI_BASE_URL", "CUSTOM_BASE_URL", "ANTHROPIC_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "HF_TOKEN"]) {
      expect(HERMES_PROVIDER_VARIABLES).toContain(name);
    }
  });
});

describe("Desktop's start", () => {
  it("removes from every home what a gateway kept when Desktop ended without its teardown, and nothing else", () => {
    const home = personHome();
    const desktop = hermes(home);
    const homes = ["oa-a", "oa-b"].map(chat => desktop.prepareHome(chat, { provider: "deepseek", model: "m" }));
    for (const made of homes) {
      writeFileSync(join(made, "auth.json"), "{\"credential_pool\":{}}");
      writeFileSync(join(made, "gateway.sock.path"), join(desktop.runtime(made), "x"));
      writeFileSync(join(made, "state.db"), "sessions");
    }
    writeFileSync(join(home, "ud-hermes", "stray.txt"), "not a home");
    desktop.sweep();
    for (const made of homes) {
      expect(existsSync(join(made, "auth.json"))).toBe(false);
      expect(existsSync(join(made, "gateway.sock.path"))).toBe(false);
      expect(existsSync(desktop.runtime(made))).toBe(false);
      expect(readFileSync(join(made, "state.db"), "utf8")).toBe("sessions");
      expect(existsSync(join(made, "config.yaml"))).toBe(true);
    }
    expect(readFileSync(join(home, "ud-hermes", "stray.txt"), "utf8")).toBe("not a home");
    // No homes yet: nothing to do.
    expect(() => hermes(temp()).sweep()).not.toThrow();
  });
});

describe("a home's link", () => {
  it("is replaced when it points elsewhere", () => {
    const home = personHome();
    const desktop = hermes(home);
    const made = desktop.prepareHome("oa-9", { provider: "deepseek", model: "m" });
    rmSync(join(made, "tools"));
    mkdirSync(join(made, "tools"));
    desktop.prepareHome("oa-9", { provider: "deepseek", model: "m" });
    expect(lstatSync(join(made, "tools")).isSymbolicLink()).toBe(true);
  });
});

describe("a home's gateway, ready", () => {
  it("is ready once its control socket is open in the home, or in its runtime folder named by the home's pointer", async () => {
    const { createServer } = await import("node:net");
    const home = personHome();
    const desktop = hermes(home);
    const made = desktop.prepareHome("oa-5", { provider: "deepseek", model: "m" });
    expect(desktop.gatewayReady(made)).toBe(false);
    // A long home: the socket in the runtime folder, and the pointer Hermes leaves in the home.
    const socket = join(desktop.runtime(made), "hermes-gw-0a1b2c3d4e5f6a7b", "control.sock");
    mkdirSync(join(socket, ".."), { recursive: true });
    const server = createServer();
    await new Promise<void>(resolve => server.listen(socket, resolve));
    try {
      writeFileSync(join(made, "gateway.sock.path"), socket);
      expect(desktop.gatewayReady(made)).toBe(true);
      // A pointer anywhere else is not this home's gateway.
      writeFileSync(join(made, "gateway.sock.path"), "/tmp/elsewhere/control.sock");
      expect(desktop.gatewayReady(made)).toBe(false);
    } finally { await new Promise(resolve => server.close(resolve)); }
  });
});
