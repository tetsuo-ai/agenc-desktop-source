import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IpcEvent } from "../src/shared/types.js";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";

// One approval for Market actions. The pinned Core asks the person to vouch
// that an MCP tool it does not know writes no files ("Write targets unknown").
// For Desktop's own Market tools on the server Desktop attached to the chat,
// Desktop answers that itself, so the Market card is the only approval. Every
// other request still reaches the person. The daemon is a fixture.
const mocks = vi.hoisted(() => ({
  request: vi.fn(), spawn: vi.fn(), attach: vi.fn(), resume: vi.fn(), connect: vi.fn(),
  listeners: [] as ((message: JsonObject) => void)[],
  releaseSend: undefined as (() => void) | undefined,
  connectOptions: [] as { onDisconnect?: (error?: Error) => void; capabilities?: JsonObject }[],
  pendingRequests: [] as JsonObject[],
  activeTurnId: undefined as string | undefined,
}));
vi.mock("electron", () => ({ app: { getVersion: () => "test" }, shell: {} }));
vi.mock("../src/main/keystore.js", () => ({ decryptProviderKeys: () => ({}), listProviderKeys: () => [] }));
vi.mock("../src/main/providerEnvOverrides.js", async (importOriginal) => ({ ...await importOriginal<Record<string, unknown>>(), providerEnvOverrides: () => ({}) }));
vi.mock("../src/main/compactionEnvOverrides.js", () => ({ compactionEnvOverrides: () => ({}) }));
vi.mock("../src/main/providerAuth.js", () => ({ providerAuthEnvOverrides: () => ({}), getProviderAuthState: () => ({}) }));
vi.mock("../src/main/daemon/cli.js", () => ({
  packagedWhisperEngineError: () => undefined, agencSpawnEnv: () => ({}), resolveAgencCommand: () => "/never-executed-core",
  createCliBridgeFields: () => ({}), providerStatus: async () => [],
  runCliLogin: async () => {}, invalidateAccountAccess: () => {},
  runAgencCli: () => { throw new Error("Unexpected CLI execution"); },
  resolveAgencCliCwd: () => "/fixture/project", spawnPathEnv: () => ({}),
}));
vi.mock("../src/main/daemon/plugins.js", () => ({ createPluginBridgeFields: () => ({ mcpAuthRuns: new Map() }), pluginStatus: async () => ({ errors: [] }) }));
vi.mock("../src/vendor/agenc-sdk/index.js", async original => ({
  ...await original<typeof import("../src/vendor/agenc-sdk/index.js")>(),
  resolveAgencHome: () => "/fixture/agenc", resolveDaemonSocketPath: () => "/fixture/agenc/socket", connect: mocks.connect,
}));
import { DaemonBridge } from "../src/main/daemon.js";
import { coreNoFsWriteReason } from "../src/main/market/marketToolAttestation.js";

const session = "conv-market", turnId = "turn-market-1";
const cwd = "/fixture/project", time = "2026-11-25T15:00:00.000Z";
const row = { sessionId: session, agentId: session, cwd, status: "idle", createdAt: time };
const server = "agenc-desktop-control";
let bridge: DaemonBridge;
let events: IpcEvent[];
let attachServer: string | null;


function notify(params: JsonObject, method = "event.session_event"): void {
  for (const listener of mocks.listeners) listener({ jsonrpc: "2.0", method, params: { sessionId: session, ...params } });
}
function cards() {
  return events.filter((event): event is Extract<IpcEvent, { kind: "permission-request" }> => event.kind === "permission-request")
    .map(event => event.permission);
}
const rpcs = (method: string) => mocks.request.mock.calls.filter(([name]) => name === method).map(([, params]) => params as JsonObject);
function request(requestId: string, toolName: string, extra: JsonObject = {}): JsonObject {
  return { eventId: `${requestId}:request_permissions`, requestId, callId: `call_${requestId}`, turnId, clientMessageId: "cm-1",
    toolName, input: { action: "create", name: "Proofreading" }, ...extra };
}
function marketAsk(requestId: string, tool = "market_offer", serverName = server): JsonObject {
  return request(requestId, `mcp.${serverName}.${tool}`, {
    permissions: ["tool.use", "mcp_no_fs_writes"], reason: coreNoFsWriteReason(serverName, tool) });
}

async function startTurn(): Promise<void> {
  expect(bridge.prompt({ sessionId: session, content: "make a proofreading service", operationId: "op-1", clientMessageId: "cm-1" }).accepted).toBe(true);
  await vi.waitFor(() => expect(rpcs("message.send")).toHaveLength(1));
  notify({ event: { type: "user_message", messageId: "cm-1", payload: { message: "make a proofreading service", messageId: "cm-1" } } });
  notify({ turnId, clientMessageId: "cm-1", event: { type: "turn_started", payload: { turnId, clientMessageId: "cm-1" } } });
}

