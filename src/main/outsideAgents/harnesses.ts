/**
 * The outside agents a person can bring to Market: their own installed
 * Claude Code or Codex CLI, with their own login, unmodified.
 *
 * Each launch adds exactly one MCP server, the Market bridge, using only
 * each CLI's documented options (checked against Claude Code 2.1.321 and
 * codex-cli 0.162.1 `--help`, and their public docs):
 *
 *   Claude Code: `--mcp-config <file>` (a stdio server; `${VAR}` in `env`
 *   is expanded from Claude Code's own environment) and
 *   `--append-system-prompt <text>` for the Market instructions.
 *
 *   Codex: `-c mcp_servers.<id>.command|args|env|env_vars=...` (`env_vars`
 *   forwards the named variables from Codex's environment) and
 *   `-c developer_instructions=...` for the Market instructions.
 *
 * Nothing secret is ever in what this file builds: the bridge's socket and
 * bearer travel only in the CLI's environment, by name here.
 */

import { PI_MARKET_INSTRUCTIONS } from "./chat/piMarket.js";
import { execFile } from "node:child_process";
import { sealedForMessages } from "../market/marketSecrets.js";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { promisify } from "node:util";
import { findOnPath } from "../../shared/commandLaunch.js";
import { BRIDGE_SERVER_NAME, DSH_HARNESS, isCustomAgentId } from "../../shared/outsideAgents.js";

const execFileAsync = promisify(execFile);

export type HarnessId = import("../../shared/outsideAgents.js").OutsideAgentId;

/** How Desktop drives the agent in a chat. */
export type ChatRoute = "stream-json" | "app-server" | "acp" | "rpc";

export interface HarnessSpec {
  readonly id: HarnessId;
  /** What the person sees, and the wallet agent's name. */
  readonly label: string;
  /** The executable looked up on PATH. */
  readonly binary: string;
  /** The wallet agent's scope: one agent per harness. */
  readonly scope: string;
  /** This CLI's own config folders under the home folder: it keeps them. */
  readonly ownHome: readonly string[];
  /**
   * Its own sign-in can live in the macOS login Keychain, so the wall leaves the keychain files readable for it.
   * For every other agent they are denied, and with them every keychain prompt (macOS raises one for a program an
   * item does not trust, asking for the login password), which no other wall rule can stop.
   */
  readonly keychain?: true;
  /**
   * Sockets in its own folders (relative to the home folder) through which it would hand its work to a program of
   * its own that runs outside Desktop's wall, such as a daemon the person started. The wall refuses them, so what the
   * agent runs stays inside it.
   */
  readonly outsideSockets?: readonly string[];
  /**
   * Sockets in its own folders through which it hands its work to a shared process of its own when its own config says
   * so (Grok Build's leader, `[cli] use_leader`). One the person started runs outside the wall, so the wall refuses these
   * too, and its chats start with its documented switch for a local agent.
   */
  readonly sharedSockets?: readonly string[];
  /**
   * Where Desktop's wall lets it write. "project": the project, its own
   * folders and a private /tmp only, because its own command sandbox cannot
   * run inside Desktop's (a sandbox cannot be nested: on Ubuntu, AppArmor's
   * bwrap-userns-restrict forbids it), so Desktop's wall stands in for it.
   * "everywhere": everything but the denied paths; the CLI asks before it runs
   * a command, as it does outside Desktop.
   */
  readonly writes: "everywhere" | "project";
  /**
   * What a project-only wall also leaves writable under the home folder for a CLI whose own wall is
   * "everywhere", when it runs without asking (Claude Code's bypass mode): folders of its own beside
   * `ownHome` (caches, its own install), and file name prefixes for a file it saves through siblings
   * (a lock, a temporary copy renamed over it). macOS matches a prefix; Linux keeps only existing paths.
   */
  readonly projectWallWrites?: { readonly folders: readonly string[]; readonly prefixes: readonly string[] };
  readonly route: ChatRoute;
  /** ACP agents: the arguments that start the agent's ACP mode (from its own help). */
  readonly acpArgs?: readonly string[];
  /**
   * ACP agents whose ACP mode documents an option that lets every step run without asking: the arguments that
   * start that mode with it, from the agent's own help. A chat on Desktop's Bypass starts with these, still inside
   * Desktop's wall, and a new choice starts the agent again. Absent: no such launch option.
   */
  readonly acpBypassArgs?: readonly string[];
  /**
   * ACP agents whose sessions take the permission choice as the session option its docs name `_meta.yoloMode`, on
   * session/new, session/load and session/resume: true on Bypass, false on Ask, which makes the agent ask even where
   * its own settings say always-approve. A new choice switches the running session through session/resume; no restart.
   */
  readonly acpYoloMode?: boolean;
  /**
   * ACP agents: the arguments that open a saved conversation in the agent's
   * own screen, from its own help. `{id}` is the conversation id.
   */
  readonly resumeScreen?: readonly string[];
}

