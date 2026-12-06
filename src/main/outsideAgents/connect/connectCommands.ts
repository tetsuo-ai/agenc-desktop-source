/**
 * The commands "Connect your agent" runs: each agent's own documented
 * `mcp add` and `mcp remove`, from the registry (agentRegistry.ts). Desktop
 * edits an agent's settings file itself only where the agent has no command for
 * it, and only on the person's click (configFileEdit.ts).
 *
 * What they write holds no secret: the bridge's command, its script, the
 * agent's name and Desktop's profile folder. The bridge finds Desktop and
 * asks for its access at run time (see market-bridge.mjs).
 */
import { CONNECT_AGENTS, type CliCommand, type ConnectAgentId } from "./agentRegistry.js";
import type { BridgeCommand } from "../harnesses.js";

export { connectSentence, disconnectSentence, externalBridgeCommand, type CliCommand } from "./agentRegistry.js";

export function connectCommand(agent: ConnectAgentId, cliPath: string, bridge: BridgeCommand): CliCommand {
  const { mcp } = CONNECT_AGENTS[agent];
  if (mcp.kind !== "cli") throw new Error(mcp.reason);
  return mcp.add(cliPath, bridge);
}

/** The agent's own remove command, or null when it has none (Desktop then edits its settings file). */
export function disconnectCommand(agent: ConnectAgentId, cliPath: string): CliCommand | null {
  const { mcp } = CONNECT_AGENTS[agent];
  if (mcp.kind !== "cli" || mcp.remove.kind !== "cli") return null;
  return mcp.remove.command(cliPath);
}

/**
 * The environment the CLI's own command runs in: the person's, without
 * AgenC's and Electron's own variables (AGENC_MARKET_RPC_URL can hold an API
 * key). Each agent's config home variable (CODEX_HOME, CLAUDE_CONFIG_DIR,
 * GROK_HOME, GEMINI_CLI_HOME, HERMES_HOME, XDG_CONFIG_HOME ...) passes
 * through, so a test points them at throwaway folders.
 */
export function cliCommandEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined || /^(AGENC_|ELECTRON_|VITE_)/.test(key)) continue;
    env[key] = value;
  }
  return env;
}

/** Terminal colour codes and box drawing some CLIs print around their words. */
function plain(line: string): string {
  // eslint-disable-next-line no-control-regex
  return line.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").replace(/^[\s│┃◆●◇■□✗✓×└┌├─]+/u, "").trim();
}

/** A failed command's own words, short, for the screen. */
export function commandFailure(label: string, output: string): string {
  const line = output.split("\n").map(plain).filter(entry => entry.length > 0 && !/^warning:/i.test(entry)).pop();
  return line === undefined ? `${label} did not take the change.` : `${label} said: ${line.slice(0, 200)}`;
}
