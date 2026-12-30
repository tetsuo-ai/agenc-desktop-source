/**
 * Hermes Agent in Desktop runs from a home of Desktop's own, never from the person's ~/.hermes (product decision, 2026-11-20).
 *
 * `hermes acp` only views a Hermes gateway, which runs the agent and its tools. The person's own gateway runs outside
 * Desktop's wall, and a second gateway on the person's settings would connect their messaging bots a second time and
 * share sign-ins whose refresh tokens work once. So Desktop keeps one Hermes home per chat under
 * `<userData>-hermes/<chat>` (beside Desktop's data, so the wall opens nothing inside it; every other agent is
 * refused the whole folder), and starts that home's gateway itself, inside the chat's wall, then `hermes acp` beside it:
 *
 *   - its config.yaml is Desktop's: the provider and the model named in the person's Hermes settings, read by name
 *     only, and nothing else, so no messaging platform starts and no OAuth sign-in exists there;
 *   - its key is the configured provider's only (HermesKeyPlan below): for a provider that is one of Desktop's
 *     (HERMES_DESKTOP_PROVIDERS), the key and the endpoint Core would use (goalProviderEnvOverrides), from Settings >
 *     Providers or Desktop's environment; for any other provider Hermes reads a key for (hermesProviders.ts, made from
 *     Hermes's own code), its key from Desktop's environment with the endpoint from that same environment. Hermes
 *     keeps a key it was given in its home's auth.json, which Desktop removes whenever the gateway stops;
 *   - its code, Python and dependencies stay the person's install (~/.hermes/hermes-agent, tools and installs), read
 *     only, but for the dependency lock and the leases Hermes takes on the generation it runs
 *     (hermes-agent pm/environments.py, hermes_cli/runtime_state.py); the home links its `installs` and `tools` there,
 *     because a 1 GB dependency environment is not rebuilt per chat.
 *
 * Measured with hermes-agent 0.23.2 on macOS 27.2 (2026-11-20): launchd refuses the job Hermes asks for from inside
 * the wall, the gateway starts as a plain process and logs "No messaging platforms enabled.", and a turn through it
 * wrote a file in the project.
 */

import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync,
  writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_OWN_VARIABLES, PROVIDER_VARIABLES } from "./agentEnvironmentNames.js";
import { createHash } from "node:crypto";
import { basename } from "node:path";
import { canonicalPath, desktopHermesRoot, desktopHermesRuntimeRoot, type PrivateHomeRules } from "./confinement.js";
import { HERMES_PROVIDER_VARIABLES, HERMES_PROVIDERS, type HermesProviderEntry } from "./hermesProviders.js";
import { hermesOffLine } from "../market/hostLogin/ownKeys.js";
import { HERMES_NO_PROVIDER_LINE, hermesProviderId, namesHermesProvider, readHermesModel, type HermesModel } from "./hermesModelConfig.js";
export { hermesProviderId, readHermesModel, type HermesModel };
import { configured, PROVIDER_ENV_GROUPS, PROVIDER_SECRET_ENV_NAMES } from "../providerEnvOverrides.js";

/** One of Desktop's providers, as a Hermes provider: which one, its key in Settings' words, and Hermes's key names. */
export interface HermesDesktopProvider {
  /** Desktop's provider (Settings > Providers, providerEnvOverrides.ts). */
  readonly desktop: string;
  /** Its name in Settings > Providers, and the article it reads with ("an Anthropic key"). */
  readonly name: string;
  readonly article: "a" | "an";
  /** A Desktop key Hermes reads under another name for the same service. */
  readonly renamed?: Readonly<Record<string, string>>;
}

/**
 * Hermes providers that are one of Desktop's own: the same service on the same host as Core's endpoint for it (agenc-core
 * runtime/src/llm/registry/provider-info.ts), so the gateway gets the key and the endpoint Core would use, under the
 * names Hermes reads. Hermes runs a Moonshot key as kimi-coding's (its "moonshot" alias), reads a Grok key as
 * XAI_API_KEY only, a QwenCloud one as DASHSCOPE_API_KEY only and a QwenCloud Token Plan one as
 * ALIBABA_TOKEN_PLAN_API_KEY only. Hermes providers that read one of these keys but send it to another host (its
 * China and Coding Plan endpoints for DashScope) are not here: Desktop's key never goes there.
 */
