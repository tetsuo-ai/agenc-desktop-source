import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";

// The effect review card asks the bridge for a chat's pending reviews. With
// no run id known yet, the bridge reads it from Core's transcript. That read
// must attach nothing (attaching a Goal's chat reordered its messages), and a
// failed read must reach the card, which then offers Refresh. No Electron
// process, real daemon or model is involved: the daemon is a fixture.
const mocks = vi.hoisted(() => ({
  request: vi.fn(), connect: vi.fn(), replayRun: vi.fn(), resumeSession: vi.fn(),
  rpc: [] as string[],
}));
vi.mock("electron", () => ({ app: { getVersion: () => "test", getPath: () => "/unused/effect-review-test" }, shell: {} }));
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

const chat = "conv-goalchat";
let bridge: DaemonBridge;

beforeEach(async () => {
  vi.resetAllMocks(); mocks.rpc = [];
  mocks.request.mockImplementation(async (method: string) => {
    mocks.rpc.push(method);
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: [] };
    if (method === "session.transcript.v2") {
      return { schemaVersion: 2, sessionId: chat, runId: chat, historyEpoch: `history:${chat}:initial`, asOfSequence: 3, messages: [] } satisfies JsonObject;
    }
    throw new Error(`Unexpected RPC ${method}`);
  });
  mocks.replayRun.mockResolvedValue({ source: { kind: "run_journal" }, gap: null, events: [], nextAfterSequence: 0, hasMore: false });
  mocks.resumeSession.mockImplementation(async () => { mocks.rpc.push("resumeSession"); throw new Error("the review read must not resume the chat"); });
  mocks.connect.mockImplementation(async () => ({
    request: mocks.request, replayRun: mocks.replayRun, resumeSession: mocks.resumeSession, serverProtocolVersion: "1.20.0",
    close: async () => {}, listAgents: async () => ({ agents: [] }), onNotification: () => () => {},
    onSessionNotification: () => () => {}, stopAgent: async () => {},
  }));
  bridge = new DaemonBridge(); bridge.setPush(() => {});
  await bridge.start();
});
afterEach(async () => { await bridge.stop(); });

describe("the effect review read", () => {
  it("learns the run id from a plain transcript read, once, and attaches nothing", async () => {
    await expect(bridge.effectReviews(chat)).resolves.toEqual([]);
    await expect(bridge.effectReviews(chat)).resolves.toEqual([]);
    expect(mocks.rpc.filter((method) => method === "session.transcript.v2")).toHaveLength(1);
    expect(mocks.rpc).not.toContain("resumeSession");
    expect(mocks.rpc).not.toContain("agent.create");
    expect(mocks.replayRun).toHaveBeenCalledWith(expect.objectContaining({ runId: chat }));
  });

  it("passes a failed transcript read to the card instead of reporting no reviews", async () => {
    const request = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (method: string, params: JsonObject = {}) =>
      method === "session.transcript.v2"
        ? Promise.reject(Object.assign(new Error("daemon overloaded"), { code: -32000, data: { code: "OVERLOADED" } }))
        : request(method, params));
    await expect(bridge.effectReviews(chat)).rejects.toThrow("daemon overloaded");
    expect(mocks.replayRun).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toContain("resumeSession");
  });
});