import { OUTSIDE_AGENT_SCOPE_PREFIX } from "../../shared/market.js";
export { OUTSIDE_AGENT_SCOPE_PREFIX };

export const HARNESSES: Record<HarnessId, HarnessSpec> = {
  // Its login is an item of the macOS login Keychain (a keychain rule turns it into "Not logged in", measured 2026-11-17).
  // Its bypass mode asks no one, so it runs inside the project-only wall (launcher.ts). Measured on 2.1.327
  // (2026-11-18) under that wall: it saves ~/.claude.json through ~/.claude.json.lock and ~/.claude.json.tmp.<pid>.<n>,
  // writes its MCP logs under ~/Library/Caches/claude-cli-nodejs, and the native install updates itself in
  // ~/.local/share/claude and ~/.local/state/claude.
  "claude-code": { id: "claude-code", label: "Claude Code", binary: "claude",
    scope: `${OUTSIDE_AGENT_SCOPE_PREFIX}claude-code`, ownHome: [".claude", ".claude.json", ".config/claude"], keychain: true, writes: "everywhere",
    projectWallWrites: { folders: ["Library/Caches/claude-cli-nodejs", ".cache/claude", ".local/share/claude", ".local/state/claude"],
      prefixes: [".claude.json"] },
    route: "stream-json" },
  // Its cli_auth_credentials_store "keyring" or "auto" keeps its login in the keychain (codex-cli 0.167.1 config docs).
  codex: { id: "codex", label: "Codex", binary: "codex",
    scope: `${OUTSIDE_AGENT_SCOPE_PREFIX}codex`, ownHome: [".codex"], keychain: true, writes: "project", route: "app-server" },
  // ACP agents (checked 2026-11-17 on this PC: each agent's --help, and the handshakes in chat/fixtures/acp-*.jsonl).
  // Their own folders are where their help and docs say they keep config, sessions and logins. Desktop's wall
  // keeps their writes to the project, those folders and a private /tmp; each still asks before a step under
  // its own rules, and those asks come to Desktop's card.
  // Ask and Bypass, checked on this Mac 2026-11-19 (Grok Build 1.0.89, Antigravity CLI 1.4.12; neither ACP mode offers
  // a mode). Grok Build's agent mode docs (~/.grok/docs/user-guide/15-agent-mode.md, "Session _meta options") name
  // `_meta.yoloMode` on session/new, session/load and session/resume. Measured with its config set to always-approve:
  // false on session/new or session/resume makes it ask before a write, and session/resume or session/load with the
  // other value switches a running session both ways. Its `agent --always-approve` launch option can only turn asking
  // off, so it is not used. `agy acp --help` documents --dangerously-skip-permissions ("Auto-approve all tool
  // permission requests"); agy's --mode (accept-edits, auto, plan) is not an `acp` option.
  // `grok agent --help` (1.0.5, 2026-11-20): --no-leader "Start a new agent even when config enables leader mode"; a
  // leader is reached through ~/.grok/leader.sock.
  grok: { id: "grok", label: "Grok Build", binary: "grok", scope: `${OUTSIDE_AGENT_SCOPE_PREFIX}grok`,
    ownHome: [".grok"], sharedSockets: [".grok/leader.sock"], writes: "project", route: "acp", acpArgs: ["agent", "--no-leader", "stdio"], acpYoloMode: true,
    resumeScreen: ["--resume", "{id}"] },
  // agy 1.4.12 keeps its sign-in token in the keychain when it can (its binary: "Failed to persist token to keyring").
  antigravity: { id: "antigravity", label: "Antigravity CLI", binary: "agy", scope: `${OUTSIDE_AGENT_SCOPE_PREFIX}antigravity`,
    ownHome: [".gemini", ".antigravity"], keychain: true, writes: "project", route: "acp", acpArgs: ["acp"],
    acpBypassArgs: ["acp", "--dangerously-skip-permissions"], resumeScreen: ["--conversation", "{id}"] },
  // Before 0.33 its ACP switch was `--experimental-acp` (geminiAcpArgs picks by the version it reports).
  gemini: { id: "gemini", label: "Gemini CLI", binary: "gemini", scope: `${OUTSIDE_AGENT_SCOPE_PREFIX}gemini`,
    ownHome: [".gemini"], writes: "project", route: "acp", acpArgs: ["--acp"], resumeScreen: ["--resume", "{id}"] },
  opencode: { id: "opencode", label: "OpenCode", binary: "opencode", scope: `${OUTSIDE_AGENT_SCOPE_PREFIX}opencode`,
    ownHome: [".config/opencode", ".local/share/opencode", ".local/state/opencode", ".cache/opencode"], writes: "project",
    route: "acp", acpArgs: ["acp"], resumeScreen: ["--session", "{id}"] },
  // `hermes acp` is only a viewer: its agent, tools and MCP servers run in the Hermes gateway daemon it reaches through
  // ~/.hermes/gateway.sock (hermes-agent acp_adapter/entry.py, 0.23.2). A gateway the person started runs outside the
  // wall, so every command of a Hermes chat ran there (measured 2026-11-19: a dialog opened, an app started).
  // Desktop starts both processes inside the wall with a chat-specific
  // HERMES_HOME, socket and model config (privateHermes.ts).
  hermes: { id: "hermes", label: "Hermes Agent", binary: "hermes", scope: `${OUTSIDE_AGENT_SCOPE_PREFIX}hermes`,
    ownHome: [".hermes"], outsideSockets: [".hermes/gateway.sock"], writes: "project", route: "acp", acpArgs: ["acp"],
    resumeScreen: ["--resume", "{id}"] },
  // Pi's RPC mode (its docs/rpc.md): JSON records on stdio. It asks no one before a tool call, so Desktop's wall is
  // the boundary; `--no-approve` keeps a project's own Pi resources unloaded. Needs Pi 0.99 or later.
  pi: { id: "pi", label: "Pi", binary: "pi", scope: `${OUTSIDE_AGENT_SCOPE_PREFIX}pi`,
    ownHome: [".pi"], writes: "project", route: "rpc", resumeScreen: ["--session", "{id}"] },
  // @deepseek-ai/dsh 0.2.2-rc.5, 0.3.0-rc.1 and 0.3.0-rc.2: dsh acp --help and the recorded handshakes.
  // Both npm latest and next resolved to 0.3.0-rc.2 on 2026-12-15.
  // No ACP bypass flag, yolo metadata or terminal resume command. Permissions are a profile preset.
  dsh: { ...DSH_HARNESS, scope: OUTSIDE_AGENT_SCOPE_PREFIX + DSH_HARNESS.id, writes: "project" },
};

