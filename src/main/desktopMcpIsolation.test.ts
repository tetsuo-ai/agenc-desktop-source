import { send } from "../../tests/helpers/market-words.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { request as httpRequest } from "node:http";
import { lstat } from "node:fs/promises";
import { dirname } from "node:path";
import { createUnixMcpFetch } from "../../tests/helpers/unix-mcp-fetch.js";
import { BrowserMcpServer } from "./browserMcp.js";
import { BrowserPreDispatchError, DesktopNavigationError } from "./navigationError.js";
import { navigationFailure, terminalFailure, windowFailure } from "./desktopTools.js";
import { DesktopWindowPreDispatchError, TerminalPreDispatchError } from "./terminalError.js";
import { routineFailure } from "./desktopRoutineTools.js";
import { DesktopRoutinePreDispatchError } from "./desktopRoutines.js";
import type { BrowserPane } from "./browserPane.js";
import type { DesktopControl } from "./desktopControl.js";
import type { DesktopSurfaceOwner, TerminalHost } from "./terminal.js";

const ownerA: DesktopSurfaceOwner = { sessionId: "conversation-a", windowId: 11, cwd: "/workspace/a" };
const ownerB: DesktopSurfaceOwner = { sessionId: "conversation-b", windowId: 22, cwd: "/workspace/b" };
const clients: Client[] = [];
const servers: BrowserMcpServer[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map(client => client.close()));
  await Promise.all(servers.splice(0).map(server => server.stop()));
});

async function fixture() {
  const pane = {
    listTabs: vi.fn((owner: DesktopSurfaceOwner) => [{ id: `tab-${owner.sessionId}`, ownerSessionId: owner.sessionId }]),
    navigate: vi.fn(async (_url: string, _byAgent: boolean, target: { owner: DesktopSurfaceOwner; tabId: string }) => ({ url: "https://fixture.test/", owner: target.owner.sessionId })),
    click: vi.fn(async (_ref: string, target: { owner: DesktopSurfaceOwner; tabId: string }) => ({ clicked: true, owner: target.owner.sessionId })),
    snapshot: vi.fn(async (target: { owner: DesktopSurfaceOwner; tabId: string }) => ({ url: "https://fixture.test/", owner: target.owner.sessionId, elements: [] })),
  };
  const terminal = { listOwned: vi.fn((owner: DesktopSurfaceOwner) => [{ id: `terminal-${owner.sessionId}`, ownerSessionId: owner.sessionId }]),
    runOwned: vi.fn(), writeOwned: vi.fn() };
  const control = { ui: vi.fn(async (windowId: number, callerSessionId: string) => ({ windowId, callerSessionId })), window: vi.fn(),
    routine: vi.fn(async (owner: DesktopSurfaceOwner, command: unknown, _signal?: AbortSignal) => ({ ownerSessionId: owner.sessionId, command })) };
  const cli = vi.fn(async (_args: readonly string[]) => "");
  const server = new BrowserMcpServer(pane as unknown as BrowserPane, terminal as unknown as TerminalHost, cli, control as unknown as DesktopControl);
  servers.push(server); await server.start();
  const connect = async (owner: DesktopSurfaceOwner) => {
    const config = server.sessionConfig(owner);
    const transport = new StreamableHTTPClientTransport(new URL(config.endpoint!), { fetch: createUnixMcpFetch(server.socketPath!), requestInit: { headers: config.headers } });
    const client = new Client({ name: "desktop-isolation-test", version: "1.0.0" });
    clients.push(client); await client.connect(transport);
    return { client, transport, config };
  };
  const fetch: typeof globalThis.fetch = (input, init) => createUnixMcpFetch(server.socketPath!)(input, init);
  return { server, pane, terminal, control, cli, connect, fetch };
}
function resultText(result: unknown): unknown {
  const content = (result as { content: { type: string; text?: string }[] }).content;
  return JSON.parse(content.find(item => item.type === "text")!.text!);
}

