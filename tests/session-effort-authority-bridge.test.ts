import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IpcEvent } from "../src/shared/types.js";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";

// The existing Git workflow daemon fixture, with distinct control/turn clients.
// No Electron process, real filesystem, daemon or model is involved.
const mocks = vi.hoisted(() => ({
  request: vi.fn(), spawn: vi.fn(), resume: vi.fn(), attach: vi.fn(), connect: vi.fn(), mcpAdd: vi.fn(), send: vi.fn(),
  readFile: vi.fn(), readdir: vi.fn(), stat: vi.fn(),
  notify: undefined as ((message: JsonObject) => void) | undefined,
  rows: [] as Record<string, unknown>[],
  rpc: [] as { client: string; method: string; params: Record<string, unknown> }[],
}));
vi.mock("electron", () => ({ app: { getVersion: () => "test" }, shell: {} }));
vi.mock("node:fs/promises", async original => ({ ...await original<typeof import("node:fs/promises")>(), readFile: mocks.readFile, readdir: mocks.readdir, stat: mocks.stat }));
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

const canonical = "conv-desktop-tools", live = "session_original", resumedLive = "session_resumed";
const cwd = "/fixture/project", time = "2026-09-09T12:00:00.000Z";
const secret = "private-desktop-token-never-user-visible";
const config = { name: "agenc-desktop-control", transport: "http" as const, endpoint: "http://127.0.0.1:43118/mcp",
  headers: { Authorization: `Bearer ${secret}` }, localOnly: true, required: true };
const row = (sessionId = live) => ({ sessionId, agentId: canonical, cwd, status: "idle", createdAt: time });
const options = { cwd, provider: "xai", model: "grok-4.6", permissionMode: "plan" as const };
const rolloutPath = `/fixture/agenc/projects/project/sessions/${canonical}/rollout-001.jsonl`;
const rollout = Buffer.from('{"fixture":"canonical history"}\n');
const calls = (method: string) => mocks.rpc.filter(call => call.method === method);
const acknowledged = (sessionId: string) => ({ sessionId, serverName: config.name, success: true, toolCount: 34 });
let bridge: DaemonBridge;
let events: IpcEvent[];
let sequence: number;
let provider: ReturnType<typeof vi.fn>;
async function idle() { await vi.waitFor(() => expect(bridge.snapshot.activeTurns).toHaveLength(0)); }

beforeEach(async () => {
  vi.resetAllMocks(); events = []; sequence = 0; mocks.rows = []; mocks.rpc = [];
  mocks.readdir.mockImplementation(async (path: string) => path === "/fixture/agenc/projects" ? ["project"]
    : path === `/fixture/agenc/projects/project/sessions/${canonical}` ? ["rollout-001.jsonl"] : []);
  mocks.readFile.mockImplementation(async (path: string) => { if (path !== rolloutPath) throw new Error("Unexpected fixture read"); return rollout; });
  mocks.stat.mockImplementation(async (path: string) => { if (![cwd, rolloutPath].includes(path)) throw new Error("Unexpected stat"); return { dev: 1, ino: path === cwd ? 2 : 3, size: rollout.length }; });
  mocks.spawn.mockImplementation(async () => { mocks.rows = [row()]; return { agentId: canonical, sessionId: live, createdAt: time, objective: "Interactive session" }; });
  mocks.attach.mockResolvedValue({ attach: { agentId: canonical, sessionIds: [live] } });
  mocks.resume.mockImplementation(async (sessionId: string) => ({ sessionId }));
  mocks.mcpAdd.mockImplementation(async (params: JsonObject) => acknowledged(String(params.sessionId)));
  mocks.send.mockResolvedValue({ messageId: "message-one", disposition: "accepted", terminal: { code: 0, message: "done" } });
  mocks.request.mockImplementation(async (method: string, params: JsonObject = {}) => {
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: mocks.rows };
    if (method === "agent.create") { mocks.rows = [row(resumedLive)]; return { agentId: canonical, sessionId: resumedLive }; }
    if (method === "session.mcp.addServer") return mocks.mcpAdd(params);
    if (method === "message.send") return mocks.send(params);
    throw new Error(`Unexpected RPC ${method}`);
  });
  mocks.connect.mockImplementation(async ({ clientName }: { clientName: string }) => {
    const client = `${clientName}#${mocks.connect.mock.calls.length}`;
    return { request: (method: string, params: JsonObject = {}) => {
      mocks.rpc.push({ client, method, params }); return mocks.request(method, params);
    }, close: async () => {}, listAgents: async () => ({ agents: [] }), onNotification: () => () => {},
    onSessionNotification: (_id: string, listener: (message: JsonObject) => void) => { mocks.notify = listener; return () => {}; }, spawnAgent: mocks.spawn, resumeSession: mocks.resume, attachAgent: mocks.attach };
  });
  bridge = new DaemonBridge(); bridge.setPush(event => events.push(event));
  provider = vi.fn(() => config); bridge.setDesktopToolConfig(provider);
  await bridge.start(); mocks.rpc = [];
});
afterEach(async () => { await bridge.stop(); });