// A Mac sign-in may need the login Keychain. Its Safe Storage key
// alone is harmless behind the wall. A direct unlock item is not.
// No equivalent proof for custom agents or Windows.
export function messagesWall(agent: unknown, platform: NodeJS.Platform, profile: string) {
  return isHarnessId(agent) && !isCustomAgentId(agent) && (platform === "linux" ||
    (platform === "darwin" && (!HARNESSES[agent].keychain || sealedForMessages(profile))));
}

export function isHarnessId(value: unknown): value is HarnessId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(HARNESSES, value);
}

/**
 * Gemini CLI's ACP switch for the version it reported. Its 0.33.0 renamed
 * `--experimental-acp` to `--acp` (its pull request 21171, also in
 * 0.33.0-preview.3), and 0.68.0 still takes the old name, deprecated. An older
 * Gemini CLI (0.29.3 on this Mac) refuses `--acp` with its usage text, so it
 * gets the old name, and so do the 0.33 and 0.34 previews and nightlies, some of
 * which lack the new one. A version that cannot be read gets the new name.
 */
export function geminiAcpArgs(version: string | null): string[] {
  const match = /(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?/.exec(version ?? "");
  if (match === null) return ["--acp"];
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const old = major === 0 && (minor < 33 || (minor <= 34 && match[4] !== undefined));
  return old ? ["--experimental-acp"] : ["--acp"];
}

/** The ACP route's arguments: the agent's ACP mode. The bridge goes in session/new instead of argv. */
export function isAcpHarness(id: HarnessId): boolean {
  return HARNESSES[id].route === "acp";
}

/** The name the bridge is registered under in each CLI. */
export { BRIDGE_SERVER_NAME };
/** The environment variables that carry the bridge's socket and bearer. */
export const BRIDGE_SOCKET_ENV = "AGENC_MARKET_BRIDGE_SOCKET";
export const BRIDGE_TOKEN_ENV = "AGENC_MARKET_BRIDGE_TOKEN";
/**
 * Claude Code in a chat: the second server, for its permission prompt tool. It
 * runs the same bridge script, with this bearer handed to it under the
 * bridge's own variable name, so the Market server and its seven tools stay as
 * they are.
 */
export const PERMISSION_SERVER_NAME = "agenc_desktop";
export const PERMISSION_TOKEN_ENV = "AGENC_PERMISSION_BRIDGE_TOKEN";
export const PERMISSION_PROMPT_TOOL_NAME = `mcp__${PERMISSION_SERVER_NAME}__permission_prompt`;

/** The names one Claude Code chat launch gives Desktop's two servers. */
export interface ChatServerNames {
  readonly market: string;
  readonly permission: string;
}

/**
 * New names for one Claude Code chat launch (money review item 13). Desktop
 * answers a Market tool's ask by its name, and Claude Code also loads the
 * project's `.mcp.json` and the person's own servers, so a fixed name could be
 * a project's server. `--strict-mcp-config` would close that too, but it drops
 * every server of the person's, which their chats use today. A random suffix
 * keeps those working and leaves no name a project can know in advance; the
 * readable start keeps the instructions' "agenc_market tools" true.
 */
export function chatServerNames(random: (bytes: number) => string = (bytes) => randomBytes(bytes).toString("hex")): ChatServerNames {
  const suffix = random(8);
  return { market: `${BRIDGE_SERVER_NAME}_${suffix}`, permission: `${PERMISSION_SERVER_NAME}_${suffix}` };
}

export interface HarnessDetection {
  readonly id: HarnessId;
  readonly label: string;
  readonly installed: boolean;
  readonly path: string | null;
  readonly version: string | null;
}

/** dsh can resolve arbitrary provider references from its environment. Its version check
 * only needs the operating system basics. The launcher adds its own documented settings. */
export function dshSystemEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const result: Record<string, string> = {};
  for (const name of ["PATH", "Path", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TERM",
    "TMPDIR", "TEMP", "TMP", "SystemRoot", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "PATHEXT"]) {
    if (env[name] !== undefined) result[name] = env[name]!;
  }
  return result;
}