export const HERMES_DESKTOP_PROVIDERS: Readonly<Record<string, HermesDesktopProvider>> = {
  openrouter: { desktop: "openrouter", name: "OpenRouter", article: "an" },
  anthropic: { desktop: "anthropic", name: "Anthropic", article: "an" },
  "openai-api": { desktop: "openai", name: "OpenAI", article: "an" },
  gemini: { desktop: "gemini", name: "Google Gemini", article: "a" },
  xai: { desktop: "grok", name: "xAI Grok", article: "an", renamed: { GROK_API_KEY: "XAI_API_KEY" } },
  deepseek: { desktop: "deepseek", name: "DeepSeek", article: "a" },
  alibaba: { desktop: "qwen", name: "QwenCloud", article: "a", renamed: { QWEN_API_KEY: "DASHSCOPE_API_KEY" } },
  "alibaba-token-plan": { desktop: "qwen-token-plan", name: "QwenCloud Token Plan", article: "a",
    renamed: { QWEN_TOKEN_PLAN_API_KEY: "ALIBABA_TOKEN_PLAN_API_KEY", DASHSCOPE_TOKEN_PLAN_API_KEY: "ALIBABA_TOKEN_PLAN_API_KEY" } },
  zai: { desktop: "zai", name: "Z.AI", article: "a" },
  "kimi-coding": { desktop: "kimi", name: "Kimi (Moonshot)", article: "a", renamed: { MOONSHOT_API_KEY: "KIMI_API_KEY" } },
  minimax: { desktop: "minimax", name: "MiniMax", article: "a" },
  nvidia: { desktop: "nvidia-nim", name: "NVIDIA NIM", article: "an" },
  "ollama-cloud": { desktop: "ollama-cloud", name: "Ollama Cloud", article: "an" },
  "meta-ai": { desktop: "meta", name: "Meta", article: "a" },
};

/** The key a gateway gets for its provider, with the endpoint that key goes to; or why there is none, in plain words. */
export type HermesKeyPlan =
  | { readonly ok: true; readonly env: Readonly<Record<string, string>> }
  | { readonly ok: false; readonly reason: string };

/** Keys Core knows: they go to Hermes only the way Core would send them (HERMES_DESKTOP_PROVIDERS). */
const CORE_KEYS: ReadonlySet<string> = new Set(PROVIDER_SECRET_ENV_NAMES);

/** The row when Hermes has no key Desktop can use: plain words, no provider pushed. */
const noKey = (provider: string, alternative: string) =>
  `Hermes Agent has no ${provider} key Desktop can use. Set it up in Hermes${alternative}.`;

const CHOOSE_ANOTHER = "Choose another provider with hermes model in your terminal.";

/** "an Anthropic key": one of Desktop's keys as the Agent list asks for it. */
function keyOf(desktop: HermesDesktopProvider): string {
  return `${desktop.article} ${desktop.name} key`;
}

/**
 * Hermes's messaging platforms start from a variable under their prefix alone (gateway/platform_activation.py), so
 * none of these reaches its gateway: hermes-agent 0.23.2's plugins/platforms, and GATEWAY_ for the access settings.
 */
export const HERMES_PLATFORM_PREFIXES: readonly string[] = [
  "A2A_", "BLUEBUBBLES_", "BUZZ_", "DINGTALK_", "DISCORD_", "EMAIL_", "FEISHU_", "GATEWAY_", "GOOGLE_CHAT_", "IRC_",
  "LINE_", "MATRIX_", "MATTERMOST_", "NTFY_", "PHOTON_", "QQ_", "QQBOT_", "RAFT_", "SIGNAL_", "SIMPLEX_", "SLACK_",
  "SMS_", "TEAMS_", "TELEGRAM_", "TWILIO_", "WECOM_", "WEIXIN_", "WHATSAPP_",
];

/** The config.yaml Desktop writes into a home: the model, and an auto-started gateway that ends when idle. */
export function privateHermesConfig(model: HermesModel): string {
  return [
    "# Written by AgenC Desktop for a Hermes Agent home of its own: the model only. No messaging platform, no sign-in.",
    "model:",
    `  provider: ${JSON.stringify(model.provider)}`,
    `  default: ${JSON.stringify(model.model)}`,
    "gateway:",
    "  # Desktop starts and stops this home's gateway. One a client started on its own ends 5 s after its last client.",
    "  unmanaged_idle_exit_seconds: 5",
    "",
  ].join("\n");
}

