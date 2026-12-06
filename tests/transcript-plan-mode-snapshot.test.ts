import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { JsonObject } from "../src/vendor/agenc-sdk/protocol.js";

// transcript() used to page the whole run journal through run.replay on every
// open just to learn whether plan mode was active: ~112 RPCs and ~45 s on a
// 22k-event session. A daemon that reports the state inside the snapshot must
// short-circuit that replay; an older daemon must still get the fallback.
const mocks = vi.hoisted(() => ({
  request: vi.fn(), attach: vi.fn(), resume: vi.fn(), connect: vi.fn(), replayRun: vi.fn(),
  planFields: {} as JsonObject,
}));
vi.mock("electron", () => ({ app: { getVersion: () => "test" }, shell: {} }));
vi.mock("../src/main/keystore.js", () => ({ decryptProviderKeys: () => { throw new Error("Unexpected credential access"); }, listProviderKeys: () => [] }));
vi.mock("../src/main/daemon/cli.js", () => ({
  packagedWhisperEngineError: () => undefined,
  agencSpawnEnv: () => ({}), resolveAgencCommand: () => "/never-executed-core",
  createCliBridgeFields: () => ({}), providerStatus: async () => [],
  runAgencCli: () => { throw new Error("Unexpected CLI execution"); },
  resolveAgencCliCwd: () => "/unused/plan-mode", spawnPathEnv: () => ({}),
}));
vi.mock("../src/main/daemon/plugins.js", () => ({
  createPluginBridgeFields: () => ({ mcpAuthRuns: new Map() }), pluginStatus: async () => ({ errors: [] }),
}));
vi.mock("../src/vendor/agenc-sdk/index.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/vendor/agenc-sdk/index.js")>(),
  resolveAgencHome: () => "/unused/plan-mode", resolveDaemonSocketPath: () => "/unused/plan-mode/socket",
  connect: mocks.connect,
}));
import { DaemonBridge } from "../src/main/daemon.js";

const SESSION = "session_plan";
let bridge: DaemonBridge;

beforeEach(async () => {
  mocks.request.mockReset(); mocks.attach.mockReset(); mocks.resume.mockReset();
  mocks.connect.mockReset(); mocks.replayRun.mockReset();
  mocks.planFields = {};
  mocks.request.mockImplementation(async (method: string, params: { sessionId?: string }) => {
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: [{ sessionId: SESSION, agentId: "agent_plan", status: "idle" }] };
    if (method === "session.transcript.v2") return {
      schemaVersion: 2, sessionId: params.sessionId, runId: "run_plan", historyEpoch: "one", asOfSequence: 40,
      messages: [{ messageId: "m1", commitEventId: "e1", role: "user", text: "hi", committedSequence: 5 }],
      ...mocks.planFields,
    };
    throw new Error(`Unexpected test RPC ${method}`);
  });
  mocks.attach.mockImplementation(async (agentId: string) => ({ attach: { agentId, sessionIds: [SESSION],
    runtimeSettings: { permissionMode: "default", provider: "p", model: "m" },
    sessions: [{ sessionId: SESSION, cwd: "/unused/plan-mode/workspace" }],
  }, session: {} }));
  mocks.resume.mockResolvedValue({});
  mocks.replayRun.mockImplementation(async () => ({
    source: { kind: "run_journal" }, gap: null, events: [], hasMore: false, nextAfterSequence: 40,
  }));
  mocks.connect.mockImplementation(async () => ({
    request: mocks.request, close: async () => {}, listAgents: async () => ({ agents: [] }),
    onNotification: () => () => {},
    onSessionNotification: () => () => {},
    resumeSession: mocks.resume, attachAgent: mocks.attach, replayRun: mocks.replayRun,
  }));
  bridge = new DaemonBridge(); bridge.setPush(() => {});
  await bridge.start();
});
afterEach(async () => { await bridge.stop(); });

it("takes plan-mode state from the daemon snapshot and never replays the run journal", async () => {
  mocks.planFields = { planModeActive: true, planModeSequence: 37 };
  const snapshot = await bridge.transcript(SESSION);
  expect(snapshot.planModeActive).toBe(true);
  expect(snapshot.planModeSequence).toBe(37);
  expect(mocks.replayRun).not.toHaveBeenCalled();
});

it("keeps the run-journal replay as the fallback when the daemon reports nothing", async () => {
  const snapshot = await bridge.transcript(SESSION);
  expect(snapshot.planModeSequence).toBeUndefined();
  expect(mocks.replayRun).toHaveBeenCalled();
});

it("also skips replay for explicit plan-off", async () => {
  mocks.planFields = { planModeActive: false, planModeSequence: 37 };
  const snapshot = await bridge.transcript(SESSION);
  expect(snapshot.planModeActive).toBe(false);
  expect(snapshot.planModeSequence).toBe(37);
  expect(mocks.replayRun).not.toHaveBeenCalled();
});

it.each([
  { planModeActive: true },
  { planModeSequence: 37 },
  { planModeActive: "false", planModeSequence: 37 },
  { planModeActive: false, planModeSequence: -1 },
  { planModeActive: false, planModeSequence: 1.5 },
])("falls back for malformed additive fields %j", async (fields) => {
  mocks.planFields = fields;
  const snapshot = await bridge.transcript(SESSION);
  expect(snapshot.planModeSequence).toBeUndefined();
  expect(mocks.replayRun).toHaveBeenCalled();
});

it("rejects a plan-mode sequence beyond asOfSequence and still falls back", async () => {
  mocks.planFields = { planModeActive: false, planModeSequence: 99 };
  const snapshot = await bridge.transcript(SESSION);
  expect(snapshot.planModeSequence).toBeUndefined();
  expect(mocks.replayRun).toHaveBeenCalled();
});