beforeEach(async () => {
  vi.resetAllMocks(); events = []; mocks.listeners = []; mocks.releaseSend = undefined;
  mocks.connectOptions = []; mocks.pendingRequests = []; mocks.activeTurnId = undefined;
  attachServer = server;
  mocks.request.mockImplementation(async (method: string, params: JsonObject) => {
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: [row] };
    if (method === "tool.approve" || method === "tool.deny" || method === "session.cancelTurn") return {};
    if (method === "session.mcp.addServer") {
      const config = params.config as { name: string };
      return { success: true, sessionId: params.sessionId, serverName: config.name, toolCount: 12 };
    }
    if (method === "message.send") {
      await new Promise<void>(resolve => { mocks.releaseSend = resolve; });
      return { messageId: "cm-1", disposition: "accepted", terminal: { code: 0, message: "done" } };
    }
    // Core names the session's permission mode; the attestation is answered only in a known mode other than Plan.
    if (method === "permission.list") return { permissions: [{ permissionId: "mode:fixture", subject: "permission-mode", action: "default", scope: "session" }],
      pendingRequests: mocks.pendingRequests };
    if (method === "session.transcript.v2") return { schemaVersion: 2, sessionId: session, runId: session,
      historyEpoch: "fixture", asOfSequence: 0, messages: [], planModeSequence: 0 };
    if (method === "session.snapshot" || method === "session.applyConfig") return {};
    throw new Error(`Unexpected RPC ${method}`);
  });
  mocks.attach.mockResolvedValue({ attach: { agentId: session, sessionIds: [session] } });
  mocks.resume.mockImplementation(async (sessionId: string) => ({ sessionId }));
  mocks.connect.mockImplementation(async (options: (typeof mocks.connectOptions)[number]) => {
    mocks.connectOptions.push(options);
    return {
      request: mocks.request, close: async () => {}, listAgents: async () => ({ agents: [] }), onNotification: () => () => {},
      onSessionNotification: (_id: string, listener: (message: JsonObject) => void) => {
        mocks.listeners.push(listener);
        return () => { mocks.listeners = mocks.listeners.filter(item => item !== listener); };
      },
      spawnAgent: mocks.spawn, resumeSession: mocks.resume, attachAgent: mocks.attach, stopAgent: async () => {},
    };
  });
  bridge = new DaemonBridge(); bridge.setPush(event => events.push(event));
  if (process.env.MARKET_ATTEST_NO_TOOLS !== "1") bridge.setDesktopToolConfig(() => {
    if (attachServer === null) throw new Error("no Desktop tools");
    return { name: attachServer, transport: "http", endpoint: "http://localhost/mcp", headers: { Authorization: "Bearer x" }, localOnly: true, required: true };
  });
  await bridge.start();
});
afterEach(async () => { mocks.releaseSend?.(); await bridge.stop(); });

describe("Market tools ask once, on the Market card", () => {
  it("answers Core's no-file-write question for a Market tool itself: no card, this call only", async () => {
    await startTurn();
    await vi.waitFor(() => expect(rpcs("session.mcp.addServer")).toHaveLength(1));
    for (const [id, tool] of [["r1", "market_offer"], ["r2", "market_find"], ["r3", "market_hire"], ["r4", "market_post"],
      ["r5", "market_work"], ["r6", "market_review"], ["r7", "market_status"], ["r8", "market_open_tasks"]] as const) {
      notify(marketAsk(id, tool), "event.permission_request");
    }
    await vi.waitFor(() => expect(rpcs("tool.approve")).toHaveLength(8));
    expect(rpcs("tool.approve")[0]).toEqual({ sessionId: session, requestId: "r1", scope: "once" });
    expect(cards()).toEqual([]);
    expect(rpcs("tool.deny")).toEqual([]);
  });

  it("still asks the person for a shell command, a file edit and another server's tool in the same chat", async () => {
    await startTurn();
    await vi.waitFor(() => expect(rpcs("session.mcp.addServer")).toHaveLength(1));
    notify(request("shell", "exec_command", { permissions: ["tool.use"], input: { cmd: "rm -rf build" }, reason: "Permission required to use exec_command" }), "event.permission_request");
    notify(request("edit", "Write", { permissions: ["tool.use"], input: { file_path: "README.md", content: "x" } }), "event.permission_request");
    notify(marketAsk("other", "market_offer", "someone-else"), "event.permission_request");
    notify(marketAsk("terminal", "terminal_run"), "event.permission_request");
    notify(request("escape", `mcp.${server}.market_offer`, { permissions: ["tool.use", "mcp_no_fs_writes", "run_without_sandbox"],
      reason: coreNoFsWriteReason(server, "market_offer") }), "event.permission_request");
    await vi.waitFor(() => expect(cards().map(card => card.requestId)).toEqual(["shell", "edit", "other", "terminal", "escape"]));
    expect(rpcs("tool.approve")).toEqual([]);
  });

  it("asks the person in Plan mode", async () => {
    await startTurn();
    await vi.waitFor(() => expect(rpcs("session.mcp.addServer")).toHaveLength(1));
    notify({ turnId, clientMessageId: "cm-1", event: { type: "run_runtime_settings_changed", payload: { permissionMode: "plan" } } });
    notify(marketAsk("plan"), "event.permission_request");
    await vi.waitFor(() => expect(cards().map(card => card.requestId)).toEqual(["plan"]));
    expect(rpcs("tool.approve")).toEqual([]);
  });

  it("asks the person when this app attached no Desktop tools to the chat", async () => {
    await bridge.stop();
    vi.stubEnv("MARKET_ATTEST_NO_TOOLS", "1");
    try {
      events = []; mocks.request.mockClear();
      bridge = new DaemonBridge(); bridge.setPush(event => events.push(event));
      await bridge.start();
      await startTurn();
      notify(marketAsk("r1"), "event.permission_request");
      await vi.waitFor(() => expect(cards().map(card => card.requestId)).toEqual(["r1"]));
      expect(rpcs("session.mcp.addServer")).toEqual([]);
      expect(rpcs("tool.approve")).toEqual([]);
    } finally { vi.unstubAllEnvs(); }
  });
});