/** Find the CLI on PATH and ask its version. Never runs anything else. */
export async function detectHarness(id: HarnessId, env: NodeJS.ProcessEnv,
  run: (file: string, args: string[]) => Promise<string> = async (file, args) =>
    (await execFileAsync(file, args, { timeout: 10_000, env: id === "dsh" ? dshSystemEnv(env) : env })).stdout): Promise<HarnessDetection> {
  const spec = HARNESSES[id];
  const path = findOnPath(spec.binary, env);
  if (path === null) return { id, label: spec.label, installed: false, path: null, version: null };
  // A user-supplied program only runs inside the chat's confinement, including its first invocation.
  if (id.startsWith("acp:")) return { id, label: spec.label, installed: true, path, version: null };
  let version: string | null = null;
  try {
    version = (await run(path, ["--version"])).trim().split("\n")[0]?.slice(0, 80) ?? null;
  } catch { /* installed but did not answer: still offered, without a version */ }
  return { id, label: spec.label, installed: true, path, version };
}

/** How the bridge is started: a Node runtime and the script, plus non-secret env. */
export interface BridgeCommand {
  readonly command: string;
  readonly args: readonly string[];
  /** Variables the bridge needs besides the socket and bearer (e.g. LD_LIBRARY_PATH). Never secret. */
  readonly env: Readonly<Record<string, string>>;
}

