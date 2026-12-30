/**
 * One approval for Market actions: the Market card, never a tool prompt first.
 *
 * The pinned Core (f011653fd) knows the Desktop control server's browser,
 * window and routine tools by a closed list, but not the Market tools. For
 * any other MCP tool it cannot tell which files a call writes, so in Ask and
 * Edits modes it asks the person to vouch that the tool writes no files (the
 * `mcp_no_fs_writes` attestation, shown as "Write targets unknown"). Core lets
 * only the client that answers the chat's requests give that attestation:
 * hooks, rules, server annotations and project config cannot. For the session
 * server Desktop attaches itself, Desktop is that client and knows the answer.
 *
 * The Market tools write no files. They read Market and the wallet, and each
 * action that moves money still goes through the wallet's quote, the agent's
 * daily allowance and the Market card, which stays the one approval. So
 * Desktop answers this one attestation itself, for this call only, when every
 * part of the request matches it exactly:
 * - the tool is a Market tool on the server Desktop attached to this session;
 * - the request asks for nothing else (exactly `tool.use` and
 *   `mcp_no_fs_writes`: no sandbox escape, no safety check);
 * - the reason is Core's own attestation text for that tool and server;
 * - it is neither a sub-agent's nor a routine's request. In Plan only Market reads qualify;
 * - it sends none of the agent's words to other people, for which no Market
 *   card comes (marketWordsOut.ts), unless the person chose that nothing asks.
 * Anything else, including every file, shell and network request, still
 * reaches the person as before.
 */

import { marketRead } from "./marketChat.js";
import { isDefaultPermissionReason } from "../../shared/toolNames.js";
import type { PermissionMode } from "../../shared/types.js";
import { MESSAGE_TOOL_NAMES } from "../messageToolNames.js";
import { MARKET_TOOL_NAMES } from "./marketTools.js";
import { canSendWords, marketWordsOut, type MarketWords } from "./marketWordsOut.js";

/** Core's permission marker for the attestation (mcp-filesystem-approval.ts). */
export const MCP_NO_FS_WRITES_PERMISSION = "mcp_no_fs_writes";

/** Core's reason for the attestation, word for word (mcp-filesystem-approval.ts at f011653fd). */
export function coreNoFsWriteReason(serverName: string, toolName: string): string {
  return "Approve only if you trust this tool to perform no filesystem writes. " +
    `AgenC cannot determine write targets for MCP tool ${JSON.stringify(toolName)} ` +
    `on server ${JSON.stringify(serverName)}. Allow once approves this call; allow for session approves this tool's ` +
    "calls for this session. The current filesystem and network sandbox stays enabled.";
}

export interface MarketAttestationRequest {
  readonly toolName?: string;
  readonly input?: unknown;
  readonly permissions?: readonly unknown[];
  readonly reason?: string;
  readonly kind?: string;
  readonly planContent?: unknown;
  readonly planFilePath?: unknown;
  readonly fileWritePreview?: unknown;
}

export interface MarketAttestationContext {
  /** The name of the server Desktop attached to this session, or undefined when it attached none. */
  readonly attachedServerName: string | undefined;
  /** The chat's permission mode as Core last reported it, when known. */
  readonly permissionMode: PermissionMode | undefined;
  readonly subAgent: boolean;
  readonly routine: boolean;
}

/** The tools with an approval of their own: the Market card, and the native question of Messages (messageToolNames.ts). */
const MARKET_TOOLS: ReadonlySet<string> = new Set([...MARKET_TOOL_NAMES, ...MESSAGE_TOOL_NAMES]);
/** The permission modes in which Desktop may answer the attestation: every known one but Plan. */
const ANSWERED_MODES: ReadonlySet<PermissionMode | undefined> = new Set<PermissionMode>(["default", "acceptEdits", "bypassPermissions"]);

/**
 * Whether Desktop may answer this request itself: Core's no-file-write
 * attestation for one of its own Market tools, and nothing more.
 */
export function isDesktopMarketAttestation(
  request: MarketAttestationRequest,
  context: MarketAttestationContext,
): boolean {
  const server = context.attachedServerName;
  if (server === undefined || server.length === 0) return false;
  if (context.subAgent || context.routine) return false;
  // Only a mode Core reported, and not Plan: a mode not read yet (or cleared while it changes) may be Plan.
  if (context.permissionMode !== "plan" && !ANSWERED_MODES.has(context.permissionMode)) return false;
  if (request.kind !== undefined) return false;
  if (request.planContent !== undefined || request.planFilePath !== undefined || request.fileWritePreview !== undefined) return false;
  const permissions = Array.isArray(request.permissions) ? request.permissions : [];
  if (permissions.length !== 2 || !permissions.includes("tool.use") || !permissions.includes(MCP_NO_FS_WRITES_PERMISSION)) return false;
  const prefix = `mcp.${server}.`;
  const toolName = request.toolName ?? "";
  if (!toolName.startsWith(prefix)) return false;
  const tool = toolName.slice(prefix.length);
  if (!MARKET_TOOLS.has(tool)) return false;
  if (context.permissionMode === "plan" && !marketRead(tool, (request.input as { action?: unknown })?.action)) return false;
  if (context.permissionMode !== "bypassPermissions" && marketWordsOut(tool, request.input) !== null) return false;
  return request.reason === coreNoFsWriteReason(server, tool);
}

/** The name this app gives its server in every chat (`browserMcp.ts`): so a request from before this start is known, too. */
const DESKTOP_SERVER = "agenc-desktop-control";

/**
 * How the person is asked about one of Desktop's own Market tools that can
 * send the agent's words to other people. Undefined for every other request.
 *
 * The yes counts for this one call: Core's answer for the whole chat covers
 * every later call of the tool, whatever it sends (session-grant-scope.ts),
 * so it is not offered for a reading call either. A sending call shows its
 * words in place of Core's no-file-write question, which Desktop answers, or
 * says that they cannot be shown and offers no yes.
 * Whatever else Core asks about stays, above the words: they are the agent's
 * and come last, so nothing in them reads as Core's.
 */
export function marketWordsCard(
  request: MarketAttestationRequest,
  attachedServerName: string | undefined,
): ({ readonly onceOnly: true } & Partial<MarketWords>) | undefined {
  const server = attachedServerName || DESKTOP_SERVER;
  const prefix = `mcp.${server}.`;
  const tool = request.toolName?.startsWith(prefix) ? request.toolName.slice(prefix.length) : "";
  if (!canSendWords(tool)) return undefined;
  const words = marketWordsOut(tool, request.input);
  if (words === null) return { onceOnly: true };
  const reason = request.reason?.trim();
  const aboutFilesOnly = reason === coreNoFsWriteReason(server, tool) &&
    request.permissions?.every(mark => mark === "tool.use" || mark === MCP_NO_FS_WRITES_PERMISSION) !== false;
  const more = reason && !aboutFilesOnly && !isDefaultPermissionReason(reason, request.toolName);
  return { ...words, ...(more ? { reason: `${reason}\n\n${words.reason}` } : {}) };
}
