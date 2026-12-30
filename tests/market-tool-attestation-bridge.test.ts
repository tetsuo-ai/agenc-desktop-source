import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chatWallet, LIMIT_FAILED, openChatWallet } from "../src/main/chatWallet.js";
import { calls, marketServer, modes, send } from "./helpers/market-words.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IpcEvent } from "../src/shared/types.js";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";

// One approval for Market actions. The pinned Core asks the person to vouch
// that an MCP tool it does not know writes no files ("Write targets unknown").
// For Desktop's own Market tools on the server Desktop attached to the chat,
// Desktop answers that itself, so the Market card is the only approval. Every
// other request still reaches the person. The daemon is a fixture.
const mocks = vi.hoisted(() => ({
  sheet: vi.fn(), list: vi.fn(), stop: vi.fn(), request: vi.fn(), spawn: vi.fn(), attach: vi.fn(), resume: vi.fn(), connect: vi.fn(),
  listeners: [] as ((message: JsonObject) => void)[],
  releaseSend: undefined as ((code?: number) => void) | undefined,
  connectOptions: [] as { onDisconnect?: (error?: Error) => void; capabilities?: JsonObject }[],
  pendingRequests: [] as JsonObject[],
  activeTurnId: undefined as string | undefined,
}));
vi.mock("electron", () => ({ dialog: { showMessageBox:mocks.sheet }, app: { getVersion: () => "test", getPath: () => "/fixture/Desktop" }, shell: {} }));
vi.mock("../src/main/daemon/sessionFiles.js", async original => ({
  ...await original<typeof import("../src/main/daemon/sessionFiles.js")>(),
  findRollout: async () => ({rolloutPath:"/fixture/thread.jsonl",resumeId:"conv-market"}),
  resumeSourceProof: async () => ({fixture:true}),
}));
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
import { messageReviewHost } from "../src/main/messages/agentReview.js";
import { messageSessions } from "../src/main/messageSessions.js";
import { DaemonBridge } from "../src/main/daemon.js";
import { coreNoFsWriteReason } from "../src/main/market/marketToolAttestation.js";

const session = "conv-market", turnId = "turn-market-1";
const cwd = "/fixture/project";
const row = { sessionId: session, agentId: session, cwd, status: "idle", createdAt: "" };
const server = "agenc-desktop-control";
const limited = "agenc-messages";
const releaseBinding = vi.fn();
let selection: {model:string;provider:string};
const fixed = { frozenPermissionMode:true, deferMcpTools:false,
  enabledTools:["desktop_messages_send","desktop_messages_receive","market_find","market_open_tasks","market_inquiry"]
    .map(name => "mcp." + limited + "." + name) };
const listed = (toolPolicy?: unknown, live = session, simpleMode = !!toolPolicy) => ({agents:[{
  agentId:session, status:"running", agentPath:"/root", createdAt:row.createdAt, activeSessionIds:[live], metadata:{toolPolicy, runtimeOptions:{simpleMode}} }]});
let bridge: DaemonBridge;
let events: IpcEvent[];
let attachServer: string | null;
const openCalls = new Set<string>();
const closesCalls = /^(session\.permissions\.mutateRule|session\.hooks\.setDisabled|session\.mcp\.(add|remove|disable|enable|reconnect)Server|session\.applyConfig|daemon\.reload)$/;
function committed(callId: string) {
  openCalls.delete(callId);
  notify({turnId, clientMessageId:"cm-1", event:{type:"effect_result",
    payload:{callId, toolName:"mcp." + server + ".desktop_messages_send", outcome:"committed"}}});
}
function complete(callId: string, tool = "desktop_messages_send", isError = false) {
  openCalls.delete(callId);
  notify({turnId, clientMessageId:"cm-1", event:{type:"tool_call_completed",
    payload:{callId, toolName:"mcp." + server + "." + tool, result:"done", isError}}});
}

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

