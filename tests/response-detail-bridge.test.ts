import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IpcEvent, ModelVerbosity, PromptRequest } from "../src/shared/types.js";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";

// The effort-authority daemon fixture with a capability switch. No Electron
// process, real filesystem, daemon or model is involved.
const mocks = vi.hoisted(() => ({
  request: vi.fn(), spawn: vi.fn(), resume: vi.fn(), attach: vi.fn(), connect: vi.fn(), mcpAdd: vi.fn(), send: vi.fn(),
  readFile: vi.fn(), readdir: vi.fn(), stat: vi.fn(),
  notify: undefined as ((message: JsonObject) => void) | undefined,
  capabilities: {} as JsonObject,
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

const canonical = "conv-response-detail", live = "session_original", resumedLive = "session_resumed";
const cwd = "/fixture/project", time = "2026-09-30T12:00:00.000Z";
const config = { name: "agenc-desktop-control", transport: "http" as const, endpoint: "http://127.0.0.1:43118/mcp",
  headers: { Authorization: "Bearer fixture-desktop-token" }, localOnly: true, required: true };
const row = (sessionId = live) => ({ sessionId, agentId: canonical, cwd, status: "idle", createdAt: time });
const options = { cwd, provider: "openai", model: "gpt-6", permissionMode: "default" as const };
const rolloutPath = `/fixture/agenc/projects/project/sessions/${canonical}/rollout-001.jsonl`;
const rollout = Buffer.from('{"fixture":"canonical history"}\n');
const SUPPORTED = { "daemon.methods": {}, "session.applyConfig.modelVerbosity": true } as JsonObject;
const calls = (method: string) => mocks.rpc.filter(call => call.method === method);
const order = () => mocks.rpc.map(call => call.method).filter(method => method === "session.applyConfig" || method === "message.send");
const turnErrors = () => events.filter((event): event is Extract<IpcEvent, { kind: "turn-error" }> => event.kind === "turn-error");
let bridge: DaemonBridge;
let events: IpcEvent[];
let sequence: number;
async function idle() { await vi.waitFor(() => expect(bridge.snapshot.activeTurns).toHaveLength(0), { timeout: 4000 }); }
const shown = () => bridge.snapshot.sessions.find(session => session.sessionId === canonical)?.modelVerbosity;

function applyConfig(implementation: (params: JsonObject) => unknown) {
  const original = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation((method: string, params: JsonObject = {}) =>
    method === "session.applyConfig" ? implementation(params) : original(method, params));
}
const accepted = (params: JsonObject) => ({
  sessionId: params.sessionId, applied: true,
  ...(Object.hasOwn(params, "modelVerbosity") ? { modelVerbosity: params.modelVerbosity } : {}),
  runtimeSettingsEventId: `settings:${++sequence}`, summary: "Updated",
});
function submit(extra: Partial<PromptRequest>) {
  const id = `detail-${++sequence}`;
  const admission = bridge.prompt({ sessionId: canonical, content: "Explain the change", operationId: id, clientMessageId: id, ...extra });
  expect(admission.accepted).toBe(true);
  return id;
}
async function openWithCore(modelVerbosity: ModelVerbosity | null | undefined) {
  await bridge.createSession(options);
  mocks.attach.mockResolvedValue({ attach: { agentId: canonical, sessionIds: [live],
    runtimeSettings: modelVerbosity === undefined ? {} : { modelVerbosity } } });
  await bridge.resumeSession(canonical);
  mocks.rpc = [];
}

beforeEach(async () => {
  vi.resetAllMocks(); events = []; sequence = 0; mocks.rows = []; mocks.rpc = []; mocks.capabilities = SUPPORTED;
  mocks.readdir.mockImplementation(async (path: string) => path === "/fixture/agenc/projects" ? ["project"]
    : path === `/fixture/agenc/projects/project/sessions/${canonical}` ? ["rollout-001.jsonl"] : []);
  mocks.readFile.mockImplementation(async (path: string) => { if (path !== rolloutPath) throw new Error("Unexpected fixture read"); return rollout; });
  mocks.stat.mockImplementation(async (path: string) => { if (![cwd, rolloutPath].includes(path)) throw new Error("Unexpected stat"); return { dev: 1, ino: path === cwd ? 2 : 3, size: rollout.length }; });
  mocks.spawn.mockImplementation(async () => { mocks.rows = [row()]; return { agentId: canonical, sessionId: live, createdAt: time, objective: "Interactive session" }; });
  mocks.attach.mockResolvedValue({ attach: { agentId: canonical, sessionIds: [live] } });
  mocks.resume.mockImplementation(async (sessionId: string) => ({ sessionId }));
  mocks.mcpAdd.mockImplementation(async (params: JsonObject) => ({ sessionId: String(params.sessionId), serverName: config.name, success: true, toolCount: 34 }));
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
    get serverCapabilities() { return mocks.capabilities; },
    onSessionNotification: (_id: string, listener: (message: JsonObject) => void) => { mocks.notify = listener; return () => {}; },
    spawnAgent: mocks.spawn, resumeSession: mocks.resume, attachAgent: mocks.attach };
  });
  bridge = new DaemonBridge(); bridge.setPush(event => events.push(event));
  bridge.setDesktopToolConfig(vi.fn(() => config));
  await bridge.start(); mocks.rpc = [];
});
afterEach(async () => { await bridge.stop(); });