/**
 * Hermes's own model settings for its side tasks (vision, approvals, compression): a provider, a model, a key and an
 * endpoint each, read as AUXILIARY_<TASK>_* (hermes-agent agent/auxiliary_task_config.py), so another provider's key.
 */
export const HERMES_AUXILIARY_PREFIX = "AUXILIARY_";

/**
 * The environment of a private home's gateway and viewer: Desktop's own for outside agents (outsideAgentEnv), without
 * any of the person's Hermes settings, any provider credential or endpoint (Hermes reads some Desktop does not name,
 * such as GLM_BASE_URL: hermesProviders.ts lists them all) or any messaging platform variable, then the home, its lock
 * folder, no dependency installs (they would write the person's install), and the configured provider's key.
 */
export function privateHermesEnv(agentEnv: Readonly<Record<string, string>>, home: string, runtime: string,
  keyEnv: Readonly<Record<string, string>>): Record<string, string> {
  const drop = new Set([...(AGENT_OWN_VARIABLES.hermes ?? []), ...PROVIDER_VARIABLES, ...HERMES_PROVIDER_VARIABLES]);
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(agentEnv)) {
    if (drop.has(name) || name.startsWith("HERMES_") || name.startsWith(HERMES_AUXILIARY_PREFIX)
      || HERMES_PLATFORM_PREFIXES.some(prefix => name.startsWith(prefix))) continue;
    env[name] = value;
  }
  return { ...env, ...keyEnv, HERMES_HOME: home, HERMES_GATEWAY_LOCK_DIR: join(home, "locks"), XDG_RUNTIME_DIR: runtime,
    HERMES_DISABLE_LAZY_INSTALLS: "1" };
}

export interface PrivateHermesDeps {
  /** The person's home folder. */
  readonly home: string;
  readonly userDataPath: string;
  readonly uid: number;
  /** Where the runtime folders go (desktopHermesRuntimeRoot, which the wall denies to every other agent); tests only. */
  readonly runtimeRoot?: string;
  readonly platform: NodeJS.Platform;
  /** Desktop's environment for outside agents. */
  readonly environment: () => NodeJS.ProcessEnv;
  /**
   * The key the person's own Hermes keeps for the provider its settings name (one reader for chats and paid jobs,
   * hostLogin/ownKeys.ts), or null when there is none Desktop can use. Read when a chat starts; never written to a file.
   */
  readonly hermesOwn?: () => { readonly provider: string; readonly key: string | null; readonly keyName: string | null;
    readonly baseUrlName: string | null; readonly endpoint: string; readonly reason?: string | null } | null;
  /** Names of the provider keys saved in Settings > Providers. */
  readonly savedKeyNames: () => readonly string[];
  /** One saved key, read when a chat starts. */
  readonly savedKey: (name: string) => string | undefined;
  /** The key a provider's chat gets: Core's own pairing of keys and endpoints (goalProviderEnvOverrides). */
  readonly providerEnv: (provider: string, environment: NodeJS.ProcessEnv, saved: Readonly<Record<string, string>>,
    savedNames: readonly string[]) => Record<string, string>;
  /** Whether nobody can say where a provider's key belongs: Core's config.toml cannot be read. `providerEnv` gives none then. */
  readonly endpointUnknown?: (provider: string) => boolean;
}

export type HermesReadiness =
  | { readonly ok: true; readonly model: HermesModel }
  | { readonly ok: false; readonly reason: string };

export class PrivateHermes {
  constructor(private readonly deps: PrivateHermesDeps) {}

  /** Where Desktop keeps its Hermes homes: beside its own data, never inside it. */
  root(): string {
    return desktopHermesRoot(this.deps.userDataPath);
  }

  /** A home's runtime folder: short enough for its gateway's control socket, and one per chat. */
  runtime(home: string): string {
    const chat = createHash("sha256").update(basename(home)).digest("hex").slice(0, 12);
    return join(this.#runtimeRoot(), chat);
  }

  #runtimeRoot(): string {
    return this.deps.runtimeRoot ?? desktopHermesRuntimeRoot(this.deps.uid, this.deps.platform);
  }

  /** The person's Hermes install that the homes run from (its installer's layout). */
  install(): { readonly agent: string; readonly tools: string; readonly installs: string } {
    const hermes = join(this.deps.home, ".hermes");
    return { agent: join(hermes, "hermes-agent"), tools: join(hermes, "tools"), installs: join(hermes, "installs") };
  }

