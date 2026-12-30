import { LIMIT_FAILED, conversationTool } from "./chatWallet.js";
import { MESSAGE_SERVER, MESSAGE_TOOL_NAMES } from "./messageToolNames.js";
import { MARKET_TOOL_NAMES } from "./market/marketTools.js";
import { sessionModeFromPermissionList, type ShellAskRequest } from "./shellAskRule.js";

function toolNames(server: string, enabled = true) {
  return [...(enabled ? MESSAGE_TOOL_NAMES : []), ...MARKET_TOOL_NAMES].filter(tool => conversationTool(tool, "list"))
    .map(name => "mcp." + server + "." + name);
}

// agent.create is the only place Core accepts a closed tool list. Advertise
// the five tools directly so even system.searchTools is unnecessary. The
// server still checks the action of market_inquiry on every call.
export function messageToolPolicy() {
  return {
    enabledTools: toolNames(MESSAGE_SERVER),
    deferMcpTools: false,
    frozenPermissionMode: true,
  };
}

export function fixedMessagePolicy(value: unknown): boolean {
  const policy = value as Partial<ReturnType<typeof messageToolPolicy>> | undefined;
  const expected = messageToolPolicy().enabledTools;
  return policy?.frozenPermissionMode === true && policy.deferMcpTools === false &&
    Array.isArray(policy.enabledTools) && policy.enabledTools.length === expected.length &&
    expected.every(name => policy.enabledTools!.includes(name));
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error(LIMIT_FAILED);
}

export async function confirmed<T>(work: (signal: AbortSignal) => Promise<T>, parent?: AbortSignal): Promise<T> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), 10_000);
  const signal = parent ? AbortSignal.any([parent, deadline.signal]) : deadline.signal;
  let abort!: () => void;
  try {
    check(!signal.aborted);
    const stopped = new Promise<never>((_, reject) => {
      abort = () => reject(new Error(LIMIT_FAILED));
      signal.addEventListener("abort", abort, { once: true });
    });
    const result = await Promise.race([work(signal), stopped]);
    check(!signal.aborted);
    return result;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}

// The ordinary Desktop server also advertises unrelated tools. Only the
// immutable agent policy limits dispatch. Even a deny rule reloads Core's
// configuration and disconnects the server that is answering this call.
export async function checkMessageTools(request: ShellAskRequest, sessionId: string, server: string, signal: AbortSignal, enabled = true) {
  check(!signal.aborted && (server === MESSAGE_SERVER || server === "agenc-desktop-control"));
  const mode = sessionModeFromPermissionList(await request("permission.list", { sessionId }));
  check(!signal.aborted && (mode === "default" || mode === "plan"));
  const status = await request("session.mcp.status", { sessionId }) as Record<string, unknown>;
  check(status?.sessionId === sessionId && Array.isArray(status.servers) && Array.isArray(status.tools));
  const desktop = status.servers.filter(item => item.name === server);
  check(desktop.length === 1 && desktop[0].enabled === true && desktop[0].state === "connected");
  const names = new Set(status.tools.filter(tool => tool.serverName === server).map(tool => tool.name));
  const expected = toolNames(server, enabled);
  check(names.size === desktop[0].toolCount && expected.every(name => names.has(name)));
  if (server === MESSAGE_SERVER) check(desktop[0].transport === "http" && names.size === expected.length);
  return mode;
}
