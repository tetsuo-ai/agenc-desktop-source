import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IpcEvent } from "../src/shared/types.js";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";
import { whisperWavBase64 } from "../src/renderer/src/whisperAudio.js";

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
const missingAgent = () => Object.assign(new Error("Missing agent"), { data: { code: "AGENT_NOT_FOUND" } });
const calls = (method: string) => mocks.rpc.filter(call => call.method === method);
const acknowledged = (sessionId: string) => ({ sessionId, serverName: config.name, success: true, toolCount: 34 });
let bridge: DaemonBridge;
let events: IpcEvent[];
let sequence: number;
let provider: ReturnType<typeof vi.fn>;
function begin(content = "Check the current project") {
  const id = `desktop-turn-${++sequence}`;
  expect(bridge.prompt({ sessionId: canonical, content, operationId: id, clientMessageId: id }).accepted).toBe(true);
  return id;
}
async function idle() { await vi.waitFor(() => expect(bridge.snapshot.activeTurns).toHaveLength(0)); }
async function prompt(content?: string) { begin(content); await idle(); }

beforeEach(async () => {
  vi.resetAllMocks(); events = []; sequence = 0; mocks.rows = []; mocks.rpc = []; mocks.notify = undefined;
  mocks.readdir.mockImplementation(async (path: string) => path === "/fixture/agenc/projects" ? ["project"]
    : path === `/fixture/agenc/projects/project/sessions/${canonical}` ? ["rollout-001.jsonl"] : []);
  mocks.readFile.mockImplementation(async (path: string) => { if (path !== rolloutPath) throw new Error("Unexpected fixture read"); return rollout; });
  mocks.stat.mockImplementation(async (path: string) => { if (![cwd, rolloutPath].includes(path)) throw new Error("Unexpected stat"); return { dev: 1, ino: path === cwd ? 2 : 3, size: rollout.length }; });
  mocks.spawn.mockImplementation(async () => { mocks.rows = [row()]; return { agentId: canonical, sessionId: live, createdAt: time, objective: "Interactive session" }; });
  mocks.attach.mockImplementation(async () => ({ attach: { agentId: canonical, sessionIds: mocks.rows.map(row => row.sessionId) } }));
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
    onSessionNotification: (_id: string, listener: (message: JsonObject) => void) => { mocks.notify = listener; return () => {}; },
    spawnAgent: mocks.spawn, resumeSession: mocks.resume, attachAgent: mocks.attach };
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
  it.each([
    { provider: "grok", model: "grok-4.6" },
    { provider: "nvidia-nim", model: "openai/gpt-oss-120b" },
    { provider: "deepseek", model: "deepseek-v4-pro" },
    { provider: "agenc", model: "deepseek/deepseek-v4-flash-0731" },
  ].flatMap(route => (["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const).map(effort => ({ ...route, effort }))))(
    "applies $provider $effort to the live conversation before sending the prompt", async ({ provider, model, effort }) => {
    await bridge.createSession({ ...options, provider, model });
    chooseEffort(params => ({ applied: true, sessionId: params.sessionId }));
    submit(effort); await idle();
    const apply = calls("session.applyConfig");
    expect(apply).toHaveLength(1);
    expect(apply[0]!.params).toEqual({ sessionId: live, reasoningEffort: effort });
    expect(calls("message.send")).toHaveLength(1);
    expect(mocks.rpc.indexOf(apply[0]!)).toBeLessThan(mocks.rpc.indexOf(calls("message.send")[0]!));
  });
  it("reads the actual effort from agent.attach on the session connection, not a poll", async () => {
    await bridge.createSession(options);
    mocks.attach.mockResolvedValue({ attach: { agentId: canonical, sessionIds: [live], runtimeSettings: { reasoningEffort: "xhigh" } } });
    await bridge.resumeSession(canonical);
    expect(bridge.snapshot.sessions.find(row => row.sessionId === canonical)).toMatchObject({ reasoningEffort: "xhigh" });
    const count = mocks.attach.mock.calls.length;
    mocks.rows = [{ ...row(), metadata: { reasoningEffort: "low" } }];
    await bridge.refresh();
    expect(mocks.attach).toHaveBeenCalledTimes(count);
    expect(bridge.snapshot.sessions.find(row => row.sessionId === canonical)).toMatchObject({ reasoningEffort: "xhigh" });
  });
  it("rejects effort authority from an attachment to a different session", async () => {
    await bridge.createSession(options);
    mocks.attach.mockResolvedValue({ attach: { agentId: canonical, sessionIds: ["other-session"], runtimeSettings: { reasoningEffort: "max" } } });
    await expect(bridge.resumeSession(canonical)).rejects.toThrow("attachment identity mismatch");
    expect(bridge.snapshot.sessions.find(row => row.sessionId === canonical)?.reasoningEffort).toBeUndefined();
  });
  it("returns Core session configuration effort through usage hydration", async () => {
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => method === "session.snapshot"
      ? { tokenUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0 }, turnCount: 0,
          config: { collaborationMode: { reasoningEffort: "xhigh" } } }
      : original(method, params));
    expect(await bridge.usage(canonical)).toMatchObject({ reasoningEffort: "xhigh" });
  });
  it.each(["refused", "wrong-session", "transport"])("does not send using an unconfirmed effort after %s", async failure => {
    await bridge.createSession(options);
    chooseEffort(params => {
      if (failure === "transport") throw Error("Disconnected");
      return { applied: failure !== "refused", sessionId: failure === "wrong-session" ? "unrelated" : params.sessionId };
    });
    submit("max"); await idle();
    expect(calls("message.send")).toEqual([]);
    expect(events.some(event => event.kind === "turn-error")).toBe(true);
  });
  it("preserves the selected effort when an old conversation needs cold resume", async () => {
    await bridge.createSession(options);
    let attempt = 0;
    chooseEffort(params => {
      if (++attempt === 1) throw missingAgent();
      return { applied: true, sessionId: params.sessionId };
    });
    submit("low"); await idle();
    expect(calls("session.applyConfig").map(call => call.params)).toEqual([
      { sessionId: live, reasoningEffort: "low" }, { sessionId: resumedLive, reasoningEffort: "low" },
    ]);
    expect(calls("message.send")).toHaveLength(1);
  });
  it("honors cancellation while Core is acknowledging the effort", async () => {
    await bridge.createSession(options);
    let finish!: (value: JsonObject) => void;
    chooseEffort(() => new Promise<JsonObject>(resolve => { finish = resolve; }));
    const operationId = submit("max");
    await vi.waitFor(() => expect(finish).toBeDefined());
    await bridge.cancelTurn({ sessionId: canonical, operationId });
    finish({ applied: true, sessionId: live });
    await idle();
    expect(calls("message.send")).toEqual([]);
    expect(events).toContainEqual(expect.objectContaining({ kind: "turn-result",
      result: expect.objectContaining({ stopReason: "stopped" }) }));
  });
});

