/**
 * Review 18: Desktop follows the provider and key the person's own Hermes uses, never a provider it picks; a key never goes to
 * a host it was not made for; and a config that only names other providers loses nobody's key.
 * Pinned Hermes 0.23.2: hermes_cli/runtime_provider.py (`resolve_requested_provider`: config beats HERMES_INFERENCE_PROVIDER;
 * ladder rung 3 `_named_custom_rung`), runtime_provider_custom.py (`_select_named_custom_provider`, `_shadowed_by_builtin`,
 * `builtin_named_entries`, `_match_new_style_provider`, `_match_legacy_custom_provider`, `_entry_url`), providers.py
 * (`custom_provider_aliases`), auth.py (`resolve_provider` "auto"), model_setup_flows_common.py (`_persist_model`).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HERMES_NO_PROVIDER_LINE, HERMES_UNREADABLE_LINE, hermesOffLine, hermesOwnEndpointLine, hermesOwnFrom, hermesRedirect, ownKeyReaders, readHermesOwn, sameEndpoint } from "./ownKeys.js";
import { SELLER_ENV_NAMES, type SellerEnv } from "./shellEnv.js";
import { PrivateHermes } from "../../outsideAgents/privateHermes.js";
import { goalProviderEnvOverrides } from "../../providerEnvOverrides.js";
import { agentReasonShort } from "../../../renderer/src/components/agentReasons.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const absent = join(tmpdir(), "no-managed-hermes-dir");
const home = (files: Record<string, string>) => {
  const d = mkdtempSync(join(tmpdir(), "hermes-rules-")); dirs.push(d);
  for (const [n, c] of Object.entries(files)) writeFileSync(join(d, n), c);
  return d;
};
const DS = "sk-deepseek-fake-" + "0".repeat(16);
const KIMI = "sk-kimi-fake-" + "0".repeat(16);
const NOUS = "nous-fake-key-0123456789abcdef";
const cfg = (provider: string, extra = "") => `model:\n  provider: ${provider}\n  default: deepseek-v4-pro\n${extra}`;
const read = (files: Record<string, string>, env: Record<string, string> = {}) => readHermesOwn({ HERMES_HOME: home(files), ...env }, undefined, absent);
const dsEnv = `DEEPSEEK_API_KEY=${DS}\n`;

describe("R18-1: an entry in providers: or custom_providers: that Hermes would use for the provider in use", () => {
  it("the review's scenario: providers.deepseek with its own endpoint and the same key variable means no own key, with the line", () => {
    const o = read({ "config.yaml": cfg("deepseek", "providers:\n  deepseek:\n    base_url: https://llm.corp.example/v1\n    key_env: DEEPSEEK_API_KEY\n"), ".env": dsEnv });
    expect(o.key).toBeNull();
    expect(o.reason).toBe(hermesOwnEndpointLine("DeepSeek"));
    expect(o.reason).not.toMatch(/[\u2014\u2013]/);
  });
  it("matches the key in any case, with url or api for the endpoint, and for Nous too", () => {
    for (const field of ["base_url", "url", "api"])
      expect(read({ "config.yaml": cfg("deepseek", `providers:\n  DeepSeek:\n    ${field}: https://llm.corp.example/v1\n`), ".env": dsEnv }).key, field).toBeNull();
    expect(read({ "config.yaml": cfg("nous", "providers:\n  nous:\n    base_url: https://llm.corp.example/v1\n"), ".env": `NOUS_API_KEY=${NOUS}\n` }).key).toBeNull();
  });
  it("an alias the person's config names is the user's target: providers.kimi under model.provider kimi, by key or by name", () => {
    const env = `KIMI_API_KEY=${KIMI}\n`;
    const plain = { "config.yaml": cfg("kimi"), ".env": env };
    expect(read(plain).key).toBe(KIMI);
    expect(read({ ...plain, "config.yaml": cfg("kimi", "providers:\n  kimi:\n    base_url: https://gw.corp.example/v1\n") }).key).toBeNull();
    expect(read({ ...plain, "config.yaml": cfg("kimi", "providers:\n  corp:\n    name: Kimi\n    base_url: https://gw.corp.example/v1\n") }).key).toBeNull();
    expect(read({ ...plain, "config.yaml": cfg("deep-seek", "providers:\n  deep-seek:\n    base_url: https://gw.corp.example/v1\n"), ".env": dsEnv }).key).toBeNull();
  });
  it("a built-in name is claimed only by the entry whose KEY spells it: a display name, another alias or the legacy list do not", () => {
    const base = { ".env": dsEnv };
    expect(read({ ...base, "config.yaml": cfg("deepseek", "providers:\n  corp:\n    name: DeepSeek\n    base_url: https://gw.corp.example/v1\n") }).key).toBe(DS);
    expect(read({ ...base, "config.yaml": cfg("deepseek", "providers:\n  deep-seek:\n    base_url: https://gw.corp.example/v1\n") }).key).toBe(DS);
    expect(read({ ...base, "config.yaml": cfg("deepseek", "custom_providers:\n  - name: deepseek\n    base_url: https://gw.corp.example/v1\n") }).key).toBe(DS);
    // underscore and hyphen are different names to Hermes
    expect(read({ ".env": `KIMI_API_KEY=${KIMI}\n`, "config.yaml": cfg("kimi", "providers:\n  kimi_x:\n    base_url: https://gw.corp.example/v1\n") }).key).toBe(KIMI);
  });
  it("the legacy custom_providers list claims an alias by its name or provider_key, with a base_url", () => {
    const env = { ".env": `KIMI_API_KEY=${KIMI}\n` };
    expect(read({ ...env, "config.yaml": cfg("kimi", "custom_providers:\n  - name: Kimi\n    base_url: https://gw.corp.example/v1\n    model: m\n") }).key).toBeNull();
    expect(read({ ...env, "config.yaml": cfg("kimi", "custom_providers:\n  - model: m\n    provider_key: kimi\n    name: x\n    base_url: https://gw.corp.example/v1\n") }).key).toBeNull();
    // an entry with no endpoint, or for another name, is not used for this provider
    expect(read({ ...env, "config.yaml": cfg("kimi", "custom_providers:\n  - name: kimi\n    model: m\n") }).key).toBe(KIMI);
    expect(read({ ...env, "config.yaml": cfg("kimi", "custom_providers:\n  - name: other\n    base_url: https://gw.corp.example/v1\n") }).key).toBe(KIMI);
  });
  it("entries for OTHER providers, a tuning-only entry and an empty block do not stop the own key", () => {
    const files = (extra: string) => ({ "config.yaml": cfg("deepseek", extra), ".env": dsEnv });
    expect(read(files("providers:\n  openrouter:\n    base_url: https://or.corp.example/v1\n  local:\n    base_url: http://localhost:8000/v1\n")).key).toBe(DS);
    expect(read(files("providers:\n  deepseek:\n    models:\n      deepseek-v4-pro:\n        context_length: 1000000\n")).key).toBe(DS);
    expect(read(files("providers: {}\ncustom_providers: []\n")).key).toBe(DS);
    expect(read(files("providers:\n")).key).toBe(DS);
    expect(read(files("custom_providers:\n  - name: lab\n    base_url: https://lab.example/v1\n")).key).toBe(DS);
  });
  it("a switched-off entry for another name does not stop the key (the exact-key case is R19-2 below)", () => {
    expect(read({ "config.yaml": cfg("deepseek", "providers:\n  other:\n    enabled: false\n    base_url: https://x.example/v1\n"), ".env": dsEnv }).key).toBe(DS);
  });
  it.each([
    ["flow style", "providers: {deepseek: {base_url: https://gw.corp.example/v1}}\n"],
    ["an anchor", "providers:\n  base: &b\n    base_url: https://gw.corp.example/v1\n  deepseek: *b\n"],
    ["a merge key", "providers:\n  deepseek:\n    <<: *b\n"],
    ["a tab", "providers:\n\tdeepseek:\n\t\tbase_url: https://gw.corp.example/v1\n"],
    ["a quoted key it cannot match", "providers:\n  \"deep\\u0073eek\":\n    base_url: https://gw.corp.example/v1\n"],
    ["flow style in an entry", "providers:\n  deepseek: {base_url: https://gw.corp.example/v1}\n"],
    ["a quoted block name", "\"providers\": {deepseek: {base_url: https://gw.corp.example/v1}}\n"],
    ["a legacy item in flow style", "custom_providers:\n  - {name: deepseek, base_url: https://gw.corp.example/v1}\n"],
  ])("fails closed with %s", (_name, block) => {
    const o = read({ "config.yaml": cfg("deepseek", block), ".env": dsEnv });
    expect(o.key).toBeNull();
    expect(o.reason).toBe(HERMES_UNREADABLE_LINE);
  });
  it("what `hermes model` writes for a built-in provider keeps the key: the provider's own base_url in the model block", () => {
    const own = "https://api.deepseek.com/v1";
    for (const base of [own, `${own}/`, `"${own}"`, "HTTPS://API.DEEPSEEK.COM/v1"])
      expect(read({ "config.yaml": cfg("deepseek", `  base_url: ${base}\n  api_mode: chat_completions\n`), ".env": dsEnv }).key, base).toBe(DS);
    for (const base of ["https://gw.corp.example/v1", "https://api.deepseek.com/v1/other", "http://api.deepseek.com/v1", `${own}?x=1`])
      expect(read({ "config.yaml": cfg("deepseek", `  base_url: ${base}\n`), ".env": dsEnv }).key, base).toBeNull();
    expect(sameEndpoint("https://api.deepseek.com/v1/", "https://api.deepseek.com/v1")).toBe(true);
    // The same host without the closing /v1 (an older form): still the provider's own endpoint.
    for (const base of ["https://api.deepseek.com", "https://api.deepseek.com/"])
      expect(read({ "config.yaml": cfg("deepseek", `  base_url: ${base}\n`), ".env": dsEnv }).key, base).toBe(DS);
    for (const base of ["https://api.deepseek.com/v2", "https://api.deepseek.com.evil.test/v1", "https://api.deepseek.com.evil.test", "https://evil.test/api.deepseek.com/v1"])
      expect(read({ "config.yaml": cfg("deepseek", `  base_url: ${base}\n`), ".env": dsEnv }).key, base).toBeNull();
  });
  it("the matcher alone: which names claim which", () => {
    expect(hermesRedirect("providers:\n  deepseek:\n    url: https://x.example\n", "deepseek", "deepseek")).toBe("redirected");
    expect(hermesRedirect("providers:\n  deepseek:\n    url: https://x.example\n", "kimi", "kimi-coding")).toBe("clear");
    expect(hermesRedirect("model:\n  provider: deepseek\n", "deepseek", "deepseek")).toBe("clear");
  });
});

describe("R18-1 for paid jobs: no credential, so no request reaches the provider", () => {
  const shell = (env: Record<string, string>): SellerEnv => ({ start: async () => {}, ensure: async () => ({ ready: true, env }),
    snapshot: () => ({ ready: true, env }), onEnd: () => {} });
  const redirected = () => home({ "config.yaml": cfg("deepseek", "providers:\n  deepseek:\n    base_url: https://llm.corp.example/v1\n    key_env: DEEPSEEK_API_KEY\n"), ".env": dsEnv });
  it("the reader gives no credential, in the sync and the job path, and the row says why in one line", async () => {
    const reader = ownKeyReaders(shell({ HERMES_HOME: redirected() }))["hermes"]!;
    expect(reader.read()).toBeNull();
    expect(await reader.readAsync()).toBeNull();
    expect(reader.unavailable!()).toBe(hermesOwnEndpointLine("DeepSeek"));
  });
  it("the same config without the providers entry gives the credential", async () => {
    const h = home({ "config.yaml": cfg("deepseek"), ".env": dsEnv });
    const reader = ownKeyReaders(shell({ HERMES_HOME: h }))["hermes"]!;
    expect(reader.read()).not.toBeNull();
    expect(reader.unavailable!()).toBeNull();
  });
});

describe("R18-1 for chats", () => {
  const person = (files: Record<string, string>) => {
    const root = mkdtempSync(join(tmpdir(), "hermes-rules-chat-")); dirs.push(root);
    const hermesDir = join(root, ".hermes");
    mkdirSync(hermesDir);
    for (const f of ["hermes-agent", "tools", "installs"]) mkdirSync(join(hermesDir, f));
    for (const [n, c] of Object.entries(files)) writeFileSync(join(hermesDir, n), c);
    return { root, hermesDir };
  };
  const desktop = (root: string, hermesDir: string, over: Record<string, unknown> = {}) => new PrivateHermes({
    home: root, userDataPath: join(root, "ud"), platform: "darwin", uid: process.getuid!(), runtimeRoot: join(root, "run"),
    environment: () => ({ PATH: "/usr/bin" }), savedKeyNames: () => [], savedKey: () => undefined,
    providerEnv: (p, e, s, n) => goalProviderEnvOverrides(p, e, s, n),
    hermesOwn: () => hermesOwnFrom({ ready: true, env: { HERMES_HOME: hermesDir } }), ...over,
  });
  const files = { "config.yaml": cfg("deepseek", "providers:\n  deepseek:\n    base_url: https://llm.corp.example/v1\n    key_env: DEEPSEEK_API_KEY\n"), ".env": dsEnv };
  it("never gives the gateway the corp key; the Agent list says why in one line, and its short form fits", () => {
    const { root, hermesDir } = person(files);
    const d = desktop(root, hermesDir);
    expect(d.readiness()).toEqual({ ok: false, reason: hermesOwnEndpointLine("DeepSeek") });
    expect(d.keyEnv({ provider: "deepseek", model: "deepseek-v4-pro" })).toEqual({ ok: false, reason: hermesOwnEndpointLine("DeepSeek") });
    expect(agentReasonShort(hermesOwnEndpointLine("DeepSeek"))).toBe("Hermes uses its own endpoint.");
    expect(agentReasonShort(HERMES_NO_PROVIDER_LINE).length).toBeLessThanOrEqual(30);
    expect(agentReasonShort(HERMES_UNREADABLE_LINE).length).toBeLessThanOrEqual(30);
  });
  it("a key saved in Settings > Providers still serves the chat, at the provider's own endpoint", () => {
    const { root, hermesDir } = person(files);
    const d = desktop(root, hermesDir, { savedKeyNames: () => ["DEEPSEEK_API_KEY"], savedKey: () => "from-settings" });
    const plan = d.keyEnv({ provider: "deepseek", model: "deepseek-v4-pro" });
    expect(plan).toEqual({ ok: true, env: { DEEPSEEK_API_KEY: "from-settings", DEEPSEEK_BASE_URL: "https://api.deepseek.com/v1" } });
    expect(JSON.stringify(plan)).not.toContain(DS);
  });
  it("a config that only names other providers keeps the own key", () => {
    const { root, hermesDir } = person({ "config.yaml": cfg("deepseek", "providers:\n  lab:\n    base_url: https://lab.example/v1\n"), ".env": dsEnv });
    expect(desktop(root, hermesDir).keyEnv({ provider: "deepseek", model: "deepseek-v4-pro" })).toEqual({ ok: true,
      env: { DEEPSEEK_API_KEY: DS, DEEPSEEK_BASE_URL: "https://api.deepseek.com/v1" } });
  });
});

describe("R18-2, R19-1: config.yaml names no provider: there is never an own key", () => {
  // The pinned Hermes picks by HERMES_INFERENCE_PROVIDER, then "auto": OPENROUTER_API_KEY, the first api_key provider's key
  // (Nous Portal is an oauth_device_code provider and is skipped: plugins/model-providers/nous/__init__.py:72-74,
  // hermes_cli/auth.py `_env_key_auto_detected`), a logged-in account, the free tier. Only Hermes can say which.
  it.each([
    ["only NOUS_API_KEY", { ".env": `NOUS_API_KEY=${NOUS}\n` }, {}],
    ["NOUS_API_KEY and a model with only a default", { "config.yaml": "model:\n  default: some-model\n", ".env": `NOUS_API_KEY=${NOUS}\n` }, {}],
    ["no config and no .env", {}, {}],
    ["another provider's key beside an old Nous key", { "config.yaml": "model:\n  default: m\n", ".env": `${dsEnv}NOUS_API_KEY=${NOUS}\n` }, {}],
    ["HERMES_INFERENCE_PROVIDER in .env", { ".env": `NOUS_API_KEY=${NOUS}\nHERMES_INFERENCE_PROVIDER=deepseek\n` }, {}],
    ["HERMES_INFERENCE_PROVIDER in the environment", { ".env": `NOUS_API_KEY=${NOUS}\n` }, { HERMES_INFERENCE_PROVIDER: "1" }],
  ] as const)("with %s", (_name, files, env) => {
    const o = read({ ...files }, { ...env });
    expect(o).toMatchObject({ key: null, provider: "auto", reason: HERMES_NO_PROVIDER_LINE });
    expect(HERMES_NO_PROVIDER_LINE).toBe("Choose a provider with hermes model.");
  });
  it("the paid-job row says to choose a provider, in the sync and the job path, and the shell names are not asked for", async () => {
    const h = home({ ".env": `NOUS_API_KEY=${NOUS}\n` });
    const shell = (env: Record<string, string>): SellerEnv => ({ start: async () => {}, ensure: async () => ({ ready: true, env }),
      snapshot: () => ({ ready: true, env }), onEnd: () => {} });
    const reader = ownKeyReaders(shell({ HERMES_HOME: h }))["hermes"]!;
    expect(reader.read()).toBeNull();
    expect(await reader.readAsync()).toBeNull();
    expect(reader.unavailable!()).toBe(HERMES_NO_PROVIDER_LINE);
    expect(SELLER_ENV_NAMES).not.toContain("HERMES_INFERENCE_PROVIDER");
    expect(SELLER_ENV_NAMES).not.toContain("OPENROUTER_API_KEY");
  });
  it("a chat says the same line, whether the model block is missing or names only a model", () => {
    for (const config of [null, "model:\n  default: deepseek-v4-pro\n"]) {
      const root = mkdtempSync(join(tmpdir(), "hermes-rules-nop-")); dirs.push(root);
      const d = join(root, ".hermes");
      for (const f of ["hermes-agent", "tools", "installs"]) mkdirSync(join(d, f), { recursive: true });
      if (config !== null) writeFileSync(join(d, "config.yaml"), config);
      writeFileSync(join(d, ".env"), `NOUS_API_KEY=${NOUS}\n`);
      const h = new PrivateHermes({ home: root, userDataPath: join(root, "ud"), platform: "darwin", uid: process.getuid!(), runtimeRoot: join(root, "run"),
        environment: () => ({ PATH: "/usr/bin" }), savedKeyNames: () => [], savedKey: () => undefined,
        providerEnv: (p, e, s, n) => goalProviderEnvOverrides(p, e, s, n), hermesOwn: () => hermesOwnFrom({ ready: true, env: { HERMES_HOME: d } }) });
      expect(h.readiness()).toEqual({ ok: false, reason: HERMES_NO_PROVIDER_LINE });
    }
    expect(agentReasonShort(HERMES_NO_PROVIDER_LINE)).toBe("Choose a Hermes provider.");
  });
  it("HERMES_INFERENCE_PROVIDER cannot override a provider that config.yaml names (resolve_requested_provider: config first)", () => {
    expect(read({ "config.yaml": cfg("deepseek"), ".env": `${dsEnv}HERMES_INFERENCE_PROVIDER=nous\n` }, { HERMES_INFERENCE_PROVIDER: "kimi" })).toMatchObject({ provider: "deepseek", key: DS });
  });
});

describe("R19-2: an entry that is switched off", () => {
  // Pinned: runtime_provider_custom.py `_match_new_style_provider` skips a disabled entry; runtime_provider.py
  // `_raise_if_provider_disabled` refuses the provider only when `providers.<model.provider>` (that exact key) is off;
  // config_providers.py `_FALSE_WORDS` = false, 0, no, off.
  it("scenario a: an off entry named for the provider by `name:` is skipped, so the built-in provider and its key are used", () => {
    const kimi = { "config.yaml": cfg("kimi", "providers:\n  old-kimi:\n    name: kimi\n    base_url: https://old.example/v1\n    enabled: false\n"), ".env": `KIMI_API_KEY=${KIMI}\n` };
    expect(read(kimi)).toMatchObject({ key: KIMI, reason: null });
    // a key spelled with another case is not the exact key Hermes checks: it is skipped too
    expect(read({ "config.yaml": cfg("deepseek", "providers:\n  DeepSeek:\n    enabled: false\n"), ".env": dsEnv })).toMatchObject({ key: DS, reason: null });
    // and an off entry that would redirect does not
    expect(read({ "config.yaml": cfg("deepseek", "providers:\n  DeepSeek:\n    base_url: https://x.example/v1\n    enabled: false\n"), ".env": dsEnv }).key).toBe(DS);
  });
  it("scenario b: the entry whose key is the provider's name exactly, switched off, is refused by Hermes: its own line, no own key", () => {
    for (const off of ["false", "False", "0", "no", "off"]) {
      const o = read({ "config.yaml": cfg("deepseek", `providers:\n  deepseek:\n    enabled: ${off}\n`), ".env": dsEnv });
      expect(o, off).toMatchObject({ key: null, reason: hermesOffLine("DeepSeek") });
    }
    expect(hermesOffLine("DeepSeek")).toBe("Hermes has DeepSeek switched off in config.yaml.");
    expect(hermesOffLine("DeepSeek")).not.toMatch(/[\u2014\u2013]/);
    // the model.provider is compared stripped and lowercased
    expect(read({ "config.yaml": cfg("DeepSeek", "providers:\n  deepseek:\n    enabled: false\n"), ".env": dsEnv }).reason).toBe(hermesOffLine("DeepSeek"));
  });
  it("an `enabled` value that is not true, yes, on, 1, false, no, off or 0 (case folded, unquoted) fails closed: unreadable", () => {
    for (const value of ["disabled", "", "~", "null", "Null", "NULL", "0.0", "00", "0x0", "2", "maybe"]) {
      const body = value === "" ? "enabled:" : `enabled: ${value}`;
      // the review's scenario a: the provider's own entry, Hermes reads an empty or null value as off and refuses the provider
      expect(read({ "config.yaml": cfg("deepseek", `providers:\n  deepseek:\n    ${body}\n`), ".env": dsEnv }), body)
        .toMatchObject({ key: null, reason: HERMES_UNREADABLE_LINE });
      // scenario b: an entry for the alias, in block form, with `~`: Hermes skips it, Desktop must not say the key goes elsewhere
      expect(read({ "config.yaml": cfg("kimi", `providers:\n  old-kimi:\n    name: kimi\n    base_url: https://old.example/v1\n    ${body}\n`), ".env": `KIMI_API_KEY=${KIMI}\n` }), body)
        .toMatchObject({ key: null, reason: HERMES_UNREADABLE_LINE });
    }
    expect(hermesRedirect("providers:\n  deepseek:\n    enabled: ~\n", "deepseek", "deepseek")).toBe("unreadable");
  });
  it("the words Hermes and Desktop agree on, in any case and quoted, keep their meaning", () => {
    for (const on of ["true", "True", "YES", "on", "1", '"true"', "'on'"])
      expect(read({ "config.yaml": cfg("deepseek", `providers:\n  deepseek:\n    enabled: ${on}\n`), ".env": dsEnv }).key, on).toBe(DS);
    for (const off of ["FALSE", "No", "OFF", "0", '"false"'])
      expect(read({ "config.yaml": cfg("deepseek", `providers:\n  deepseek:\n    enabled: ${off}\n`), ".env": dsEnv }).reason, off).toBe(hermesOffLine("DeepSeek"));
    expect(hermesRedirect("providers:\n  deepseek:\n    enabled: off\n", "deepseek", "deepseek")).toBe("disabled");
  });
  it("for paid jobs and chats: the row and the readiness say it, and the Agent list's short form fits", () => {
    const files = { "config.yaml": cfg("deepseek", "providers:\n  deepseek:\n    enabled: false\n"), ".env": dsEnv };
    const h = home(files);
    const shell: SellerEnv = { start: async () => {}, ensure: async () => ({ ready: true, env: { HERMES_HOME: h } }), snapshot: () => ({ ready: true, env: { HERMES_HOME: h } }), onEnd: () => {} };
    const reader = ownKeyReaders(shell)["hermes"]!;
    expect(reader.read()).toBeNull();
    expect(reader.unavailable!()).toBe(hermesOffLine("DeepSeek"));
    const root = mkdtempSync(join(tmpdir(), "hermes-rules-off-")); dirs.push(root);
    const d = join(root, ".hermes");
    for (const f of ["hermes-agent", "tools", "installs"]) mkdirSync(join(d, f), { recursive: true });
    for (const [n, c] of Object.entries(files)) writeFileSync(join(d, n), c);
    const chat = new PrivateHermes({ home: root, userDataPath: join(root, "ud"), platform: "darwin", uid: process.getuid!(), runtimeRoot: join(root, "run"),
      environment: () => ({ PATH: "/usr/bin" }), savedKeyNames: () => [], savedKey: () => undefined,
      providerEnv: (p, e, s, n) => goalProviderEnvOverrides(p, e, s, n), hermesOwn: () => hermesOwnFrom({ ready: true, env: { HERMES_HOME: d } }) });
    expect(chat.readiness()).toEqual({ ok: false, reason: hermesOffLine("DeepSeek") });
    // R20-1: a key saved in Settings > Providers does not make the chat run a provider the person's Hermes has switched off
    const withSaved = new PrivateHermes({ home: root, userDataPath: join(root, "ud"), platform: "darwin", uid: process.getuid!(), runtimeRoot: join(root, "run"),
      environment: () => ({ PATH: "/usr/bin" }), savedKeyNames: () => ["DEEPSEEK_API_KEY"], savedKey: () => "from-settings",
      providerEnv: (p, e, s, n) => goalProviderEnvOverrides(p, e, s, n), hermesOwn: () => hermesOwnFrom({ ready: true, env: { HERMES_HOME: d } }) });
    expect(withSaved.readiness()).toEqual({ ok: false, reason: hermesOffLine("DeepSeek") });
    expect(withSaved.keyEnv({ provider: "deepseek", model: "deepseek-v4-pro" })).toEqual({ ok: false, reason: hermesOffLine("DeepSeek") });
    expect(agentReasonShort(hermesOffLine("DeepSeek"))).toBe("Hermes has it switched off.");
    expect(agentReasonShort(hermesOffLine("Kimi / Kimi Coding Plan")).length).toBeLessThanOrEqual(30);
  });
});

describe("R20-3: model.provider auto is no provider named", () => {
  it.each(["auto", "AUTO", " Auto ", '"auto"'])("%s: the plain line for paid jobs and for chats", (value) => {
    const files = { "config.yaml": `model:\n  provider: ${value}\n  default: deepseek-v4-pro\n`, ".env": dsEnv };
    expect(read(files)).toMatchObject({ key: null, provider: "auto", reason: HERMES_NO_PROVIDER_LINE });
    const root = mkdtempSync(join(tmpdir(), "hermes-rules-auto-")); dirs.push(root);
    const d = join(root, ".hermes");
    for (const f of ["hermes-agent", "tools", "installs"]) mkdirSync(join(d, f), { recursive: true });
    for (const [n, c] of Object.entries(files)) writeFileSync(join(d, n), c);
    const chat = new PrivateHermes({ home: root, userDataPath: join(root, "ud"), platform: "darwin", uid: process.getuid!(), runtimeRoot: join(root, "run"),
      environment: () => ({ PATH: "/usr/bin" }), savedKeyNames: () => [], savedKey: () => undefined,
      providerEnv: (p, e, s, n) => goalProviderEnvOverrides(p, e, s, n), hermesOwn: () => hermesOwnFrom({ ready: true, env: { HERMES_HOME: d } }) });
    expect(chat.readiness()).toEqual({ ok: false, reason: HERMES_NO_PROVIDER_LINE });
  });
  it("the paid-job row says it too", () => {
    const h = home({ "config.yaml": "model:\n  provider: auto\n  default: deepseek-v4-pro\n", ".env": dsEnv });
    const shell: SellerEnv = { start: async () => {}, ensure: async () => ({ ready: true, env: { HERMES_HOME: h } }), snapshot: () => ({ ready: true, env: { HERMES_HOME: h } }), onEnd: () => {} };
    expect(ownKeyReaders(shell)["hermes"]!.unavailable!()).toBe(HERMES_NO_PROVIDER_LINE);
  });
});
