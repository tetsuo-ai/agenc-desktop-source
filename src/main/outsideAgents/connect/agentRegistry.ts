/**
 * The agents "Connect your agent" knows: one entry each, with how to find it,
 * how Market is added to its tools and taken out again, which login it uses
 * and how a chat could drive it later.
 *
 * Every command here is the agent's own, as its `--help` and docs show it,
 * checked on 2026-11-17 in throwaway homes (versions in `checked`). Where an
 * agent has no command to take Market out again (OpenCode), Disconnect removes
 * only Desktop's entry from its documented settings file, on the person's click,
 * keeping a copy and an undo (configFileEdit.ts). Desktop never handles an
 * agent's login: each keeps its own sign-in or key.
 *
 * Nothing written into an agent's settings is secret: the bridge's command,
 * its script, the agent's name and Desktop's profile folder.
 */
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { findOnPath } from "../../../shared/commandLaunch.js";
import { OUTSIDE_AGENT_SCOPE_PREFIX } from "../../../shared/market.js";
import { CONNECT_AGENT_IDS, type ConnectAgentId } from "../../../shared/outsideAgents.js";
import { BRIDGE_SERVER_NAME, type BridgeCommand } from "../harnesses.js";

export { CONNECT_AGENT_IDS, type ConnectAgentId };

export interface CliCommand {
  readonly file: string;
  readonly args: readonly string[];
  /** Typed into the command's own prompt (Hermes asks before it saves). */
  readonly input?: string;
}

/** How a chat in Desktop could drive the agent later (the next wave). Facts only; nothing uses it yet. */
export type ChatRoute = "app-server" | "stream-json" | "acp" | "rpc" | "none";

export type LoginKind = "own-sign-in" | "own-key" | "sign-in-or-key";

export type McpRemoval =
  | { readonly kind: "cli"; readonly command: (cliPath: string) => CliCommand }
  /** No remove command: Desktop takes its entry out of these documented files, first one that has it. */
  | { readonly kind: "file"; readonly files: (env: NodeJS.ProcessEnv) => readonly string[]; readonly paths: ReadonlyArray<readonly string[]> };

export type McpConnect =
  | {
    readonly kind: "cli";
    readonly add: (cliPath: string, bridge: BridgeCommand) => CliCommand;
    readonly remove: McpRemoval;
    /** The agent saying the entry is already gone: fine for Disconnect. */
    readonly alreadyGone: RegExp;
    /** The first version whose own CLI has these commands. */
    readonly minVersion?: string;
    /** The add command exits 0 even when it saved nothing (a prompt it took as no): its output must say this. */
    readonly addedWhen?: RegExp;
  }
  | { readonly kind: "none"; readonly reason: string };

export interface ConnectAgentSpec {
  readonly id: ConnectAgentId;
  readonly label: string;
  /** Executables looked up on PATH, first found wins. */
  readonly binaries: readonly string[];
  readonly versionArgs: readonly string[];
  /** Its own wallet agent's scope. */
  readonly scope: string;
  readonly mcp: McpConnect;
  /** Where the entry lands (for the person and the report; Desktop reads it only for a "file" removal). */
  readonly configFile: string;
  readonly login: { readonly kind: LoginKind; readonly text: string };
  /** One plain line for the connected agent's More, when it uses Market only in some places. */
  readonly note?: string;
  readonly chat: { readonly route: ChatRoute; readonly how: string };
  /** What was checked, and where. */
  readonly checked: { readonly version: string; readonly sources: readonly string[] };
}

function envPairs(env: Readonly<Record<string, string>>): string[] {
  return Object.entries(env).map(([key, value]) => {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(key) || /[\n\r]/.test(value)) throw new Error("Invalid bridge environment.");
    return `${key}=${value}`;
  });
}

const envFlags = (flag: string, bridge: BridgeCommand): string[] => envPairs(bridge.env).flatMap(pair => [flag, pair]);