  /** Whether a Hermes chat can start here, or the one plain reason it cannot. Reads names only, never a key. */
  readiness(): HermesReadiness {
    // The wall holds on Linux too (launcher.test.ts), but nobody has tried Hermes Agent itself there yet.
    if (this.deps.platform !== "darwin") return { ok: false, reason: "Hermes Agent runs in Desktop on macOS for now. Use it in your own terminal." };
    const install = this.install();
    if (![install.agent, install.tools, install.installs].every(folder => isFolder(folder))) {
      return { ok: false, reason: "Desktop runs Hermes Agent from its installer's folder (~/.hermes). Reinstall Hermes Agent with its installer." };
    }
    let text: string;
    try { text = readFileSync(join(this.deps.home, ".hermes", "config.yaml"), "utf8"); } catch { text = ""; }
    const named = readHermesModel(text);
    // No provider named: Hermes chooses for itself, and Desktop does not choose for it (R19-1).
    if (!namesHermesProvider(text)) return { ok: false, reason: HERMES_NO_PROVIDER_LINE };
    if (named === null) return { ok: false, reason: "Choose Hermes Agent's model first: run hermes model in your terminal." };
    // Hermes's own name for the provider goes into the home's config, so the gateway runs the one Desktop chose a key for.
    const model = { provider: hermesProviderId(named.provider) ?? named.provider, model: named.model };
    // Names only: a saved key counts as there, and its value is not read.
    const plan = this.#keyPlan(model, () => "saved");
    return plan.ok ? { ok: true, model } : { ok: false, reason: plan.reason };
  }

