import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn(), connect: vi.fn() }));
vi.mock("electron", () => ({ app: { getVersion: () => "test" }, shell: {} }));
vi.mock("../src/main/keystore.js", () => ({ decryptProviderKeys: () => { throw Error("Unexpected credential access"); }, listProviderKeys: () => [] }));
vi.mock("../src/main/daemon/cli.js", () => ({
  packagedWhisperEngineError: () => undefined, agencSpawnEnv: () => ({}), resolveAgencCommand: () => "/never-executed-core",
  createCliBridgeFields: () => ({}), providerStatus: async () => [],
  runAgencCli: () => { throw Error("Unexpected CLI execution"); }, resolveAgencCliCwd: () => "/unused/shell-ask", spawnPathEnv: () => ({}),
}));
vi.mock("../src/main/daemon/plugins.js", () => ({ createPluginBridgeFields: () => ({ mcpAuthRuns: new Map() }), pluginStatus: async () => ({ errors: [] }) }));
vi.mock("../src/vendor/agenc-sdk/index.js", async original => ({
  ...await original<typeof import("../src/vendor/agenc-sdk/index.js")>(),
  resolveAgencHome: () => "/unused/shell-ask", resolveDaemonSocketPath: () => "/unused/shell-ask/socket", connect: mocks.connect,
}));
import { DaemonBridge } from "../src/main/daemon.js";

const sessionId = "session-one";
let bridge: DaemonBridge;
beforeEach(async () => {
  mocks.request.mockReset(); mocks.connect.mockReset();
  mocks.request.mockImplementation(async (method: string, params: { mode?: string }) => {
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: [{ sessionId, agentId: "agent-one", cwd: "/unused/shell-ask", status: "idle" }] };
    if (method === "permission.list") return { permissions: [] };
    if (method === "session.setPermissionMode") return { applied: true, mode: params.mode };
    if (method === "session.permissions.mutateRule") return { applied: true };
    throw Error(`Unexpected RPC ${method}`);
  });
  mocks.connect.mockImplementation(async () => ({ request: mocks.request, close: async () => {}, listAgents: async () => ({ agents: [] }),
    onNotification: () => () => {}, onSessionNotification: () => () => {} }));
  bridge = new DaemonBridge(); await bridge.start();
});
afterEach(async () => { await bridge.stop(); });

const ruleCalls = () => mocks.request.mock.calls.filter(([method]) => method === "session.permissions.mutateRule").map(([, params]) => params);

it("asks before shell commands in Ask and Edits, and stops asking in Bypass and Plan", async () => {
  await bridge.setSessionPermissionMode({ sessionId, mode: "default" });
  await vi.waitFor(() => expect(ruleCalls()).toContainEqual({ sessionId, operation: "add", behavior: "ask", rule: "exec_command" }));

  await bridge.setSessionPermissionMode({ sessionId, mode: "bypassPermissions" });
  await vi.waitFor(() => expect(ruleCalls()).toContainEqual({ sessionId, operation: "remove", behavior: "ask", rule: "exec_command" }));

  const before = ruleCalls().length;
  await bridge.setSessionPermissionMode({ sessionId, mode: "acceptEdits" });
  await vi.waitFor(() => expect(ruleCalls().slice(before)).toContainEqual({ sessionId, operation: "add", behavior: "ask", rule: "exec_command" }));

  const afterEdits = ruleCalls().length;
  await bridge.setSessionPermissionMode({ sessionId, mode: "plan" });
  await vi.waitFor(() => expect(ruleCalls().slice(afterEdits)).toContainEqual({ sessionId, operation: "remove", behavior: "ask", rule: "exec_command" }));
});
