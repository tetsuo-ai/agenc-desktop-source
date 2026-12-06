import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { JsonObject } from "../src/vendor/agenc-sdk/protocol.js";
import { confirmedSessionModelIdentity } from "../src/renderer/src/sessionMeta.js";

const mocks = vi.hoisted(() => ({ request: vi.fn(), resume: vi.fn(), connect: vi.fn() }));
vi.mock("electron", () => ({ app: { getVersion: () => "test" }, shell: {} }));
vi.mock("../src/main/keystore.js", () => ({ decryptProviderKeys: () => { throw Error("Unexpected credential access"); }, listProviderKeys: () => [] }));
vi.mock("../src/main/daemon/cli.js", () => ({
  packagedWhisperEngineError: () => undefined, agencSpawnEnv: () => ({}), resolveAgencCommand: () => "/never-executed-core",
  createCliBridgeFields: () => ({}), providerStatus: async () => [],
  runAgencCli: () => { throw Error("Unexpected CLI execution"); }, resolveAgencCliCwd: () => "/unused/model-test", spawnPathEnv: () => ({}),
}));
vi.mock("../src/main/daemon/plugins.js", () => ({ createPluginBridgeFields: () => ({ mcpAuthRuns: new Map() }), pluginStatus: async () => ({ errors: [] }) }));
vi.mock("../src/vendor/agenc-sdk/index.js", async original => ({
  ...await original<typeof import("../src/vendor/agenc-sdk/index.js")>(),
  resolveAgencHome: () => "/unused/model-test", resolveDaemonSocketPath: () => "/unused/model-test/socket", connect: mocks.connect,
}));
import { DaemonBridge } from "../src/main/daemon.js";

const selected = { sessionId: "session-one", provider: "ollama", model: "qwen3.5:9b" };
const authority = { ...selected, applied: false, summary: "Model unchanged", runtimeSettingsEventId: "run-runtime-settings:session-one:1:cursor" };
let bridge: DaemonBridge;
let response: JsonObject;
let rpcError: Error | undefined;
beforeEach(async () => {
  response = { ...authority, debug: "synthetic-debug-must-not-cross-IPC" }; rpcError = undefined;
  mocks.request.mockReset(); mocks.resume.mockReset(); mocks.connect.mockReset();
  mocks.resume.mockResolvedValue({});
  mocks.request.mockImplementation(async (method: string) => {
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: [{ ...selected, agentId: "agent-one", cwd: "/unused/model-test", status: "idle" }] };
    if (method === "permission.list") return { permissions: [] };
    if (method === "session.setModel") { if (rpcError) throw rpcError; return response; }
    throw Error(`Unexpected RPC ${method}`);
  });
  mocks.connect.mockImplementation(async () => ({ request: mocks.request, close: async () => {}, listAgents: async () => ({ agents: [] }),
    onNotification: () => () => {}, onSessionNotification: () => () => {}, resumeSession: mocks.resume, attachAgent: async () => ({ attach: { agentId: "agent-one", sessionIds: [selected.sessionId] } }) }));
  bridge = new DaemonBridge(); await bridge.start();
});
afterEach(async () => { await bridge.stop(); });

it("preserves the exact no-op authority for both a manual selection and a restored choice", async () => {
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await bridge.setSessionModel(selected);
    expect(result).toEqual({ applied: false, summary: authority.summary, provider: selected.provider, model: selected.model, runtimeSettingsEventId: authority.runtimeSettingsEventId });
    expect(confirmedSessionModelIdentity(result, selected)).toEqual({ provider: selected.provider, model: selected.model });
  }
  expect(mocks.resume).toHaveBeenCalledTimes(1);
});
it("waits for an already-started single-flight resume before sending the model mutation", async () => {
  let finish!: () => void;
  mocks.resume.mockReturnValue(new Promise<void>(resolve => { finish = resolve; }));
  const hydration = bridge.resumeSession(selected.sessionId);
  await vi.waitFor(() => expect(mocks.resume).toHaveBeenCalledTimes(1));
  const mutation = bridge.setSessionModel(selected);
  await Promise.resolve();
  expect(mocks.request.mock.calls.filter(([method]) => method === "session.setModel")).toEqual([]);
  finish(); await hydration; await mutation;
  expect(mocks.resume).toHaveBeenCalledTimes(1);
  expect(mocks.request.mock.calls.filter(([method]) => method === "session.setModel")).toHaveLength(1);
});
it("rejects a resume failure without inventing a model refusal or sending the mutation", async () => {
  mocks.resume.mockRejectedValue(Error("connection reset"));
  await expect(bridge.setSessionModel(selected)).rejects.toThrow("connection reset");
  expect(mocks.request.mock.calls.filter(([method]) => method === "session.setModel")).toEqual([]);
});
it("does not misclassify an unsupported resume method as a model refusal", async () => {
  mocks.resume.mockRejectedValue(Error("Method not found: agent.attach"));
  await expect(bridge.setSessionModel(selected)).rejects.toThrow("agent.attach");
});
it("does not send a model mutation when the connection changed during resume", async () => {
  let finish!: () => void;
  mocks.resume.mockReturnValue(new Promise<void>(resolve => { finish = resolve; }));
  const mutation = bridge.setSessionModel(selected);
  const rejection = expect(mutation).rejects.toThrow(/superseded|connection changed/i);
  await vi.waitFor(() => expect(mocks.resume).toHaveBeenCalledTimes(1));
  await bridge.stop(); finish(); await rejection;
  expect(mocks.request.mock.calls.filter(([method]) => method === "session.setModel")).toEqual([]);
});
it("rejects a transport error so restoration can retain the saved choice", async () => {
  rpcError = Error("connection reset");
  await expect(bridge.setSessionModel(selected)).rejects.toThrow("connection reset");
});
it("keeps a genuine runtime refusal and its current pair unaccepted", async () => {
  response = { ...authority, model: "qwen2.5-coder:7b", summary: "History incompatible" };
  const result = await bridge.setSessionModel(selected);
  expect(result.applied).toBe(false);
  expect(confirmedSessionModelIdentity(result, selected)).toBeNull();
});
it("does not use authority returned for another session", async () => {
  response = { ...authority, sessionId: "other-session" };
  const result = await bridge.setSessionModel(selected);
  expect(result.runtimeSettingsEventId).toBeUndefined();
  expect(confirmedSessionModelIdentity(result, selected)).toBeNull();
});
it("retains explicit unsupported-method handling", async () => {
  rpcError = Error("Method not found: session.setModel");
  expect(await bridge.setSessionModel(selected)).toMatchObject({ applied: false, unsupported: true });
});