const ALREADY_GONE = /not found|no mcp server|does not exist|no such|no global mcp server/i;

const xdgConfig = (env: NodeJS.ProcessEnv): string => env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME.length > 0
  ? env.XDG_CONFIG_HOME : join(env.HOME ?? homedir(), ".config");

const scopeOf = (id: ConnectAgentId): string => `${OUTSIDE_AGENT_SCOPE_PREFIX}${id}`;

export const CONNECT_AGENTS: Readonly<Record<ConnectAgentId, ConnectAgentSpec>> = {
  "claude-code": {
    id: "claude-code", label: "Claude Code", binaries: ["claude"], versionArgs: ["--version"], scope: scopeOf("claude-code"),
    mcp: {
      kind: "cli",
      // claude mcp add [options] <name> <commandOrUrl> [args...]; -e is variadic, so `--` ends it.
      add: (cli, bridge) => ({ file: cli, args: ["mcp", "add", "--scope", "user", BRIDGE_SERVER_NAME,
        ...envFlags("--env", bridge), "--", bridge.command, ...bridge.args] }),
      remove: { kind: "cli", command: cli => ({ file: cli, args: ["mcp", "remove", "--scope", "user", BRIDGE_SERVER_NAME] }) },
      alreadyGone: ALREADY_GONE,
    },
    configFile: "~/.claude.json (CLAUDE_CONFIG_DIR moves it)",
    login: { kind: "sign-in-or-key", text: "Its own Claude sign-in (subscription) or ANTHROPIC_API_KEY." },
    chat: { route: "stream-json", how: "claude -p --input-format stream-json --output-format stream-json (Desktop's chat mode uses it)" },
    checked: { version: "2.1.321", sources: ["claude mcp add --help", "https://code.claude.com/docs/en/mcp"] },
  },
  codex: {
    id: "codex", label: "Codex", binaries: ["codex"], versionArgs: ["--version"], scope: scopeOf("codex"),
    mcp: {
      kind: "cli",
      // codex mcp add <NAME> --env <KEY=VALUE> -- <COMMAND>... (global config)
      add: (cli, bridge) => ({ file: cli, args: ["mcp", "add", BRIDGE_SERVER_NAME,
        ...envFlags("--env", bridge), "--", bridge.command, ...bridge.args] }),
      remove: { kind: "cli", command: cli => ({ file: cli, args: ["mcp", "remove", BRIDGE_SERVER_NAME] }) },
      alreadyGone: ALREADY_GONE,
    },
    configFile: "~/.codex/config.toml (CODEX_HOME moves it)",
    login: { kind: "sign-in-or-key", text: "Its own ChatGPT sign-in (subscription) or an OpenAI API key." },
    chat: { route: "app-server", how: "codex app-server (JSON-RPC over stdio; Desktop's chat mode uses it)" },
    checked: { version: "codex-cli 0.162.1", sources: ["codex mcp add --help", "https://developers.openai.com/codex/mcp"] },
  },
  grok: {
    id: "grok", label: "Grok Build", binaries: ["grok"], versionArgs: ["--version"], scope: scopeOf("grok"),
    mcp: {
      kind: "cli",
      // grok mcp add [OPTIONS] <NAME> [COMMAND_OR_URL] [ARGS]...; "everything after -- is the server command".
      add: (cli, bridge) => ({ file: cli, args: ["mcp", "add", "--scope", "user", ...envFlags("--env", bridge),
        BRIDGE_SERVER_NAME, "--", bridge.command, ...bridge.args] }),
      remove: { kind: "cli", command: cli => ({ file: cli, args: ["mcp", "remove", "--scope", "user", BRIDGE_SERVER_NAME] }) },
      alreadyGone: ALREADY_GONE,
    },
    configFile: "~/.grok/config.toml, [mcp_servers.agenc_market] (GROK_HOME moves it)",
    login: { kind: "sign-in-or-key", text: "Its own Grok sign-in in the browser (grok login), or XAI_API_KEY when not signed in." },
    chat: { route: "acp", how: "grok agent --no-leader stdio (ACP over stdio, never through a shared leader); also -p with --output-format streaming-json" },
    checked: { version: "grok 1.0.88 and 1.0.5", sources: ["grok mcp add --help", "https://docs.x.ai/build/features/mcp-servers",
      "https://docs.x.ai/build/cli/headless-scripting"] },
  },
  antigravity: {
    id: "antigravity", label: "Antigravity CLI", binaries: ["agy"], versionArgs: ["--version"], scope: scopeOf("antigravity"),
    mcp: {
      kind: "cli",
      // agy mcp add [flags] <name> <commandOrUrl> [args...]; "Flags must come before <name>".
      add: (cli, bridge) => ({ file: cli, args: ["mcp", "add", ...envFlags("--env", bridge),
        BRIDGE_SERVER_NAME, "--", bridge.command, ...bridge.args] }),
      remove: { kind: "cli", command: cli => ({ file: cli, args: ["mcp", "remove", BRIDGE_SERVER_NAME] }) },
      alreadyGone: ALREADY_GONE,
    },
    configFile: "~/.gemini/config/mcp_config.json, mcpServers.agenc_market",
    // Not a consumer Google plan: Google's Antigravity FAQ does not support agy wrapped in other apps on one (antigravityKey.ts).
    login: { kind: "own-key", text: "A Gemini API key, saved in Settings > Providers and passed to agy as GEMINI_API_KEY, or a Google business account." },
    chat: { route: "acp", how: "agy acp (ACP over stdio); also -p with --output-format stream-json" },
    checked: { version: "1.5.10", sources: ["agy mcp add --help", "https://antigravity.google/docs/mcp/",
      "https://antigravity.google/docs/cli/acp/", "https://antigravity.google/docs/install"] },
  },
  gemini: {
    id: "gemini", label: "Gemini CLI", binaries: ["gemini"], versionArgs: ["--version"], scope: scopeOf("gemini"),
    mcp: {
      kind: "cli",
      // gemini mcp add [options] <name> <commandOrUrl> [args...]; `--` before the bridge's own flags.
      add: (cli, bridge) => ({ file: cli, args: ["mcp", "add", "--scope", "user", ...envFlags("--env", bridge),
        BRIDGE_SERVER_NAME, bridge.command, "--", ...bridge.args] }),
      remove: { kind: "cli", command: cli => ({ file: cli, args: ["mcp", "remove", "--scope", "user", BRIDGE_SERVER_NAME] }) },
      alreadyGone: ALREADY_GONE,
    },
    configFile: "~/.gemini/settings.json, mcpServers.agenc_market (GEMINI_CLI_HOME moves it)",
    login: { kind: "own-key", text: "A Gemini or Vertex API key, or a Code Assist Standard or Enterprise sign-in." },
    // Its own words: "User-level servers are also suppressed in untrusted folders".
    note: "Gemini CLI uses it only in folders you trust in Gemini CLI.",
    chat: { route: "acp", how: "gemini --acp (ACP over stdio; --experimental-acp before 0.33); also -p with --output-format stream-json" },
    checked: { version: "0.68.0", sources: ["gemini mcp add --help", "https://geminicli.com/docs/tools/mcp-server/",
      "https://geminicli.com/docs/cli/acp-mode/", "https://github.com/google-gemini/gemini-cli/discussions/27274"] },
  },
  opencode: {
    id: "opencode", label: "OpenCode", binaries: ["opencode"], versionArgs: ["--version"], scope: scopeOf("opencode"),
    mcp: {
      kind: "cli",
      // opencode mcp add [name] --env KEY=VALUE -- <command...> (writes the global config). It has no remove.
      add: (cli, bridge) => ({ file: cli, args: ["mcp", "add", BRIDGE_SERVER_NAME, ...envFlags("--env", bridge),
        "--", bridge.command, ...bridge.args] }),
      remove: {
        kind: "file",
        files: env => {
          const dir = join(xdgConfig(env), "opencode");
          return [join(dir, "opencode.jsonc"), join(dir, "opencode.json"), join(dir, "config.json")];
        },
        // 1.19 writes mcp.<name>; the v2 docs put servers under mcp.servers.<name>.
        paths: [["mcp", BRIDGE_SERVER_NAME], ["mcp", "servers", BRIDGE_SERVER_NAME]],
      },
      alreadyGone: ALREADY_GONE,
    },
    configFile: "~/.config/opencode/opencode.jsonc, mcp.agenc_market",
    login: { kind: "own-key", text: "Its own provider logins and keys (opencode auth login)." },
    chat: { route: "acp", how: "opencode acp (ACP over stdio); also opencode serve (HTTP, OpenAPI)" },
    checked: { version: "1.19.6", sources: ["opencode mcp add --help", "https://opencode.ai/docs/mcp-servers/",
      "https://opencode.ai/docs/acp/", "https://opencode.ai/docs/server/"] },
  },
  pi: {
    id: "pi", label: "Pi", binaries: ["pi"], versionArgs: ["--version"], scope: scopeOf("pi"),
    mcp: {
      kind: "cli",
      // pi mcp add <server> [options] -- <command> [args...]; direct exposure lists the seven tools as they are.
      add: (cli, bridge) => ({ file: cli, args: ["mcp", "add", BRIDGE_SERVER_NAME, ...envFlags("--env", bridge),
        "--exposure", "direct", "--", bridge.command, ...bridge.args] }),
      remove: { kind: "cli", command: cli => ({ file: cli, args: ["mcp", "remove", BRIDGE_SERVER_NAME] }) },
      alreadyGone: ALREADY_GONE,
      // Pi 0.x (@mariozechner/pi-coding-agent) had no MCP; it is built in since 0.99.
      minVersion: "0.99.0",
    },
    configFile: "~/.pi/agent/mcp.json, mcpServers.agenc_market (PI_CODING_AGENT_DIR moves it)",
    login: { kind: "sign-in-or-key", text: "Its own provider keys, or a subscription sign-in through pi's /login." },
    chat: { route: "rpc", how: "pi --mode rpc (JSON lines over stdio)" },
    checked: { version: "1.5.2 (@earendil-works); 0.73.1 (@mariozechner) has no mcp", sources: ["pi mcp --help",
      "https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/mcp.md",
      "https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md"] },
  },
  hermes: {
    id: "hermes", label: "Hermes Agent", binaries: ["hermes"], versionArgs: ["--version"], scope: scopeOf("hermes"),
    mcp: {
      kind: "cli",
      // hermes mcp add name --command CMD --env K=V --args ... ("--args must be the last option").
      // It connects first, then asks "Enable all 4 tools? [Y/n/select]" (or "Save config anyway?" when it
      // could not connect): the answer is yes. Remove asks "Remove server? [Y/n]".
      add: (cli, bridge) => ({ file: cli, args: ["mcp", "add", BRIDGE_SERVER_NAME, "--command", bridge.command,
        ...(Object.keys(bridge.env).length > 0 ? ["--env", ...envPairs(bridge.env)] : []), "--args", ...bridge.args], input: "y\n" }),
      remove: { kind: "cli", command: cli => ({ file: cli, args: ["mcp", "remove", BRIDGE_SERVER_NAME], input: "y\n" }) },
      alreadyGone: ALREADY_GONE,
      addedWhen: new RegExp(`Saved '${BRIDGE_SERVER_NAME}'`),
    },
    configFile: "~/.hermes/config.yaml, mcp_servers.agenc_market (HERMES_HOME moves it)",
    login: { kind: "sign-in-or-key", text: "Its own provider keys in ~/.hermes/.env, or a Nous Portal sign-in." },
    chat: { route: "acp", how: "hermes acp (ACP over stdio, needs its acp extra); also hermes serve (JSON-RPC over WebSocket)" },
    checked: { version: "v0.23.2", sources: ["hermes mcp add --help", "https://hermes-agent.nousresearch.com/docs/reference/cli-commands",
      "https://hermes-agent.nousresearch.com/docs/user-guide/features/mcp"] },
  },
};