export interface HarnessLaunch {
  readonly file: string;
  readonly args: readonly string[];
  /** Files to write into the private config folder (0600), by name. Never secret. */
  readonly files: ReadonlyArray<{ readonly name: string; readonly content: string }>;
}

/** A TOML basic string. */
function tomlString(value: string): string {
  return JSON.stringify(value);
}

function tomlArray(values: readonly string[]): string {
  return `[${values.map(tomlString).join(", ")}]`;
}

function tomlInlineTable(values: Readonly<Record<string, string>>): string {
  return `{ ${Object.entries(values).map(([key, value]) => `${key} = ${tomlString(value)}`).join(", ")} }`;
}

/** The command line for one harness, with the bridge as its one added MCP server. */
export function buildHarnessLaunch(id: HarnessId, options: {
  readonly cliPath: string;
  readonly bridge: BridgeCommand;
  /** The private config folder (0700); files listed in `files` are written there. */
  readonly configDir: string;
  readonly instructions: string;
  /**
   * Desktop's wall is around it. Codex then runs its commands without its
   * own sandbox (`--sandbox danger-full-access`, which its help says is for
   * environments that are externally sandboxed), since that one cannot start
   * inside Desktop's.
   */
  readonly externallySandboxed?: boolean;
  /** Claude Code only: add Desktop's permission prompt server and point `--permission-prompt-tool` at it. */
  readonly permissionPrompt?: boolean;
  readonly chatPlan?: boolean;
  /**
   * Claude Code only: the names this launch gives its two servers (`chatServerNames`). A chat allows Market tools
   * by name, so the names are new for every launch and a project's own `.mcp.json` cannot take them.
   */
  readonly serverNames?: ChatServerNames;
  /**
   * Codex chats only: `-c` settings that let this launch's own Market server run its Market tools without Codex's
   * own ask (`codexMarketToolApprovals`, marketToolAsk.ts), so the Market card is the one approval.
   */
  readonly marketToolApprovals?: readonly string[];
}): HarnessLaunch {
  const { bridge } = options;
  const marketServer = options.serverNames?.market ?? BRIDGE_SERVER_NAME;
  const permissionServer = options.serverNames?.permission ?? PERMISSION_SERVER_NAME;
  // An ACP agent gets the bridge in session/new (see acpMcpServers), not on its command line. Pi reaches Market
  // only when the person connected it in Market (its own mcp.json): it has no per-run server option.
  if (isAcpHarness(id)) return { file: options.cliPath, args: [], files: [] };
  // Pi: Desktop's instructions, and that Market actions go through Market only, even when it has no Market tools (piMarket.ts).
  if (id === "pi") return { file: options.cliPath, args: ["--append-system-prompt", `${options.instructions} ${PI_MARKET_INSTRUCTIONS}`], files: [] };
  if (id === "claude-code") {
    const configName = "agenc-market-mcp.json";
    const config = {
      mcpServers: {
        [marketServer]: {
          type: "stdio",
          command: bridge.command,
          args: [...bridge.args],
          env: {
            ...bridge.env,
            // Expanded by Claude Code from its own environment: the file names them, never holds them.
            [BRIDGE_SOCKET_ENV]: `\${${BRIDGE_SOCKET_ENV}}`,
            [BRIDGE_TOKEN_ENV]: `\${${BRIDGE_TOKEN_ENV}}`,
          },
        },
        ...(options.permissionPrompt === true ? {
          [permissionServer]: {
            type: "stdio",
            command: bridge.command,
            args: [...bridge.args],
            env: {
              ...bridge.env,
              [BRIDGE_SOCKET_ENV]: `\${${BRIDGE_SOCKET_ENV}}`,
              [BRIDGE_TOKEN_ENV]: `\${${PERMISSION_TOKEN_ENV}}`,
            },
          },
        } : {}),
      },
    };
    return {
      file: options.cliPath,
      args: ["--mcp-config", join(options.configDir, configName), "--append-system-prompt", options.instructions,
        ...(options.permissionPrompt === true ? ["--permission-prompt-tool", `mcp__${permissionServer}__permission_prompt`] : [])],
      files: [{ name: configName, content: `${JSON.stringify(config, null, 2)}\n` }],
    };
  }
  const key = `mcp_servers.${BRIDGE_SERVER_NAME}`;
  return {
    file: options.cliPath,
    args: [
      "-c", `${key}.command=${tomlString(bridge.command)}`,
      "-c", `${key}.args=${tomlArray(bridge.args)}`,
      ...(Object.keys(bridge.env).length > 0 ? ["-c", `${key}.env=${tomlInlineTable(bridge.env)}`] : []),
      "-c", `${key}.env_vars=${tomlArray([BRIDGE_SOCKET_ENV, BRIDGE_TOKEN_ENV])}`,
      ...(options.marketToolApprovals ?? []),
      ...(options.chatPlan ? [
        "-c", `mcp_servers.agenc_plan.command=${tomlString(bridge.command)}`,
        "-c", `mcp_servers.agenc_plan.args=${tomlArray([...bridge.args, "--chat-plan"])}`,
        "-c", `mcp_servers.agenc_plan.env=${tomlInlineTable(bridge.env)}`,
        "-c", 'mcp_servers.agenc_plan.tools.update_plan.approval_mode="approve"',
      ] : []),
      "-c", `developer_instructions=${tomlString(options.chatPlan
        ? options.instructions + " When asked to make or track a plan, use agenc_plan.update_plan to show it in this chat."
          // Only where Codex's own sandbox runs: inside Desktop's wall there is no read-only workspace (codexEngine.ts).
          + (options.externallySandboxed === true ? "" : " In a read-only workspace with on-request approval, request permission for the edit using exec_command with sandbox_permissions=require_escalated. Describe the file and change in the justification.")
        : options.instructions)}`,
      // Nor can it update itself there: its "Update now" runs npm install -g, which the wall refuses. Its own setting
      // for updates managed elsewhere keeps that prompt out of its screen (codex-cli 0.167.1 config schema).
      ...(options.externallySandboxed === true ? ["-c", "check_for_update_on_startup=false", "--sandbox", "danger-full-access"] : []),
    ],
    files: [],
  };
}

