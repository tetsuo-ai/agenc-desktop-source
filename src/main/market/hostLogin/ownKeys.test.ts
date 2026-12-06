import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readGrokKey } from "./ownKeys.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const grokHome = (toml: string) => { const d = mkdtempSync(join(tmpdir(), "grok-home-")); dirs.push(d); writeFileSync(join(d, "config.toml"), toml); return d; };
const OPENAI_KEY = "sk-1234567890abcdefghijkl";
const KEY = "xai-fake-key-0123456789abcdef";

it("reads only the api_key of [model.grok-build] from the seller's own Grok home", () => {
  const home = grokHome(`[model.other]\napi_key = "xai-other-0123456789abcdef"\n\n[model.grok-build]\n# comment\napi_key = "${KEY}"  # mine\n\n[mcp_servers.x]\nenv = { A = "b" }\n`);
  expect(readGrokKey({ GROK_HOME: home })).toBe(KEY);
  expect(readFileSync(join(home, "config.toml"), "utf8")).toContain(KEY);
  expect(readdirSync(home)).toEqual(["config.toml"]);
});
it("reads nothing for another model's key, a foreign endpoint, a bad key or no file", () => {
  expect(readGrokKey({ GROK_HOME: grokHome(`[model.other]\napi_key = "${KEY}"\n`) })).toBeNull();
  expect(readGrokKey({ GROK_HOME: grokHome(`[model.grok-build]\napi_key = "${KEY}"\nbase_url = "https://api.example.com/v1"\n`) })).toBeNull();
  expect(readGrokKey({ GROK_HOME: grokHome(`[model.grok-build]\napi_key = "${KEY}"\nbase_url = "https://api.x.ai/v1"\n`) })).toBe(KEY);
  expect(readGrokKey({ GROK_HOME: grokHome(`[model.grok-build]\napi_key = "short"\n`) })).toBeNull();
  expect(readGrokKey({ GROK_HOME: grokHome(`[model.grok-build]\nenv_key = "XAI_API_KEY"\n`) })).toBeNull();
  const empty = mkdtempSync(join(tmpdir(), "grok-home-")); dirs.push(empty);
  expect(readGrokKey({ GROK_HOME: empty })).toBeNull();
  mkdirSync(join(empty, "x"));
});
it("fails closed when a test would reach the real Grok home", () => {
  const real = userInfo().homedir;
  expect(() => readGrokKey({}, real)).toThrow(/real agent home/);
  expect(() => readGrokKey({ GROK_HOME: join(real, ".grok") })).toThrow(/real agent home/);
});

import { readOpenCodeKey } from "./ownKeys.js";
const ocHome = (auth: object) => { const d = mkdtempSync(join(tmpdir(), "oc-data-")); dirs.push(d); mkdirSync(join(d, "opencode")); writeFileSync(join(d, "opencode", "auth.json"), JSON.stringify(auth)); return d; };
it("reads only the api entry of the one OpenCode provider id, never an oauth entry or another provider", () => {
  const data = ocHome({ opencode: { type: "api", key: "oc-zen-key-0123456789abcdef" }, "opencode-go": { type: "api", key: "oc-go-key-0123456789abcdef" },
    anthropic: { type: "oauth", refresh: "r", access: "a-access-token-0123456789", expires: 1 }, "github-copilot": { type: "api", key: "ghu_" + "notforpaidjobs0123456789" } });
  expect(readOpenCodeKey("opencode", { XDG_DATA_HOME: data, XDG_CONFIG_HOME: tmpdir() + "/oc-none-cfg" })).toBe("oc-zen-key-0123456789abcdef");
  expect(readOpenCodeKey("opencode-go", { XDG_DATA_HOME: data, XDG_CONFIG_HOME: tmpdir() + "/oc-none-cfg" })).toBe("oc-go-key-0123456789abcdef");
  const oauth = ocHome({ opencode: { type: "oauth", refresh: "r", access: "a-access-token-0123456789", expires: 1 } });
  expect(readOpenCodeKey("opencode", { XDG_DATA_HOME: oauth, XDG_CONFIG_HOME: tmpdir() + "/oc-none-cfg" })).toBeNull();
  expect(readOpenCodeKey("opencode", { XDG_DATA_HOME: tmpdir() + "/nonexistent-oc", XDG_CONFIG_HOME: tmpdir() + "/oc-none-cfg" })).toBeNull();
  expect(readFileSync(join(data, "opencode", "auth.json"), "utf8")).toContain("oc-zen-key");
});
it("fails closed when a test would reach the real OpenCode data folder", () => {
  expect(() => readOpenCodeKey("opencode", {}, userInfo().homedir)).toThrow(/real agent home/);
});

