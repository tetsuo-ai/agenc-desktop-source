import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IpcEvent } from "../src/shared/types.js";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";

// A Core turn sent before its checkpoint ends, with its tool calls held until it does.
// The fixture is session-effort-read-failure.test.ts's, with a Core that lists session.releaseTools.
const mocks = vi.hoisted(() => ({
  methods: {} as Record<string, boolean>,
  request: vi.fn(), spawn: vi.fn(), resume: vi.fn(), attach: vi.fn(), connect: vi.fn(), mcpAdd: vi.fn(), send: vi.fn(), replay: vi.fn(),
  readFile: vi.fn(), readdir: vi.fn(), stat: vi.fn(),
  notify: undefined as ((message: JsonObject) => void) | undefined,
  rows: [] as Record<string, unknown>[],
  rpc: [] as { client: string; method: string; params: Record<string, unknown> }[],
  mediaDataDir: "",
}));
vi.mock("electron", () => ({ app: { getVersion: () => "test", getPath: () => mocks.mediaDataDir }, shell: {} }));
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
  vi.resetAllMocks(); events = []; sequence = 0; mocks.rows = []; mocks.rpc = []; mocks.methods = { "session.releaseTools": true };
  mocks.mediaDataDir = await mkdtemp(join(tmpdir(), "agenc-bridge-media-"));
  mocks.readdir.mockImplementation(async (path: string) => path === "/fixture/agenc/projects" ? ["project"]
    : path === `/fixture/agenc/projects/project/sessions/${canonical}` ? ["rollout-001.jsonl"] : []);
  mocks.readFile.mockImplementation(async (path: string) => { if (path.endsWith("generated-media.json")) return readFileSync(path); if (path !== rolloutPath) throw new Error("Unexpected fixture read"); return rollout; });
  mocks.stat.mockImplementation(async (path: string) => { if (![cwd, rolloutPath].includes(path)) throw new Error("Unexpected stat"); return { dev: 1, ino: path === cwd ? 2 : 3, size: rollout.length }; });
  mocks.spawn.mockImplementation(async () => { mocks.rows = [row()]; return { agentId: canonical, sessionId: live, createdAt: time, objective: "Interactive session" }; });
  mocks.attach.mockResolvedValue({ attach: { agentId: canonical, sessionIds: [live] } });
  mocks.resume.mockImplementation(async (sessionId: string) => ({ sessionId }));
  mocks.mcpAdd.mockImplementation(async (params: JsonObject) => acknowledged(String(params.sessionId)));
  mocks.send.mockResolvedValue({ messageId: "message-one", disposition: "accepted", terminal: { code: 0, message: "done" } });
  mocks.replay.mockResolvedValue({ runId: "run-1", afterSequence: 3, limit: 200, events: [], hasMore: false,
    nextAfterSequence: 3, gap: null, source: { kind: "run_journal", available: true, sequenceScope: "run" } });
  mocks.request.mockImplementation(async (method: string, params: JsonObject = {}) => {
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: mocks.rows };
    if (method === "agent.create") { mocks.rows = [row(resumedLive)]; return { agentId: canonical, sessionId: resumedLive }; }
    if (method === "session.mcp.addServer") return mocks.mcpAdd(params);
    if (method === "message.send") return mocks.send(params);
    if (method === "session.releaseTools") return { sessionId: params.sessionId, released: true };
    throw new Error(`Unexpected RPC ${method}`);
  });
  mocks.connect.mockImplementation(async ({ clientName }: { clientName: string }) => {
    const client = `${clientName}#${mocks.connect.mock.calls.length}`;
    return { request: (method: string, params: JsonObject = {}) => {
      mocks.rpc.push({ client, method, params }); return mocks.request(method, params);
    }, close: async () => {}, listAgents: async () => ({ agents: [] }), onNotification: () => () => {},
    onSessionNotification: (_id: string, listener: (message: JsonObject) => void) => { mocks.notify = listener; return () => {}; }, spawnAgent: mocks.spawn, resumeSession: mocks.resume, attachAgent: mocks.attach,
    replayRun: mocks.replay, serverCapabilities: { "daemon.methods": { ...mocks.methods } } };
  });
  bridge = new DaemonBridge(); bridge.setPush(event => events.push(event));
  provider = vi.fn(() => config); bridge.setDesktopToolConfig(provider);
  await bridge.start(); mocks.rpc = [];
});
afterEach(async () => {
  try { await bridge.stop(); }
  finally { await rm(mocks.mediaDataDir, { recursive: true, force: true }); }
});