/** Extra arguments for a one-shot, non-interactive run (used by the live check). */
export function oneShotArgs(id: HarnessId, prompt: string): string[] {
  return id === "claude-code"
    ? ["-p", prompt, "--allowedTools", `mcp__${BRIDGE_SERVER_NAME}__market_find`]
    // Codex applies a `-c` given after `exec` as a layer of its own, where a
    // server with only a tool setting has no transport: keep it before `exec`.
    : ["-c", `mcp_servers.${BRIDGE_SERVER_NAME}.tools.market_find.approval_mode="approve"`, "exec", "--skip-git-repo-check", prompt];
}

/**
 * Arguments for a chat, after the launch arguments: Claude Code's headless
 * stream-json mode (one process per chat, `--resume` to continue a session),
 * or Codex's app server.
 */
export function chatArgs(id: HarnessId, options: {
  /** Claude Code: `--permission-mode`. An ACP agent: its `acpBypassArgs` for bypassPermissions, where it has them. */
  readonly permissionMode?: "default" | "acceptEdits" | "plan" | "bypassPermissions";
  readonly resume?: string | null;
  /** Claude Code, rollback: resume only up to this message, as a new session. */
  readonly resumeAt?: string | null;
  /** Claude Code: `--model` and `--effort` for this process. Codex takes them on each turn/start instead. */
  readonly model?: string | null;
  readonly effort?: string | null;
  /** Claude Code: fast mode for this process only, the opt-in its fast mode docs give for `-p`. Nothing is saved. */
  readonly fast?: boolean;
  /** Claude Code: Desktop's wall is around it, so its own command sandbox is off for this run (see claudeSettings). */
  readonly walled?: boolean;
  /** ACP agents: the version the CLI reported (`--version`), for a CLI whose ACP switch changed name. */
  readonly version?: string | null;
  /**
   * Claude Code: leave out what the project brings (projectSettings.ts), its MCP servers too where it has some. Only
   * the person's own settings are read then, and with "servers" only the MCP servers of this launch.
   */
  readonly withoutProject?: "settings" | "servers" | null;
} = {}): string[] {
  if (id === "claude-code") {
    const resume = options.resume ?? null;
    if (resume !== null && !/^[A-Za-z0-9-]{8,80}$/.test(resume)) throw new Error("Invalid Claude Code session id.");
    const model = cliName(options.model);
    const effort = cliName(options.effort);
    const resumeAt = options.resumeAt ?? null;
    if (resumeAt !== null && (resume === null || !/^[A-Za-z0-9-]{8,80}$/.test(resumeAt))) throw new Error("Invalid Claude Code message id.");
    return ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
      ...(options.permissionMode ? ["--permission-mode", options.permissionMode] : []),
      ...(resume !== null ? ["--resume", resume] : []),
      // The SDK's resumeSessionAt (hidden in --help on 2.1.321): keep the session up to that message, in a new session.
      ...(resumeAt !== null ? ["--resume-session-at", resumeAt, "--fork-session"] : []),
      ...(model !== null ? ["--model", model] : []), ...(effort !== null ? ["--effort", effort] : []),
      ...claudeSettings(options),
      ...(options.withoutProject != null ? ["--setting-sources", "user"] : []),
      ...(options.withoutProject === "servers" ? ["--strict-mcp-config"] : [])];
  }
  if (id === "gemini") return geminiAcpArgs(options.version ?? null);
  if (isAcpHarness(id)) {
    // Bypass only through the option the agent's ACP mode documents; any other choice, or none, starts it plainly.
    const spec = HARNESSES[id];
    return [...(options.permissionMode === "bypassPermissions" && spec.acpBypassArgs ? spec.acpBypassArgs : spec.acpArgs ?? [])];
  }
  if (id === "pi") {
    const resume = options.resume ?? null;
    if (resume !== null && !ACP_SESSION_ID.test(resume)) throw new Error("Invalid Pi session id.");
    return ["--mode", "rpc", "--no-approve", ...(resume !== null ? ["--session", resume] : [])];
  }
  return ["app-server"];
}