import { readPiKey } from "./ownKeys.js";
it("reads only the api_key entry of the one Pi provider, never a command key, an oauth entry or another provider", () => {
  const d = mkdtempSync(join(tmpdir(), "pi-agent-")); dirs.push(d);
  writeFileSync(join(d, "auth.json"), JSON.stringify({ openai: { type: "api_key", key: OPENAI_KEY }, anthropic: { type: "api_key", key: "!security find-generic-password -ws anthropic" },
    opencode: { type: "oauth", access: "a", refresh: "r", expires: 1 }, "github-copilot": { type: "api_key", key: "ghu_" + "notforpaid0123456789" } }));
  expect(readPiKey("openai", { PI_CODING_AGENT_DIR: d })).toBe(OPENAI_KEY);
  expect(readPiKey("anthropic", { PI_CODING_AGENT_DIR: d })).toBeNull();
  expect(readPiKey("opencode", { PI_CODING_AGENT_DIR: d })).toBeNull();
  expect(readPiKey("opencode-go", { PI_CODING_AGENT_DIR: d })).toBeNull();
  expect(() => readPiKey("openai", {}, userInfo().homedir)).toThrow(/real agent home/);
});

it("ends the [model.grok-build] section at any other header, also with a trailing comment or an array table", () => {
  for (const next of ['[providers.openrouter] # mine', '[[providers.list]]', '[mcp_servers.x]  # c'])
    expect(readGrokKey({ GROK_HOME: grokHome(`[model.grok-build]\nenv_key = "XAI_API_KEY"\n\n${next}\napi_key = "${OPENAI_KEY}"\n`) })).toBeNull();
  expect(readGrokKey({ GROK_HOME: grokHome(`[model.grok-build] # mine\napi_key = "${KEY}"\n[[x]]\napi_key = "${OPENAI_KEY}"\n`) })).toBe(KEY);
});

it("reads only a literal Pi key: not a command, not an environment name, not an escape, not an inline interpolation", () => {
  const d = mkdtempSync(join(tmpdir(), "pi-agent-")); dirs.push(d);
  const key = (value: string) => { writeFileSync(join(d, "auth.json"), JSON.stringify({ openai: { type: "api_key", key: value } })); return readPiKey("openai", { PI_CODING_AGENT_DIR: d }); };
  expect(key(OPENAI_KEY)).toBe(OPENAI_KEY);
  for (const value of ["!security find-generic-password -ws openai", "$OPENAI_API_KEY_FOR_PI", "${OPENAI_API_KEY_FOR_PI}", "$$literal-dollar-0123456789abcdef", "$!literal-bang-0123456789abcdef", "prefix-$NAME-0123456789abcdef", "sk key with spaces 0123456789"])
    expect(key(value)).toBeNull();
});

