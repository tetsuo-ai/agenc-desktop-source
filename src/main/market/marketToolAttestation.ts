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
 * - it is not a sub-agent's, a routine's, or a Plan mode chat's request.
 * Anything else, including every file, shell and network request, still
 * reaches the person as before.
 */

import type { PermissionMode } from "../../shared/types.js";
import { MARKET_TOOL_NAMES } from "./marketTools.js";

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

const MARKET_TOOLS: ReadonlySet<string> = new Set(MARKET_TOOL_NAMES);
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
  if (!ANSWERED_MODES.has(context.permissionMode)) return false;
  if (request.kind !== undefined) return false;
  if (request.planContent !== undefined || request.planFilePath !== undefined || request.fileWritePreview !== undefined) return false;
  const permissions = Array.isArray(request.permissions) ? request.permissions : [];
  if (permissions.length !== 2 || !permissions.includes("tool.use") || !permissions.includes(MCP_NO_FS_WRITES_PERMISSION)) return false;
  const prefix = `mcp.${server}.`;
  const toolName = request.toolName ?? "";
  if (!toolName.startsWith(prefix)) return false;
  const tool = toolName.slice(prefix.length);
  if (!MARKET_TOOLS.has(tool)) return false;
  return request.reason === coreNoFsWriteReason(server, tool);
}