async function sendBeside(recorded: Promise<void>, id = "cm-held") {
  await bridge.createSession(options);
  expect(bridge.prompt({ sessionId: canonical, content: "Edit it", operationId: `op-${id}`, clientMessageId: id },
    "Edit it", recorded).accepted).toBe(true);
}

describe("a Core turn and its checkpoint", () => {
  it("is sent at once with its tool calls held, and released once the checkpoint is taken", async () => {
    let checkpointTaken!: () => void;
    await sendBeside(new Promise<void>(resolve => { checkpointTaken = resolve; }));
    await vi.waitFor(() => expect(calls("message.send")).toHaveLength(1));
    expect(calls("message.send")[0]!.params).toMatchObject({ clientMessageId: "cm-held", holdToolsUntilReleased: true });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(calls("session.releaseTools")).toHaveLength(0);
    checkpointTaken();
    await vi.waitFor(() => expect(calls("session.releaseTools")).toHaveLength(1));
    expect(calls("session.releaseTools")[0]!.params).toEqual({ sessionId: live, clientMessageId: "cm-held" });
    await idle();
  });

  it("releases the tool calls when the checkpoint could not be taken, as the turn always went ahead without one", async () => {
    await sendBeside(Promise.reject(new Error("no checkpoint")), "cm-failed");
    await vi.waitFor(() => expect(calls("session.releaseTools")).toHaveLength(1));
    expect(calls("session.releaseTools")[0]!.params).toEqual({ sessionId: live, clientMessageId: "cm-failed" });
    await idle();
  });

  it("tries the release again when Core refuses it once", async () => {
    const original = mocks.request.getMockImplementation()!;
    let refused = false;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => {
      if (method === "session.releaseTools" && !refused) { refused = true; return Promise.reject(new Error("too many in-flight requests")); }
      return original(method, params);
    });
    await sendBeside(Promise.resolve(), "cm-retry");
    await vi.waitFor(() => expect(calls("session.releaseTools")).toHaveLength(2));
    expect(calls("session.releaseTools")[1]!.params).toEqual({ sessionId: live, clientMessageId: "cm-retry" });
    await idle();
  });

  it("is sent only once the checkpoint is taken when Core cannot hold tool calls", async () => {
    mocks.methods = {};
    let checkpointTaken!: () => void;
    await sendBeside(new Promise<void>(resolve => { checkpointTaken = resolve; }), "cm-old");
    await vi.waitFor(() => expect(calls("session.mcp.addServer")).toHaveLength(1));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(calls("message.send")).toHaveLength(0);
    checkpointTaken();
    await vi.waitFor(() => expect(calls("message.send")).toHaveLength(1));
    expect(calls("message.send")[0]!.params).not.toHaveProperty("holdToolsUntilReleased");
    expect(calls("session.releaseTools")).toHaveLength(0);
    await idle();
  });

  it("is sent as before when there is no checkpoint", async () => {
    await bridge.createSession(options);
    expect(bridge.prompt({ sessionId: canonical, content: "Hi", operationId: "op-plain", clientMessageId: "cm-plain" }).accepted).toBe(true);
    await idle();
    expect(calls("message.send")[0]!.params).not.toHaveProperty("holdToolsUntilReleased");
    expect(calls("session.releaseTools")).toHaveLength(0);
  });
});