import { readHermesKey } from "./ownKeys.js";
describe("Hermes's Nous key", () => {
  const home = (files: Record<string, string>) => { const d = mkdtempSync(join(tmpdir(), "hermes-home-")); dirs.push(d); for (const [n, c] of Object.entries({ "config.yaml": "model:\n  provider: nous\n  default: hermes-4\n", ...files })) writeFileSync(join(d, n), c); return d; };
  const none = join(tmpdir(), "no-managed-hermes-dir");
  const NOUS = "nous-fake-key-0123456789abcdef";
  it("reads the literal NOUS_API_KEY from the plain .env, last assignment, quotes and export allowed", () => {
    expect(readHermesKey({ HERMES_HOME: home({ ".env": `OTHER=1\nNOUS_API_KEY=${NOUS}\n` }) }, undefined, none)).toBe(NOUS);
    expect(readHermesKey({ HERMES_HOME: home({ ".env": `export NOUS_API_KEY="old-key-0123456789abcdefgh"\nNOUS_API_KEY='${NOUS}'\n` }) }, undefined, none)).toBe(NOUS);
  });
  it.each([
    ["an op:// reference", { ".env": "NOUS_API_KEY=op://vault/item/field\n" }],
    ["a ${VAR} reference", { ".env": "NOUS_API_KEY=${OTHERVAR}\n" }],
    ["a sticky non-default profile", { ".env": `NOUS_API_KEY=${NOUS}\n`, active_profile: "work\n" }],
    ["secret sources in config.yaml", { ".env": `NOUS_API_KEY=${NOUS}\n`, "config.yaml": "model:\n  provider: nous\nsecrets:\n  bitwarden:\n    enabled: true\n" }],
    ["no key", { ".env": "OTHER=1\n" }],
  ])("reads nothing with %s", (_name, files) => {
    expect(readHermesKey({ HERMES_HOME: home(files as Record<string, string>) }, undefined, none)).toBeNull();
  });
  it("reads nothing when an administrator-managed directory exists, from HERMES_MANAGED_DIR or the default place", () => {
    const h = home({ ".env": `NOUS_API_KEY=${NOUS}\n` });
    expect(readHermesKey({ HERMES_HOME: h, HERMES_MANAGED_DIR: tmpdir() }, undefined, none)).toBeNull();
    expect(readHermesKey({ HERMES_HOME: h }, undefined, tmpdir())).toBeNull();
    expect(readHermesKey({ HERMES_HOME: h }, undefined, none)).toBe(NOUS);
  });
  it("fails closed when a test would reach the real Hermes home", () => {
    expect(() => readHermesKey({}, userInfo().homedir, none)).toThrow(/real agent home/);
  });
});

describe("a key that may belong to a gateway is not an own key", () => {
  it("Pi: models.json with a baseUrl for that provider, or an auth entry with env, shows the paste field", () => {
    const pi = (files: Record<string, unknown>) => { const d = mkdtempSync(join(tmpdir(), "pi-agent-")); dirs.push(d); for (const [n, c] of Object.entries(files)) writeFileSync(join(d, n), typeof c === "string" ? c : JSON.stringify(c)); return d; };
    const auth = { openai: { type: "api_key", key: OPENAI_KEY } };
    expect(readPiKey("openai", { PI_CODING_AGENT_DIR: pi({ "auth.json": auth }) })).toBe(OPENAI_KEY);
    expect(readPiKey("openai", { PI_CODING_AGENT_DIR: pi({ "auth.json": auth, "models.json": { providers: { anthropic: { baseUrl: "https://x.test" } } } }) })).toBe(OPENAI_KEY);
    expect(readPiKey("openai", { PI_CODING_AGENT_DIR: pi({ "auth.json": auth, "models.json": { providers: { openai: { baseUrl: "https://gw.corp.test/v1" } } } }) })).toBeNull();
    expect(readPiKey("openai", { PI_CODING_AGENT_DIR: pi({ "auth.json": auth, "models.json": "{ not json baseUrl" }) })).toBeNull();
    expect(readPiKey("openai", { PI_CODING_AGENT_DIR: pi({ "auth.json": { openai: { type: "api_key", key: OPENAI_KEY, env: { X: "y" } } } }) })).toBeNull();
  });
  it("OpenCode: a global config naming a baseURL, in any of its three files, shows the paste field", () => {
    const data = ocHome({ opencode: { type: "api", key: "oc-zen-key-0123456789abcdef" } });
    const config = (name: string, text: string) => { const c = mkdtempSync(join(tmpdir(), "oc-config-")); dirs.push(c); mkdirSync(join(c, "opencode")); writeFileSync(join(c, "opencode", name), text); return c; };
    expect(readOpenCodeKey("opencode", { XDG_DATA_HOME: data, XDG_CONFIG_HOME: config("opencode.json", '{"theme":"x"}') })).toBe("oc-zen-key-0123456789abcdef");
    for (const name of ["config.json", "opencode.json", "opencode.jsonc"])
      expect(readOpenCodeKey("opencode", { XDG_DATA_HOME: data, XDG_CONFIG_HOME: config(name, '{"provider":{"opencode":{"options":{"baseURL":"https://gw.test/v1"}}}}') })).toBeNull();
  });
});

