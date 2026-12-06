import { afterEach, expect, it, vi } from "vitest";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";
const mocks = vi.hoisted(() => ({
  keys: {} as Record<string, string>,
  request: vi.fn(), connect: vi.fn(),
  connectOptions: [] as { onDisconnect?: (error?: Error) => void }[],
  status: undefined as JsonObject | undefined,
  /** A status read held back by the test, answered later. */
  heldStatus: undefined as Promise<JsonObject> | undefined,
  approveError: undefined as Error | undefined,
}));
vi.mock("electron", () => ({ app: { getVersion: () => "test" }, shell: {} }));
vi.mock("../src/main/keystore.js", () => ({ decryptProviderKeys: () => mocks.keys, listProviderKeys: () => Object.keys(mocks.keys) }));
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

let bridge: DaemonBridge | undefined;
afterEach(async () => { await bridge?.stop(); vi.unstubAllEnvs(); });
it("reads only the selected provider's current keys on every start, including after a Desktop restart", async () => {
  vi.stubEnv("DEEPSEEK_API_KEY", "");
  const agent = { agentId: "tg-agent", name: "Fixture", instructions: "", workspacePath: "/fixture/project", provider: "deepseek", model: "deepseek-flash", username: "fixture_bot", ownerUserId: "123", ownerUsername: null, enabled: false, state: "stopped", sessionId: null, error: null, lastUpdateAt: null, pairing: null };
  mocks.request.mockImplementation(async (method: string) => {
    if (method === "session.list") return { sessions: [] };
    if (method === "telegram.capabilities") return { available: true, contractVersion: 2, multiAgent: true, providerSelection: true, accountLinking: "local-confirmation", ownerOnly: true, privateChatOnly: true, nativeCredentialStorage: true, approvals: "host-only", commands: ["new", "status", "cancel"] };
    if (method === "telegram.agents.list") return { agents: [agent] };
    return { ...agent, enabled: method === "telegram.agents.start", state: method === "telegram.agents.start" ? "running" : "stopped" };
  });
  mocks.connect.mockResolvedValue({ negotiatedProtocolVersion: "1.21.0", request: mocks.request, close: async () => {}, listAgents: async () => ({ agents: [] }), onNotification: () => () => {}, onSessionNotification: () => () => {}, stopAgent: async () => {} });
  const payload = () => mocks.request.mock.calls.filter(([method]) => method === "telegram.agents.start").at(-1)?.[1];
  bridge = new DaemonBridge(); await bridge.start();
  mocks.keys = { DEEPSEEK_API_KEY: "first-sentinel", OPENAI_API_KEY: "unrelated-sentinel" };
  await bridge.telegramAgentsStart({ agentId: "tg-agent" });
  expect(payload()).toEqual({ agentId: "tg-agent", provider: "deepseek", envOverrides: { DEEPSEEK_API_KEY: "first-sentinel" } });
  await bridge.telegramAgentsStop({ agentId: "tg-agent" });
  mocks.keys = { DEEPSEEK_API_KEY: "rotated-sentinel" };
  await bridge.telegramAgentsStart({ agentId: "tg-agent" });
  expect(payload().envOverrides).toEqual({ DEEPSEEK_API_KEY: "rotated-sentinel" });
  await bridge.stop(); bridge = new DaemonBridge(); await bridge.start();
  mocks.keys = { DEEPSEEK_API_KEY: "restart-sentinel" };
  await bridge.telegramAgentsStart({ agentId: "tg-agent" });
  expect(payload().envOverrides).toEqual({ DEEPSEEK_API_KEY: "restart-sentinel" });
  await bridge.telegramAgentsStop({ agentId: "tg-agent" });
  mocks.keys = {};
  await bridge.telegramAgentsStart({ agentId: "tg-agent" });
  expect(payload().envOverrides).toEqual({});
});
