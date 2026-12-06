/**
 * What Core remembers when a person allows a request for the chat: Core's
 * session grant (runtime/src/permissions/session-grant-scope.ts, Core 0.19).
 *
 * It is narrower than "this tool for this chat". A safety check is answered
 * call by call, so the grant covers this call only. An MCP tool approved as
 * making no file writes is covered for every later call. Write or Edit naming
 * its file is covered for that file. Every other request, an apply_patch edit,
 * a command, a sub-agent, is covered only when the exact same request comes
 * again, so the next different edit or command asks again. The card says what
 * the grant covers so the button does not promise more than Core keeps.
 */

import type { PendingPermission } from "../../shared/types.js";

export type CoreSessionGrant = "call" | "tool" | "file" | "command" | "request";

/** Core's shell tools; the same command is the only thing their grant covers. */
const COMMAND_TOOLS = /^(?:functions\.)?(?:exec_command|bash|shell|local_shell|run_terminal|write_stdin|powershell|system\.bash)$/iu;

export function coreSessionGrant(
  permission: Pick<PendingPermission, "toolName" | "input" | "permissions">,
): CoreSessionGrant {
  const permissions: readonly unknown[] = Array.isArray(permission.permissions) ? permission.permissions : [];
  if (permissions.includes("single_call")) return "call";
  if (permissions.includes("mcp_no_fs_writes")) return "tool";
  const tool = (permission.toolName ?? "").trim();
  const input = permission.input !== null && typeof permission.input === "object"
    ? permission.input as Record<string, unknown>
    : {};
  // Core's fileEditTargetPath: `file_path`, or `path` in the batch Edit form.
  const target = typeof input.file_path === "string" || (Array.isArray(input.edits) && typeof input.path === "string");
  if ((tool === "Write" || tool === "Edit") && target) return "file";
  return COMMAND_TOOLS.test(tool) ? "command" : "request";
}

/** The card's session button and what it covers. Null: Core would allow this call only, as Allow once does. */
export function coreSessionChoice(grant: CoreSessionGrant): { readonly label: string; readonly hint: string } | null {
  switch (grant) {
    case "call": return null;
    case "tool": return { label: "Allow for this chat", hint: "Every call of this tool in this chat" };
    case "file": return { label: "Allow this file for this chat", hint: "Later changes to this file in this chat" };
    case "command": return { label: "Allow this command for this chat", hint: "This same command again in this chat" };
    case "request": return { label: "Allow this request for this chat", hint: "This same request again in this chat" };
  }
}

/** The answered line, in the button's own words. */
export function coreSessionAnswer(grant: CoreSessionGrant): string {
  switch (grant) {
    case "call": return "Allowed once";
    case "tool": return "Allowed for this chat";
    case "file": return "Allowed this file for this chat";
    case "command": return "Allowed this command for this chat";
    case "request": return "Allowed this request for this chat";
  }
}