export function isConnectAgentId(value: unknown): value is ConnectAgentId {
  return typeof value === "string" && (CONNECT_AGENT_IDS as readonly string[]).includes(value);
}

/** The first x.y.z in a version line. */
export function parseVersion(text: string | null): [number, number, number] | null {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(text ?? "");
  return match === null ? null : [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function atLeast(version: [number, number, number], min: [number, number, number]): boolean {
  for (let i = 0; i < 3; i += 1) if (version[i] !== min[i]) return version[i]! > min[i]!;
  return true;
}

/** Why this agent, as installed, cannot use Market, or null when it can. */
export function cannotConnect(spec: ConnectAgentSpec, version: string | null): string | null {
  if (spec.mcp.kind === "none") return spec.mcp.reason;
  if (spec.mcp.minVersion === undefined) return null;
  const have = parseVersion(version);
  const min = parseVersion(spec.mcp.minVersion)!;
  if (have !== null && atLeast(have, min)) return null;
  return `${spec.label} ${have === null ? "on this computer" : have.join(".")} cannot use Market yet: update it to ${spec.mcp.minVersion} or later.`;
}

/** The bridge as an agent's own app starts it: its command, script, `--agent <id>` and Desktop's profile folder. */
export function externalBridgeCommand(bridge: BridgeCommand, agent: ConnectAgentId, desktopData: string): BridgeCommand {
  return { command: bridge.command, args: [...bridge.args, "--agent", agent, "--desktop-data", desktopData], env: bridge.env };
}

/** Said on screen before Connect runs. */
export function connectSentence(agent: ConnectAgentId): string {
  return `Adds AgenC Market to ${CONNECT_AGENTS[agent].label}'s tools for your user.`;
}

/** Said on screen before Disconnect runs. */
export function disconnectSentence(agent: ConnectAgentId): string {
  const spec = CONNECT_AGENTS[agent];
  return spec.mcp.kind === "cli" && spec.mcp.remove.kind === "file"
    ? `Removes AgenC Market from ${spec.label}'s settings file, keeping a copy you can put back, and closes its access.`
    : `Removes AgenC Market from ${spec.label}'s tools and closes its access.`;
}

export interface ConnectAgentDetection {
  readonly id: ConnectAgentId;
  readonly installed: boolean;
  readonly path: string | null;
  readonly version: string | null;
}

const execFileAsync = promisify(execFile);

/** Find the agent on PATH and ask its version. Never runs anything else. */
export async function detectConnectAgent(id: ConnectAgentId, env: NodeJS.ProcessEnv,
  run: (file: string, args: readonly string[]) => Promise<string> = async (file, args) => {
    // Some print their version on stderr (Pi 0.x).
    const { stdout, stderr } = await execFileAsync(file, [...args], { timeout: 15_000, env });
    return stdout.trim().length > 0 ? stdout : stderr;
  }): Promise<ConnectAgentDetection> {
  const spec = CONNECT_AGENTS[id];
  let path: string | null = null;
  for (const binary of spec.binaries) {
    path = findOnPath(binary, env);
    if (path !== null) break;
  }
  if (path === null) return { id, installed: false, path: null, version: null };
  let version: string | null = null;
  try {
    version = (await run(path, spec.versionArgs)).trim().split("\n")[0]?.slice(0, 80) ?? null;
  } catch { /* installed but did not answer: still offered, without a version */ }
  return { id, installed: true, path, version };
}