describe("response detail over session.applyConfig", () => {
  it("advertises the control only for a Core with the capability", async () => {
    expect(bridge.snapshot.responseDetailAvailable).toBe(true);
    await bridge.stop();
    mocks.capabilities = { "daemon.methods": {} };
    bridge = new DaemonBridge(); bridge.setPush(event => events.push(event));
    bridge.setDesktopToolConfig(vi.fn(() => config));
    await bridge.start();
    expect(bridge.snapshot.responseDetailAvailable).toBe(false);
    expect(events.filter(event => event.kind === "daemon-status" && event.status === "connected").at(-1))
      .toMatchObject({ responseDetailAvailable: false });
  });

  it("reads Core's durable value from agent.attach, null when inherited", async () => {
    await openWithCore("high");
    expect(shown()).toBe("high");
    mocks.notify!({ params: { event: { type: "run_runtime_settings_changed", payload: { modelVerbosity: null, reasoningEffort: "low" } } } });
    expect(shown()).toBeNull();
    // A settings event that does not mention it leaves Core's value alone.
    mocks.notify!({ params: { event: { type: "run_runtime_settings_changed", payload: { reasoningEffort: "high" } } } });
    expect(shown()).toBeNull();
  });

  it("applies Concise with the exact value immediately before message.send and publishes the accepted value", async () => {
    await openWithCore(null);
    applyConfig(accepted);
    submit({ modelVerbosity: "low" }); await idle();
    expect(calls("session.applyConfig").map(call => call.params)).toEqual([{ sessionId: live, modelVerbosity: "low" }]);
    expect(order()).toEqual(["session.applyConfig", "message.send"]);
    expect(shown()).toBe("low");
    // Response detail alone never acknowledges or touches reasoning effort.
    expect(events.some(event => event.kind === "session-effort-applied")).toBe(false);
    expect(turnErrors()).toEqual([]);
  });

  it("does not send Balanced as a change when Core already inherits, and clears an explicit level", async () => {
    await openWithCore(null);
    applyConfig(accepted);
    submit({ modelVerbosity: null }); await idle();
    expect(calls("session.applyConfig")).toEqual([]);
    expect(calls("message.send")).toHaveLength(1);
    submit({ modelVerbosity: "high" }); await idle();
    // Already confirmed: the same level is not applied again.
    submit({ modelVerbosity: "high" }); await idle();
    submit({ modelVerbosity: null }); await idle();
    expect(calls("session.applyConfig").map(call => call.params.modelVerbosity)).toEqual(["high", null]);
    expect(shown()).toBeNull();
    expect(calls("message.send")).toHaveLength(4);
  });

  it("combines with reasoning effort in one atomic applyConfig", async () => {
    await openWithCore(null);
    applyConfig(accepted);
    const operationId = submit({ reasoningEffort: "high", modelVerbosity: "high" }); await idle();
    expect(calls("session.applyConfig").map(call => call.params)).toEqual([{ sessionId: live, reasoningEffort: "high", modelVerbosity: "high" }]);
    expect(events).toContainEqual({ kind: "session-effort-applied", sessionId: canonical, operationId });
    expect(shown()).toBe("high");
    // Effort alone keeps its existing request shape.
    submit({ reasoningEffort: "low" }); await idle();
    expect(calls("session.applyConfig").at(-1)?.params).toEqual({ sessionId: live, reasoningEffort: "low" });
  });

  it("leaves the prompt unsent and shows the error when Core does not confirm the value", async () => {
    await openWithCore(null);
    applyConfig(params => ({ sessionId: params.sessionId, applied: true, modelVerbosity: null, summary: "Unchanged" }));
    submit({ modelVerbosity: "low" }); await idle();
    expect(calls("message.send")).toEqual([]);
    expect(turnErrors().at(-1)?.message).toBe("Core could not apply the selected response detail. Your message was not sent.");
    expect(shown()).toBeNull();
  });

  it("leaves the prompt unsent and shows Core's rejection", async () => {
    await openWithCore(null);
    applyConfig(() => { throw new Error("session.applyConfig modelVerbosity must be low, medium, high, or null"); });
    submit({ modelVerbosity: "high" }); await idle();
    expect(calls("message.send")).toEqual([]);
    expect(turnErrors().at(-1)?.message).toContain("modelVerbosity must be low, medium, high, or null");
  });

  it("waits for an active Core turn, then applies the same captured level and sends", async () => {
    await openWithCore(null);
    let attempts = 0;
    applyConfig(params => {
      if (++attempts === 1) throw new Error("Reasoning effort and response detail can only change between turns");
      return accepted(params);
    });
    submit({ modelVerbosity: "low" });
    await vi.waitFor(() => expect(attempts).toBe(1));
    expect(calls("message.send")).toHaveLength(0);
    await idle();
    expect(calls("session.applyConfig").map(call => call.params.modelVerbosity)).toEqual(["low", "low"]);
    expect(calls("message.send")).toHaveLength(1);
    expect(shown()).toBe("low");
  });

  it("rechecks Core after a busy send and reapplies the captured level if another client changed it", async () => {
    await openWithCore(null);
    applyConfig(accepted);
    let sends = 0;
    mocks.send.mockImplementation(async () => {
      if (++sends === 1) {
        mocks.attach.mockResolvedValue({ attach: { agentId: canonical, sessionIds: [live],
          runtimeSettings: { modelVerbosity: "low" } } });
        return { disposition: "busy" };
      }
      return { messageId: "message-two", disposition: "accepted", terminal: { code: 0, message: "done" } };
    });
    submit({ modelVerbosity: "high" }); await idle();
    expect(calls("session.applyConfig").map(call => call.params.modelVerbosity)).toEqual(["high", "high"]);
    expect(order()).toEqual(["session.applyConfig", "message.send", "session.applyConfig", "message.send"]);
    expect(mocks.attach).toHaveBeenCalledTimes(2);
    expect(shown()).toBe("high");
  });

  it("re-applies the captured level to a cold-revived runtime before the retried send", async () => {
    await openWithCore(null);
    applyConfig(accepted);
    let sends = 0;
    mocks.send.mockImplementation(async () => {
      if (++sends === 1) throw new Error("agent not found");
      return { messageId: "message-two", disposition: "accepted", terminal: { code: 0, message: "done" } };
    });
    // The revived runtime reports an inherited level again.
    mocks.attach.mockResolvedValue({ attach: { agentId: canonical, sessionIds: [resumedLive], runtimeSettings: { modelVerbosity: null } } });
    submit({ modelVerbosity: "high" }); await idle();
    const applied = calls("session.applyConfig").map(call => call.params);
    expect(applied.at(0)).toEqual({ sessionId: live, modelVerbosity: "high" });
    expect(applied.at(-1)).toEqual({ sessionId: resumedLive, modelVerbosity: "high" });
    expect(order().slice(-2)).toEqual(["session.applyConfig", "message.send"]);
    expect(sends).toBe(2);
    expect(shown()).toBe("high");
  });

  it("never sends the field to a Core without the capability", async () => {
    mocks.capabilities = { "daemon.methods": {} };
    await openWithCore(undefined);
    applyConfig(accepted);
    submit({ modelVerbosity: null }); await idle();
    expect(calls("session.applyConfig")).toEqual([]);
    expect(calls("message.send")).toHaveLength(1);
    submit({ modelVerbosity: "low", reasoningEffort: "high" }); await idle();
    expect(calls("session.applyConfig").some(call => Object.hasOwn(call.params, "modelVerbosity"))).toBe(false);
    expect(calls("message.send")).toHaveLength(1);
    expect(turnErrors().at(-1)?.message).toBe("This AgenC Core cannot set response detail. Update AgenC Core, or choose Balanced. Your message was not sent.");
  });

  it("refuses an invalid level at admission", () => {
    const admission = bridge.prompt({ sessionId: canonical, content: "x", operationId: "bad", clientMessageId: "bad",
      modelVerbosity: "verbose" as unknown as ModelVerbosity });
    expect(admission).toMatchObject({ accepted: false, code: "INVALID_REQUEST" });
  });
});