  /** The configured provider's key and endpoint for a chat that starts now: read here, never written to a file. */
  keyEnv(model: HermesModel): HermesKeyPlan {
    return this.#keyPlan(model, name => {
      try {
        const value = this.deps.savedKey(name);
        return value !== undefined && value.length > 0 ? value : undefined;
      } catch { return undefined; /* a locked or unreadable saved key counts as absent */ }
    });
  }

  /**
   * What the gateway gets for its provider: a provider that is one of Desktop's gets the key and the endpoint Core
   * would use; then a key only Hermes reads (no Desktop list names it), from Desktop's environment, with the endpoint
   * from that same environment, as Core takes a key from its launch environment. Never a sign-in, never a key Core
   * keeps for another host.
   */
  #keyPlan(model: HermesModel, savedValue: (name: string) => string | undefined): HermesKeyPlan {
    const entry = Object.hasOwn(HERMES_PROVIDERS, model.provider) ? HERMES_PROVIDERS[model.provider]! : undefined;
    if (entry === undefined || entry.signIn === "none") {
      return { ok: false, reason: `Hermes Agent uses ${entry?.label ?? model.provider} here, which Desktop has no key for. ${CHOOSE_ANOTHER}` };
    }
    if (entry.signIn === "account") {
      return { ok: false, reason: `Hermes Agent signs in to ${entry.label} with an account here, and Desktop gives it a key only. ${CHOOSE_ANOTHER}` };
    }
    // The key Hermes itself keeps for this provider comes first: one login per agent. Desktop's own key is the second source.
    const own = this.deps.hermesOwn?.() ?? null;
    if (own !== null && own.provider === model.provider && own.key !== null && own.keyName !== null && entry.keys.includes(own.keyName)) {
      // Sent only to the provider's own endpoint: Hermes's default for it, set beside the key.
      const env: Record<string, string> = { [own.keyName]: own.key };
      if (own.baseUrlName !== null) env[own.baseUrlName] = own.endpoint;
      return { ok: true, env };
    }
    // The person's Hermes has this provider switched off and refuses it: Desktop does not run it for them with another key (R20-1).
    if (own !== null && own.provider === model.provider && own.reason === hermesOffLine(entry.label)) return { ok: false, reason: own.reason };
    const environment = this.deps.environment();
    const desktop = Object.hasOwn(HERMES_DESKTOP_PROVIDERS, model.provider) ? HERMES_DESKTOP_PROVIDERS[model.provider]! : undefined;
    if (desktop !== undefined) {
      const plan = this.#coreKey(entry, desktop, environment, savedValue);
      if (plan !== undefined) return plan;
    }
    const ownNames = entry.keys.filter(name => !CORE_KEYS.has(name));
    const key = ownNames.find(name => configured(environment[name]));
    if (key !== undefined) {
      const env: Record<string, string> = { [key]: environment[key]! };
      if (entry.baseUrl !== null && configured(environment[entry.baseUrl])) env[entry.baseUrl] = environment[entry.baseUrl]!;
      return { ok: true, env };
    }
    // Hermes's own settings, not a missing key, are why its key is not used: say that (config.yaml sends it elsewhere).
    if (own !== null && own.provider === model.provider && own.reason != null) return { ok: false, reason: own.reason };
    if (desktop !== undefined) return { ok: false, reason: this.deps.endpointUnknown?.(desktop.desktop) === true
      ? `config.toml cannot be read, so AgenC does not know which server ${keyOf(desktop)} is for.`
      : noKey(entry.label, `, or add ${keyOf(desktop)} in Settings > Providers`) };
    if (ownNames.length > 0) return { ok: false, reason: noKey(entry.label, "") };
    // Every key name it reads is one Core sends to another host for one of Desktop's providers.
    return { ok: false, reason: `Hermes Agent uses ${entry.label} here, and Desktop sends ${entry.keys[0]} to ${keyOwner(entry.keys[0]!)} only. ${CHOOSE_ANOTHER}` };
  }

  /**
   * The key Core would use for one of Desktop's providers, and the endpoint Core pairs it with (goalProviderEnvOverrides:
   * a saved key never goes to an endpoint from the environment), under Hermes's names. With no endpoint set, Hermes
   * gets its own default for that provider, on the host Core uses, so Hermes sends the key nowhere else (for Z.AI it
   * would otherwise try four endpoints, two of them in China). Undefined when Core would use no key.
   */
  #coreKey(entry: HermesProviderEntry, desktop: HermesDesktopProvider, environment: NodeJS.ProcessEnv,
    savedValue: (name: string) => string | undefined): HermesKeyPlan | undefined {
    const group = PROVIDER_ENV_GROUPS.find(candidate => candidate.provider === desktop.desktop);
    if (group === undefined || entry.baseUrl === null) return undefined;
    const names = this.deps.savedKeyNames();
    const saved: Record<string, string> = {};
    for (const name of group.keys) {
      if (!names.includes(name)) continue;
      const value = savedValue(name);
      if (value !== undefined) saved[name] = value;
    }
    const core = this.deps.providerEnv(desktop.desktop, environment, saved, names);
    const hermesName = (name: string): string | undefined =>
      desktop.renamed !== undefined && Object.hasOwn(desktop.renamed, name) ? desktop.renamed[name] : entry.keys.includes(name) ? name : undefined;
    const key = group.keys.find(name => core[name] !== undefined && hermesName(name) !== undefined);
    if (key === undefined) {
      const unread = group.keys.find(name => core[name] !== undefined);
      return unread === undefined ? undefined : { ok: false,
        reason: noKey(entry.label, `, or add ${keyOf(desktop)} in Settings > Providers`) };
    }
    const base = group.baseUrls.find(name => core[name] !== undefined);
    return { ok: true, env: { [hermesName(key)!]: core[key]!, [entry.baseUrl]: base !== undefined ? core[base]! : entry.endpoint } };
  }

  /** A chat's home, made or brought up to date: 0700, Desktop's config.yaml, and the links to the person's install. */
  prepareHome(chat: string, model: HermesModel): string {
    const root = this.root();
    mkdirSync(root, { recursive: true, mode: 0o700 });
    chmodSync(root, 0o700);
    const home = join(root, homeName(chat));
    mkdirSync(home, { recursive: true, mode: 0o700 });
    chmodSync(home, 0o700);
    mkdirSync(join(home, "locks"), { recursive: true, mode: 0o700 });
    const config = join(home, "config.yaml");
    const content = privateHermesConfig(model);
    if (readOrNull(config) !== content) {
      const next = join(home, `.config.yaml.${process.pid}.tmp`);
      writeFileSync(next, content, { mode: 0o600 });
      renameSync(next, config);
    }
    const install = this.install();
    link(join(home, "installs"), install.installs);
    link(join(home, "tools"), install.tools);
    this.endRun(home);
    // Its runtime folder, under /tmp: this user's own and no one else's, or Hermes would fall back to the shared one.
    privateFolder(this.#runtimeRoot(), this.deps.uid);
    privateFolder(this.runtime(home), this.deps.uid);
    return home;
  }

  /** Whether the gateway Desktop started for this home has opened its control socket (or its pointer to one). */
  gatewayReady(home: string): boolean {
    if (isSocket(join(home, "gateway.sock"))) return true;
    try {
      const pointed = readFileSync(join(home, "gateway.sock.path"), "utf8").trim();
      return pointed.startsWith(`${this.runtime(home)}/`) && isSocket(pointed);
    } catch { return false; }
  }

  /** What the wall lets a home's Hermes do: its home, and its install read-only but for the locks Hermes takes there. */
  wall(home: string): PrivateHomeRules {
    const install = this.install();
    const installs = canonicalPath(install.installs).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return {
      home: canonicalPath(home),
      runtime: this.runtime(home),
      installRead: [install.agent, install.tools, install.installs].map(folder => canonicalPath(folder)),
      installLocks: [`^${installs}/[0-9a-f]+/\\.install\\.lock$`, `^${installs}/[0-9a-f]+/environments/[0-9a-f]+/\\.leases(/|$)`],
    };
  }

  /**
   * After a gateway stops: the key Hermes kept from its environment (auth.json's credential pool) and a launch file
   * Hermes writes before launchd refuses it (logs/.<label>.plist, which holds its environment) leave the home.
   */
  endRun(home: string): void {
    rmSync(join(home, "auth.json"), { force: true });
    rmSync(join(home, ".env"), { force: true });
    // A socket, or a pointer to one, a stopped gateway left would read as one already there to the next viewer.
    rmSync(join(home, "gateway.sock"), { force: true });
    rmSync(join(home, "gateway.sock.path"), { force: true });
    rmSync(this.runtime(home), { recursive: true, force: true });
    let logs: string[] = [];
    try { logs = readdirSync(join(home, "logs")); } catch { /* none yet */ }
    for (const name of logs) {
      if (name.startsWith(".com.nousresearch.hermes.") && name.endsWith(".plist")) rmSync(join(home, "logs", name), { force: true });
    }
  }

  /**
   * At Desktop's start: what a gateway kept when Desktop ended without its teardown (a crash: the gateway's shell ends
   * it then, but nothing removes the key Hermes kept in the home) goes from every home.
   */
  sweep(): void {
    let names: string[] = [];
    try { names = readdirSync(this.root()); } catch { return; }
    for (const name of names) {
      const home = join(this.root(), name);
      try {
        if (/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(name) && lstatSync(home).isDirectory()) this.endRun(home);
      } catch { /* gone meanwhile */ }
    }
  }

  /** A deleted chat's home goes with it (its links are removed, never followed). */
  removeHome(chat: string): void {
    rmSync(join(this.root(), homeName(chat)), { recursive: true, force: true });
  }
}

