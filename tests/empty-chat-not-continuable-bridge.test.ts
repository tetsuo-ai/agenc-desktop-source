import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";
import type { TranscriptSnapshot } from "../src/shared/types.js";
import { createRendererState, rendererReducer } from "../src/renderer/src/store.js";

// A chat that never received a message (a Goal's chat, whose words the app
// writes itself, or a new chat left empty) holds no user message in Core's
// rollout. After a restart Core refused to reopen it ("agent.create resume
// rollout has no bounded canonical user objective"), so opening it failed and
// the chat showed only "History or effort could not be verified" (2026-09-25
// Goal E2E, chats conv-muhfawwh and conv-muhfzmhn). No Electron process, real
// daemon or model is involved: the daemon is a fixture.
const mocks = vi.hoisted(() => ({
  request: vi.fn(), connect: vi.fn(), readFile: vi.fn(), readdir: vi.fn(), stat: vi.fn(),
  rows: [] as Record<string, unknown>[],
  transcript: undefined as JsonObject | undefined,
  rpc: [] as { method: string; params: JsonObject }[],
}));
vi.mock("electron", () => ({ app: { getVersion: () => "test", getPath: () => "/unused/empty-chat-test" }, shell: {} }));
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

const chat = "conv-muhfawwh";
const cwd = "/fixture/project";
const time = "2026-09-25T20:38:28.815Z";
const rolloutPath = `/fixture/agenc/projects/project/sessions/${chat}/rollout-001.jsonl`;
const rollout = Buffer.from(`${JSON.stringify({ type: "session_meta", payload: { sessionId: chat, cwd, originator: "agenc-cli", source: "interactive-root" } })}\n`);
const refusal = "agent.create resume rollout has no bounded canonical user objective";
/** Core's transcript.v2 for the chat, read without a runtime. */
const transcriptV2 = (messages: JsonObject[]): JsonObject => ({
  schemaVersion: 2, sessionId: chat, runId: chat, historyEpoch: `history:${chat}:initial`, asOfSequence: 4,
  messages, events: [{ eventId: "usage-1", committedSequence: 1, type: "session_usage", payload: { runId: chat, costUsd: 0 } }],
  planModeActive: false, planModeSequence: 3,
});
let bridge: DaemonBridge;

beforeEach(async () => {
  vi.resetAllMocks(); mocks.rpc = [];
  // What Core lists after a restart: the chat as a stored thread, not live.
  mocks.rows = [{ sessionId: chat, agentId: "agent_default", status: "waiting", createdAt: time, cwd,
    metadata: { model: "deepseek-flash", modelProvider: "deepseek", rolloutPath, recovered: true, source: "interactive-root" } }];
  mocks.transcript = transcriptV2([]);
  mocks.readdir.mockImplementation(async (path: string) => path === "/fixture/agenc/projects" ? ["project"]
    : path === `/fixture/agenc/projects/project/sessions/${chat}` ? ["rollout-001.jsonl"] : []);
  mocks.readFile.mockImplementation(async (path: string) => { if (path !== rolloutPath) throw new Error("Unexpected fixture read"); return rollout; });
  mocks.stat.mockImplementation(async (path: string) => { if (![cwd, rolloutPath].includes(path)) throw new Error("Unexpected stat"); return { dev: 1, ino: path === cwd ? 2 : 3, size: rollout.length }; });
  mocks.request.mockImplementation(async (method: string, params: JsonObject = {}) => {
    mocks.rpc.push({ method, params });
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: structuredClone(mocks.rows) };
    if (method === "agent.create") throw new Error(refusal);
    if (method === "session.transcript.v2") return structuredClone(mocks.transcript);
    if (method === "session.snapshot" || method === "session.applyConfig") return {};
    throw new Error(`Unexpected RPC ${method}`);
  });
  mocks.connect.mockImplementation(async () => ({
    request: mocks.request, close: async () => {}, listAgents: async () => ({ agents: [] }), onNotification: () => () => {},
    onSessionNotification: () => () => {}, stopAgent: async () => {},
    // After a restart the chat has no live runtime, so the bridge reopens it from its rollout.
    resumeSession: async () => {
      mocks.rpc.push({ method: "session.attach", params: {} });
      throw Object.assign(new Error(`AgenC daemon agent recovered without a live runtime: ${chat}`), { data: { code: "BACKGROUND_RUNNER_UNAVAILABLE" } });
    },
  }));
  bridge = new DaemonBridge(); bridge.setPush(() => {});
  await bridge.start();
  await bridge.refresh();
});
afterEach(async () => { await bridge.stop(); });

describe("a chat Core cannot reopen after a restart", () => {
  it("opens with its empty transcript, marked as not taking messages, when it holds no messages", async () => {
    const snapshot = await bridge.transcript(chat);
    expect(snapshot).toMatchObject({ schemaVersion: 2, sessionId: chat, entries: [], notContinuable: true });
    // Core was asked to reopen it first; the transcript came from a read that needs no runtime.
    const methods = mocks.rpc.map((call) => call.method);
    expect(methods).toContain("agent.create");
    expect(methods.filter((method) => method === "session.transcript.v2")).toHaveLength(1);
    expect(methods.lastIndexOf("agent.create")).toBeLessThan(methods.indexOf("session.transcript.v2"));
  });

  it("still fails to open when it holds messages Core cannot reopen", async () => {
    mocks.transcript = transcriptV2([{ id: "m1", role: "user", text: "hello", createdAt: time }]);
    await expect(bridge.transcript(chat)).rejects.toThrow(/no bounded canonical user objective|could not verify its agent/);
  });

  it("still fails to open when its transcript cannot be read either", async () => {
    const request = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (method: string, params: JsonObject = {}) =>
      method === "session.transcript.v2" ? Promise.reject(new Error("unknown session")) : request(method, params));
    await expect(bridge.transcript(chat)).rejects.toThrow(/no bounded canonical user objective|could not verify its agent/);
  });
});

describe("the chat's projection", () => {
  const hydrate = (snapshot: TranscriptSnapshot) => {
    let state = createRendererState();
    state = rendererReducer(state, { type: "hydrateStarted", sessionId: chat, requestId: 1 });
    return rendererReducer(state, { type: "hydrateSucceeded", sessionId: chat, requestId: 1, snapshot }).sessions[chat];
  };
  const snapshot: TranscriptSnapshot = { schemaVersion: 2, sessionId: chat, entries: [] };

  it("is ready, so the chat's own items can be shown, and remembers it takes no messages", () => {
    expect(hydrate({ ...snapshot, notContinuable: true })).toMatchObject({ hydration: { status: "ready" }, notContinuable: true });
  });

  it("takes messages again once Core reopens the chat", () => {
    expect(hydrate(snapshot)).toMatchObject({ hydration: { status: "ready" }, notContinuable: false });
  });
});
