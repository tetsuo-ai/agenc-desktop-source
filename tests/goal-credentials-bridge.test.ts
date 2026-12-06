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
import { goalStartErrorNotice } from "../src/renderer/src/goalStart.js";


let bridge: DaemonBridge | undefined;
afterEach(async () => { await bridge?.stop(); vi.unstubAllEnvs(); });
it.each(["1.21.0", "1.21.1", "1.22.0", "2.0.0"])("reads saved keys for every Goal with negotiated protocol %s and sends only the selected provider", async (negotiatedProtocolVersion) => {
  vi.stubEnv("DEEPSEEK_API_KEY", ""); mocks.keys = {};
  vi.stubEnv("PATH", "/usr/bin:/bin");
  vi.stubEnv("UNRELATED_PROCESS_SECRET", "must-not-forward");
  mocks.request.mockImplementation(async (method: string) => {
    if (method === "session.list") return { sessions: [] };
    if (method === "run.start") return { runId: "wf-current" };
    return {};
  });
  mocks.connect.mockResolvedValue({ negotiatedProtocolVersion, request: mocks.request, close: async () => {}, listAgents: async () => ({ agents: [] }), onNotification: () => () => {}, onSessionNotification: () => () => {}, stopAgent: async () => {} });
  bridge = new DaemonBridge(); await bridge.start();
  mocks.keys = { DEEPSEEK_API_KEY: "new-key-sentinel", OPENAI_API_KEY: "unrelated-key" };
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const request = { goal: "fix addition", provider: "deepseek", model: "deepseek-flash", verification: [{ label: "test", script: "npm test" }] };
  await bridge.runStart(request);
  let payload = mocks.request.mock.calls.filter(([method]) => method === "run.start").at(-1)?.[1];
  expect(payload.envOverrides).toEqual({ DEEPSEEK_API_KEY: "new-key-sentinel" });
  mocks.keys = { DEEPSEEK_API_KEY: "rotated-key-sentinel" }; await bridge.runStart(request);
  payload = mocks.request.mock.calls.filter(([method]) => method === "run.start").at(-1)?.[1];
  expect(payload.envOverrides.DEEPSEEK_API_KEY).toBe("rotated-key-sentinel"); expect(JSON.stringify(error.mock.calls)).not.toContain("key-sentinel"); error.mockRestore();
});

it.each(["1.20.0", "1.20.99", "1.9.0", undefined])("omits overrides with negotiated protocol %s and explains a key missing from the daemon", async (negotiatedProtocolVersion) => {
  vi.stubEnv("DEEPSEEK_API_KEY", "");
  mocks.keys = { DEEPSEEK_API_KEY: "saved-after-daemon-start" };
  let daemonHasKey = true;
  mocks.request.mockImplementation(async (method: string, params: JsonObject) => {
    if (method === "session.list") return { sessions: [] };
    if (method === "run.start") {
      // Model the older schema, which rejects even empty envOverrides.
      if ("envOverrides" in params) throw new Error("Unknown field: envOverrides");
      if (!daemonHasKey) throw new Error("deepseek provider requires credentials. Set DEEPSEEK_API_KEY.");
      return { runId: "wf-legacy" };
    }
    return {};
  });
  mocks.connect.mockResolvedValue({
    // The server advertisement alone must not enable a newer request schema.
    serverProtocolVersion: "1.21.0", negotiatedProtocolVersion,
    request: mocks.request, close: async () => {}, listAgents: async () => ({ agents: [] }),
    onNotification: () => () => {}, onSessionNotification: () => () => {}, stopAgent: async () => {},
  });
  bridge = new DaemonBridge(); await bridge.start();
  const request = { goal: "fix addition", provider: "deepseek", model: "deepseek-flash", verification: [{ label: "test", script: "npm test" }] };
  await expect(bridge.runStart(request)).resolves.toEqual({ runId: "wf-legacy" });
  expect(mocks.request.mock.calls.filter(([method]) => method === "run.start").at(-1)?.[1]).toEqual({
    goal: request.goal, provider: request.provider, model: request.model, requiredVerification: request.verification,
  });
  daemonHasKey = false;
  const failure = await bridge.runStart(request).catch(error => error);
  expect(failure).toBeInstanceOf(Error);
  expect(goalStartErrorNotice(failure, request.provider)).toEqual({
    tone: "error",
    text: "DeepSeek has no API key in the AgenC daemon. Add it in Settings > Providers, then use Restart daemon in Settings > Providers and retry.",
  });
});