describe("session effort for every provider", () => {
  function chooseEffort(implementation: (params: JsonObject) => unknown) {
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) =>
      method === "session.applyConfig" ? implementation(params) : original(method, params));
  }
  function submit(reasoningEffort: import("../src/shared/types.js").ReasoningEffort) {
    const id = `effort-${++sequence}`;
    expect(bridge.prompt({ sessionId: canonical, content: "Use a tool", operationId: id,
      clientMessageId: id, reasoningEffort }).accepted).toBe(true);
    return id;
  }
  it("review: canonical attach effort wins over stale optional snapshot configuration", async () => {
    await bridge.createSession(options);
    mocks.attach.mockResolvedValue({ attach: { agentId: canonical, sessionIds: [live], runtimeSettings: { reasoningEffort: "xhigh" } } });
    await bridge.resumeSession(canonical);
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => method === "session.snapshot"
      ? { tokenUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0 }, turnCount: 0,
          config: { collaborationMode: { reasoningEffort: "low" } } }
      : original(method, params));
    expect(bridge.snapshot.sessions.find(row => row.sessionId === canonical)?.reasoningEffort).toBe("xhigh");
    expect((await bridge.usage(canonical))?.reasoningEffort).toBe("xhigh");
  });
  it("review: NIM validation rejection prevents send and preserves Core error text", async () => {
    await bridge.createSession({ ...options, provider: "nvidia-nim", model: "openai/gpt-oss-120b" });
    chooseEffort(() => { throw new Error("The selected model does not support this reasoning effort"); });
    submit("medium"); await idle();
    expect(calls("message.send")).toHaveLength(0);
    expect(events).toContainEqual(expect.objectContaining({ kind: "turn-error", message: "The selected model does not support this reasoning effort" }));
  });
  it("review: an active Core turn delays effort application and message dispatch", async () => {
    await bridge.createSession(options);
    let attempts = 0;
    chooseEffort(params => {
      if (++attempts === 1) throw new Error("Reasoning effort can only change between turns");
      return { applied: true, sessionId: params.sessionId };
    });
    submit("xhigh");
    await vi.waitFor(() => expect(attempts).toBe(1));
    expect(calls("message.send")).toHaveLength(0);
    await vi.waitFor(() => expect(bridge.snapshot.activeTurns).toHaveLength(0), { timeout: 4000 });
    expect(calls("session.applyConfig")).toHaveLength(2);
    expect(calls("message.send")).toHaveLength(1);
  });
  it("keeps current runtime-event effort above list and usage compatibility fields", async () => {
    await bridge.createSession(options);
    await bridge.resumeSession(canonical);
    mocks.notify!({ params: { event: { type: "run_runtime_settings_changed", payload: { reasoningEffort: "max" } } } });
    mocks.rows = [{ ...row(), metadata: { reasoningEffort: "low" } }];
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => method === "session.snapshot"
      ? { tokenUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0 }, config: { reasoningEffort: "low" } }
      : original(method, params));
    await bridge.refresh();
    expect(bridge.snapshot.sessions[0]?.reasoningEffort).toBe("max");
    expect((await bridge.usage(canonical))?.reasoningEffort).toBe("max");
  });
  it("acknowledges only successful effort applications with their operation identity", async () => {
    await bridge.createSession(options);
    chooseEffort(params => ({ applied: true, sessionId: params.sessionId }));
    const operationId = submit("high"); await idle();
    expect(events.filter(event => event.kind === "session-effort-applied")).toEqual([
      { kind: "session-effort-applied", sessionId: canonical, operationId },
    ]);
    events.length = 0;
    chooseEffort(() => ({ applied: false }));
    submit("max"); await idle();
    expect(events.filter(event => event.kind === "session-effort-applied")).toEqual([]);
  });
  it("does not overwrite a runtime event with an older attachment reply", async () => {
    await bridge.createSession(options);
    let release!: (value: unknown) => void;
    mocks.attach.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const resume = bridge.resumeSession(canonical);
    await vi.waitFor(() => expect(release).toBeDefined());
    mocks.notify!({ params: { event: { type: "run_runtime_settings_changed", payload: { reasoningEffort: "max" } } } });
    release({ attach: { agentId: canonical, sessionIds: [live], runtimeSettings: { reasoningEffort: "low" } } });
    await resume;
    expect(bridge.snapshot.sessions[0]?.reasoningEffort).toBe("max");
  });
  it("acknowledges an applied effort even when cancellation prevents dispatch", async () => {
    await bridge.createSession(options);
    let release!: (value: JsonObject) => void;
    chooseEffort(() => new Promise(resolve => { release = resolve; }));
    const operationId = submit("high");
    await vi.waitFor(() => expect(release).toBeDefined());
    await bridge.cancelTurn({ sessionId: canonical, operationId });
    release({ applied: true, sessionId: live }); await idle();
    expect(calls("message.send")).toEqual([]);
    expect(events).toContainEqual({ kind: "session-effort-applied", sessionId: canonical, operationId });
  });
});