describe("no AgenC account", () => {
  it("never asks Core about an account, on connect or on refresh", async () => {
    await bridge.stop();
    mocks.request.mockClear();
    await bridge.start();
    await bridge.refresh(); await bridge.refresh();
    expect(mocks.request.mock.calls.map(([method]) => String(method)).filter(method => method.startsWith("auth."))).toEqual([]);
    expect(bridge.snapshot).not.toHaveProperty("account");
  });
});

describe("authoritative session permissions", () => {
  const modeResult = (action: string) => ({ permissions: [{ permissionId: "mode:fixture", subject: "permission-mode", action, scope: "session" }] });
  function useModeResponse(response: unknown) {
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => method === "permission.list"
      ? Promise.resolve(response) : original(method, params));
  }

  it.each(["default", "unattended", "bypassPermissions"])("reads %s after cold resume and retains it across status refreshes", async mode => {
    mocks.rows = [{ ...row(), metadata: { permissionMode: "bypassPermissions" } }];
    await bridge.refresh();
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBeUndefined();
    mocks.resume.mockRejectedValueOnce(missingAgent());
    useModeResponse(modeResult(mode));
    await bridge.resumeSession(canonical);
    const expected = mode === "unattended" ? "default" : mode;
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBe(expected);
    expect(calls("permission.list")).toHaveLength(1);
    expect(calls("permission.list")[0]!.params.sessionId).toBe(resumedLive);
    await bridge.refresh(); await bridge.refresh();
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBe(expected);
    expect(calls("permission.list")).toHaveLength(1);
    expect(calls("message.send")).toEqual([]);
  });

  it.each([{}, { permissions: [] }, { permissions: modeResult("bypassPermissions").permissions.concat(modeResult("default").permissions) }, modeResult("unsupported")])("keeps missing or ambiguous authority unknown", async response => {
    mocks.rows = [{ ...row(), metadata: { permissionMode: "bypassPermissions" } }];
    await bridge.refresh(); useModeResponse(response);
    await bridge.resumeSession(canonical);
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBeUndefined();
    expect(calls("message.send")).toEqual([]);
  });

  it("does not overwrite an accepted explicit switch with an older attach read", async () => {
    mocks.rows = [row()]; await bridge.refresh();
    let release!: (result: ReturnType<typeof modeResult>) => void;
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => {
      if (method === "permission.list") return new Promise(resolve => { release = resolve; });
      if (method === "session.setPermissionMode") return { applied: true, mode: "bypassPermissions" };
      return original(method, params);
    });
    const attaching = bridge.resumeSession(canonical);
    await vi.waitFor(() => expect(release).toBeDefined());
    expect(await bridge.setSessionPermissionMode({ sessionId: canonical, mode: "bypassPermissions" })).toMatchObject({ applied: true });
    release(modeResult("default")); await attaching;
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBe("bypassPermissions");
    expect(calls("session.setPermissionMode")[0]!.params.bypassAuthority).toBe("operator_tool_approval");
  });

  it("keeps the confirmed mode when an explicit switch is refused", async () => {
    mocks.rows = [row()]; await bridge.refresh(); useModeResponse(modeResult("default"));
    await bridge.resumeSession(canonical);
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => {
      if (method === "session.setPermissionMode") throw Error("Permission change refused");
      return original(method, params);
    });
    expect(await bridge.setSessionPermissionMode({ sessionId: canonical, mode: "bypassPermissions" })).toMatchObject({ applied: false });
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBe("default");
  });

  it("discards a reply from the disconnected daemon instance", async () => {
    mocks.rows = [row()]; await bridge.refresh();
    let release!: (result: ReturnType<typeof modeResult>) => void;
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => method === "permission.list"
      ? new Promise(resolve => { release = resolve; }) : original(method, params));
    const attaching = bridge.resumeSession(canonical);
    await vi.waitFor(() => expect(release).toBeDefined());
    await bridge.stop(); release(modeResult("bypassPermissions"));
    await expect(attaching).rejects.toThrow("superseded");
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBeUndefined();
  });

  it("clears confirmed bypass after its turn connection closes and reattachment cannot confirm a mode", async () => {
    mocks.rows = [row()]; await bridge.refresh(); useModeResponse(modeResult("bypassPermissions"));
    await bridge.resumeSession(canonical);
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBe("bypassPermissions");
    const turnOptions = mocks.connect.mock.calls.find(([options]) => options.clientName === "agenc-desktop-turn")![0];
    turnOptions.onDisconnect();
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBeUndefined();
    useModeResponse({ permissions: [] });
    await bridge.resumeSession(canonical);
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBeUndefined();
    expect(calls("permission.list")).toHaveLength(2);
  });

  it("discards a late bypass reply from a disconnected turn connection", async () => {
    mocks.rows = [row()]; await bridge.refresh();
    let release!: (result: ReturnType<typeof modeResult>) => void;
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => method === "permission.list"
      ? new Promise(resolve => { release = resolve; }) : original(method, params));
    const attaching = bridge.resumeSession(canonical);
    await vi.waitFor(() => expect(release).toBeDefined());
    const turnOptions = mocks.connect.mock.calls.find(([options]) => options.clientName === "agenc-desktop-turn")![0];
    turnOptions.onDisconnect(); release(modeResult("bypassPermissions"));
    await expect(attaching).rejects.toThrow("superseded");
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBeUndefined();
  });

  const settingsChanged = (reason: string, permissionMode: string, changedAt?: string) => ({ params: { event: { type: "run_runtime_settings_changed",
    payload: { runId: canonical, epoch: 1, reason, permissionMode, prePlanMode: null, reasoningEffort: "medium", ...(changedAt ? { changedAt } : {}) } } } });
  const at = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();
  function switchReply(reply: (params: JsonObject) => unknown) {
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) =>
      method === "session.setPermissionMode" ? reply(params) : original(method, params));
  }

  it("does not let a mode change from before the user's switch move the chip back (Codex review P2)", async () => {
    mocks.rows = [row()]; await bridge.refresh(); useModeResponse(modeResult("plan"));
    await bridge.resumeSession(canonical);
    switchReply(() => ({ sessionId: live, applied: true, previousMode: "plan", mode: "bypassPermissions" }));
    expect(await bridge.setSessionPermissionMode({ sessionId: canonical, mode: "bypassPermissions" })).toMatchObject({ applied: true });
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBe("bypassPermissions");
    // An approved plan from before the switch reaches the turn connection late.
    mocks.notify!(settingsChanged("permission_mode_changed", "default", at(-60_000)));
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBe("bypassPermissions");
    // A change Core makes after the switch still shows.
    mocks.notify!(settingsChanged("permission_mode_changed", "plan", at(60_000)));
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBe("plan");
    expect(calls("session.setPermissionMode")).toHaveLength(1);
  });

  it("does not let a late switch reply overwrite a newer mode event (Codex review P2)", async () => {
    mocks.rows = [row()]; await bridge.refresh(); useModeResponse(modeResult("plan"));
    await bridge.resumeSession(canonical);
    let release!: (result: JsonObject) => void;
    switchReply(() => new Promise(resolve => { release = resolve; }));
    const changing = bridge.setSessionPermissionMode({ sessionId: canonical, mode: "acceptEdits" });
    await vi.waitFor(() => expect(release).toBeDefined());
    mocks.notify!(settingsChanged("permission_mode_changed", "acceptEdits", at(1_000)));
    mocks.notify!(settingsChanged("permission_mode_changed", "plan", at(2_000)));
    release({ sessionId: live, applied: true, previousMode: "plan", mode: "acceptEdits" });
    expect(await changing).toMatchObject({ applied: true });
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBe("plan");
  });

  it.each(["before", "after"] as const)("reconciles an unrelated mode event delivered %s the switch reply", async order => {
    mocks.rows = [row()]; await bridge.refresh();
    let coreMode = "plan";
    let release!: (result: JsonObject) => void;
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => {
      if (method === "permission.list") return modeResult(coreMode);
      if (method === "session.setPermissionMode") return new Promise(resolve => { release = resolve; });
      return original(method, params);
    });
    await bridge.resumeSession(canonical);
    const changing = bridge.setSessionPermissionMode({ sessionId: canonical, mode: "plan" });
    await vi.waitFor(() => expect(release).toBeDefined());
    // Core exits a pending plan, then applies the user's switch back to plan.
    coreMode = "default";
    const unrelated = settingsChanged("permission_mode_changed", "default", at(0));
    if (order === "before") mocks.notify!(unrelated);
    coreMode = "plan";
    release({ sessionId: live, applied: true, previousMode: "default", mode: "plan" });
    expect(await changing).toMatchObject({ applied: true });
    if (order === "after") mocks.notify!(unrelated);
    await vi.waitFor(() => expect(bridge.snapshot.sessions[0]?.permissionMode).toBe("plan"));
    expect(calls("permission.list")).toHaveLength(2);
    expect(calls("permission.list").at(-1)?.client).toMatch(/^agenc-desktop#/);
  });

  it.each([
    ["during the request, changed after it was sent", "during", 0, undefined],
    ["during the request, older than it", "during", -1_000, "plan"],
    ["after the reply, changed while the switch was pending", "after-early", 0, undefined],
    ["after the reply, changed after it", "after-late", 1_000, "default"],
    ["after the reply, older than the request", "after-late", -1_000, "plan"],
  ] as const)("orders by Core's clock when the mode read fails: event %s", async (_label, order, offsetMs, expected) => {
    mocks.rows = [row()]; await bridge.refresh();
    let failReads = false;
    let release!: (result: JsonObject) => void;
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => {
      if (method === "permission.list") return failReads ? Promise.reject(new Error("control lane closed")) : modeResult("default");
      if (method === "session.setPermissionMode") return new Promise(resolve => { release = resolve; });
      return original(method, params);
    });
    await bridge.resumeSession(canonical);
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBe("default");
    failReads = true;
    const changing = bridge.setSessionPermissionMode({ sessionId: canonical, mode: "plan" });
    await vi.waitFor(() => expect(release).toBeDefined());
    const early = settingsChanged("permission_mode_changed", "default", at(offsetMs));
    if (order === "during") mocks.notify!(early);
    release({ sessionId: live, applied: true, previousMode: "default", mode: "plan" });
    expect(await changing).toMatchObject({ applied: true });
    if (order === "after-early") mocks.notify!(early);
    if (order === "after-late") mocks.notify!(settingsChanged("permission_mode_changed", "default", at(offsetMs)));
    await vi.waitFor(() => expect(calls("permission.list")).toHaveLength(2));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBe(expected);
  });

  it("lets a newer event's mode stand when an older one arrives later and both reads fail", async () => {
    mocks.rows = [row()]; await bridge.refresh();
    let failReads = false;
    let release!: (result: JsonObject) => void;
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => {
      if (method === "permission.list") return failReads ? Promise.reject(new Error("control lane closed")) : modeResult("default");
      if (method === "session.setPermissionMode") return new Promise(resolve => { release = resolve; });
      return original(method, params);
    });
    await bridge.resumeSession(canonical);
    failReads = true;
    const changing = bridge.setSessionPermissionMode({ sessionId: canonical, mode: "plan" });
    await vi.waitFor(() => expect(release).toBeDefined());
    release({ sessionId: live, applied: true, previousMode: "default", mode: "plan" });
    expect(await changing).toMatchObject({ applied: true });
    // Core leaves plan after the switch, and a stale event from before the
    // switch is delivered after that newer one.
    mocks.notify!(settingsChanged("permission_mode_changed", "default", at(1_000)));
    mocks.notify!(settingsChanged("permission_mode_changed", "acceptEdits", at(-1_000)));
    await vi.waitFor(() => expect(calls("permission.list")).toHaveLength(3));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBe("default");
  });

  it("leaves the mode unknown when two newer events share a timestamp and the reads fail", async () => {
    mocks.rows = [row()]; await bridge.refresh();
    let failReads = false;
    let release!: (result: JsonObject) => void;
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => {
      if (method === "permission.list") return failReads ? Promise.reject(new Error("control lane closed")) : modeResult("default");
      if (method === "session.setPermissionMode") return new Promise(resolve => { release = resolve; });
      return original(method, params);
    });
    await bridge.resumeSession(canonical);
    failReads = true;
    const changing = bridge.setSessionPermissionMode({ sessionId: canonical, mode: "plan" });
    await vi.waitFor(() => expect(release).toBeDefined());
    release({ sessionId: live, applied: true, previousMode: "default", mode: "plan" });
    expect(await changing).toMatchObject({ applied: true });
    const sameInstant = at(1_000);
    mocks.notify!(settingsChanged("permission_mode_changed", "bypassPermissions", sameInstant));
    mocks.notify!(settingsChanged("permission_mode_changed", "default", sameInstant));
    await vi.waitFor(() => expect(calls("permission.list")).toHaveLength(3));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBeUndefined();
  });

  it("still shows a late mode change when the user's switch changed nothing", async () => {
    mocks.rows = [row()]; await bridge.refresh(); useModeResponse(modeResult("plan"));
    await bridge.resumeSession(canonical);
    switchReply(() => { throw Error("Permission change refused"); });
    expect(await bridge.setSessionPermissionMode({ sessionId: canonical, mode: "bypassPermissions" })).toMatchObject({ applied: false });
    mocks.notify!(settingsChanged("permission_mode_changed", "default", at(-60_000)));
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBe("default");
  });

  it("shows the mode Core reports after an approved plan, without sending it back", async () => {
    mocks.rows = [row()]; await bridge.refresh(); useModeResponse(modeResult("plan"));
    await bridge.resumeSession(canonical);
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBe("plan");
    events.length = 0;
    // Load test F9: "Yes, implement this plan" leaves plan mode on Core's side.
    mocks.notify!(settingsChanged("permission_mode_changed", "default"));
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBe("default");
    expect(events.filter(event => event.kind === "sessions-updated").at(-1)).toMatchObject({
      sessions: [expect.objectContaining({ sessionId: canonical, permissionMode: "default" })],
    });
    await bridge.refresh();
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBe("default");
    expect(calls("session.setPermissionMode")).toEqual([]);
    expect(calls("permission.list")).toHaveLength(1);
  });

  it.each(["initial", "permission_mode_changed", "model_provider_changed", "config_applied", "hooks_changed", "compensating_rollback"])(
    "publishes the mode a %s settings event carries", async reason => {
    mocks.rows = [row()]; await bridge.refresh(); useModeResponse(modeResult("plan"));
    await bridge.resumeSession(canonical);
    mocks.notify!(settingsChanged(reason, "acceptEdits"));
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBe("acceptEdits");
    mocks.notify!(settingsChanged(reason, "unattended"));
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBe("default");
    expect(calls("session.setPermissionMode")).toEqual([]);
  });

  it.each(["auto", "dontAsk", "bubble", undefined])("does not treat a reported %s mode as one the app can show", async mode => {
    mocks.rows = [row()]; await bridge.refresh(); useModeResponse(modeResult("plan"));
    await bridge.resumeSession(canonical);
    mocks.notify!(settingsChanged("permission_mode_changed", mode as string));
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBe("plan");
  });

  it("does not let an older attach read overwrite the mode a settings event reported", async () => {
    mocks.rows = [row()]; await bridge.refresh();
    let release!: (result: ReturnType<typeof modeResult>) => void;
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => method === "permission.list"
      ? new Promise(resolve => { release = resolve; }) : original(method, params));
    const attaching = bridge.resumeSession(canonical);
    await vi.waitFor(() => expect(release).toBeDefined());
    mocks.notify!(settingsChanged("permission_mode_changed", "default"));
    release(modeResult("plan")); await attaching;
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBe("default");
  });

  it("ignores a settings event from a turn connection the session no longer uses", async () => {
    mocks.rows = [row()]; await bridge.refresh(); useModeResponse(modeResult("plan"));
    await bridge.resumeSession(canonical);
    const stale = mocks.notify!;
    const turnOptions = mocks.connect.mock.calls.find(([options]) => options.clientName === "agenc-desktop-turn")![0];
    turnOptions.onDisconnect();
    await bridge.resumeSession(canonical);
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBe("plan");
    stale(settingsChanged("permission_mode_changed", "bypassPermissions"));
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBe("plan");
  });

  it("does not publish a mode-change reply for a superseded live identity", async () => {
    mocks.rows = [row()]; await bridge.refresh(); useModeResponse(modeResult("default"));
    await bridge.resumeSession(canonical);
    let release!: (result: { applied: boolean; mode: string }) => void;
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => method === "session.setPermissionMode"
      ? new Promise(resolve => { release = resolve; }) : original(method, params));
    const changing = bridge.setSessionPermissionMode({ sessionId: canonical, mode: "bypassPermissions" });
    await vi.waitFor(() => expect(release).toBeDefined());
    const turnOptions = mocks.connect.mock.calls.find(([options]) => options.clientName === "agenc-desktop-turn")![0];
    turnOptions.onDisconnect(); mocks.resume.mockRejectedValueOnce(missingAgent());
    await bridge.resumeSession(canonical);
    release({ applied: true, mode: "bypassPermissions" }); await changing;
    expect(bridge.snapshot.sessions[0]?.permissionMode).toBe("default");
    expect(calls("permission.list").at(-1)!.params.sessionId).toBe(resumedLive);
  });
});

