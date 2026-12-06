import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { refuseRealHomeInTests } from "./home.js";
import { MOVING_NAMES, sellerShellEnv, type SellerEnv } from "./shellEnv.js";
import { HERMES_NO_PROVIDER_LINE, hermesProviderId } from "../../outsideAgents/hermesModelConfig.js";
import { HERMES_PROVIDERS } from "../../outsideAgents/hermesProviders.js";
import { encodeHermesCredential, hermesJobProfile, hermesJobRefusal, HERMES_JOB_PROVIDERS } from "../jobRoom/acp/hermesJob.js";

const KEY = /^[A-Za-z0-9._~-]{16,8192}$/;

/**
 * Grok Build: `[model.grok-build] api_key = "..."` in `<GROK_HOME or ~/.grok>/config.toml`, the documented
 * override of the built-in model (credential resolution: api_key, env_key, signed-in session, XAI_API_KEY;
 * measured with grok 1.0.5, whose own docs say so). The provider is xAI, so a section that sets another
 * base_url is not read. Only that one entry is read, and the file is never written. The OAuth session in
 * auth.json is not used: its format was not measured, and no renewal command that makes no model call was found.
 */
export function readGrokKey(env: Record<string, string | undefined> = process.env, home = homedir()): string | null {
  const dir = env.GROK_HOME ? env.GROK_HOME : join(home, ".grok");
  refuseRealHomeInTests(dir);
  let text: string;
  try { text = readFileSync(join(dir, "config.toml"), "utf8"); } catch { return null; }
  let inSection = false, key: string | null = null, foreign = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    // Every line that starts with "[" is a header (also with a trailing comment, and [[array tables]]).
    if (line.startsWith("[")) {
      const header = /^\[(\[?)\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/.exec(line);
      inSection = !!header && header[1] === "" && header[2]!.replace(/\s/g, "") === "model.grok-build";
      continue;
    }
    if (!inSection) continue;
    const kv = /^([A-Za-z_]+)\s*=\s*"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/.exec(line);
    if (!kv) continue;
    if (kv[1] === "api_key") key = kv[2]!;
    if (kv[1] === "base_url" && !/^https:\/\/([a-z0-9-]+\.)*x\.ai(?:\/|$)/.test(kv[2]!)) foreign = true;
  }
  return !foreign && key !== null && KEY.test(key) ? key : null;
}

/**
 * OpenCode (measured, 1.19.6): `<XDG_DATA_HOME or ~/.local/share>/opencode/auth.json`, an object by provider id whose
 * entries are `{type: "api", key}` or `{type: "oauth", refresh, access, expires}` (`opencode auth list` shows them).
 * Only the `api` entry of the one provider id is read: `opencode` (OpenCode Zen) or `opencode-go` (the Go plan).
 * An `oauth` entry is not used: `opencode auth list` and `models` make no refresh, and no command that renews
 * without a model call was found.
 */
export function readOpenCodeKey(provider: "opencode" | "opencode-go", env: Record<string, string | undefined> = process.env, home = homedir()): string | null {
  const dir = join(env.XDG_DATA_HOME ? env.XDG_DATA_HOME : join(home, ".local", "share"), "opencode");
  refuseRealHomeInTests(dir);
  // The key may belong to a gateway: OpenCode (measured, 1.19.6 with strace and `debug config`) merges
  // `<XDG_CONFIG_HOME or ~/.config>/opencode/{config.json,opencode.json,opencode.jsonc}` and a project's own opencode.json,
  // where `provider.<id>.options.baseURL` moves the endpoint. Desktop cannot see a project's file, so a global file that
  // names any baseURL (or cannot be read) means no own key: the paste field shows.
  const configDir = join(env.XDG_CONFIG_HOME ? env.XDG_CONFIG_HOME : join(home, ".config"), "opencode");
  refuseRealHomeInTests(configDir);
  for (const name of ["config.json", "opencode.json", "opencode.jsonc"]) {
    try { if (/baseURL/i.test(readFileSync(join(configDir, name), "utf8"))) return null; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null; }
  }
  try {
    const entry = (JSON.parse(readFileSync(join(dir, "auth.json"), "utf8")) as Record<string, { type?: unknown; key?: unknown } | null>)[provider];
    return entry && entry.type === "api" && typeof entry.key === "string" && KEY.test(entry.key) ? entry.key : null;
  } catch { return null; }
}

/**
 * Pi (measured from the pinned 1.6.1 archive's own docs): `<PI_CODING_AGENT_DIR or ~/.pi/agent>/auth.json`, an object by
 * provider id whose entries are `{type: "api_key", key}` or an OAuth credential. Only the `api_key` entry of the one provider
 * id is read. A key that starts with "!" is a command Pi would run: it is never run and not read. An OAuth entry is not
 * used: Pi's login is interactive only, and no command that renews it without a model call exists.
 */
export function readPiKey(provider: string, env: Record<string, string | undefined> = process.env, home = homedir()): string | null {
  const dir = env.PI_CODING_AGENT_DIR ? env.PI_CODING_AGENT_DIR : join(home, ".pi", "agent");
  refuseRealHomeInTests(dir);
  // models.json can point a provider id at a company gateway whose key auth.json keeps under the same id: no own key then.
  try {
    const text = readFileSync(join(dir, "models.json"), "utf8");
    let moved = /baseUrl/i.test(text);
    try { const m = (JSON.parse(text) as { providers?: Record<string, { baseUrl?: unknown } | null> }).providers?.[provider]; moved = !!m && !!m.baseUrl; } catch { /* unreadable: keep the plain check */ }
    if (moved) return null;
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null; }
  try {
    const entry = (JSON.parse(readFileSync(join(dir, "auth.json"), "utf8")) as Record<string, { type?: unknown; key?: unknown; env?: unknown } | null>)[provider];
    return entry && entry.type === "api_key" && typeof entry.key === "string" && entry.env === undefined && KEY.test(entry.key) ? entry.key : null;
  } catch { return null; }
}

/**
 * Hermes Agent (measured on the pinned image's Hermes: `get_env_value`, `load_hermes_dotenv`, `get_managed_dir` run on the
 * host in a fake HOME). The ONE reader of Hermes's own key, for chats and paid jobs alike: the key is the one in
 * `<HERMES_HOME or ~/.hermes>/.env` for the provider the person's Hermes settings name (`model.provider` through Hermes's
 * aliases; none named means Nous Portal, as Hermes runs it), under the variable names Hermes reads for that provider
 * (hermesProviders.ts, Hermes's order). Nothing else of the file is read. Hermes lets a shell variable win, an
 * administrator-managed `.env` (HERMES_MANAGED_DIR, else /etc/hermes when it exists) override it after load, and treats
 * `op://...` and `${VAR}` values as references. So the file is read only when none of that can change the value: no
 * managed directory, no non-default sticky profile (`active_profile`), no `secrets:` sources in config.yaml, a
 * `model:` block that is plain, no base URL in config.yaml, `.env` or the environment for the provider, and a literal
 * value. A provider that signs in with an account, or whose key's destination Desktop cannot tell (no https endpoint of its
 * own), has no own key. Nous Portal's key is NOUS_API_KEY (its account sign-in, OAuth, is not used).
 */
export interface HermesOwn {
  /** Hermes's name for the provider its settings use ("nous" when they name none), or the name as written when unknown. */
  readonly provider: string;
  readonly label: string;
  /** `model.default`, when one plain name. */
  readonly model: string | null;
  /** The literal key, or null (none, or something that can change where it goes). */
  readonly key: string | null;
  /** The variable the key was read from, and the one that moves its endpoint (null when there is none). */
  readonly keyName: string | null;
  readonly baseUrlName: string | null;
  /** Where Hermes sends the key by default: the provider's own endpoint. */
  readonly endpoint: string;
  /** Why there is no own key when Hermes's settings (not a missing key) are the reason, in one plain line; else null. */
  readonly reason: string | null;
}

/** The lines the row and the Agent list say when Hermes's own settings stop Desktop from using its key (agentReasons.ts has the short forms). */
export { HERMES_NO_PROVIDER_LINE };
export const HERMES_UNREADABLE_LINE = "Desktop cannot read the provider settings in Hermes's config.yaml.";
export const hermesOffLine = (label: string) => `Hermes has ${label} switched off in config.yaml.`;
export const hermesOwnEndpointLine = (label: string) => `Hermes sends its ${label} key to another address set in config.yaml.`;

const NOUS_ENTRY = { label: "Nous Portal", keys: ["NOUS_API_KEY"], baseUrls: ["NOUS_INFERENCE_BASE_URL", "NOUS_BASE_URL"],
  endpoint: "https://inference-api.nousresearch.com/v1" };

export function readHermesOwn(env: Record<string, string | undefined> = process.env, home = homedir(), managedDefault = "/etc/hermes"): HermesOwn {
  const dir = env.HERMES_HOME ? env.HERMES_HOME : join(home, ".hermes");
  refuseRealHomeInTests(dir);
  let provider = "nous", model: string | null = null, unreadable = false;
  let yaml = "";
  try { yaml = readFileSync(join(dir, "config.yaml"), "utf8"); } catch { /* no config: nothing named */ }
  const named = readHermesModelLoose(yaml);
  // `model.provider: auto` is no provider named: the pinned Hermes treats it exactly like none (resolve_requested_provider).
  if (named.provider !== null && named.provider.trim().toLowerCase() === "auto") named.provider = null;
  if (named.provider !== null) {
    const id = hermesProviderId(named.provider);
    if (id === undefined) { provider = named.provider; unreadable = true; } else provider = id;
  }
  model = named.model;
  // R18-2, R19-1: no `model.provider`. The pinned Hermes then takes HERMES_INFERENCE_PROVIDER, then "auto": OpenRouter's key,
  // the first api_key provider's key (Nous Portal is an account provider, never picked from NOUS_API_KEY), a logged-in
  // account, the free tier. That is a choice only the person's Hermes can make: never an own key.
  if (named.provider === null) return { provider: "auto", label: "Hermes", model: null, key: null, keyName: null, baseUrlName: null, endpoint: "", reason: HERMES_NO_PROVIDER_LINE };
  const entry = provider === "nous" ? NOUS_ENTRY : Object.hasOwn(HERMES_PROVIDERS, provider)
    ? { label: HERMES_PROVIDERS[provider]!.label, keys: HERMES_PROVIDERS[provider]!.keys,
        baseUrls: HERMES_PROVIDERS[provider]!.baseUrl === null ? [] : [HERMES_PROVIDERS[provider]!.baseUrl!], endpoint: HERMES_PROVIDERS[provider]!.endpoint }
    : { label: provider, keys: [] as string[], baseUrls: [] as string[], endpoint: "" };
  const result = (key: string | null, keyName: string | null, reason: string | null = null): HermesOwn => ({ provider, label: entry.label, model, key, keyName,
    baseUrlName: entry.baseUrls[0] ?? null, endpoint: entry.endpoint, reason });
  const none = result(null, null);
  const signIn = provider === "nous" ? "key" : Object.hasOwn(HERMES_PROVIDERS, provider) ? HERMES_PROVIDERS[provider]!.signIn : "none";
  // Not a key provider, or no official https endpoint to say where the key goes: no own key.
  if (unreadable || signIn !== "key" || entry.keys.length === 0 || !entry.endpoint.startsWith("https://")) return none;
  // A base_url in the model block moves the key, unless it is the provider's own endpoint (what `hermes model` writes).
  if (named.bad || (named.baseUrl !== null && !ownEndpoint(named.baseUrl, entry.endpoint))) return none;
  // The endpoint variables of the environment Desktop passes move the key: not an official-endpoint key then.
  if (entry.baseUrls.some(name => (env[name] ?? "").trim())) return none;
  const managed = (env.HERMES_MANAGED_DIR ?? "").trim() || managedDefault;
  try { if (statSync(managed).isDirectory()) return none; } catch { /* no managed scope */ }
  try {
    const active = readFileSync(join(dir, "active_profile"), "utf8").trim();
    if (active && active !== "default") return none;
  } catch { /* no sticky profile */ }
  if (/^secrets\s*:/m.test(yaml)) return none;
  const values = new Map<string, string>();
  try {
    for (const raw of readFileSync(join(dir, ".env"), "utf8").split(/\r?\n/)) {
      // Hermes sends the key to the place these name: not an official-endpoint key then.
      for (const base of entry.baseUrls) if (new RegExp("^\\s*(?:export\\s+)?" + base + "\\s*=\\s*\\S").test(raw)) return none;
      const m = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(raw);
      if (m) values.set(m[1]!, m[2]!.replace(/^(["'])(.*)\1$/, "$2"));
    }
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") return none; /* no .env: no values */ }
  // R18-1: `providers:` and the legacy `custom_providers:` can give the provider in use an endpoint of its own, which Hermes
  // uses instead of the built-in one: the key in `.env` then belongs to that host. R19-2: an entry that is switched off is
  // skipped by Hermes, except the one whose key is the provider's name exactly, which Hermes refuses.
  const redirect = hermesRedirect(yaml, named.provider!, provider);
  if (redirect !== "clear") return result(null, null, redirect === "redirected" ? hermesOwnEndpointLine(entry.label)
    : redirect === "disabled" ? hermesOffLine(entry.label) : HERMES_UNREADABLE_LINE);
  // Hermes reads the first of its names that holds a value; that one must be a literal.
  const keyName = entry.keys.find(name => (values.get(name) ?? "") !== "");
  if (keyName === undefined) return none;
  const value = values.get(keyName)!;
  return KEY.test(value) ? result(value, keyName) : result(null, null);
}

/** Back-compatible: the key of the provider the person's Hermes uses (null when none can be read). */
export function readHermesKey(env: Record<string, string | undefined> = process.env, home = homedir(), managedDefault = "/etc/hermes"): string | null {
  return readHermesOwn(env, home, managedDefault).key;
}

/**
 * `model.provider` and `model.default` of config.yaml's top-level `model:` block, tolerant of anything else, plus two
 * flags: `moved` (a base_url in the block) and `bad` (a `model:` that is not alone on its line, as flow style).
 */
function readHermesModelLoose(yaml: string): { provider: string | null; model: string | null; baseUrl: string | null; bad: boolean } {
  const out = { provider: null as string | null, model: null as string | null, baseUrl: null as string | null, bad: false };
  const lines = yaml.split(/\r?\n/);
  const start = lines.findIndex(l => /^["']?model["']?\s*:/.test(l));
  if (start < 0) return out;
  if (!/^["']?model["']?\s*:\s*(#.*)?$/.test(lines[start]!)) { out.bad = true; return out; }
  let indent: number | null = null;
  for (const l of lines.slice(start + 1)) {
    if (/^\s*(#.*)?$/.test(l)) continue;
    if (/^\S/.test(l)) break;
    const depth = /^(\s*)/.exec(l)![1]!.length;
    indent ??= depth;
    if (depth !== indent) continue;
    const bu = /^\s+["']?base_url["']?\s*:\s*(.*?)\s*$/.exec(l);
    if (bu && bu[1] !== "" && !bu[1]!.startsWith("#")) {
      const raw = bu[1]!.replace(/\s+#.*$/, "");
      out.baseUrl = (/^"([^"\\]*)"$/.exec(raw) ?? /^'([^']*)'$/.exec(raw))?.[1] ?? raw;
    }
    const m = /^\s+["']?(provider|default)["']?\s*:\s*(.*?)\s*$/.exec(l);
    if (!m) continue;
    const raw = m[2]!.replace(/\s+#.*$/, "");
    const value = (/^"([^"\\]*)"$/.exec(raw) ?? /^'([^']*)'$/.exec(raw))?.[1] ?? raw;
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/.test(value)) { if (m[1] === "provider") out.bad = true; continue; }
    if (m[1] === "provider") out.provider = value; else out.model = value;
  }
  return out;
}

/** What the person's Hermes keeps, seen through the login shell's variables; null until that read succeeded or when one moves the key. */
export function hermesOwnFrom(seen: { ready: boolean; env: Record<string, string | undefined> }): HermesOwn | null {
  if (!seen.ready) return null;
  const o = readHermesOwn(seen.env);
  if (o.baseUrlName !== null && (seen.env[o.baseUrlName] ?? "").trim() !== "") return { ...o, key: null, keyName: null };
  if (o.provider === "nous" && MOVING_NAMES.hermes.some(name => (seen.env[name] ?? "").trim() !== "")) return { ...o, key: null, keyName: null };
  return o;
}

/**
 * Hermes's reader: the key of the provider the person's Hermes uses, as the saved credential of the Hermes room agent
 * (provider and model with the key, hermesJob.ts). A variable that moves that provider's endpoint means no own key.
 */
function hermesReader(shell: SellerEnv): OwnKeyReader {
  const own = (env: Record<string, string | undefined>) => readHermesOwn(env);
  const decide = (seen: { ready: boolean; env: Record<string, string | undefined> }) => {
    const o = hermesOwnFrom(seen);
    return o === null || o.key === null ? null : encodeHermesCredential(o.provider, o.model, o.key);
  };
  const now = () => own(shell.snapshot().env);
  return {
    get provider() { return now().label; },
    label: "Hermes",
    read: () => decide(shell.snapshot()),
    readAsync: async () => decide(await shell.ensure()),
    unavailable: () => { const o = hermesOwnFrom(shell.snapshot()) ?? now(); if (o.reason !== null) return o.reason; return hermesJobProfile(o.provider, o.model) === null ? hermesJobRefusal(o.provider, o.model) : null; },
    keyLabel: () => HERMES_JOB_PROVIDERS[now().provider]?.keyLabel ?? "your Hermes provider key",
    wrap: key => { const o = now(); return encodeHermesCredential(o.provider, o.model, key); },
  };
}

/** Agents that keep an API key of their own on this computer, and the provider that key is for. */
export type OwnKeyReader = { readonly provider: string; readonly label: string; read(): string | null;
  /** Hermes only: why paid jobs cannot use the provider and model the person's agent uses (no known price), else null. */
  unavailable?(): string | null;
  /** Hermes only: the words for the key the paste field asks for ("your DeepSeek API key"). */
  keyLabel?(): string;
  /** Hermes only: a pasted key, as the credential for the provider and model the person's agent uses (null: not offered). */
  wrap?(key: string): string | null;
  /** Waits for a pending read of the seller's shell (within its limit) and retries a failed one when due, then reads: the job path. */
  readAsync(): Promise<string | null> };
export type OwnKeyId = "grok" | "hermes" | "opencode" | "opencode-go" | "pi-openai" | "pi-anthropic" | "pi-opencode" | "pi-opencode-go";
/**
 * The readers see the seller's login-shell variables (Desktop's own win), once that read succeeded. Until then, and when it
 * failed, no agent whose key is in its own file has an own key. A variable that moves where the key goes means no own key.
 */
export const ownKeyReaders = (shell: SellerEnv = sellerShellEnv): Partial<Record<OwnKeyId, OwnKeyReader>> => {
  const guarded = (moving: readonly string[], read: (env: Record<string, string | undefined>) => string | null) => {
    const decide = (seen: { ready: boolean; env: Record<string, string | undefined> }) => {
      if (!seen.ready) return null;
      if (moving.some(name => (seen.env[name] ?? "").trim() !== "")) return null;
      return read(seen.env);
    };
    return { read: () => decide(shell.snapshot()), readAsync: async () => decide(await shell.ensure()) };
  };
  const pi = (provider: string, moving: readonly string[]) => guarded(moving, env => readPiKey(provider, env));
  const oc = (provider: "opencode" | "opencode-go") => guarded(MOVING_NAMES.opencode, env => readOpenCodeKey(provider, env));
  return {
    "pi-openai": { provider: "OpenAI", label: "Pi", ...pi("openai", MOVING_NAMES["pi-openai"]) },
    "pi-anthropic": { provider: "Anthropic", label: "Pi", ...pi("anthropic", MOVING_NAMES["pi-anthropic"]) },
    "pi-opencode": { provider: "OpenCode Zen", label: "Pi", ...pi("opencode", MOVING_NAMES["pi-opencode"]) },
    "pi-opencode-go": { provider: "OpenCode Go", label: "Pi", ...pi("opencode-go", MOVING_NAMES["pi-opencode"]) },
    grok: { provider: "xAI", label: "Grok Build", ...guarded(MOVING_NAMES.grok, env => readGrokKey(env)) },
    hermes: hermesReader(shell),
    opencode: { provider: "OpenCode Zen", label: "OpenCode", ...oc("opencode") },
    "opencode-go": { provider: "OpenCode Go", label: "OpenCode", ...oc("opencode-go") },
  };
};

/** A base URL is the provider's own endpoint: the same address, ignoring a closing slash and the case of scheme and host. */
export function sameEndpoint(url: string, endpoint: string): boolean {
  const norm = (v: string) => { try { const u = new URL(v.trim()); return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, "")}${u.search}`; } catch { return null; } };
  const a = norm(url), b = norm(endpoint);
  return a !== null && a === b && !/[#?]/.test(url);
}

/**
 * A model-block base_url that is the provider's own endpoint: what `hermes model` writes, or the same https host with the
 * endpoint's path minus its closing /v1 (an older form the same provider serves). Either way the key goes to that provider.
 */
export function ownEndpoint(url: string, endpoint: string): boolean {
  return sameEndpoint(url, endpoint) || (/\/v1\/?$/.test(endpoint) && sameEndpoint(url, endpoint.replace(/\/v1\/?$/, "")));
}

/** How Hermes reads a provider name in `providers:` and `custom_providers:` (hermes_cli/providers.py custom_provider_aliases). */
const hermesNorm = (value: string) => value.trim().toLowerCase().replace(/ /g, "-");
function hermesAliases(display: string, key: string): Set<string> {
  const out = new Set<string>();
  for (const value of [display, key]) {
    const raw = value.trim().toLowerCase();
    if (raw === "") continue;
    const normalized = raw.replace(/ /g, "-");
    out.add(raw); out.add(normalized); out.add(normalized.startsWith("custom:") ? normalized : `custom:${normalized}`);
    if (normalized.startsWith("custom:")) { const suffix = normalized.split(":", 2)[1] ?? ""; if (suffix) { out.add(suffix); out.add(`custom:${normalized}`); } }
  }
  return out;
}

const ENABLED_WORDS = new Set(["true", "yes", "on", "1", "false", "no", "off", "0"]);
type Fields = Record<string, string>;
const FIELDS = new Set(["name", "provider_key", "base_url", "url", "api", "key_env", "api_key_env", "enabled"]);
const scalar = (raw: string): string => {
  const v = raw.replace(/\s+#.*$/, "").trim();
  return (/^"([^"\\]*)"$/.exec(v) ?? /^'([^']*)'$/.exec(v))?.[1] ?? v;
};
/** Anything the line reader cannot be sure of: flow style, anchors, aliases, merge keys, tabs. */
const UNSAFE_LINE = /\t|(^|:\s+|-\s+)[&*]\S|^\s*(-\s+)?["']?<<["']?\s*:|:\s*[{\[]|^\s*-\s*[{\[]|^\s*[?!]|:\s*!\S/;

/**
 * Whether the person's config.yaml has an entry in `providers:` or the legacy `custom_providers:` that Hermes would use for
 * the provider in use, instead of its built-in one (pinned Hermes 0.23.2, hermes_cli/runtime_provider_custom.py
 * `_select_named_custom_provider` and `_match_new_style_provider`, `_match_legacy_custom_provider`; providers.py
 * `custom_provider_aliases`). `requested` is the name config.yaml gives (`model.provider`), the name Hermes matches
 * against; `canonical` is Hermes's own name for it. A built-in name (requested equals canonical) is claimed only by a
 * `providers:` entry whose KEY spells it, never by a display `name:` or the legacy list; any other name (an alias such as
 * kimi, or a custom name) is claimed by the key or `name:` of either block. An entry counts when it declares an
 * endpoint (`api`, `url` or `base_url`); an entry that is switched off (`enabled: false`, 0, no, off) is skipped, except the one whose key is the provider's
 * name exactly, which Hermes refuses ("disabled"). A block in a form this line reader cannot be sure of is "unreadable", as is a quoted key that is not plain.
 */
export function hermesRedirect(yaml: string, requested: string, canonical: string): "clear" | "redirected" | "disabled" | "unreadable" {
  const wanted = hermesNorm(requested);
  const shadowed = canonical === wanted;
  const lines = yaml.split(/\r?\n/);
  const exact = requested.trim().toLowerCase();
  let verdict: "clear" | "redirected" | "disabled" | "unreadable" = "clear";
  const rank = { clear: 0, redirected: 1, disabled: 2, unreadable: 3 } as const;
  const claim = (v: "redirected" | "disabled" | "unreadable") => { if (rank[v] > rank[verdict]) verdict = v; };
  for (let i = 0; i < lines.length; i += 1) {
    const top = /^(["']?)(providers|custom_providers)\1\s*:(.*)$/.exec(lines[i]!);
    if (top === null) {
      // A top-level key spelled in a way the match above misses (a quote that does not close, a flow-style document).
      if (/^["']?(?:providers|custom_providers)["']?\s*:/.test(lines[i]!) || /^\{/.test(lines[i]!)) claim("unreadable");
      continue;
    }
    const legacy = top[2] === "custom_providers";
    const rest = top[3]!.replace(/\s+#.*$/, "").trim();
    if (rest !== "" && !/^(\{\}|\[\]|null|~)$/.test(rest)) { claim("unreadable"); continue; }
    if (rest !== "") continue;
    // The block: every following line that is blank, a comment, or indented.
    const block: string[] = [];
    let j = i + 1;
    for (; j < lines.length; j += 1) {
      const l = lines[j]!;
      if (/^\s*(#.*)?$/.test(l)) continue;
      if (/^\S/.test(l) && !/^-\s/.test(l)) break;
      block.push(l);
    }
    i = j - 1;
    if (block.some(l => UNSAFE_LINE.test(l))) { claim("unreadable"); continue; }
    const entries: Array<{ key: string; fields: Fields }> = [];
    if (!legacy) {
      const first = block.length > 0 ? /^(\s*)/.exec(block[0]!)![1]!.length : 0;
      let current: { key: string; fields: Fields } | null = null, childIndent: number | null = null;
      for (const l of block) {
        const depth = /^(\s*)/.exec(l)![1]!.length;
        if (depth === first) {
          const m = /^\s*(?:"([^"\\:]+)"|'([^':]+)'|([^\s"'#:][^:#]*?))\s*:\s*(#.*)?$/.exec(l);
          if (m === null) { claim("unreadable"); current = null; continue; }
          current = { key: (m[1] ?? m[2] ?? m[3])!, fields: {} };
          entries.push(current); childIndent = null;
        } else if (current !== null && depth > first) {
          childIndent ??= depth;
          if (depth !== childIndent) continue;
          const f = /^\s+["']?([A-Za-z_]+)["']?\s*:\s*(.*?)\s*$/.exec(l);
          if (f !== null && FIELDS.has(f[1]!)) current.fields[f[1]!] = scalar(f[2]!);
        }
      }
    } else {
      let current: Fields | null = null, itemIndent = 0, fieldIndent = 0;
      for (const l of block) {
        const dash = /^(\s*)-\s+(.*)$/.exec(l);
        if (dash !== null && (current === null || dash[1]!.length <= itemIndent)) {
          const fields: Fields = {};
          current = fields; itemIndent = dash[1]!.length; fieldIndent = itemIndent + 2;
          entries.push({ key: "", fields });
          const inline = /^["']?([A-Za-z_]+)["']?\s*:\s*(.*?)\s*$/.exec(dash[2]!);
          if (inline === null) { claim("unreadable"); continue; }
          if (FIELDS.has(inline[1]!)) fields[inline[1]!] = scalar(inline[2]!);
        } else if (current !== null && /^(\s*)/.exec(l)![1]!.length === fieldIndent) {
          const f = /^\s+["']?([A-Za-z_]+)["']?\s*:\s*(.*?)\s*$/.exec(l);
          if (f !== null && FIELDS.has(f[1]!)) current[f[1]!] = scalar(f[2]!);
        }
      }
    }
    for (const { key, fields } of entries) {
      const display = fields.name ?? "";
      const endpoint = (fields.api ?? "") || (fields.url ?? "") || (fields.base_url ?? "");
      const off = /^(false|no|off|0)$/i.test(fields.enabled ?? "");
      if (!legacy) {
        // `enabled` is read like YAML and Hermes read it: true, yes, on, 1, false, no, off and 0 only. Empty, `~`, null and any
        // other value (a zero number written another way, a word) are not something this line reader will guess at.
        if (fields.enabled !== undefined && !ENABLED_WORDS.has(fields.enabled.toLowerCase())) { claim("unreadable"); continue; }
        // Hermes refuses the provider when `providers.<model.provider>` (the exact, lowercased name) is switched off ...
        if (off && key === exact) { claim("disabled"); continue; }
        // ... and otherwise skips an entry that is switched off, as if it were not there.
        if (off) continue;
        const claims = shadowed ? hermesNorm(key) === wanted : hermesAliases(display !== "" ? display : key, key).has(wanted);
        if (!claims) continue;
        if (endpoint !== "") claim("redirected");
      } else {
        if (shadowed) continue;
        if (hermesAliases(display, fields.provider_key ?? "").has(wanted) && (fields.base_url !== undefined || endpoint !== "")) claim("redirected");
      }
    }
  }
  return verdict;
}
