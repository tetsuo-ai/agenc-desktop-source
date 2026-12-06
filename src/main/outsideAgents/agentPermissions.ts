/**
 * The chat's permission choice for the two agents that take it outside their ACP or RPC protocol.
 *
 *   OpenCode: its own permission settings (opencode.ai/docs/permissions: edit, bash, webfetch, each "ask", "allow" or
 *   "deny"), handed to this process only through its environment, in the two places its versions read: OpenCode 1.19.6
 *   merges `OPENCODE_PERMISSION` over every config file it read, the person's and the project's included (measured in
 *   its config loader). OpenCode 2.x reads no `OPENCODE_PERMISSION` and allows every tool unless a config says
 *   otherwise (its build agent's first rule is `*` allow), so the same settings also go in `OPENCODE_CONFIG_CONTENT`,
 *   which 2.3.2 merges after the global and the project config, and in which the last matching rule wins (measured on
 *   the 2.3.2 binary). Both read the same keys: 2.x reads `bash` as its `shell` (1.19.6 ignores `shell`). The person's
 *   own `OPENCODE_CONFIG_CONTENT` is kept, with Desktop's keys after theirs. In Ask its ACP mode sends
 *   `session/request_permission`, which comes to Desktop's card (acpEngine.ts). Nothing is written to its settings.
 *
 *   Pi: no approvals of its own (its docs/security.md). Desktop hands each run a small extension of its own
 *   (`pi -e <file>`, written into the run's private folder) whose `tool_call` hook asks before a step through
 *   `ctx.ui.confirm`, which Pi's RPC mode sends as an `extension_ui_request` (docs/rpc-extension-ui.md). PiEngine shows
 *   it on Desktop's card and sends the answer back. No answer is a no: a stopped turn aborts the question, and Pi then
 *   reads it as false. Full access runs Pi without the extension, as before.
 *
 * Market tools (MCP tools, named `mcp__<server>__<tool>` in Pi; OpenCode's MCP tools have no permission key here) are
 * never gated, so they work the same way in every mode.
 */

import type { PermissionMode } from "../../shared/types.js";
import { parseJsonc } from "./connect/configFileEdit.js";

/** OpenCode's permission settings for each of Desktop's choices. */
export function opencodePermission(mode: PermissionMode): Record<string, "ask" | "allow" | "deny"> {
  if (mode === "bypassPermissions") return { edit: "allow", bash: "allow", webfetch: "allow" };
  if (mode === "acceptEdits") return { edit: "allow", bash: "ask", webfetch: "ask" };
  return { edit: "ask", bash: "ask", webfetch: "ask" };
}

/** The environment variable OpenCode reads its permission override from. */
export const OPENCODE_PERMISSION_ENV = "OPENCODE_PERMISSION";
/** The environment variable OpenCode 2.x reads a config from, merged over the global and the project config. */
export const OPENCODE_CONFIG_CONTENT_ENV = "OPENCODE_CONFIG_CONTENT";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * OpenCode's environment for a choice, for 1.19.6 and 2.x alike. `ownConfigContent` is the person's own
 * `OPENCODE_CONFIG_CONTENT`: its other settings stay, and its permission rules stay ahead of Desktop's, which come last
 * because 2.x takes the last rule that matches (a string permission is its shorthand for `*`). Content OpenCode could
 * not read as a config is replaced by Desktop's settings alone.
 */
export function opencodePermissionEnv(mode: PermissionMode, ownConfigContent: string | undefined): Record<string, string> {
  const mine = opencodePermission(mode);
  let own: Record<string, unknown> = {};
  if (ownConfigContent !== undefined) {
    try {
      const parsed = parseJsonc(ownConfigContent);
      if (isObject(parsed)) own = parsed;
    } catch { /* not a config OpenCode could read */ }
  }
  const theirs = typeof own.permission === "string" ? { "*": own.permission } : isObject(own.permission) ? own.permission : {};
  const kept = Object.fromEntries(Object.entries(theirs).filter(([key]) => !(key in mine)));
  return {
    [OPENCODE_PERMISSION_ENV]: JSON.stringify(mine),
    [OPENCODE_CONFIG_CONTENT_ENV]: JSON.stringify({ ...own, permission: { ...kept, ...mine } }),
  };
}

/** The title of Desktop's own question in Pi's extension UI: PiEngine answers only these. */
export const PI_PERMISSION_TITLE = "agenc-desktop:permission";
/** The file the extension is written to in the run's private folder. */
export const PI_PERMISSION_FILE = "agenc-permissions.ts";

/**
 * Pi's tools that only read, which never ask. Every other tool asks, built-in or an extension's, except MCP tools
 * (`mcp__*`, the Market bridge among them). A call codemode makes passes through the same hook, so a command run from
 * a script asks too.
 */
const PI_READ_TOOLS = ["read", "grep", "find", "ls", "codemode", "tool_search", "list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"];
/** What Edits lets through without asking. */
const PI_EDIT_TOOLS = ["edit", "write"];

/**
 * The extension's source for a choice, or null for Full access (Pi runs as it always has). The choice is fixed in the
 * file: a new choice starts Pi again with a new file (PiEngine).
 */
export function piPermissionExtension(mode: PermissionMode): string | null {
  if (mode === "bypassPermissions") return null;
  const free = mode === "acceptEdits" ? [...PI_READ_TOOLS, ...PI_EDIT_TOOLS] : PI_READ_TOOLS;
  return `// AgenC Desktop: asks the person before Pi runs a step (written for this run only).
const FREE = new Set(${JSON.stringify(free)});
export default function (pi) {
  pi.on("tool_call", async (event, ctx) => {
    const name = String(event.toolName);
    if (FREE.has(name) || name.startsWith("mcp__")) return undefined;
    let ok = false;
    try {
      ok = ctx.hasUI === true && await ctx.ui.confirm(${JSON.stringify(PI_PERMISSION_TITLE)},
        JSON.stringify({ tool: name, callId: event.toolCallId, input: event.input }), ctx.signal ? { signal: ctx.signal } : undefined) === true;
    } catch { ok = false; }
    return ok ? undefined : { block: true, reason: "The person did not allow this in AgenC Desktop." };
  });
}
`;
}

/** Pi's launch for a choice: the extension's file and the option that loads it. Empty for Full access. */
export function piPermissionLaunch(mode: PermissionMode | undefined, configDir: string, join: (...parts: string[]) => string): {
  files: { name: string; content: string }[]; args: string[];
} {
  const source = piPermissionExtension(mode ?? "default");
  if (mode === undefined || source === null) return { files: [], args: [] };
  return { files: [{ name: PI_PERMISSION_FILE, content: source }], args: ["-e", join(configDir, PI_PERMISSION_FILE)] };
}
