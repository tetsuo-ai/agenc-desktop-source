/**
 * One approval for Market actions in a Claude Code chat: the Market card,
 * never Claude Code's own tool prompt first.
 *
 * A Claude Code chat runs with Desktop's permission prompt tool, so every
 * tool call Claude Code does not allow by itself comes to Desktop as an ask.
 * For the Market tools on the server Desktop adds to the chat's own MCP
 * config (`agenc_market`, `--mcp-config`), that ask is a second yes: the
 * tool writes no files, and each action that moves money still goes through
 * the wallet's quote, the agent's daily allowance and the Market card.
 *
 * So Desktop answers the ask itself only when the tool name is exactly
 * `mcp__<this launch's server name>__<a Market tool>` and the chat is not
 * planning. The name is new for every launch (`chatServerNames`). Any
 * other tool, any other server, and any call in plan mode still reaches the
 * person as before.
 */

import { MARKET_TOOL_NAMES } from "../../market/marketTools.js";
import { BRIDGE_SERVER_NAME } from "../harnesses.js";

const MARKET_TOOLS: ReadonlySet<string> = new Set(MARKET_TOOL_NAMES);
/** What a launch's Market server name may be: `agenc_market` and the launch's own hex suffix (`chatServerNames`). */
const LAUNCH_NAME = new RegExp(`^${BRIDGE_SERVER_NAME}_[0-9a-f]{16}$`);

/**
 * Whether this ask is a Market tool on Desktop's own server in this chat:
 * `serverName` is the name this launch gave it (`chatServerNames`), never the
 * fixed `agenc_market`, which a project's own `.mcp.json` could also use. With
 * no launch name known nothing is answered here.
 */
export function isDesktopMarketToolAsk(toolName: unknown, serverName: string | null | undefined): boolean {
  if (typeof serverName !== "string" || !LAUNCH_NAME.test(serverName)) return false;
  const prefix = `mcp__${serverName}__`;
  if (typeof toolName !== "string" || !toolName.startsWith(prefix)) return false;
  return MARKET_TOOLS.has(toolName.slice(prefix.length));
}

/**
 * The same one approval for a Codex chat. Codex asks before an MCP tool runs
 * ("Allow the agenc_market MCP server to run tool market_post?") unless the
 * tool's `approval_mode` is "approve". Desktop sets that, for this launch
 * only (`-c`, nothing saved), on the server it adds to the chat's own launch
 * (`mcp_servers.agenc_market`, whose command and arguments the same launch
 * sets) and only for the Market tools: any other server, tool, command or
 * file change still asks the person as before.
 */
export function codexMarketToolApprovals(): string[] {
  return MARKET_TOOL_NAMES.flatMap(tool => ["-c", `mcp_servers.${BRIDGE_SERVER_NAME}.tools.${tool}.approval_mode="approve"`]);
}