describe("private Desktop MCP isolation", () => {
  it.each(["terminal_run", "terminal_type"])("delivers a bound no-effect receipt for %s preflight rejection only", async name => {
    const f = await fixture(); const a = await f.connect(ownerA);
    const method = name === "terminal_run" ? f.terminal.runOwned : f.terminal.writeOwned;
    const args = name === "terminal_run" ? { terminalId: "terminal-a", command: "stty size" } : { terminalId: "terminal-a", data: "q" };
    method.mockImplementationOnce(() => { throw new TerminalPreDispatchError("Terminal is not known idle"); });
    const result = await a.client.callTool({ name, arguments: args, _meta: { "agenccode/toolUseId": "actual-terminal-call",
      "agenc.desktopControl.effect": { disposition: "confirmed_committed", toolUseId: "spoof" } } });
    expect(result.isError).toBe(true);
    expect(resultText(result)).toMatchObject({ status: "rejected", message: "Terminal is not known idle" });
    expect(result._meta).toEqual({ "agenc.desktopControl.effect": { version: 1, toolUseId: "actual-terminal-call", toolName: name,
      disposition: "confirmed_no_effect", evidence: expect.any(String) } });
    expect(method.mock.calls[0]?.[0]).toEqual(ownerA);
    method.mockImplementationOnce(() => { throw new Error("PTY write failed"); });
    const uncertain = await a.client.callTool({ name, arguments: args, _meta: { "agenccode/toolUseId": "uncertain-call" } });
    expect(uncertain.isError).toBe(true); expect(uncertain._meta).toBeUndefined();
  });

  it("does not invent terminal receipts from error messages or missing call identity", () => {
    for (const error of [new Error("Terminal is not known idle"), Object.assign(new Error("not sent"), { name: "TerminalPreDispatchError" })]) {
      expect(() => terminalFailure(error, "terminal_run", { "agenccode/toolUseId": "call" })).toThrow(error);
    }
    for (const meta of [undefined, {}, { "agenccode/toolUseId": "" }, { "agenccode/toolUseId": 7 }]) {
      expect(terminalFailure(new TerminalPreDispatchError("not sent"), "terminal_run", meta)).not.toHaveProperty("_meta");
    }
  });

  it("routes Routine tools through the authenticated owner and rejects invalid configuration before dispatch", async () => {
    const f = await fixture(); const a = await f.connect(ownerA);
    const result = resultText(await a.client.callTool({ name: "desktop_routine_create", arguments: {
      name: "Review project", instructions: "Review the latest changes", schedule: { kind: "manual" },
      owner: ownerB, callerSessionId: ownerB.sessionId,
    } }));
    // The routine takes the creating chat's permission mode: the command
    // carries no mode of its own, and Core refuses anything wider than the
    // chat through the owner session's permission authority.
    expect(result).toMatchObject({ ownerSessionId: ownerA.sessionId, command: { action: "create" } });
    expect((result as { command: Record<string, unknown> }).command).not.toHaveProperty("permissionMode");
    expect(f.control.routine.mock.calls[0]?.[0]).toEqual(ownerA);
    expect(f.control.routine.mock.calls[0]?.[1]).not.toHaveProperty("owner");
    f.control.routine.mockClear();
    for (const request of [
      // bypassPermissions is a valid mode now (Core refuses it when wider than
      // the chat); an unknown mode is the invalid configuration.
      { name: "desktop_routine_create", arguments: { name: "Bad", instructions: "Bad", schedule: { kind: "manual" }, permissionMode: "root" } },
      { name: "desktop_routine_update", arguments: { id: "routine-1", patch: { enabled: true } } },
      { name: "desktop_routine_delete", arguments: { id: "routine-1" } },
      { name: "desktop_routine_cancel", arguments: { id: "routine-1" } },
    ]) expect((await a.client.callTool(request)).isError).toBe(true);
    expect(f.control.routine).not.toHaveBeenCalled();
  });

  it("offers scheduled runs only read-only Routine tools while chats retain mutations", async () => {
    const f = await fixture();
    const scheduled = await f.connect({ ...ownerA, routineRun: { routineId: "routine-1", runId: "run-1" } });
    const chat = await f.connect(ownerB);
    const scheduledTools = (await scheduled.client.listTools()).tools.map(tool => tool.name);
    const chatTools = (await chat.client.listTools()).tools.map(tool => tool.name);
    for (const action of ["list", "get", "runs"]) {
      expect(scheduledTools).toContain(`desktop_routine_${action}`);
      expect(chatTools).toContain(`desktop_routine_${action}`);
    }
    for (const action of ["create", "update", "delete", "run", "cancel"]) {
      expect(scheduledTools).not.toContain(`desktop_routine_${action}`);
      expect(chatTools).toContain(`desktop_routine_${action}`);
    }
    expect(f.control.routine).not.toHaveBeenCalled();
  });

  it("attests only a proven Routine rejection, never a timeout or generic RPC error", () => {
    const result = routineFailure(new DesktopRoutinePreDispatchError("Invalid workspace"), "desktop_routine_create", { "agenccode/toolUseId": "call-1" });
    expect(result).toMatchObject({ isError: true, _meta: { "agenc.desktopControl.effect": {
      toolUseId: "call-1", toolName: "desktop_routine_create", disposition: "confirmed_no_effect",
    } } });
    expect(routineFailure(new DesktopRoutinePreDispatchError("Invalid workspace"), "desktop_routine_create")).not.toHaveProperty("_meta");
    for (const error of [new Error("Request timed out"), new Error("ROUTINE_CONFLICT"), new Error("Invalid workspace")]) {
      expect(() => routineFailure(error, "desktop_routine_create", { "agenccode/toolUseId": "call-1" })).toThrow(error);
    }
  });
  it("never registers, removes or inspects global CLI configuration", async () => {
    const f = await fixture();
    await f.server.registerWithDaemon(); await f.server.registerWithDaemon();
    const config = f.server.sessionConfig(ownerA);
    expect(config).toMatchObject({ name: "agenc-desktop-control", transport: "http", localOnly: true, required: true });
    await f.server.stop();
    expect(f.cli).not.toHaveBeenCalled();
  });

  it("binds different credentials and callbacks to each trusted owner without owner tool arguments", async () => {
    const f = await fixture(); const a = await f.connect(ownerA); const b = await f.connect(ownerB);
    expect(a.config.headers?.Authorization).not.toEqual(b.config.headers?.Authorization);
    expect(f.server.sessionConfig(ownerA).headers?.Authorization).toEqual(a.config.headers?.Authorization);
    expect(resultText(await a.client.callTool({ name: "browser_tabs", arguments: {} }))).toEqual([{ id: "tab-conversation-a", ownerSessionId: ownerA.sessionId }]);
    expect(resultText(await b.client.callTool({ name: "terminal_list", arguments: {} }))).toEqual([{ id: "terminal-conversation-b", ownerSessionId: ownerB.sessionId }]);
    expect(f.pane.listTabs).toHaveBeenCalledExactlyOnceWith(ownerA);
    expect(f.terminal.listOwned).toHaveBeenCalledExactlyOnceWith(ownerB);
    // An extra model-supplied field cannot replace the closure's caller authority.
    await a.client.callTool({ name: "browser_tabs", arguments: { owner: ownerB, callerSessionId: ownerB.sessionId } });
    for (const [owner] of f.pane.listTabs.mock.calls) expect(owner).toEqual(ownerA);
    const { tools } = await a.client.listTools();
    for (const tool of tools) {
      expect(tool.inputSchema.properties).not.toHaveProperty("owner");
      expect(tool.inputSchema.properties).not.toHaveProperty("callerSessionId");
      expect(tool.inputSchema.properties).not.toHaveProperty("windowId");
    }
  });

  it("rejects cross-token reuse of an initialized transport before executing any tool", async () => {
    const f = await fixture(); const a = await f.connect(ownerA); const b = await f.connect(ownerB);
    expect(a.transport.sessionId).toBeTruthy();
    const response = await f.fetch(f.server.url!, { method: "POST", headers: {
      ...b.config.headers, "mcp-session-id": a.transport.sessionId!, "Content-Type": "application/json", Accept: "application/json, text/event-stream",
    }, body: JSON.stringify({ jsonrpc: "2.0", id: 55, method: "tools/call", params: { name: "browser_tabs", arguments: {} } }) });
    expect(response.status).toBe(403); expect(await response.text()).toContain("another session");
    expect(f.pane.listTabs).not.toHaveBeenCalled();
    expect(resultText(await a.client.callTool({ name: "browser_tabs", arguments: {} }))).toEqual([{ id: "tab-conversation-a", ownerSessionId: ownerA.sessionId }]);
    const noToken = await f.fetch(f.server.url!, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(noToken.status).toBe(401); await noToken.text();
  });

  it("invalidates private credentials and MCP transport IDs across stop/start", async () => {
    const f = await fixture(); const a = await f.connect(ownerA); const oldSessionId = a.transport.sessionId!;
    await a.client.close(); await f.server.stop(); await f.server.start();
    const stale = await f.fetch(f.server.url!, { headers: { ...a.config.headers, "mcp-session-id": oldSessionId, Accept: "text/event-stream" } });
    expect(stale.status).toBe(401); await stale.text();
    const next = f.server.sessionConfig(ownerA);
    expect(next.headers?.Authorization).not.toEqual(a.config.headers?.Authorization);
    const unknown = await f.fetch(f.server.url!, { headers: { ...next.headers, "mcp-session-id": oldSessionId, Accept: "text/event-stream" } });
    expect(unknown.status).toBe(400); expect(await unknown.text()).toContain("unknown mcp-session-id");
    expect(f.cli).not.toHaveBeenCalled();
  });

  it("publishes the complete private catalog and marks genuine reads as read-only", async () => {
    const f = await fixture(); const a = await f.connect(ownerA); const { tools } = await a.client.listTools();
    const names = tools.map(tool => tool.name).sort();
    expect(names).toEqual([
      "desktop_state", "desktop_settings_update", "desktop_settings_open", "desktop_session_open", "desktop_session_update", "desktop_project_select", "desktop_window_state", "desktop_window",
      "desktop_routine_list", "desktop_routine_get", "desktop_routine_create", "desktop_routine_update", "desktop_routine_delete", "desktop_routine_run", "desktop_routine_runs", "desktop_routine_cancel", "desktop_routines_open",
      "browser_tabs", "browser_open_tab", "browser_select_tab", "browser_close_tab", "browser_navigate", "browser_snapshot", "browser_read_text", "browser_click", "browser_type", "browser_press_key", "browser_scroll", "browser_back", "browser_forward", "browser_reload", "browser_screenshot", "browser_evaluate", "browser_wait_for", "browser_downloads", "browser_console",
      "terminal_list", "terminal_open", "terminal_read", "terminal_run", "terminal_type", "terminal_close",
    ].sort());
    for (const name of ["desktop_state", "browser_tabs", "browser_snapshot", "terminal_list", "terminal_read", "desktop_routine_list", "desktop_routine_get", "desktop_routine_runs"]) {
      expect(tools.find(tool => tool.name === name)?.annotations?.readOnlyHint).toBe(true);
    }
    for (const name of ["terminal_open", "terminal_run", "terminal_type", "terminal_close", "browser_evaluate", "desktop_routine_create", "desktop_routine_update", "desktop_routine_delete", "desktop_routine_run", "desktop_routine_cancel"]) {
      expect(tools.find(tool => tool.name === name)?.annotations?.readOnlyHint).not.toBe(true);
    }
  });

  it("uses separate owner-only Unix sockets and removes only its own endpoint", async () => {
    const first = await fixture(), second = await fixture();
    const path = first.server.socketPath!, other = second.server.socketPath!;
    expect(path).not.toBe(other); expect(Buffer.byteLength(path)).toBeLessThanOrEqual(103);
    const socket = await lstat(path), directory = await lstat(dirname(path));
    expect(socket.isSocket()).toBe(true); expect(socket.mode & 0o7777).toBe(0o600);
    expect(directory.mode & 0o7777).toBe(0o700); expect(socket.uid).toBe(process.getuid?.());
    expect(first.server.url).toBe(second.server.url); // Logical HTTP authority is not a listening TCP port.
    await first.server.stop();
    await expect(lstat(path)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(dirname(path))).rejects.toMatchObject({ code: "ENOENT" });
    expect((await lstat(other)).isSocket()).toBe(true);
    expect(resultText(await (await second.connect(ownerA)).client.callTool({ name: "browser_tabs", arguments: {} }))).toBeTruthy();
  });

  it("coalesces concurrent startup and fences a stop racing initial listen", async () => {
    const f = await fixture(); const initial = f.server.socketPath;
    expect(await Promise.all([f.server.start(), f.server.start()])).toEqual([f.server.url, f.server.url]);
    expect(f.server.socketPath).toBe(initial);
    await f.server.stop();
    const starting = f.server.start(); const rejected = expect(starting).rejects.toThrow("stopped during startup");
    await f.server.stop(); await rejected;
    expect(f.server.url).toBeNull(); expect(f.server.socketPath).toBeNull();
    await f.server.start(); expect(f.server.socketPath).not.toBe(initial);
  });

  it("carries the actual invocation identity in known navigation-error receipts over HTTP", async () => {
    const f = await fixture(); const a = await f.connect(ownerA);
    f.pane.navigate.mockRejectedValueOnce(new DesktopNavigationError("owned-tab", "https://old.test/", "https://bad.test/", -337, "ERR_HTTP2_PROTOCOL_ERROR", new Error("native failure")));
    const result = await a.client.callTool({ name: "browser_navigate", arguments: { tabId: "owned-tab", url: "https://bad.test/" },
      _meta: { "agenccode/toolUseId": "actual-call-7", "agenc.desktopControl.effect": { toolUseId: "spoof" } } });
    expect(result.isError).toBe(true);
    expect(resultText(result)).toMatchObject({ status: "navigation_failed", tabId: "owned-tab", code: "ERR_HTTP2_PROTOCOL_ERROR" });
    expect(result._meta).toMatchObject({ "agenc.desktopControl.effect": { toolUseId: "actual-call-7", toolName: "browser_navigate", disposition: "confirmed_committed" } });
    f.pane.navigate.mockRejectedValueOnce(new Error("generic failure"));
    const generic = await a.client.callTool({ name: "browser_navigate", arguments: { tabId: "owned-tab", url: "https://bad.test/" }, _meta: { "agenccode/toolUseId": "actual-call-8" } });
    expect(generic.isError).toBe(true); expect(generic._meta).toBeUndefined();
  });
});

describe("browser refusals before dispatch", () => {
  it("files a refused request as a known no-effect with the actual call identity", () => {
    const error = new BrowserPreDispatchError("Agent-owned browser tabs support only HTTP(S) pages. Use sandboxed file tools for local files.");
    const result = navigationFailure(error, "browser_open_tab", { "agenccode/toolUseId": "call-file-url", "agenc.desktopControl.effect": { toolUseId: "spoof" } });
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text)).toEqual({ status: "rejected", message: error.message });
    expect(result).toMatchObject({ _meta: { "agenc.desktopControl.effect": { version: 1, toolUseId: "call-file-url", toolName: "browser_open_tab",
      disposition: "confirmed_no_effect", evidence: expect.any(String) } } });
  });
  it("does not invent receipt identity without exact Core call metadata", () => {
    for (const meta of [undefined, {}, { "agenccode/toolUseId": "" }, { "agenccode/toolUseId": 3 }]) {
      expect(navigationFailure(new BrowserPreDispatchError("blocked"), "browser_click", meta as Record<string, unknown> | undefined)).not.toHaveProperty("_meta");
    }
  });
  it("delivers no-effect receipts over HTTP for entry refusals and keeps plain errors unknown", async () => {
    const f = await fixture(); const a = await f.connect(ownerA);
    f.pane.navigate.mockRejectedValueOnce(new BrowserPreDispatchError("Agent-owned browser tabs support only HTTP(S) pages."));
    const open = await a.client.callTool({ name: "browser_navigate", arguments: { tabId: "owned-tab", url: "file:///tmp/page.html" }, _meta: { "agenccode/toolUseId": "call-a" } });
    expect(open.isError).toBe(true);
    expect(open._meta).toMatchObject({ "agenc.desktopControl.effect": { toolUseId: "call-a", toolName: "browser_navigate", disposition: "confirmed_no_effect" } });
    f.pane.click.mockRejectedValueOnce(new BrowserPreDispatchError("Browser tab is not owned by this Desktop session."));
    const click = await a.client.callTool({ name: "browser_click", arguments: { tabId: "other-tab", ref: "e1" }, _meta: { "agenccode/toolUseId": "call-b" } });
    expect(click.isError).toBe(true);
    expect(click._meta).toMatchObject({ "agenc.desktopControl.effect": { toolUseId: "call-b", toolName: "browser_click", disposition: "confirmed_no_effect" } });
    f.pane.click.mockRejectedValueOnce(new Error("renderer crashed mid-click"));
    const unknown = await a.client.callTool({ name: "browser_click", arguments: { tabId: "owned-tab", ref: "e1" }, _meta: { "agenccode/toolUseId": "call-c" } });
    expect(unknown.isError).toBe(true); expect(unknown._meta).toBeUndefined();
    // Reads that Core still admits as side-effecting get the same receipt for an entry refusal.
    f.pane.snapshot.mockRejectedValueOnce(new BrowserPreDispatchError("Browser tab is not owned by this Desktop session."));
    const snapshot = await a.client.callTool({ name: "browser_snapshot", arguments: { tabId: "other-tab" }, _meta: { "agenccode/toolUseId": "call-d" } });
    expect(snapshot.isError).toBe(true);
    expect(snapshot._meta).toMatchObject({ "agenc.desktopControl.effect": { toolUseId: "call-d", toolName: "browser_snapshot", disposition: "confirmed_no_effect" } });
  });
});