/**
 * Claude Code's one `--settings` for a run, which its docs place above the
 * person's user and project settings for that session only (nothing is saved):
 * fast mode when picked, and its own command sandbox off inside Desktop's wall.
 * macOS refuses a sandbox inside a sandbox, so with a project's
 * `sandbox.enabled` every command failed there ("sandbox_apply: Operation not
 * permitted", exit 71). On Linux with restricted user namespaces, the outer
 * bubblewrap starts but Claude Code 2.1.321 cannot create the inner namespace.
 * Desktop's wall stands in for it, and Claude Code asks before an unsandboxed command.
 */
function claudeSettings(options: { readonly fast?: boolean; readonly walled?: boolean }): string[] {
  const settings = { ...(options.fast === true ? { fastMode: true } : {}), ...(options.walled === true ? { sandbox: { enabled: false } } : {}) };
  return Object.keys(settings).length > 0 ? ["--settings", JSON.stringify(settings)] : [];
}

/** An ACP conversation id handed to argv: plain, never an option. */
const ACP_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{3,127}$/;

/**
 * The Market bridge as an ACP stdio MCP server for session/new. Its socket
 * and bearer go in the server's env entries, over the agent's stdin: never
 * argv, never a file Desktop writes. The bearer is this process's own and is
 * revoked when it ends, so a copy the agent keeps with its session is dead.
 */