describe("DaemonBridge session-local Desktop tool attachment", () => {
  it.each(["fresh", "cold-resumed"])("keeps Whisper on its isolated lane before a %s chat attaches its own Desktop controls", async mode => {
    if (mode === "fresh") await bridge.createSession(options);
    else { mocks.rows = [row()]; await bridge.refresh(); mocks.resume.mockRejectedValueOnce(missingAgent()); }
    const normalRequest = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (method: string, params: JsonObject = {}) => method === "audio.whisper.transcribe"
      ? { text: "Spoken request to my Desktop", model: "base", provider: "local" }
      : normalRequest(method, params));
    const data = whisperWavBase64(new Float32Array(160));
    const spoken = await bridge.whisper.transcribe({}, { requestId: "voice-combined", data, model: "base", language: "es" });
    expect(calls("audio.whisper.transcribe")).toEqual([expect.objectContaining({
      client: expect.stringMatching(/^agenc-desktop-local-whisper#/),
      params: { audio: { data, mimeType: "audio/wav" }, model: "base", language: "es" },
    })]);
    expect(provider).not.toHaveBeenCalled();
    expect(calls("message.send")).toEqual([]);
    expect(calls("session.mcp.addServer")).toEqual([]);

    await prompt(spoken.text);
    const liveId = mode === "fresh" ? live : resumedLive;
    const attachment = calls("session.mcp.addServer")[0]!;
    const send = calls("message.send")[0]!;
    expect(provider).toHaveBeenCalledExactlyOnceWith(canonical, cwd);
    expect(attachment).toMatchObject({ client: expect.stringMatching(/^agenc-desktop#/), params: { sessionId: liveId, config, replace: true } });
    expect(send).toMatchObject({ client: expect.stringMatching(/^agenc-desktop-turn#/), params: { sessionId: liveId, content: spoken.text } });
    expect(mocks.rpc.indexOf(attachment)).toBeLessThan(mocks.rpc.indexOf(send));
    expect(calls("message.send")).toHaveLength(1);
    expect(calls("session.setModel")).toEqual([]);
    expect(JSON.stringify(send.params)).not.toContain(data);
    expect(JSON.stringify(events)).not.toContain(secret);
    if (mode === "fresh") expect(mocks.spawn).toHaveBeenCalledWith(expect.objectContaining(options));
    else expect(calls("agent.create")[0]?.params.cwd).toBe(cwd);
  });
  it("attaches on the main control client before the first per-session send and caches the second turn", async () => {
    const session = await bridge.createSession(options);
    expect(session).toMatchObject({ sessionId: canonical, cwd });
    expect(calls("session.mcp.addServer")).toEqual([]);
    await prompt("First request");
    await prompt("Second request");
    const attachments = calls("session.mcp.addServer"), sends = calls("message.send");
    expect(attachments).toHaveLength(1); expect(sends).toHaveLength(2);
    expect(attachments[0]).toMatchObject({ client: expect.stringMatching(/^agenc-desktop#/), params: { sessionId: live, config, replace: true } });
    expect(sends.every(call => /^agenc-desktop-turn#/.test(call.client))).toBe(true);
    expect(mocks.rpc.indexOf(attachments[0]!)).toBeLessThan(mocks.rpc.indexOf(sends[0]!));
    expect(provider).toHaveBeenCalledExactlyOnceWith(canonical, cwd);
    expect(sends.map(call => call.params.content)).toEqual(["First request", "Second request"]);
    expect(mocks.spawn).toHaveBeenCalledWith(expect.objectContaining({ ...options, deferInitialTurn: true }));
    expect(JSON.stringify(events)).not.toContain(secret);
  });

  it("reattaches after a full bridge reconnect even when the live identity is unchanged", async () => {
    await bridge.createSession(options); await prompt();
    const oldControl = calls("session.mcp.addServer")[0]!.client;
    const oldTurn = calls("message.send")[0]!.client;
    await bridge.reconnect(); await prompt("After reconnect");
    const attachments = calls("session.mcp.addServer"), sends = calls("message.send");
    expect(attachments).toHaveLength(2); expect(sends).toHaveLength(2);
    expect(attachments[1]!.client).not.toBe(oldControl); expect(sends[1]!.client).not.toBe(oldTurn);
    expect(attachments[1]!.params.sessionId).toBe(live);
    expect(mocks.rpc.indexOf(attachments[1]!)).toBeLessThan(mocks.rpc.indexOf(sends[1]!));
  });

  it("cold-resumes a recovered session whose Desktop tools attachment finds no live runtime, then sends", async () => {
    mocks.rows = [row()]; await bridge.refresh();
    const recovered = Object.assign(new Error(`AgenC daemon agent recovered without a live runtime: ${canonical}`), { data: { code: "BACKGROUND_RUNNER_UNAVAILABLE" } });
    mocks.mcpAdd.mockRejectedValueOnce(recovered);
    await prompt("Continue after the daemon restart");
    expect(calls("agent.create")).toHaveLength(1);
    expect(calls("session.mcp.addServer").map(call => call.params.sessionId)).toEqual([live, resumedLive]);
    expect(calls("message.send")).toHaveLength(1);
    expect(calls("message.send")[0]!.params.sessionId).toBe(resumedLive);
    expect(events.filter(event => event.kind === "turn-error")).toEqual([]);
    expect(JSON.stringify(events)).not.toContain(secret);
  });

  it("does not cold-resume twice if the recovered runtime fails again", async () => {
    mocks.rows = [row()]; await bridge.refresh();
    mocks.mcpAdd.mockRejectedValue(missingAgent());
    await prompt();
    expect(calls("agent.create")).toHaveLength(1);
    expect(calls("session.mcp.addServer")).toHaveLength(2);
    expect(calls("message.send")).toHaveLength(0);
    expect(events.some(event => event.kind === "turn-error")).toBe(true);
  });

  it("shares the cold-resume limit with the send retry", async () => {
    mocks.rows = [row()]; await bridge.refresh();
    mocks.mcpAdd.mockRejectedValueOnce(missingAgent());
    mocks.send.mockRejectedValueOnce(missingAgent());
    await prompt();
    expect(calls("agent.create")).toHaveLength(1);
    expect(calls("message.send")).toHaveLength(1);
    expect(events.some(event => event.kind === "turn-error")).toBe(true);
  });

  it("rejects a globally unavailable runner without creating another session", async () => {
    mocks.rows = [row()]; await bridge.refresh();
    mocks.mcpAdd.mockRejectedValueOnce(Object.assign(new Error("Background runner is unavailable"), {data:{code:"BACKGROUND_RUNNER_UNAVAILABLE"}}));
    await prompt();
    expect(calls("agent.create")).toHaveLength(0);
    expect(calls("message.send")).toHaveLength(0);
  });

  it("still fails the prompt with the fixed message when the attachment error is not cold-resumable", async () => {
    await bridge.createSession(options);
    mocks.mcpAdd.mockRejectedValueOnce(Object.assign(new Error(`MCP endpoint refused ${secret}`), { data: { code: "INVALID_ARGUMENT" } }));
    await prompt("Hello");
    expect(calls("agent.create")).toEqual([]);
    expect(calls("message.send")).toEqual([]);
    const failure = events.find(event => event.kind === "turn-error") as { message?: string } | undefined;
    expect(failure?.message).toBe("Desktop tools could not connect to this session. This feature requires Core with authenticated session-local MCP support. No message was sent.");
    expect(JSON.stringify(events)).not.toContain(secret);
  });

  it("attaches using the new live alias when initial session preparation cold-resumes history", async () => {
    mocks.rows = [row()]; await bridge.refresh();
    mocks.resume.mockRejectedValueOnce(missingAgent());
    await prompt("Continue history");
    expect(calls("agent.create")).toHaveLength(1);
    expect(calls("session.mcp.addServer")).toHaveLength(1);
    expect(calls("session.mcp.addServer")[0]!.params.sessionId).toBe(resumedLive);
    expect(calls("message.send")[0]!.params.sessionId).toBe(resumedLive);
    expect(provider).toHaveBeenCalledExactlyOnceWith(canonical, cwd);
  });

  it("reattaches before a send-triggered cold-resume retry and keeps content/idempotency identity unchanged", async () => {
    await bridge.createSession(options);
    mocks.send.mockRejectedValueOnce(missingAgent());
    await prompt("Resume without duplicate work");
    const attachments = calls("session.mcp.addServer"), sends = calls("message.send");
    expect(attachments.map(call => call.params.sessionId)).toEqual([live, resumedLive]);
    expect(sends).toHaveLength(2);
    expect(sends[1]!.params).toEqual({ ...sends[0]!.params, sessionId: resumedLive });
    expect(mocks.rpc.indexOf(attachments[1]!)).toBeLessThan(mocks.rpc.indexOf(sends[1]!));
    expect(attachments.every(call => /^agenc-desktop#/.test(call.client))).toBe(true);
    expect(provider.mock.calls).toEqual([[canonical, cwd], [canonical, cwd]]);
  });

  it.each(["refused", "throws", "wrong-session", "wrong-server", "empty-tools"])("refuses %s attachment before sending and never exposes the server credential", async failure => {
    await bridge.createSession(options);
    if (failure === "throws") mocks.mcpAdd.mockRejectedValueOnce(new Error(`Authorization: Bearer ${secret}`));
    else mocks.mcpAdd.mockResolvedValueOnce({ ...acknowledged(live), error: `Authentication failed: ${secret}`,
      ...(failure === "refused" ? { success: false } : {}),
      ...(failure === "wrong-session" ? { sessionId: "other" } : {}),
      ...(failure === "wrong-server" ? { serverName: "other" } : {}),
      ...(failure === "empty-tools" ? { toolCount: 0 } : {}),
    });
    await prompt();
    expect(calls("message.send")).toEqual([]);
    expect(events).toContainEqual(expect.objectContaining({ kind: "turn-error", message: expect.stringContaining("No message was sent") }));
    expect(JSON.stringify(events)).not.toContain(secret);
    // A failed acknowledgment is not cached as a working connection.
    await prompt("Retry after fixing connection");
    expect(calls("session.mcp.addServer")).toHaveLength(2);
    expect(calls("message.send")).toHaveLength(1);
  });

  it("emits stopped-before-dispatch when cancelled during a pending attachment", async () => {
    await bridge.createSession(options);
    let release!: (result: ReturnType<typeof acknowledged>) => void;
    mocks.mcpAdd.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const operationId = begin("Do not send after cancellation");
    await vi.waitFor(() => expect(release).toBeDefined());
    expect(await bridge.cancelTurn({ sessionId: canonical, operationId })).toMatchObject({ accepted: true });
    release(acknowledged(live)); await idle();
    expect(calls("message.send")).toEqual([]);
    expect(events).toContainEqual(expect.objectContaining({ kind: "turn-result", operationId,
      result: expect.objectContaining({ stopReason: "stopped", exitCode: 130 }) }));
    expect(events.filter(event => event.kind === "turn-error")).toEqual([]);
  });

  const cancelledRequest = () => Object.assign(new Error("daemon request cancelled: 5"), {
    data: { code: "REQUEST_CANCELLED", requestId: 5, reason: "cancelled" },
  });

  function holdSend() {
    let reject!: (error: Error) => void;
    mocks.send.mockImplementationOnce(() => new Promise((_resolve, rejectSend) => { reject = rejectSend; }));
    return (error: Error) => reject(error);
  }

  async function streamPartialAnswer(operationId: string) {
    await vi.waitFor(() => expect(calls("message.send")).toHaveLength(1));
    mocks.notify!({ params: { clientMessageId: operationId, event: {
      type: "user_message", messageId: operationId, payload: { message: "Question", messageId: operationId },
    } } });
    mocks.notify!({ params: { clientMessageId: operationId, turnId: "turn-1", event: {
      type: "turn_started", payload: { turnId: "turn-1", clientMessageId: operationId },
    } } });
    mocks.notify!({ params: { clientMessageId: operationId, turnId: "turn-1", event: {
      type: "agent_message_delta", payload: { delta: "Partial answer  " },
    } } });
  }

  it("treats a cancelled request after Stop as a stopped result with partial output", async () => {
    await bridge.createSession(options);
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) =>
      method === "session.cancelTurn" ? { cancelled: true } : original(method, params));
    const rejectSend = holdSend();
    const operationId = begin("Question");
    await streamPartialAnswer(operationId);
    expect(await bridge.cancelTurn({ sessionId: canonical, operationId })).toMatchObject({ accepted: true });
    rejectSend(cancelledRequest());
    await idle();
    expect(events).toContainEqual(expect.objectContaining({ kind: "turn-result", operationId,
      result: expect.objectContaining({ stopReason: "stopped", exitCode: 130, finalMessage: "Partial answer" }) }));
    expect(events.filter(event => event.kind === "turn-error")).toEqual([]);
    expect(JSON.stringify(events)).not.toContain("daemon request cancelled");
  });

  it("reports an unsolicited cancelled request as a plain retryable error", async () => {
    await bridge.createSession(options);
    const rejectSend = holdSend();
    const operationId = begin("Question");
    await vi.waitFor(() => expect(calls("message.send")).toHaveLength(1));
    rejectSend(cancelledRequest());
    await idle();
    expect(events).toContainEqual(expect.objectContaining({ kind: "turn-error", operationId,
      code: "REQUEST_CANCELLED", retryable: true,
      message: "The request was cancelled before the agent answered. Send the message again." }));
    expect(JSON.stringify(events)).not.toContain("daemon request cancelled");
  });

  it("still reports a different failure after Stop", async () => {
    await bridge.createSession(options);
    const rejectSend = holdSend();
    const operationId = begin("Question");
    await vi.waitFor(() => expect(calls("message.send")).toHaveLength(1));
    expect(await bridge.cancelTurn({ sessionId: canonical, operationId })).toMatchObject({ accepted: true });
    rejectSend(new Error("Connection failed"));
    await idle();
    expect(events).toContainEqual(expect.objectContaining({ kind: "turn-error", operationId,
      code: "TURN_STOP_FAILED", message: "Connection failed" }));
  });

  it("does not send from a stale pending attachment after reconnect, and attaches the next turn afresh", async () => {
    await bridge.createSession(options);
    let release!: (result: ReturnType<typeof acknowledged>) => void;
    mocks.mcpAdd.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    begin("Stale request"); await vi.waitFor(() => expect(release).toBeDefined());
    await bridge.reconnect(); release(acknowledged(live));
    await idle();
    expect(calls("message.send")).toEqual([]);
    await prompt("Fresh request");
    expect(calls("session.mcp.addServer")).toHaveLength(2);
    expect(calls("message.send")).toHaveLength(1);
    expect(calls("message.send")[0]!.params.content).toBe("Fresh request");
  });

  it("waits for asynchronously issued credentials before attaching or sending", async () => {
    await bridge.createSession(options);
    let release!: (value: typeof config) => void;
    provider.mockImplementationOnce(() => new Promise<typeof config>(resolve => { release = resolve; }));
    begin("Wait for credential issuance");
    await vi.waitFor(() => expect(release).toBeDefined());
    expect(calls("session.mcp.addServer")).toEqual([]);
    expect(calls("message.send")).toEqual([]);
    release(config); await idle();
    expect(calls("session.mcp.addServer")).toHaveLength(1);
    expect(calls("message.send")).toHaveLength(1);
    expect(mocks.rpc.indexOf(calls("session.mcp.addServer")[0]!)).toBeLessThan(mocks.rpc.indexOf(calls("message.send")[0]!));
  });

  it("rejects issuance from a replaced provider without attaching or sending the stale turn", async () => {
    await bridge.createSession(options);
    let release!: (value: typeof config) => void;
    provider.mockImplementationOnce(() => new Promise<typeof config>(resolve => { release = resolve; }));
    begin("Stale credential request");
    await vi.waitFor(() => expect(release).toBeDefined());
    const rotated = { ...config, endpoint: "http://127.0.0.1:43119/mcp" };
    const newProvider = vi.fn(async () => rotated);
    bridge.setDesktopToolConfig(newProvider);
    release(config); await idle();
    expect(calls("session.mcp.addServer")).toEqual([]);
    expect(calls("message.send")).toEqual([]);
    expect(events).toContainEqual(expect.objectContaining({ kind: "turn-error", message: expect.stringContaining("No message was sent") }));
    await prompt("Fresh credential request");
    expect(newProvider).toHaveBeenCalledExactlyOnceWith(canonical, cwd);
    expect(calls("session.mcp.addServer")[0]!.params.config).toEqual(rotated);
    expect(calls("message.send")).toHaveLength(1);
    expect(calls("message.send")[0]!.params.content).toBe("Fresh credential request");
  });

  it.each(["sync", "async"])("sanitizes %s signing failures before any attachment or message", async mode => {
    await bridge.createSession(options);
    provider.mockImplementationOnce(() => {
      if (mode === "sync") throw new Error(`Signing refused: Bearer ${secret}`);
      return Promise.reject(new Error(`Signing refused: Bearer ${secret}`));
    });
    await prompt("Must not send");
    expect(calls("session.mcp.addServer")).toEqual([]);
    expect(calls("message.send")).toEqual([]);
    expect(events).toContainEqual(expect.objectContaining({ kind: "turn-error", message: expect.stringContaining("No message was sent") }));
    expect(JSON.stringify(events)).not.toContain(secret);
    await prompt("Signing recovered");
    expect(calls("session.mcp.addServer")).toHaveLength(1);
    expect(calls("message.send")).toHaveLength(1);
  });

  it("reissues and reattaches after a window-close reset without reconnecting Core", async () => {
    await bridge.createSession(options); await prompt("Old window");
    const previousConnections = mocks.connect.mock.calls.length;
    const controlClient = calls("session.mcp.addServer")[0]!.client;
    const nextWindowConfig = { ...config, headers: { Authorization: "Bearer NEW_WINDOW_CREDENTIAL" } };
    provider.mockResolvedValue(nextWindowConfig);
    bridge.resetDesktopToolBindings();
    await prompt("Reopened window");
    expect(mocks.connect).toHaveBeenCalledTimes(previousConnections);
    const attachments = calls("session.mcp.addServer");
    expect(attachments).toHaveLength(2);
    expect(attachments[1]).toMatchObject({ client: controlClient, params: { sessionId: live, config: nextWindowConfig, replace: true } });
    expect(mocks.rpc.indexOf(attachments[1]!)).toBeLessThan(mocks.rpc.indexOf(calls("message.send")[1]!));
  });

  it("a window-close reset invalidates pending issuance before it can attach", async () => {
    await bridge.createSession(options);
    let release!: (value: typeof config) => void;
    provider.mockImplementationOnce(() => new Promise<typeof config>(resolve => { release = resolve; }));
    begin("Closing window"); await vi.waitFor(() => expect(release).toBeDefined());
    bridge.resetDesktopToolBindings();
    release(config); await idle();
    expect(calls("session.mcp.addServer")).toEqual([]);
    expect(calls("message.send")).toEqual([]);
    await prompt("New window");
    expect(calls("session.mcp.addServer")).toHaveLength(1);
    expect(calls("message.send")).toHaveLength(1);
  });
});

describe("listing pushes", () => {
  const listingKinds = new Set(["sessions-updated", "agents-updated", "providers-updated", "daemon-status"]);
  const listingEvents = () => events.filter(event => listingKinds.has(event.kind));
  async function settled() { await vi.waitFor(() => expect(bridge.snapshot.status).toBe("connected")); events.length = 0; }

  it("pushes nothing for a refresh that lists the same sessions, agents and providers", async () => {
    await settled();
    await bridge.refresh(); await bridge.refresh();
    expect(listingEvents()).toEqual([]);
  });

  it("pushes a changed listing once, then stays quiet until it changes again", async () => {
    await settled();
    mocks.rows = [row()]; await bridge.refresh();
    expect(listingEvents()).toEqual([expect.objectContaining({ kind: "sessions-updated",
      sessions: [expect.objectContaining({ sessionId: canonical, status: "idle" })] })]);
    await bridge.refresh();
    expect(listingEvents()).toHaveLength(1);
    mocks.rows = [{ ...row(), status: "closed" }]; await bridge.refresh();
    expect(listingEvents()).toHaveLength(2);
    expect(listingEvents()[1]).toMatchObject({ kind: "sessions-updated", sessions: [expect.objectContaining({ status: "closed" })] });
  });

  it("does not push daemon-status on a health poll while the connection is unchanged", async () => {
    await bridge.stop();
    vi.useFakeTimers();
    try {
      await bridge.start();
      events.length = 0;
      const polls = calls("health.ready").length;
      await vi.advanceTimersByTimeAsync(8_000 * 3);
      expect(calls("health.ready").length).toBeGreaterThanOrEqual(polls + 3);
      expect(events.filter(event => event.kind === "daemon-status")).toEqual([]);
      expect(listingEvents()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