describe("window refusals before any native call", () => {
  it("files a refused resize as a known no-effect bound to the actual call", () => {
    const error = new DesktopWindowPreDispatchError("Exit fullscreen before resizing the window.");
    const result = windowFailure(error, "desktop_window", { "agenccode/toolUseId": "call-window", "agenc.desktopControl.effect": { toolUseId: "spoof" } });
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text)).toEqual({ status: "rejected", message: error.message });
    expect(result).toMatchObject({ _meta: { "agenc.desktopControl.effect": { version: 1, toolUseId: "call-window", toolName: "desktop_window",
      disposition: "confirmed_no_effect", evidence: expect.any(String) } } });
  });

  it("rethrows a failure that followed a native transition, and invents no identity", () => {
    const sent = new Error("Native window transition was not acknowledged. Inspect window state before retrying.");
    expect(() => windowFailure(sent, "desktop_window", { "agenccode/toolUseId": "call" })).toThrow(sent);
    for (const meta of [undefined, {}, { "agenccode/toolUseId": "" }, { "agenccode/toolUseId": 4 }]) {
      expect(windowFailure(new DesktopWindowPreDispatchError("no window"), "desktop_window", meta as Record<string, unknown> | undefined)).not.toHaveProperty("_meta");
    }
  });

  it("reaches Core through the registered tool over HTTP", async () => {
    const f = await fixture(); const a = await f.connect(ownerA);
    f.control.window.mockRejectedValueOnce(new DesktopWindowPreDispatchError("Exit fullscreen before resizing the window."));
    const refused = await a.client.callTool({ name: "desktop_window", arguments: { action: "resize", fraction: 0.75 }, _meta: { "agenccode/toolUseId": "call-w1" } });
    expect(refused.isError).toBe(true);
    expect(refused._meta).toMatchObject({ "agenc.desktopControl.effect": { toolUseId: "call-w1", toolName: "desktop_window", disposition: "confirmed_no_effect" } });
    f.control.window.mockRejectedValueOnce(new Error("Native window transition was not acknowledged."));
    const unknown = await a.client.callTool({ name: "desktop_window", arguments: { action: "maximize" }, _meta: { "agenccode/toolUseId": "call-w2" } });
    expect(unknown.isError).toBe(true); expect(unknown._meta).toBeUndefined();
  });
});

