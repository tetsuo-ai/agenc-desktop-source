import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn(), connect: vi.fn() }));
vi.mock("electron", () => ({ app: { getVersion: () => "test" }, shell: {} }));
vi.mock("../src/main/keystore.js", () => ({ decryptProviderKeys: () => { throw Error("Unexpected credential access"); }, listProviderKeys: () => [] }));
vi.mock("../src/main/daemon/cli.js", () => ({
  packagedWhisperEngineError: () => undefined, agencSpawnEnv: () => ({}), resolveAgencCommand: () => "/never-executed-core",
  createCliBridgeFields: () => ({}), providerStatus: async () => [],
  runAgencCli: () => { throw Error("Unexpected CLI execution"); }, resolveAgencCliCwd: () => "/unused/trust-test", spawnPathEnv: () => ({}),
}));
vi.mock("../src/main/daemon/plugins.js", () => ({ createPluginBridgeFields: () => ({ mcpAuthRuns: new Map() }), pluginStatus: async () => ({ errors: [] }) }));
vi.mock("../src/vendor/agenc-sdk/index.js", async original => ({
  ...await original<typeof import("../src/vendor/agenc-sdk/index.js")>(),
  resolveAgencHome: () => "/unused/trust-test", resolveDaemonSocketPath: () => "/unused/trust-test/socket", connect: mocks.connect,
}));
import { DaemonBridge } from "../src/main/daemon.js";

const status = { cwd: "/work/repo/packages/web", projectRoot: "/work/repo", trusted: false };
const trusted = { ...status, trusted: true, alreadyTrusted: false };
let bridge: DaemonBridge;
beforeEach(async () => {
  mocks.request.mockReset(); mocks.connect.mockReset();
  mocks.request.mockImplementation(async (method: string) => {
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: [] };
    if (method === "project.trustStatus") return status;
    if (method === "project.trust") return trusted;
    throw Error(`Unexpected RPC ${method}`);
  });
  mocks.connect.mockImplementation(async () => ({ request: mocks.request, close: async () => {}, listAgents: async () => ({ agents: [] }),
    onNotification: () => () => {}, onSessionNotification: () => () => {} }));
  bridge = new DaemonBridge(); await bridge.start();
});
afterEach(async () => { await bridge.stop(); });

it("asks Core for the folder's project trust and records it through Core", async () => {
  await expect(bridge.projectTrustStatus(status.cwd)).resolves.toEqual(status);
  await expect(bridge.trustProject(status.cwd)).resolves.toEqual(trusted);
  const trustCalls = mocks.request.mock.calls.filter(([method]) => String(method).startsWith("project."));
  expect(trustCalls).toEqual([
    ["project.trustStatus", { cwd: status.cwd }],
    ["project.trust", { cwd: status.cwd }],
  ]);
});

it("passes a Core without the methods through as method not found", async () => {
  mocks.request.mockImplementation(async (method: string) => {
    if (method.startsWith("project.")) throw Object.assign(Error(`unknown daemon method: ${method}`), { code: -32601 });
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: [] };
    throw Error(`Unexpected RPC ${method}`);
  });
  await expect(bridge.trustProject(status.cwd)).rejects.toMatchObject({ code: -32601 });
});
