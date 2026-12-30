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
 * other tool or server still reaches the person as before. In Plan,
 * Market reads go through and changes are refused.
 *
 * No Market card comes for the agent's own words to other people: a message
 * in a job, a public question or a public reply. For those the chat's ask is
 * the one approval, and it shows the words (`marketWordsAsk`).
 */

import { marketRead } from "../../market/marketChat.js";
import { MARKET_TOOL_NAMES } from "../../market/marketTools.js";
import { MESSAGE_TOOL_NAMES } from "../../messageToolNames.js";
import { canSendWords, marketWordsOut, WORDS_NOT_SHOWN, type MarketWords } from "../../market/marketWordsOut.js";
import { BRIDGE_SERVER_NAME } from "../harnesses.js";
import { isRecord } from "./engine.js";

/** The tools with an approval of their own: the Market card, and the native question of Messages (messageToolNames.ts). */
const ASKED_BY_DESKTOP: readonly string[] = [...MARKET_TOOL_NAMES, ...MESSAGE_TOOL_NAMES];
const MARKET_TOOLS: ReadonlySet<string> = new Set(ASKED_BY_DESKTOP);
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

/** The card for a call of Desktop's own Market tools that sends the agent's words to other people. */
export interface MarketWordsAsk extends MarketWords { readonly toolName: string; readonly input?: unknown }

/** How the chat asks for such a call (marketWordsOut.ts). Null for a call that sends none. */
export function marketWordsAsk(toolName: string, input: unknown): MarketWordsAsk | null {
  const tool = toolName.split("__").at(-1)!;
  const words = marketWordsOut(tool, input);
  return words === null ? null : { ...words, toolName: `mcp.${BRIDGE_SERVER_NAME}.${tool}` };
}

/**
 * The same one approval for a Codex chat. Codex asks before an MCP tool runs
 * ("Allow the agenc_market MCP server to run tool market_post?") unless the
 * tool's `approval_mode` is "approve". Desktop sets that, for this launch
 * only (`-c`, nothing saved), on the server it adds to the chat's own launch
 * (`mcp_servers.agenc_market`, whose command and arguments the same launch
 * sets) and only for the Market tools: any other server, tool, command or
 * file change still asks the person as before. A tool that can send the
 * agent's words is pinned to "prompt" even if a project approves it,
 * and the chat answers by what the call does (`codexMarketAsk`).
 */
export function codexMarketToolApprovals(): string[] {
  return ASKED_BY_DESKTOP.flatMap(tool => ["-c",
    `mcp_servers.${BRIDGE_SERVER_NAME}.tools.${tool}.approval_mode="${canSendWords(tool) ? "prompt" : "approve"}"`]);
}

/** How Codex puts it to the person before a tool of this chat's Market server runs. */
const CODEX_SENTENCE = `Allow the ${BRIDGE_SERVER_NAME} MCP server to run tool `;

/**
 * How a Codex chat takes an ask about its own Market server. "run": a reading call, which needs no card. A card
 * for the agent's words to other people. Null for every other ask, which the person answers as Codex puts it.
 *
 * Codex sends the tool's name and arguments beside its sentence (`_meta`), and does not promise to. A name that is
 * not there is read from the sentence. Without a name or without arguments nobody can see what would be sent, so the
 * card says so and offers no yes.
 */
export function codexMarketAsk(method: string, ask: Readonly<Record<string, unknown>>): "run" | MarketWordsAsk | null {
  let sentence: string;
  if (method === "mcpServer/elicitation/request" && ask.serverName === BRIDGE_SERVER_NAME) sentence = String(ask.message);
  // An older Codex puts the same to the person as a question with fixed answers.
  else if (method === "item/tool/requestUserInput" && Array.isArray(ask.questions)) {
    sentence = ask.questions.map(entry => isRecord(entry) ? String(entry.question) : "").find(text => text.startsWith(CODEX_SENTENCE)) ?? "";
    if (sentence === "") return null;
  } else return null;
  const meta = isRecord(ask._meta) ? ask._meta : {};
  const names = [...(typeof meta.tool_name === "string" ? [meta.tool_name.split(/__|[./]/).at(-1)!] : []), ...sentence.match(/\bmarket_[a-z_]+/g) ?? []];
  const tool = names.find(canSendWords) ?? names[0];
  if (tool !== undefined && !canSendWords(tool)) return null;
  if (tool === undefined || !isRecord(meta.tool_params)) {
    return { ...WORDS_NOT_SHOWN, toolName: `mcp.${BRIDGE_SERVER_NAME}${tool === undefined ? "" : `.${tool}`}` };
  }
  const words = marketWordsAsk(tool, meta.tool_params);
  return words === null ? "run" : { ...words, input: meta.tool_params };
}

/** ACP agents name the tool alone or with its server. Some wrap the arguments. */
export function acpMarketAsk(name: string, input: unknown): "run" | MarketWordsAsk | null {
  const tool = /^(?:(?:mcp__)?agenc_market(?:__|[._/]))?(market_[a-z_]+)$/.exec(name)?.[1];
  if (!tool) return null;
  const args = isRecord(input) && isRecord(input.arguments) && input.action === undefined ? input.arguments : input;
  // A bare title could belong to another server. Keep the agent's card unless we have words to show.
  const run = name === tool ? null : "run";
  if (marketRead(tool, isRecord(args) ? args.action : undefined)) return run;
  if (!canSendWords(tool)) return null;
  const words = marketWordsAsk(tool, args);
  return words ? { ...words, input: args } : run;
}