describe("navigation receipt authenticity", () => {
  it("does not accept plain errors or shape/name spoofs", () => {
    const spoof = Object.assign(new Error("failure"), { name: "DesktopNavigationError", tabId: "tab", errno: -337, code: "ERR_HTTP2_PROTOCOL_ERROR" });
    expect(() => navigationFailure(spoof, "browser_navigate", { "agenccode/toolUseId": "call" })).toThrow(spoof);
    expect(() => navigationFailure(new Error("timeout"), "browser_navigate", { "agenccode/toolUseId": "call" })).toThrow("timeout");
  });
  it("does not invent receipt identity when exact Core call metadata is absent", () => {
    const error = new DesktopNavigationError("tab", "", "https://bad.test/", -337, "ERR_HTTP2_PROTOCOL_ERROR", null);
    for (const meta of [undefined, {}, { toolUseId: "wrong-key" }, { "agenccode/toolUseId": "" }, { "agenccode/toolUseId": 7 }]) {
      const result = navigationFailure(error, "browser_navigate", meta);
      expect(result.isError).toBe(true); expect(result).not.toHaveProperty("_meta");
    }
  });
});

describe("native endpoint authority challenge", () => {
  const nonce = "a".repeat(64);
  const challenge = (authorization: string) => ({ nonce,
    authorizationHash: createHash("sha256").update(authorization).digest("hex") });
  const post = (server: BrowserMcpServer, body: unknown, options: RequestInit = {}) => (server.socketPath ? createUnixMcpFetch(server.socketPath) : fetch)(`${server.url}/authority`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), ...options,
  });

  it("proves only a previously bound live endpoint before receiving its bearer token", async () => {
    const f = await fixture(); const config = f.server.sessionConfig(ownerA);
    const prove = vi.fn(async () => ({ signature: "native-signed-nonce", ignored: "not returned" }));
    f.server.setAuthorityProof(prove);
    const response = await post(f.server, challenge(config.headers!.Authorization!));
    expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json(); expect(body).toEqual({ signature: "native-signed-nonce" });
    expect(prove).toHaveBeenCalledExactlyOnceWith(config, nonce);
    expect(JSON.stringify(body)).not.toContain(config.headers!.Authorization!);
    expect(JSON.stringify(body)).not.toContain(ownerA.sessionId);
    expect(f.pane.listTabs).not.toHaveBeenCalled(); expect(f.cli).not.toHaveBeenCalled();
  });

  it("rejects unknown hashes and invalid challenges without issuing proofs or owners", async () => {
    const f = await fixture(); const prove = vi.fn(() => ({ signature: "must not sign" })); f.server.setAuthorityProof(prove);
    const valid = { nonce, authorizationHash: "b".repeat(64) };
    for (const body of [valid, { ...valid, nonce: "A".repeat(64) }, { ...valid, nonce: "a".repeat(63) },
      { ...valid, authorizationHash: "B".repeat(64) }, { ...valid, owner: ownerA }, [], null]) {
      const response = await post(f.server, body);
      expect([400, 403]).toContain(response.status);
      expect(await response.text()).not.toContain(ownerA.sessionId);
    }
    expect(prove).not.toHaveBeenCalled();
  });

  it("enforces the 4KB JSON, method, path, Host and Origin boundary before proof", async () => {
    const f = await fixture(); const config = f.server.sessionConfig(ownerA); const body = challenge(config.headers!.Authorization!);
    const prove = vi.fn(() => ({ signature: "signed" })); f.server.setAuthorityProof(prove);
    const requests = [
      post(f.server, body, { body: "{not-json" }),
      post(f.server, body, { body: " ".repeat(4097) }),
      post(f.server, body, { method: "GET", body: undefined }),
      f.fetch(`${f.server.url!}/authority?unexpected=1`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      post(f.server, body, { headers: { "Content-Type": "application/json", Origin: "https://attacker.invalid" } }),
      post(f.server, body, { headers: { "Content-Type": "application/json", Origin: "null" } }),
      post(f.server, body, { headers: { "Content-Type": "text/plain" } }),
    ];
    const responses = await Promise.all(requests);
    expect(responses.map(response => response.status)).toEqual([400, 413, 405, 400, 403, 403, 415]);
    await Promise.all(responses.map(response => response.text())); expect(prove).not.toHaveBeenCalled();
    // Node fetch rewrites Host; use an actual HTTP request to exercise the
    // server's rebinding guard instead of testing the client's normalization.
    const badHostStatus = await new Promise<number | undefined>((resolve, reject) => {
      const request = httpRequest(`${f.server.url!}/authority`, { socketPath: f.server.socketPath!, method: "POST", headers: {
        "Content-Type": "application/json", Host: "attacker.invalid",
      } }, response => { response.resume(); response.once("end", () => resolve(response.statusCode)); });
      request.once("error", reject); request.end(JSON.stringify(body));
    });
    expect(badHostStatus).toBe(403); expect(prove).not.toHaveBeenCalled();
    const allowedOrigin = await post(f.server, body, { headers: { "Content-Type": "application/json", Origin: new URL(f.server.url!).origin } });
    expect(allowedOrigin.status).toBe(200); await allowedOrigin.text();
  });

  it("refuses a revoked window and a proof that finishes after revocation", async () => {
    const f = await fixture(); const config = f.server.sessionConfig(ownerA); const body = challenge(config.headers!.Authorization!);
    let release!: (proof: { signature: string }) => void;
    const prove = vi.fn(() => new Promise<{ signature: string }>(resolve => { release = resolve; })); f.server.setAuthorityProof(prove);
    const pending = post(f.server, body); await vi.waitFor(() => expect(release).toBeDefined());
    f.server.revokeWindow(ownerA.windowId); release({ signature: "revoked-signature" });
    const result = await pending; expect(result.status).toBe(403); expect(await result.text()).not.toContain("revoked-signature");
    const revoked = await post(f.server, body); expect(revoked.status).toBe(403); await revoked.text();
    expect(prove).toHaveBeenCalledOnce();
  });

  it("does not return a late proof during shutdown or accept old hashes after restart", async () => {
    const f = await fixture(); const config = f.server.sessionConfig(ownerA); const body = challenge(config.headers!.Authorization!);
    let release!: (proof: { signature: string }) => void;
    const prove = vi.fn(() => new Promise<{ signature: string }>(resolve => { release = resolve; })); f.server.setAuthorityProof(prove);
    const pending = post(f.server, body); await vi.waitFor(() => expect(release).toBeDefined());
    const stopping = f.server.stop(); release({ signature: "stopped-signature" });
    const result = await pending; expect(result.status).toBe(503); expect(await result.text()).not.toContain("stopped-signature");
    await stopping; await f.server.start();
    const stale = await post(f.server, body); expect(stale.status).toBe(403); await stale.text();
    expect(prove).toHaveBeenCalledOnce();
  });

  it("keeps signing failures generic and never enables the proof route for legacy mode", async () => {
    const f = await fixture(); const config = f.server.sessionConfig(ownerA);
    f.server.setAuthorityProof(() => { throw new Error(`signing failed ${config.headers!.Authorization}`); });
    const failure = await post(f.server, challenge(config.headers!.Authorization!));
    expect(failure.status).toBe(500); expect(await failure.text()).toBe("authority proof unavailable");
    const legacy = new BrowserMcpServer({} as BrowserPane, {} as TerminalHost, async () => ""); servers.push(legacy); await legacy.start();
    const prove = vi.fn(() => ({ signature: "legacy-not-allowed" })); legacy.setAuthorityProof(prove);
    const unavailable = await post(legacy, challenge(config.headers!.Authorization!));
    expect(unavailable.status).toBe(404); await unavailable.text(); expect(prove).not.toHaveBeenCalled();
  });
});