/** Which of Desktop's providers a key name is Core's key for, in Settings' words. */
function keyOwner(name: string): string {
  const group = PROVIDER_ENV_GROUPS.find(candidate => candidate.keys.includes(name) && !candidate.sharedKeys?.includes(name));
  const desktop = Object.values(HERMES_DESKTOP_PROVIDERS).find(provider => provider.desktop === group?.provider);
  return desktop?.name ?? group?.provider ?? "another provider";
}

/** A chat id as a folder name: Desktop's ids are plain; anything else is refused. */
function homeName(chat: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(chat)) throw new Error("Invalid chat for a Hermes Agent home.");
  return chat;
}

function isSocket(path: string): boolean {
  try { return lstatSync(path).isSocket(); } catch { return false; }
}

/** A folder only `uid` reaches (0700, its own, no link), made if missing; anything else there is refused. */
function privateFolder(path: string, uid: number): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const info = lstatSync(path);
  if (!info.isDirectory() || info.uid !== uid) throw new Error("Desktop could not make a private folder for Hermes Agent.");
  if ((info.mode & 0o077) !== 0) chmodSync(path, 0o700);
}

function isFolder(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

function readOrNull(path: string): string | null {
  try { return readFileSync(path, "utf8"); } catch { return null; }
}

/** A link at `path` to `target`, replacing whatever else is there. */
function link(path: string, target: string): void {
  try {
    if (lstatSync(path).isSymbolicLink() && readlinkSync(path) === target) return;
    rmSync(path, { recursive: true, force: true });
  } catch { /* not there yet */ }
  symlinkSync(target, path);
}