describe("Hermes: a key that goes elsewhere is not the Nous Portal key", () => {
  const NOUS = "nous-fake-key-0123456789abcdef";
  const hh = (files: Record<string, string>) => { const d = mkdtempSync(join(tmpdir(), "hermes-home-")); dirs.push(d); for (const [n, c] of Object.entries({ "config.yaml": "model:\n  provider: nous\n  default: hermes-4\n", ...files })) writeFileSync(join(d, n), c); return d; };
  const none = join(tmpdir(), "no-managed-hermes-dir-2");
  it.each([
    ["NOUS_INFERENCE_BASE_URL in .env", { ".env": `NOUS_API_KEY=${NOUS}\nNOUS_INFERENCE_BASE_URL=https://gw.corp.test/v1\n` }],
    ["NOUS_BASE_URL in .env", { ".env": `NOUS_API_KEY=${NOUS}\nexport NOUS_BASE_URL=https://gw.corp.test/v1\n` }],
    ["model.base_url in config.yaml", { ".env": `NOUS_API_KEY=${NOUS}\n`, "config.yaml": "model:\n  provider: nous\n  base_url: https://gw.corp.test/v1\n" }],
    ["another provider in config.yaml", { ".env": `NOUS_API_KEY=${NOUS}\n`, "config.yaml": "model:\n  default: gpt-x\n  provider: openrouter\n" }],
  ])("reads nothing with %s", (_n, files) => { expect(readHermesKey({ HERMES_HOME: hh(files) }, undefined, none)).toBeNull(); });
  it("still reads it for provider nous and a base_url elsewhere in the file", () => {
    expect(readHermesKey({ HERMES_HOME: hh({ ".env": `NOUS_API_KEY=${NOUS}\n`, "config.yaml": "model:\n  provider: nous\n  default: hermes-4\nother:\n  base_url: https://x.test\n" }) }, undefined, none)).toBe(NOUS);
  });
});

describe("Hermes: flow style, quoted keys and the environment (R15-4)", () => {
  const NOUS = "nous-fake-key-0123456789abcdef";
  const hh = (files: Record<string, string>) => { const d = mkdtempSync(join(tmpdir(), "hermes-home-")); dirs.push(d); for (const [n, c] of Object.entries({ "config.yaml": "model:\n  provider: nous\n  default: hermes-4\n", ...files })) writeFileSync(join(d, n), c); return d; };
  const none = join(tmpdir(), "no-managed-hermes-dir-3");
  it.each([
    ["flow style with a base_url", "model: {provider: nous, base_url: https://gw.corp.test/v1}\n"],
    ["flow style at all", "model: {provider: nous}\n"],
    ["a quoted base_url", "model:\n  provider: nous\n  \"base_url\": https://gw.corp.test/v1\n"],
    ["a single-quoted provider", "model:\n  'provider': openrouter\n"],
    ["a quoted model key", "\"model\":\n  base_url: https://gw.corp.test/v1\n"],
  ])("reads nothing with %s", (_n, yaml) => { expect(readHermesKey({ HERMES_HOME: hh({ ".env": `NOUS_API_KEY=${NOUS}\n`, "config.yaml": yaml }) }, undefined, none)).toBeNull(); });
  it("a comment after model: is fine", () => {
    expect(readHermesKey({ HERMES_HOME: hh({ ".env": `NOUS_API_KEY=${NOUS}\n`, "config.yaml": "model:   # the default\n  provider: nous\n" }) }, undefined, none)).toBe(NOUS);
  });
  it.each(["NOUS_INFERENCE_BASE_URL", "NOUS_BASE_URL"])("reads nothing when %s is set in the environment passed to the reader", name => {
    const h = hh({ ".env": `NOUS_API_KEY=${NOUS}\n` });
    expect(readHermesKey({ HERMES_HOME: h, [name]: "https://gw.corp.test/v1" }, undefined, none)).toBeNull();
    expect(readHermesKey({ HERMES_HOME: h, [name]: "  " }, undefined, none)).toBe(NOUS);
  });
});