describe("Messages is an interactive Desktop chat capability", () => {
  it("only binds active-chat tools to a chat, never a routine, terminal or paired client", async () => {
    const f = await fixture();
    const host = vi.fn(async () => ({ status: "declined" } as const));
    f.server.setMessageHost(host);
    const scheduled = await f.connect({ ...ownerA, routineRun: { routineId: "routine", runId: "scheduled" } });
    const native = await f.connect(ownerB);
    const tools = async (c: Client) => (await c.listTools()).tools.map(t => t.name).filter(n => n.startsWith("desktop_messages_")).sort();
    const both = ["desktop_messages_receive", "desktop_messages_send"];
    expect(await tools(scheduled.client)).toEqual([]);
    expect(await tools(native.client)).toEqual(both);
    await native.client.callTool({ name: both[0]!, arguments: { from: "someone" } });
    expect(host).toHaveBeenCalledWith(expect.objectContaining({ sessionId: ownerB.sessionId, windowId: ownerB.windowId, agent: "core" }),
      { kind: "receive", contact: "someone" });
    for (const [label, session] of [["terminal", ""], ["paired Market client", ""], ["codex", "local-codex"], ["claude-code", "local-claude"]] as const) {
      const binding = f.server.marketOnlyBinding({ label, market: { agentConnection: async () => { throw Error("not used"); } },
        ...(session && { chatSession: session }) });
      const transport = new StreamableHTTPClientTransport(new URL(binding.endpoint), { fetch: f.fetch,
        requestInit: { headers: { Authorization: "Bearer " + binding.token } } });
      const client = new Client({ name: "test", version: "1" });
      clients.push(client);
      await client.connect(transport);
      expect(await tools(client)).toEqual(session ? both : []);
      if (!session) continue;
      host.mockClear();
      await client.callTool({ name: both[1]!, arguments: { to: "other", text: "bad\u202e" } });
      expect(host).not.toHaveBeenCalled();
      const refused = await client.callTool({ name: both[1]!, arguments: { to: "other", text: "Hello" } });
      expect(resultText(refused)).toMatchObject({ status: "declined" });
      expect(host).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: session, agent: label }),
        { kind: "send", text: "Hello", contact: "other" });
    }
  });
});