let profile: string;
beforeEach(async () => {
  profile = mkdtempSync(join(tmpdir(),"market-bridge-"));
  openChatWallet(profile);
  row.createdAt = new Date().toISOString();
  vi.resetAllMocks(); events = []; mocks.listeners = []; mocks.releaseSend = undefined;
  mocks.connectOptions = []; mocks.pendingRequests = []; mocks.activeTurnId = undefined;
  attachServer = server;
  selection = {model:"current",provider:"deepseek"};
  openCalls.clear();
  mocks.list.mockResolvedValue(listed(fixed));
  mocks.stop.mockResolvedValue({agentId:session,stopped:true});
  mocks.request.mockImplementation(async (method: string, params: JsonObject) => {
    const sessionId = params?.sessionId;
    // A Core refresh closes every outstanding request on the old transport.
    if (openCalls.size && closesCalls.test(method)) {
      for (const callId of openCalls) complete(callId, "desktop_messages_send", true);
      throw new Error("MCP error -32000: Connection closed");
    }
    if (method === "agent.create") {
      mocks.attach.mockResolvedValue({ attach: { agentId:session, sessionIds:["session_new"], runtimeSettings:selection } });
      mocks.list.mockResolvedValue(listed(params.toolPolicy,"session_new"));
      return {sessionId:"session_new", agentId:session, createdAt:row.createdAt, status:"running", metadata:{toolPolicy:params.toolPolicy}};
    }
    if (method === "session.setModel") return {sessionId, applied:true, model:params.model};
    if (method === "session.setPermissionMode") return {sessionId, applied:true, previousMode:"default", mode:params.mode};
    if (method === "session.hooks.status") return {sessionId,available:true,sourcePath:"",issues:[],hooks:[],diagnostics:[],disabled:false,effectiveDisabled:false};
    if (method === "session.hooks.setDisabled") return {sessionId,applied:true,disabled:true,effectiveDisabled:true};
    if (method === "session.mcp.status") {
      const tools = [...fixed.enabledTools, ...fixed.enabledTools.map(name=>name.replace(limited,server)), "mcp." + server + ".desktop_state"]
        .map(name => ({ serverName:name.split(".")[1], name }));
      return {sessionId, revision:1, tools, servers:[server,limited,"other"].map(name =>
        ({name,transport:"http",required:true,enabled:true,state:"connected",
          toolCount:tools.filter(t=>t.serverName === name).length}))};
    }
    if (method === "session.permissions.mutateRule") return {...params,applied:true};
    if (method === "session.cancelTurn") {
      mocks.releaseSend?.(130);
      return {sessionId, activeTurnId:turnId, cancelled:true};
    }
    if (method === "daemon.reload") return {};
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: [row] };
    if (method === "tool.approve" || method === "tool.deny") return {};
    if (method === "session.mcp.addServer") {
      const config = params.config as { name: string };
      return { success: true, sessionId: params.sessionId, serverName: config.name, toolCount: config.name === limited ? 5 : 12 };
    }
    if (method === "message.send") {
      const code = await new Promise<number>(resolve => { mocks.releaseSend = (code = 0) => resolve(code); });
      return { messageId: params.clientMessageId, disposition: "accepted", terminal: { code, message: "done" } };
    }
    // Core names the session's permission mode; the attestation is answered only in a known mode other than Plan.
    if (method === "permission.list") return { permissions: [{ permissionId: "mode:fixture", subject: "permission-mode", action: "default", scope: "session" }],
      pendingRequests: mocks.pendingRequests };
    if (method === "session.transcript.v2") return { schemaVersion: 2, sessionId: session, runId: session,
      historyEpoch: "fixture", asOfSequence: 0, messages: [], planModeSequence: 0 };
    if (method === "session.snapshot" || method === "session.applyConfig") return {};
    throw new Error(`Unexpected RPC ${method}`);
  });
  mocks.attach.mockResolvedValue({ attach: { agentId: session, sessionIds: [session], runtimeSettings:selection } });
  mocks.resume.mockImplementation(async (sessionId: string) => ({ sessionId }));
  mocks.connect.mockImplementation(async (options: (typeof mocks.connectOptions)[number]) => {
    mocks.connectOptions.push(options);
    return {
      request: mocks.request, close: async () => {}, listAgents: mocks.list, onNotification: () => () => {},
      onSessionNotification: (_id: string, listener: (message: JsonObject) => void) => {
        mocks.listeners.push(listener);
        return () => { mocks.listeners = mocks.listeners.filter(item => item !== listener); };
      },
      spawnAgent: mocks.spawn, resumeSession: mocks.resume, attachAgent: mocks.attach, stopAgent: mocks.stop,
    };
  });
  bridge = new DaemonBridge(); bridge.setPush(event => events.push(event));
  if (process.env.MARKET_ATTEST_NO_TOOLS !== "1") bridge.setDesktopToolConfig(() => {
    if (attachServer === null) throw new Error("no Desktop tools");
    return { name: attachServer, transport: "http", endpoint: "http://localhost/mcp", headers: { Authorization: "Bearer x" }, localOnly: true, required: true };
  });
  bridge.setMessageToolConfig?.(() => ({name:limited,transport:"http",endpoint:"http://127.0.0.1:41234/mcp",
    headers:{Authorization:"Bearer " + "a".repeat(64)},localOnly:true,required:true}), releaseBinding, () => true);
  await bridge.start();
});
afterEach(async () => { mocks.releaseSend?.(); await bridge.stop(); rmSync(profile,{recursive:true,force:true}); });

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

  it("shows the person the agent's words to other people, and answers a reading call of the same tool itself", async () => {
    await startTurn();
    await vi.waitFor(() => expect(rpcs("session.mcp.addServer")).toHaveLength(1));
    notify({ ...marketAsk("read", "market_job"), input: { jobId: "job-1", action: "history" } }, "event.permission_request");
    await vi.waitFor(() => expect(rpcs("tool.approve")).toEqual([{ sessionId: session, requestId: "read", scope: "once" }]));
    const input = { jobId: "job-1", action: "send", message: { kind: "reply", id: "00000000-0000-4000-8000-000000000001", parent: null, body: "The notes of the project." } };
    notify({ ...marketAsk("send", "market_job"), input }, "event.permission_request");
    notify({ ...marketAsk("ask", "market_inquiry"), input: { action: "ask", listing: "L", text: "When?" } }, "event.permission_request");
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    expect(cards()).toMatchObject([
      { requestId: "send", toolName: `mcp.${server}.market_job`, input, reason: "Job job-1\nSends this message to the other side of the job:\nThe notes of the project." },
      { requestId: "ask", reason: "Listing L\nPosts this where anyone can read it:\nWhen?" }]);
    expect(rpcs("tool.approve")).toHaveLength(1);
    expect(bridge.respondPermission(cards()[0]!.pendingId, { behavior: "allow", scope: "once" })).toBe(true);
    expect(bridge.respondPermission(cards()[1]!.pendingId, { behavior: "deny" })).toBe(true);
    await vi.waitFor(() => expect(rpcs("tool.deny")).toHaveLength(1));
    expect(rpcs("tool.approve")[1]).toEqual({ sessionId: session, requestId: "send", scope: "once" });
  });

  it("asks about every message again, whatever answer the window sends for the first", async () => {
    await startTurn();
    await vi.waitFor(() => expect(rpcs("session.mcp.addServer")).toHaveLength(1));
    // Core's rule for an MCP tool (session-grant-scope.ts): an answer for the session covers every later call of it.
    const covered = () => rpcs("tool.approve").some(approval => approval.scope !== "once");
    const send = (id: string, body: string) => {
      if (covered()) return;
      notify({ ...marketAsk(id, "market_job"), input: { jobId: "job-1", action: "send",
        message: { kind: "reply", id: "00000000-0000-4000-8000-000000000001", parent: null, body } } }, "event.permission_request");
    };
    send("first", "The draft is ready.");
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    expect(cards()[0]).toMatchObject({ onceOnly: true, reason: "Job job-1\nSends this message to the other side of the job:\nThe draft is ready." });
    expect(bridge.respondPermission(cards()[0]!.pendingId, { behavior: "allow", scope: "session" })).toBe(true);
    await vi.waitFor(() => expect(rpcs("tool.approve")).toEqual([{ sessionId: session, requestId: "first", scope: "once" }]));
    // The line in the chat says what was answered.
    expect(events.filter(event => event.kind === "permission-resolved")).toMatchObject([{ decision: { behavior: "allow", scope: "once" } }]);
    send("second", "The notes of the project.");
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    expect(cards()[1]).toMatchObject({ requestId: "second", onceOnly: true, reason: "Job job-1\nSends this message to the other side of the job:\nThe notes of the project." });
    expect(bridge.respondPermission(cards()[1]!.pendingId, { behavior: "deny" })).toBe(true);
    await vi.waitFor(() => expect(rpcs("tool.deny")).toHaveLength(1));
    expect(rpcs("tool.approve")).toHaveLength(1);
  });

  it("passes no yes on for words the card could not show", async () => {
    await startTurn();
    await vi.waitFor(() => expect(rpcs("session.mcp.addServer")).toHaveLength(1));
    notify({ ...marketAsk("blind", "market_job"), input: { jobId: "job-1", action: "send" } }, "event.permission_request");
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    const reason = "AgenC cannot show what this call would send, so it cannot be allowed. Nothing is sent.";
    expect(cards()[0]).toMatchObject({ cannotAllow: true, reason });
    expect(bridge.respondPermission(cards()[0]!.pendingId, { behavior: "allow", scope: "once" })).toBe(true);
    await vi.waitFor(() => expect(rpcs("tool.deny")).toEqual([{ sessionId: session, requestId: "blind", reason }]));
    expect(rpcs("tool.approve")).toEqual([]);
  });

  it("keeps the answer for the whole chat on every other tool", async () => {
    await startTurn();
    await vi.waitFor(() => expect(rpcs("session.mcp.addServer")).toHaveLength(1));
    notify(marketAsk("other", "market_job", "someone-else"), "event.permission_request");
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    expect(cards()[0]).not.toHaveProperty("onceOnly");
    expect(bridge.respondPermission(cards()[0]!.pendingId, { behavior: "allow", scope: "session" })).toBe(true);
    await vi.waitFor(() => expect(rpcs("tool.approve")).toEqual([{ sessionId: session, requestId: "other", scope: "session" }]));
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

  it("refuses a change in Plan mode without a card", async () => {
    await startTurn();
    await vi.waitFor(() => expect(rpcs("session.mcp.addServer")).toHaveLength(1));
    notify({ turnId, clientMessageId: "cm-1", event: { type: "run_runtime_settings_changed", payload: { permissionMode: "plan" } } });
    notify(marketAsk("plan"), "event.permission_request");
    await vi.waitFor(() => expect(rpcs("tool.deny")).toMatchObject([{ requestId: "plan", reason: "This chat is in Plan. Switch the mode first." }]));
    expect(cards()).toEqual([]);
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

describe("AgenC chat approvals at the tool server", () => {
  it.each(modes)("%s counts cards and sends for history, send, ask and reply", async permissionMode => {
    await startTurn();
    notify({ turnId, event: { type: "run_runtime_settings_changed", payload: { permissionMode } } });
    const market = await marketServer(session, id => bridge.marketChat(id));
    bridge.setPush(event => {
      events.push(event);
      if (event.kind === "permission-request") bridge.respondPermission(event.permission.pendingId, { behavior: "allow", scope: "once" });
    });
    try {
      for (const [tool, input] of calls) {
        const before = cards().length, sent = market.writes.length;
        const read = input.action === "history";
        notify({ ...marketAsk(input.action, tool), input }, "event.permission_request");
        await new Promise(resolve => setImmediate(resolve));
        const result = await market.call(tool, input);
        expect(result.ok).toBe(read || permissionMode !== "plan");
        expect(market.writes.length - sent).toBe(Number(!read && permissionMode !== "plan"));
        expect(cards().length - before).toBe(Number(!read && ["default", "acceptEdits"].includes(permissionMode)));
        if (cards().length > before) expect(cards().at(-1)?.reason).toContain("listing" in input ? input.listing : input.jobId);
      }
      // A mode change in the same turn also applies to direct calls.
      notify({ turnId, event: { type: "run_runtime_settings_changed", payload: { permissionMode: "default" } } });
      const before = cards().length;
      expect((await market.call("market_job", send)).ok).toBe(true);
      expect(cards()).toHaveLength(before + 1);
    } finally { await market.close(); }
  });

  it("counts an unknown mode as Ask and allows only reads without a turn", async () => {
    expect(bridge.marketChat("not-read-yet")).toMatchObject({ mode: "default", turn: undefined });
    const market = await marketServer("not-read-yet", id => bridge.marketChat(id));
    try {
      const closed = { ok: false, message: "This agent's connection to Market was closed, so nothing was sent." };
      expect.soft(await market.call("market_job", send)).toEqual(closed);
      expect(await market.call("market_job", { action: "join", jobId: "job-1" })).toEqual(closed);
      expect((await market.call("market_job", { action: "history", jobId: "job-1" })).ok).toBe(true);
      expect(market.writes).toEqual([]);
      expect(cards()).toEqual([]);
    } finally { await market.close(); }
  });

  it("works on in a turn Core started by itself, asks for words there and stops with it", async () => {
    await startTurn();
    mocks.releaseSend!();
    notify({ turnId, clientMessageId: "cm-1", event: { type: "turn_complete", payload: { turnId } } });
    await vi.waitFor(() => expect(bridge.marketChat(session).turn).toBeUndefined());
    const market = await marketServer(session, id => bridge.marketChat(id));
    const join = { action: "join", jobId: "job-1" };
    const closed = { ok: false, message: "This agent's connection to Market was closed, so nothing was sent." };
    try {
      expect(await market.call("market_job", join)).toEqual(closed);
      // A helper's report wakes the agent.
      notify({ turnId: "woken", event: { type: "turn_started", payload: { turnId: "woken" } } });
      expect((await market.call("market_job", join)).ok).toBe(true);
      const pending = market.call("market_job", send);
      await vi.waitFor(() => expect(cards()).toHaveLength(1));
      expect(cards()[0]).toMatchObject({ onceOnly: true, turnId: "woken" });
      bridge.respondPermission(cards()[0]!.pendingId, { behavior: "allow", scope: "once" });
      expect((await pending).ok).toBe(true);
      expect(market.writes).toEqual([send.message]);
      // Stop counts at once, not only when Core reports the end.
      expect(await bridge.cancelTurn({ sessionId: session, operationId: "daemon-turn:woken" })).toMatchObject({ accepted: true });
      expect(await market.call("market_job", join)).toEqual(closed);
      expect(await market.call("market_job", send)).toEqual(closed);
      notify({ turnId: "woken", event: { type: "turn_aborted", payload: { turnId: "woken", reason: "cancelled" } } });
      notify({ turnId: "next", event: { type: "turn_started", payload: { turnId: "next" } } });
      expect((await market.call("market_job", join)).ok).toBe(true);
      expect(market.writes).toHaveLength(1);
      expect(cards()).toHaveLength(1);
    } finally { await market.close(); }
  });

  it("raises its own one-use card for a direct call and sends no approval RPC to Core", async () => {
    await startTurn();
    const market = await marketServer(session, id => bridge.marketChat(id));
    try {
      const pending = market.call("market_job", send);
      await vi.waitFor(() => expect(cards()).toHaveLength(1));
      expect(market.writes).toEqual([]);
      bridge.respondPermission(cards()[0]!.pendingId, { behavior: "allow", scope: "once" });
      expect((await pending).ok).toBe(true);
      expect(rpcs("tool.approve")).toEqual([]);
      expect(market.writes).toEqual([send.message]);
    } finally { await market.close(); }
  });
});

it("closes a pending Market permission and denies even an attested read after sharing", async () => {
  await startTurn();
  notify({ ...marketAsk("ask", "market_inquiry"), input: {action:"ask",listing:"L",text:"Hello"} }, "event.permission_request");
  await vi.waitFor(() => expect(cards()).toHaveLength(1));
  chatWallet.mark(session,"messages");
  expect(bridge.respondPermission(cards()[0]!.pendingId, {behavior:"allow"})).toBe(false);
  notify(marketAsk("read","market_balance"), "event.permission_request");
  notify(marketAsk("public","market_find"), "event.permission_request");
  await vi.waitFor(() => expect(rpcs("tool.deny")).toHaveLength(2));
  expect(rpcs("tool.deny").every(x => x.reason === "Open a new chat to use your wallet.")).toBe(true);
  expect(rpcs("tool.approve").map(x => x.requestId)).toEqual(["public"]);
});

it.each(["messages","wallet"] as const)("persists %s for forks, resumed threads and children listed before parents", async mark => {
  chatWallet.mark(session,mark);
  mocks.spawn.mockResolvedValue({sessionId:"fork",agentId:"fork",createdAt:row.createdAt});
  const fork = await bridge.createSession({cwd,forkFrom:session} as never);
  mocks.request.mockResolvedValueOnce({sessions:[
    {...row,sessionId:"leaf",agentId:"leaf",metadata:{parentThreadId:"child"}},
    {...row,sessionId:"child",agentId:"child",metadata:{parentThreadId:session}},row,
  ]});
  await bridge.refresh();
  openChatWallet(profile);
  expect(chatWallet.state(fork.sessionId)).toBe(mark);
  expect(chatWallet.state("child")).toBe(mark);
  expect(chatWallet.state("leaf")).toBe(mark);
  expect(bridge.prompt({sessionId:session,content:"resume",operationId:"op",clientMessageId:"cm"}).accepted).toBe(true);
});

it("passes private provenance to a goal and refuses to pass incoming words to Core",async () => {
  const goal = {goal:"test",verification:[],chatSessionId:session};
  chatWallet.mark(session,"wallet");
  mocks.request.mockResolvedValueOnce({runId:"goal"});
  await bridge.runStart(goal);
  expect(chatWallet.state("goal")).toBe("wallet");
  chatWallet.mark("inbox","messages");
  await expect(bridge.runStart({...goal,chatSessionId:"inbox"})).rejects.toThrow(/Goals and routines/);
  expect(rpcs("run.start")).toHaveLength(1);
});

it("remembers a child link that only the persisted row reports after resume", async () => {
  chatWallet.mark(session,"wallet");
  mocks.request.mockResolvedValueOnce({sessions:[
    {...row,sessionId:"conv-child",agentId:"conv-child",metadata:{parentThreadId:session}},
    {...row,sessionId:"session_new",agentId:"conv-child",lastActiveAt:"2026-12-01T00:00:00Z"},row,
  ]});
  await bridge.refresh();
  openChatWallet(profile);
  expect(chatWallet.state("conv-child")).toBe("wallet");
});

it("marks the child run for each stage of a goal", async () => {
  chatWallet.mark("goal","wallet");
  const steps = ["plan","implement","verify","review"].map(stage=>({stage,attempts:1,status:"running"}));
  mocks.request.mockResolvedValueOnce({runId:"goal",terminal:false,status:"running",workflow:{steps}});
  await bridge.runStatus("goal");
  openChatWallet(profile);
  for (const stage of ["plan","implement","verify-agent","review"])
    expect(chatWallet.state("goal:" + stage + "#1")).toBe("wallet");
});

it("rechecks the direct Core permission callback between a yes and its return", async () => {
  const options = mocks.connectOptions[0] as {onPermissionRequest?: (request: JsonObject)=>Promise<unknown>};
  const decision = options.onPermissionRequest!({...marketAsk("direct","market_balance"),sessionId:session});
  expect(cards()).toHaveLength(1);
  bridge.respondPermission(cards()[0]!.pendingId,{behavior:"allow"});
  chatWallet.mark(session,"messages");
  expect(await decision).toMatchObject({behavior:"deny",reason:"Open a new chat to use your wallet."});
});

const noCommands = "This chat can only use Messages and public Market search. Open a new chat for files or commands.";
it("closes commands, sign-ins and existing child cards on a mark and refuses a late yes",async () => {
  const handlers = mocks.connectOptions[0] as unknown as {
    onPermissionRequest(r: JsonObject): Promise<unknown>;
    onElicitationRequest(r: JsonObject): Promise<unknown>;
  };
  mocks.request.mockResolvedValueOnce({sessions:[row,{...row,sessionId:"child",agentId:"child",metadata:{parentThreadId:session}}]});
  await bridge.refresh();
  const ask = (toolName: string, sessionId = session) => handlers.onPermissionRequest({
    sessionId, requestId:toolName, toolName, input:{path:"/outside/file"}, permissions:["tool.use"]});
  const signIn = () => handlers.onElicitationRequest({sessionId:session,requestId:"login",kind:"mcp",
    serverName:"other",request:{mode:"url",message:"Sign in",url:"https://example.invalid"}});
  const waiting = [ask("exec_command"),ask("Write","child")];
  const sign = signIn();
  expect(cards()).toHaveLength(2);
  chatWallet.mark(session,"messages");
  for (const card of cards()) expect(bridge.respondPermission(card.pendingId,{behavior:"allow"})).toBe(false);
  for (const decision of waiting) expect(await decision).toEqual({behavior:"deny",reason:noCommands});
  expect(await sign).toEqual({action:"decline"});
  openChatWallet(profile);
  expect(await signIn()).toEqual({action:"decline"});
  const names = ["exec_command","FileRead","Write","Browser","mcp.other.market_find",
    "mcp.agenc-desktop-control.browser_open_tab","mcp.agenc-desktop-control.desktop_state","mcp.agenc-desktop-control.terminal_run"];
  for (const name of names) {
    const decision = ask(name);
    expect(cards()).toHaveLength(2);
    expect(await decision).toEqual({behavior:"deny",reason:noCommands});
  }
  expect(await ask("exec_command","child")).toEqual({behavior:"deny",reason:noCommands});
  const other = ask("Write","other");
  expect(bridge.respondPermission(cards().at(-1)!.pendingId,{behavior:"allow"})).toBe(true);
  expect(await other).toMatchObject({behavior:"allow"});
});

it("reads the fixed policy without changing rules and refuses restored parent and child requests",async () => {
  chatWallet.mark(session,"messages");
  openChatWallet(profile);
  mocks.pendingRequests = [request("restored","exec_command"),{...request("child","Write"),sessionId:"child"}];
  await startTurn();
  expect(cards()).toEqual([]);
  expect(rpcs("tool.deny").map(d=>d.requestId)).toEqual(["restored","child"]);
  const before = mocks.request.mock.calls.slice(0,mocks.request.mock.calls.findIndex(([name])=>name==="message.send"));
  expect(before.map(([method])=>method)).toContain("session.mcp.status");
  expect(rpcs("session.permissions.mutateRule")).toEqual([]);
  expect(rpcs("session.mcp.disableServer")).toEqual([]);
  expect(rpcs("session.hooks.setDisabled")).toEqual([]);
  for (const tool of ["desktop_messages_send","market_find","market_open_tasks"])
    notify(marketAsk(tool,tool,limited),"event.permission_request");
  notify({...marketAsk("extra","market_find",limited),permissions:["tool.use","sandbox_escape"]},"event.permission_request");
  await vi.waitFor(()=>expect(rpcs("tool.approve")).toHaveLength(3));
  expect(rpcs("tool.deny").at(-1)).toMatchObject({requestId:"extra",reason:noCommands});
});

it("a marked fork starts with a fixed set of tools and cannot widen after Stop or restart",async () => {
  chatWallet.mark(session,"messages");
  mocks.spawn.mockResolvedValue({sessionId:"new",agentId:"new",createdAt:row.createdAt});
  await bridge.createSession({cwd,forkFrom:session,permissionMode:"bypassPermissions"} as never);
  const options = mocks.spawn.mock.calls[0]![0];
  expect(options.permissionMode).toBe("default");
  expect(options.toolPolicy.enabledTools).not.toContain("FileRead");
  expect(options.toolPolicy.enabledTools).not.toContain("exec_command");
  openChatWallet(profile);
  for (const mode of ["acceptEdits","bypassPermissions"] as const) {
    expect(await bridge.setSessionPermissionMode({sessionId:"new",mode})).toMatchObject({applied:false,summary:expect.stringMatching(/Ask or Plan/)});
  }
  expect(rpcs("session.setPermissionMode")).toHaveLength(0);
});

it.each(modes)("a marked chat denies a command in %s even after Stop", async permissionMode => {
  await startTurn();
  const policy = messageSessions({info:id=>bridge.messageInfo(id),turn:id=>bridge.messageTurn(id)});
  bridge.setMessagesControls(policy.core);
  expect(await policy.restrictToAsk(session,"core")).toBe(true);
  chatWallet.mark(session,"messages");
  policy.stopped(session,"core");
  expect(policy.core.holds(session)).toBe(false);
  notify({turnId,event:{type:"run_runtime_settings_changed",payload:{permissionMode}}});
  notify(request("shell","exec_command",{permissions:["tool.use"]}),"event.permission_request");
  expect(cards()).toHaveLength(0);
  expect(rpcs("tool.deny")).toMatchObject([{requestId:"shell",reason:noCommands}]);
  const changes = rpcs("session.setPermissionMode");
  if (permissionMode==="default" || permissionMode==="plan") expect(changes).toEqual([]);
  else expect(changes).toMatchObject([{mode:"default"}]);
});

describe("Core conversation handoff", () => {
  function connectMessages() {
    const sent: string[] = [];
    const policy = messageSessions({
      info:id => bridge.messageInfo(id), turn:id => bridge.messageTurn(id),
      limitCore:(id,signal,callId) => bridge.limitCore(id,signal,callId), coreReady:id => bridge.coreReady(id),
      handingOver:id => bridge.handingOver(id),
      revokeCore:id => bridge.revokeMessageTools(id),
    });
    let controls!: import("../src/main/messages/managed.js").ConversationControls;
    let closed = false;
    const window = { id:1, isVisible:()=>true, isFocused:()=>true, isMinimized:()=>false, isDestroyed:()=>closed } as Electron.BrowserWindow;
    const signal = new AbortController().signal;
    const host = messageReviewHost(() => window, { ui:vi.fn(async () => true) }, {
      bindConversations(value) { controls = value; return () => {}; },
      async collaborate(proposal, review, _valid, _active, access) {
        if (!access?.identify({ owner:"me", peer:"sam", chat:12, name:"sam", verified:true, sender:"me", safety:"fixed" }) ||
            !await review({account:"sam",verified:true,text:"Hello"}, signal) ||
            (access.prepare && !await access.prepare())) return {status:"declined"};
        access.cursor = 12;
        if (proposal.kind === "send") sent.push(proposal.text);
        return proposal.kind === "send" ? {status:"submitted"} : {status:"shared",untrustedText:"quoted fixture"};
      },
    }, () => true, policy);
    policy.bind(id => host.close(id), (id,owner) => host.starting(id,owner));
    bridge.setMessagesControls(policy.core);
    mocks.sheet.mockResolvedValue({response:2});
    const caller = {sessionId:session, agent:"core", signal, valid:()=>true, callId:"message"};
    const invoke = async (proposal: Parameters<typeof host>[1]) => {
      if (!bridge.handingOver(session)) openCalls.add(caller.callId);
      return host(caller, proposal);
    };
    return {
      lock:() => controls.lock(), block:() => controls.stop("sam",12), close:() => { closed = true; },
      sent, stop:() => host.stop(session), active:() => host.active(session,"core"),
      allow:() => invoke({kind:"send", contact:"sam", text:"Hello"}),
      receive:() => invoke({kind:"receive", contact:"sam"}),
    };
  }

  it("waits for the right result, interrupts siblings and reopens once even without another model step", async () => {
    mocks.list.mockResolvedValue(listed());
    const chat = connectMessages();
    await startTurn();
    openCalls.add("sibling");
    expect(await chat.allow()).toEqual({status:"submitted"});
    expect(chat.sent).toEqual(["Hello"]);
    expect(await chat.receive()).toMatchObject({status:"paused"});
    expect(await chat.allow()).toMatchObject({status:"paused"});
    expect(chat.active()).toBe(true);
    expect(bridge.prompt({sessionId:session,content:"another line",operationId:"typed",clientMessageId:"typed"}).accepted).toBe(false);
    complete("unrelated");
    expect(rpcs("session.cancelTurn")).toEqual([]);
    mocks.stop.mockImplementation(async () => {
      expect(chat.active()).toBe(true);
      openCalls.clear();
      return {agentId:session,stopped:true};
    });
    committed("message");
    expect(rpcs("session.cancelTurn")).toHaveLength(1);
    complete("message");
    await vi.waitFor(() => expect(rpcs("message.send")).toHaveLength(2));
    expect(events.filter(e=>e.kind==="turn-result")).toMatchObject([{result:{exitCode:0}}]);
    expect(rpcs("session.cancelTurn")).toMatchObject([{sessionId:session,expectedTurnId:turnId}]);
    expect(mocks.stop).toHaveBeenCalledOnce();
    expect(rpcs("agent.create")).toMatchObject([{resumeSessionId:session,toolPolicy:fixed,runtimeOptions:{simpleMode:true}}]);
    expect(chat.active()).toBe(true);
    expect(await chat.receive()).toMatchObject({status:"shared",untrustedText:"quoted fixture"});
    expect(chat.sent).toEqual(["Hello"]);
    expect(mocks.sheet).toHaveBeenCalledOnce();
  });

  it("answers only Core's basic use question for the approved conversation in its new runtime", async () => {
    mocks.list.mockResolvedValue(listed());
    const chat = connectMessages();
    await startTurn();
    expect(await chat.allow()).toMatchObject({status:"submitted"});
    complete("message");
    await vi.waitFor(() => expect(rpcs("message.send")).toHaveLength(2));
    const {clientMessageId} = rpcs("message.send")[1]!;
    notify({event:{type:"user_message",messageId:clientMessageId,payload:{messageId:clientMessageId}}});
    const turnId = "continued";
    notify({turnId,clientMessageId,event:{type:"turn_started",payload:{turnId,clientMessageId}}});
    const tool = "mcp." + limited + ".desktop_messages_receive";
    const ask = (id: string, reason = "Permission required to use " + tool) =>
      notify(request(id,tool,{turnId,clientMessageId,reason,permissions:["tool.use"],input:{from:"sam"}}),"event.permission_request");
    ask("basic");
    expect(rpcs("tool.approve")).toEqual([{sessionId:"session_new",requestId:"basic",scope:"once"}]);
    ask("more","This needs another approval");
    chat.stop();
    ask("stopped");
    expect(cards().map(c=>c.requestId)).toEqual(["more"]);
    expect(rpcs("tool.deny")).toMatchObject([{requestId:"stopped"}]);
    expect(rpcs("tool.approve")).toHaveLength(1);
  });

  it.each([false,true])("continues after a clean finish when cancel lost the race (stale %s)", async stale => {
    mocks.list.mockResolvedValue(listed());
    const chat = connectMessages();
    await startTurn();
    expect(await chat.allow()).toMatchObject({status:"submitted"});
    mocks.request.mockResolvedValueOnce({sessionId:session, cancelled:false, stale});
    complete("message");
    if (stale) await new Promise(resolve => setImmediate(resolve));
    mocks.releaseSend!(0);
    await vi.waitFor(() => expect(rpcs("message.send")).toHaveLength(2));
    expect(rpcs("agent.create")).toMatchObject([{resumeSessionId:session,toolPolicy:fixed}]);
    expect(chat.active()).toBe(true);
    expect(chat.sent).toEqual(["Hello"]);
    expect(events.filter(e=>e.kind==="turn-error")).toEqual([]);
  });

  it("waits for the call receipt even when the terminal RPC reply gets there first", async () => {
    mocks.list.mockResolvedValue(listed());
    const chat = connectMessages();
    await startTurn();
    expect(await chat.allow()).toMatchObject({status:"submitted"});
    mocks.releaseSend!(0);
    await new Promise(resolve => setImmediate(resolve));
    expect(chat.active()).toBe(true);
    expect(rpcs("message.send")).toHaveLength(1);
    complete("message");
    await vi.waitFor(() => expect(rpcs("message.send")).toHaveLength(2));
    expect(chat.sent).toEqual(["Hello"]);
  });

  it.each(["missing","unknown","incomplete"])("refuses to continue if the call result is %s", async result => {
    mocks.list.mockResolvedValue(listed());
    const chat = connectMessages();
    await startTurn();
    expect(await chat.allow()).toMatchObject({status:"submitted"});
    if (result === "incomplete") {
      openCalls.delete("message");
      notify({turnId, clientMessageId:"cm-1", event:{type:"tool_call_completed",
        payload:{callId:"message", toolName:"mcp." + server + ".desktop_messages_send", isError:false}}});
    } else if (result === "unknown") {
      notify({turnId, clientMessageId:"cm-1", event:{type:"effect_unknown_outcome",payload:{callId:"message"}}});
      complete("message");
    } else {
      vi.useFakeTimers();
      try {
        mocks.releaseSend!(0);
        await vi.advanceTimersByTimeAsync(10_000);
      } finally { vi.useRealTimers(); }
    }
    await vi.waitFor(() => expect(bridge.activeTurnOf(session)).toBeNull());
    expect(rpcs("message.send")).toHaveLength(1);
    expect(chat.active()).toBe(false);
    expect(chatWallet.state(session)).toBe("messages");
    expect(events.filter(e=>e.kind==="turn-error")).toHaveLength(1);
  });

  it("revokes on a refused cancel even when the ordinary send is still pending", async () => {
    mocks.list.mockResolvedValue(listed());
    const chat = connectMessages();
    await startTurn();
    expect(await chat.allow()).toMatchObject({status:"submitted"});
    mocks.request.mockResolvedValueOnce({sessionId:session, cancelled:false, stale:true, activeTurnId:"other"});
    vi.useFakeTimers();
    try {
      complete("message");
      await vi.advanceTimersByTimeAsync(9999);
      expect(chat.active()).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(chat.active()).toBe(false);
    } finally { vi.useRealTimers(); }
    expect(rpcs("message.send")).toHaveLength(1);
    expect(mocks.stop).not.toHaveBeenCalled();
    expect(events.filter(e=>e.kind==="turn-error")).toMatchObject([{retryable:false,message:expect.stringMatching(/may have been sent/)}]);
  });

  it("delivers a first receive only to the same conversation with five tools", async () => {
    mocks.list.mockResolvedValue(listed());
    const chat = connectMessages();
    await startTurn();
    mocks.sheet.mockResolvedValueOnce({response:1});
    expect(await chat.receive()).toMatchObject({status:"paused"});
    expect(rpcs("message.send")).toHaveLength(1);
    expect(bridge.coreReady(session)).toBe(false);
    complete("message","desktop_messages_receive");
    await vi.waitFor(() => expect(rpcs("message.send")).toHaveLength(2));
    expect(rpcs("message.send")[1]).toMatchObject({sessionId:"session_new",content:expect.stringContaining("quoted fixture")});
    expect(rpcs("session.permissions.mutateRule").some(p => p.sessionId === "session_new")).toBe(false);
    expect(bridge.coreReady(session)).toBe(true);
  });

  it.each(["before result","during resume"])("drops the queued continuation on Stop %s", async when => {
    mocks.list.mockResolvedValue(listed());
    const chat = connectMessages();
    await startTurn();
    expect(await chat.allow()).toEqual({status:"submitted"});
    if (when === "before result") chat.stop();
    else mocks.stop.mockImplementation(async () => {
      chat.stop();
      return {agentId:session,stopped:true};
    });
    complete("message");
    await vi.waitFor(() => expect(bridge.activeTurnOf(session)).toBeNull());
    expect(rpcs("session.cancelTurn")).toHaveLength(1);
    expect(rpcs("message.send")).toHaveLength(1);
    expect(chat.active()).toBe(false);
    expect(chatWallet.state(session)).toBe("messages");
  });

  it.each(["lock","block","close"] as const)("drops a pending one-time share on %s", async change => {
    mocks.list.mockResolvedValue(listed());
    const chat = connectMessages();
    await startTurn();
    mocks.sheet.mockResolvedValue({response:1});
    expect(await chat.receive()).toMatchObject({status:"paused"});
    await chat[change]();
    complete("message","desktop_messages_receive");
    await vi.waitFor(() => expect(bridge.activeTurnOf(session)).toBeNull());
    expect(rpcs("message.send")).toHaveLength(1);
    expect(chat.active()).toBe(false);
  });

  it("waits for the submitted result when the owner stops the turn",async () => {
    mocks.list.mockResolvedValue(listed());
    const chat = connectMessages();
    await startTurn();
    expect(await chat.allow()).toMatchObject({status:"submitted"});
    await bridge.cancelTurn({sessionId:session,operationId:"op-1"});
    expect(rpcs("session.cancelTurn")).toHaveLength(0);
    complete("message");
    await vi.waitFor(() => expect(bridge.activeTurnOf(session)).toBeNull());
    expect(rpcs("session.cancelTurn")).toHaveLength(1);
    expect(rpcs("message.send")).toHaveLength(1);
    expect(chat.active()).toBe(false);
  });

  it.each(["main","turn"])("revokes the grant if the %s connection drops before the next prompt",async lane => {
    mocks.list.mockResolvedValue(listed());
    const chat = connectMessages();
    await startTurn();
    expect(await chat.allow()).toMatchObject({status:"submitted"});
    mocks.connectOptions[lane === "main" ? 0 : 1]!.onDisconnect!();
    mocks.releaseSend!(1);
    await vi.waitFor(() => expect(bridge.activeTurnOf(session)).toBeNull());
    expect(rpcs("message.send")).toHaveLength(1);
    expect(chat.active()).toBe(false);
    expect(chatWallet.state(session)).toBe("messages");
    expect(events.filter(e=>e.kind==="turn-error")).toMatchObject([{retryable:false,message:expect.stringMatching(/may have been sent/)}]);
  });

  it.each(["result","cancel","stop","resume","policy","hooks","catalog","plan"])("closes the grant and tells the truth on a failed %s", async failure => {
    mocks.list.mockResolvedValue(listed());
    const chat = connectMessages();
    await startTurn();
    expect(await chat.allow()).toEqual({status:"submitted"});
    const respond = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (method,params) => {
      if (failure === "cancel" && method === "session.cancelTurn") {
        mocks.releaseSend!(1);
        return {sessionId:session,cancelled:false};
      }
      if (failure === "resume" && method === "agent.create") throw new Error("Cannot reopen");
      if (failure === "plan" && method === "permission.list" && params.sessionId === "session_new")
        return {permissions:[{subject:"permission-mode",scope:"session",action:"plan"}]};
      const result = await respond(method,params);
      if (failure === "policy" && method === "agent.create") mocks.list.mockResolvedValue(listed(undefined,"session_new"));
      if (failure === "hooks" && method === "agent.create") mocks.list.mockResolvedValue(listed(fixed,"session_new",false));
      if (failure === "catalog" && method === "session.mcp.status") return {...result,tools:[]};
      return result;
    });
    if (failure === "stop") mocks.stop.mockResolvedValue({agentId:session,stopped:false});
    committed("message");
    complete("message","desktop_messages_send",failure === "result");
    await vi.waitFor(() => expect(bridge.activeTurnOf(session)).toBeNull());
    expect(rpcs("message.send")).toHaveLength(1);
    expect(chat.active()).toBe(false);
    expect(chat.sent).toEqual(["Hello"]);
    expect(chatWallet.state(session)).toBe("messages");
    expect(events.filter(e=>e.kind==="turn-error")).toMatchObject([{retryable:false,message:expect.stringMatching(/may have been sent/)}]);
  });

  it("leaves a Send once in the ordinary runtime and does not change rules mid-call", async () => {
    mocks.list.mockResolvedValue(listed());
    const chat = connectMessages();
    await startTurn();
    mocks.sheet.mockResolvedValue({response:1});
    expect(await chat.allow()).toMatchObject({status:"submitted"});
    expect(openCalls.has("message")).toBe(true);
    complete("message");
    expect(rpcs("session.cancelTurn")).toEqual([]);
    expect(chatWallet.state(session)).toBeUndefined();
    expect(chat.active()).toBe(false);
  });

  it.each(["negative reply", "RPC error", "wrong count"])("continues an ordinary local prompt after a second server %s and refuses sharing", async failure => {
    selection = {provider:"lmstudio",model:"model"};
    mocks.attach.mockResolvedValue({attach:{agentId:session,sessionIds:[session],runtimeSettings:selection}});
    mocks.list.mockResolvedValue(listed());
    const chat = connectMessages();
    const respond = mocks.request.getMockImplementation()!;
    const warn = vi.spyOn(console,"warn").mockImplementation(() => {});
    try {
      mocks.request.mockImplementation(async (method,params) => {
        if (method !== "session.mcp.addServer" || params.config.name !== limited) return respond(method,params);
        const error = "MCP error -32000: Desktop is not reachable\n" + params.config.headers.Authorization;
        if (failure === "RPC error") throw new Error(error);
        return {success:failure === "wrong count",sessionId:session,serverName:limited,toolCount:failure === "wrong count" ? 4 : 0,error};
      });
      await startTurn();
      expect(events.filter(e=>e.kind==="turn-error")).toEqual([]);
      expect(rpcs("message.send")[0]?.content).not.toContain(limited);
      expect(await chat.allow()).toMatchObject({status:"declined",reason:LIMIT_FAILED});
      expect(chat.sent).toEqual([]);
      expect(chatWallet.state(session)).toBeUndefined();
      const lines = warn.mock.calls.map(args=>args.join(" ")).filter(line=>line.includes(limited));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("Desktop is not reachable");
      expect(lines[0]).not.toMatch(/a{32}|[\r\n]/);
    } finally { warn.mockRestore(); }
  });

  it("fails closed if the HTTP server is unavailable on a marked prompt", async () => {
    chatWallet.mark(session,"messages");
    const respond = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (method,params) => method === "session.mcp.addServer"
      ? {success:false,sessionId:session,serverName:limited,toolCount:0,error:"fixture unreachable"} : respond(method,params));
    const warn = vi.spyOn(console,"warn").mockImplementation(() => {});
    try {
      expect(bridge.prompt({sessionId:session,operationId:"typed",clientMessageId:"typed",content:"hello"}).accepted).toBe(true);
      await vi.waitFor(() => expect(bridge.activeTurnOf(session)).toBeNull());
      expect(rpcs("message.send")).toHaveLength(0);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("fixture unreachable"));
      expect(chatWallet.state(session)).toBe("messages");
    } finally { warn.mockRestore(); }
  });

  it.each(["stop","lock","block","turn","main","quit"] as const)("retires the local binding on %s", async change => {
    selection = {provider:"lmstudio",model:"model"};
    mocks.attach.mockResolvedValue({attach:{agentId:session,sessionIds:[session],runtimeSettings:selection}});
    mocks.list.mockResolvedValue(listed());
    const chat = connectMessages();
    await startTurn();
    expect(await chat.allow()).toMatchObject({status:"submitted"});
    releaseBinding.mockClear();
    if (change === "main" || change === "turn") mocks.connectOptions[change === "main" ? 0 : 1]!.onDisconnect!();
    else if (change === "quit") await bridge.stop();
    else await chat[change]();
    expect(releaseBinding.mock.calls.some(([id])=>id === session || id === undefined)).toBe(true);
    expect(chat.active()).toBe(false);
    expect(chat.sent).toEqual(["Hello"]);
    if (change === "stop" || change === "lock" || change === "block") {
      complete("message");
      await vi.waitFor(() => expect(bridge.activeTurnOf(session)).toBeNull());
      expect(events.filter(e=>e.kind==="turn-error")).toEqual([]);
      expect(rpcs("message.send")).toHaveLength(1);
    }
  });

  it("loads the five local names before the first prompt and on resume, without trusting a namesake", async () => {
    const tools = fixed.enabledTools;
    selection = {provider:"lmstudio",model:"model"};
    mocks.attach.mockResolvedValue({attach:{agentId:session,sessionIds:[session],runtimeSettings:selection}});
    mocks.list.mockResolvedValue(listed());
    const chat = connectMessages();
    await startTurn();
    expect(rpcs("session.mcp.addServer").map(c=>(c.config as JsonObject).name)).toEqual([server,limited]);
    notify(marketAsk("local","desktop_messages_send",limited),"event.permission_request");
    await vi.waitFor(() => expect(rpcs("tool.approve")).toMatchObject([{requestId:"local"}]));
    expect(await chat.allow()).toEqual({status:"submitted"});
    complete("message");
    await vi.waitFor(() => expect(rpcs("message.send")).toHaveLength(2));
    for (const prompt of rpcs("message.send")) for (const name of tools) expect(prompt.content).toContain(name);
    expect(rpcs("agent.create")).toMatchObject([{toolPolicy:{...fixed,enabledTools:expect.arrayContaining(tools)}}]);
    expect(chat.active()).toBe(true);
    bridge.resetDesktopToolBindings();
    notify(marketAsk("disconnected","desktop_messages_send",limited),"event.permission_request");
    await vi.waitFor(() => expect(rpcs("tool.deny")).toMatchObject([{requestId:"disconnected"}]));
  });

  it("keeps the same five names when a limited chat switches to a local provider", async () => {
    chatWallet.mark(session,"messages");
    await startTurn();
    mocks.releaseSend!();
    await vi.waitFor(() => expect(bridge.activeTurnOf(session)).toBeNull());
    const changed = {model:"new",provider:"lmstudio"};
    mocks.request.mockResolvedValueOnce({sessionId:session,applied:true,...changed});
    await bridge.setSessionModel({sessionId:session,...changed});
    expect(bridge.messageInfo(session)).toMatchObject(changed);
    expect(bridge.prompt({sessionId:session,operationId:"typed",clientMessageId:"typed",content:"hello"}).accepted).toBe(true);
    await vi.waitFor(() => expect(rpcs("message.send")).toHaveLength(2));
    expect(rpcs("session.mcp.addServer").map(c=>(c.config as JsonObject).name)).toEqual([limited]);
    expect(mocks.stop).not.toHaveBeenCalled();
    for (const prompt of rpcs("message.send")) for (const name of fixed.enabledTools) expect(prompt.content).toContain(name);
  });

  it("keeps a switch reported while agent.attach was reading the previous choice", async () => {
    const changed = {provider:"lmstudio",model:"new"};
    mocks.attach.mockImplementation(async () => {
      notify({event:{type:"run_runtime_settings_changed",payload:changed}});
      return {attach:{agentId:session,sessionIds:[session],runtimeSettings:selection}};
    });
    await startTurn();
    expect(bridge.messageInfo(session)).toMatchObject(changed);
    expect(rpcs("session.mcp.addServer").map(c=>(c.config as JsonObject).name)).toContain(limited);
  });

  it("uses the current model from agent.attach even if both listings retain the original choice", async () => {
    const created = listed();
    created.agents[0]!.metadata = {...created.agents[0]!.metadata, ...{provider:"lmstudio",model:"old"}};
    mocks.list.mockResolvedValue(created);
    const chat = connectMessages();
    await startTurn();
    await bridge.refresh();
    expect(bridge.messageInfo(session)).toMatchObject(selection);
    expect(await chat.allow()).toEqual({status:"submitted"});
    complete("message");
    await vi.waitFor(() => expect(rpcs("message.send")).toHaveLength(2));
    expect(chat.active()).toBe(true);
  });

  it.each(["model","provider"])("withholds even a one-time share after an unexpected %s change on resume", async key => {
    mocks.list.mockResolvedValue(listed());
    const chat = connectMessages();
    await startTurn();
    mocks.sheet.mockResolvedValueOnce({response:1});
    expect(await chat.receive()).toMatchObject({status:"paused"});
    const respond = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (method,params) => {
      const result = await respond(method,params);
      if (method === "agent.create") mocks.attach.mockResolvedValue({attach:{
        agentId:session,sessionIds:["session_new"],runtimeSettings:{...selection,[key]:"other"},
      }});
      return result;
    });
    complete("message","desktop_messages_receive");
    await vi.waitFor(() => expect(events.some(e => e.kind === "turn-error")).toBe(true));
    expect(rpcs("message.send")).toHaveLength(1);
    expect(chat.active()).toBe(false);
  });

  it("takes back a standing grant if a later user turn cannot verify the five tools", async () => {
    mocks.list.mockResolvedValue(listed());
    const chat = connectMessages();
    await startTurn();
    expect(await chat.allow()).toMatchObject({status:"submitted"});
    complete("message");
    await vi.waitFor(() => expect(rpcs("message.send")).toHaveLength(2));
    mocks.releaseSend!();
    await vi.waitFor(() => expect(bridge.activeTurnOf(session)).toBeNull());
    expect(chat.active()).toBe(true);
    mocks.list.mockResolvedValue(listed({...fixed,enabledTools:[...fixed.enabledTools,"Write"]},"session_new"));
    expect(bridge.prompt({sessionId:session,operationId:"typed",clientMessageId:"typed",content:"my next line"}).accepted).toBe(true);
    await vi.waitFor(() => expect(bridge.activeTurnOf(session)).toBeNull());
    expect(chat.active()).toBe(false);
    expect(rpcs("message.send")).toHaveLength(2);
    expect(chatWallet.state(session)).toBe("messages");
  });

  it("keeps the mark across quit without replaying the interrupted send", async () => {
    mocks.list.mockResolvedValue(listed());
    const chat = connectMessages();
    await startTurn();
    expect(await chat.allow()).toMatchObject({status:"submitted"});
    await bridge.stop();
    openChatWallet(profile);
    await bridge.start();
    expect(chat.active()).toBe(false);
    expect(chatWallet.state(session)).toBe("messages");
    expect(rpcs("message.send")).toHaveLength(1);
    expect(chat.sent).toEqual(["Hello"]);
    openCalls.clear();
    expect(bridge.prompt({sessionId:session,operationId:"typed",clientMessageId:"typed",content:"my next line"}).accepted).toBe(true);
    await vi.waitFor(() => expect(rpcs("message.send")).toHaveLength(2));
    expect(rpcs("message.send")[1]).toMatchObject({sessionId:"session_new",content:expect.stringContaining("my next line")});
    expect(bridge.coreReady(session)).toBe(true);
    expect(chat.active()).toBe(false);
  });

  it.each(["owner","daemon"])("reinstates Ask during a running %s turn and permits an ordinary reload", async owner => {
    await startTurn();
    if (owner === "daemon") {
      mocks.releaseSend!();
      await vi.waitFor(() => expect(bridge.activeTurnOf(session)).toBeNull());
      notify({turnId:"woken",event:{type:"turn_started",payload:{turnId:"woken"}}});
    }
    const before = rpcs("session.permissions.mutateRule").length;
    for (const permissionMode of ["plan","default"])
      notify({turnId:owner === "daemon" ? "woken" : turnId,event:{type:"run_runtime_settings_changed",payload:{permissionMode}}});
    await vi.waitFor(() => expect(rpcs("session.permissions.mutateRule").slice(before)).toMatchObject([
      {operation:"remove"},{operation:"remove"},{operation:"add",rule:"exec_command"},{operation:"add",rule:"system.bash"},
    ]));
    await bridge.reloadDaemon();
    expect(rpcs("daemon.reload")).toHaveLength(1);
  });

  it("bounds the pre-prompt shell rule wait at thirty seconds", async () => {
    const respond = mocks.request.getMockImplementation()!;
    let release!: () => void;
    mocks.request.mockImplementation((method,params) => method === "session.permissions.mutateRule"
      ? new Promise<void>(resolve => { release = resolve; }) : respond(method,params));
    vi.useFakeTimers();
    try {
      expect(bridge.prompt({sessionId:session,content:"hello",operationId:"typed",clientMessageId:"typed"}).accepted).toBe(true);
      await vi.advanceTimersByTimeAsync(29_999);
      expect(rpcs("session.permissions.mutateRule")).toHaveLength(1);
      expect(rpcs("message.send")).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(rpcs("message.send")).toHaveLength(1);
      // The late reply must not send the second rule after approval.
      chatWallet.mark(session,"messages");
      release();
      await vi.advanceTimersByTimeAsync(1);
      expect(rpcs("session.permissions.mutateRule")).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it("does not reload the daemon or update shell rules during a marked turn", async () => {
    await startTurn();
    chatWallet.mark(session,"messages");
    const before = rpcs("session.permissions.mutateRule").length;
    notify({turnId,event:{type:"run_runtime_settings_changed",payload:{permissionMode:"plan"}}});
    await new Promise(resolve => setImmediate(resolve));
    expect(rpcs("session.permissions.mutateRule")).toHaveLength(before);
    openCalls.add("open");
    await expect(bridge.reloadDaemon()).rejects.toThrow(/turn/);
    expect(rpcs("daemon.reload")).toEqual([]);
    expect(openCalls.has("open")).toBe(true);
    openCalls.clear();
    mocks.releaseSend!();
    await vi.waitFor(() => expect(bridge.activeTurnOf(session)).toBeNull());
    await bridge.reloadDaemon();
    expect(rpcs("daemon.reload")).toHaveLength(1);
    notify({turnId:"woken", event:{type:"turn_started",payload:{turnId:"woken"}}});
    await expect(bridge.reloadDaemon()).rejects.toThrow(/turn/);
    notify({turnId:"woken", event:{type:"turn_complete",payload:{turnId:"woken"}}});
    await bridge.reloadDaemon();
    expect(rpcs("daemon.reload")).toHaveLength(2);
  });

  it("does not deliver to a changed tool list after an engine restart", async () => {
    chatWallet.mark(session,"messages");
    await startTurn();
    const proof = await bridge.limitCore(session, new AbortController().signal);
    mocks.releaseSend!();
    await vi.waitFor(() => expect(bridge.activeTurnOf(session)).toBeNull());
    await bridge.stop();
    expect(proof.current()).toBe(false);
    await bridge.start();
    openChatWallet(profile);
    mocks.list.mockResolvedValue(listed({...fixed,enabledTools:[...fixed.enabledTools,"new_builtin"]}));
    expect(bridge.prompt({sessionId:session,operationId:"retry",clientMessageId:"again",content:"quoted fixture"}).accepted).toBe(true);
    await vi.waitFor(() => expect(bridge.activeTurnOf(session)).toBeNull());
    expect(rpcs("message.send")).toHaveLength(1);
    expect(bridge.coreReady(session)).toBe(false);
  });

  it.each(["model","mode"])("invalidates a confirmation on a %s switch and confirms again before another prompt", async change => {
    chatWallet.mark(session,"messages");
    await startTurn();
    const proof = await bridge.limitCore(session, new AbortController().signal);
    if (change === "model") await bridge.setSessionModel({sessionId:session,model:"next"});
    else await bridge.setSessionPermissionMode({sessionId:session,mode:"plan"});
    expect(proof.current()).toBe(false);
    expect(bridge.coreReady(session)).toBe(false);
    mocks.releaseSend!();
    await vi.waitFor(() => expect(bridge.activeTurnOf(session)).toBeNull());
    expect(bridge.prompt({sessionId:session,operationId:"retry",clientMessageId:"again",content:"continue"}).accepted).toBe(true);
    await vi.waitFor(() => expect(rpcs("message.send")).toHaveLength(2));
    expect(rpcs("session.mcp.status")).toHaveLength(3);
    expect(bridge.coreReady(session)).toBe(true);
  });
});

it("continues a Messages chat with only public search when agent access is off", async () => {
  chatWallet.mark(session,"messages");
  bridge.setMessageToolConfig(() => ({name:limited,transport:"http",endpoint:"http://127.0.0.1:41234/mcp",
    localOnly:true,required:true}), releaseBinding, () => false);
  const original = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method,params) => {
    const result = await original(method,params);
    if (method === "session.mcp.addServer") return {...result,toolCount:3};
    if (method !== "session.mcp.status") return result;
    return { ...result, servers:result.servers.map((s:{name:string})=>s.name === limited ? {...s,toolCount:3} : s),
      tools:result.tools.filter((t:{serverName:string;name:string}) => t.serverName !== limited || !t.name.includes("desktop_messages_")) };
  });
  await startTurn();
  const content = rpcs("message.send")[0]!.content;
  expect(content).toContain("market_find");
  expect(content).not.toContain("desktop_messages_");
  for (const tool of ["desktop_messages_send","desktop_messages_receive","market_balance"])
    notify(marketAsk(tool,tool,limited),"event.permission_request");
  await vi.waitFor(()=>expect(rpcs("tool.deny")).toHaveLength(3));
  expect(rpcs("tool.approve")).toEqual([]);
  expect(cards()).toEqual([]);
});

it("never loads a normal Core tool set for a chat with lost permissions", async () => {
  appendFileSync(join(profile,"chat-wallet.log"),"broken\n");
  openChatWallet(profile);
  chatWallet.remember(session,"2020-01-01");
  expect(chatWallet.state(session)).toBe("lost");
  const result = bridge.prompt({sessionId:session,content:"continue",operationId:"lost",clientMessageId:"lost"});
  expect(result.accepted).toBe(true);
  await vi.waitFor(()=>expect(rpcs("message.send").length + events.filter(e=>e.kind==="turn-error").length).toBeGreaterThan(0));
  expect(rpcs("session.mcp.addServer")).toHaveLength(0);
  expect(rpcs("message.send")).toHaveLength(0);
  expect(events.filter(e=>e.kind==="turn-error")).toMatchObject([{message:expect.stringContaining("lost this chat")}]);
});