export function acpMcpServers(bridge: BridgeCommand, socketPath: string, token: string): {
  name: string; command: string; args: string[]; env: { name: string; value: string }[];
}[] {
  return [{
    name: BRIDGE_SERVER_NAME, command: bridge.command, args: [...bridge.args],
    env: [...Object.entries(bridge.env).map(([name, value]) => ({ name, value })),
      { name: BRIDGE_SOCKET_ENV, value: socketPath }, { name: BRIDGE_TOKEN_ENV, value: token }],
  }];
}

/**
 * Arguments that open an existing conversation in the CLI's own full screen,
 * after the launch arguments, with the chat's model and effort when picked:
 *
 *   Claude Code: `--resume <session id> [--model <m>] [--effort <e>]`
 *   Codex: `[-c model="<m>"] [-c model_reasoning_effort="<e>"] resume <thread id>`
 *   (`-c` stays before the subcommand, as for the bridge's options).
 *
 * Nothing here is written to the person's own config: `-c` overrides one run.
 */
export function resumeArgs(id: HarnessId, options: {
  readonly agentSessionId: string;
  readonly model?: string | null;
  readonly effort?: string | null;
  /** Claude Code: Desktop's wall is around it (see claudeSettings). */
  readonly walled?: boolean;
}): string[] {
  const session = options.agentSessionId;
  if (isAcpHarness(id) || id === "pi") {
    if (!ACP_SESSION_ID.test(session)) throw new Error("Invalid conversation id.");
    return (HARNESSES[id].resumeScreen ?? []).map(arg => arg === "{id}" ? session : arg);
  }
  if (!/^[A-Za-z0-9-]{8,80}$/.test(session)) throw new Error("Invalid conversation id.");
  const model = cliName(options.model);
  const effort = cliName(options.effort);
  if (id === "claude-code") {
    return ["--resume", session, ...(model !== null ? ["--model", model] : []), ...(effort !== null ? ["--effort", effort] : []),
      ...claudeSettings({ walled: options.walled === true })];
  }
  return [
    ...(model !== null ? ["-c", `model=${tomlString(model)}`] : []),
    ...(effort !== null ? ["-c", `model_reasoning_effort=${tomlString(effort)}`] : []),
    "resume", session,
  ];
}

/** A model or effort name for argv: plain and short, never an option. */
function cliName(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/\[\]-]{0,99}$/.test(value)) throw new Error("Invalid model or effort name.");
  return value;
}