it("a direct call with the chat token waits for the owner's words card, even with approval in the input", async () => {
  const f = await fixture();
  const exchange = vi.fn(async () => ({}));
  f.server.setMarketHost({ agentConnection: async () => ({ agentId: "a", client: { call: exchange } as never }) });
  const ask = vi.fn(async () => false);
  const turn = {};
  f.server.setMarketChats(id => id === ownerA.sessionId ? { turn, mode: "default", ask } : undefined);
  const { client } = await f.connect(ownerA);
  const result = await client.callTool({ name: "market_job", arguments: { ...send, approved: true },
    _meta: { chatSession: "other", permissionMode: "bypassPermissions" } });
  expect(result.isError).toBe(true);
  expect(ask).toHaveBeenCalledWith("market_job", expect.objectContaining(send), expect.objectContaining({
    reason: expect.stringContaining(send.message.body), onceOnly: true }), expect.any(AbortSignal));
  expect(exchange).not.toHaveBeenCalled();
});

it("checks outside and Windows chat bindings but leaves a terminal connection alone", async () => {
  const f = await fixture();
  const exchange = vi.fn(async () => ({}));
  const market = { agentConnection: async () => ({ agentId: "a", client: { call: exchange } as never }) };
  const ask = vi.fn(async () => false);
  const turn = {};
  f.server.setMarketChats(id => id === ownerA.sessionId ? { turn, mode: "default", ask } : undefined);
  for (const options of [{ chatSession: ownerA.sessionId }, { nativeSession: "native-id", nativeChat: ownerA.sessionId }, {}]) {
    const binding = f.server.marketOnlyBinding({ label: "test", market, ...options });
    const transport = new StreamableHTTPClientTransport(new URL(binding.endpoint), { fetch: f.fetch,
      requestInit: { headers: { Authorization: "Bearer " + binding.token } } });
    const client = new Client({ name: "test", version: "1" });
    clients.push(client);
    await client.connect(transport);
    const result = await client.callTool({ name: "market_job", arguments: send });
    expect(result.isError === true).toBe(Object.keys(options).length > 0);
  }
  expect(ask).toHaveBeenCalledTimes(2);
  expect(exchange).toHaveBeenCalledOnce();
});
