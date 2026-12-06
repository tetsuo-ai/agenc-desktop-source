import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";

// Load test F3: the app started with a proxy's key and base URL, and every
// session got the key without the URL. This drives the real forwarding code
// through a fresh create and a cold resume. No daemon, provider or network.
const mocks = vi.hoisted(() => ({
  request: vi.fn(), spawn: vi.fn(), resume: vi.fn(), attach: vi.fn(), connect: vi.fn(),
  readFile: vi.fn(), readdir: vi.fn(), stat: vi.fn(),
  stored: {} as Record<string, string>,
  protocol: "1.21.0" as string | undefined,
  pathEnv: {} as NodeJS.ProcessEnv,
  rows: [] as Record<string, unknown>[],
  rpc: [] as { method: string; params: Record<string, unknown> }[],
}));
vi.mock("electron", () => ({ app: { getVersion: () => "test" }, shell: {} }));
vi.mock("node:fs/promises", async original => ({ ...await original<typeof import("node:fs/promises")>(), readFile: mocks.readFile, readdir: mocks.readdir, stat: mocks.stat }));
vi.mock("../src/main/keystore.js", () => ({ decryptProviderKeys: () => ({ ...mocks.stored }), listProviderKeys: () => Object.keys(mocks.stored) }));
vi.mock("../src/main/compactionEnvOverrides.js", () => ({ compactionEnvOverrides: () => ({}) }));
vi.mock("../src/main/providerAuth.js", () => ({ providerAuthEnvOverrides: () => ({}), getProviderAuthState: () => ({}) }));
vi.mock("../src/main/daemon/cli.js", () => ({
  packagedWhisperEngineError: () => undefined, agencSpawnEnv: () => ({}), resolveAgencCommand: () => "/never-executed-core",
  createCliBridgeFields: () => ({}), providerStatus: async () => [],
  runCliLogin: async () => {}, invalidateAccountAccess: () => {},
  runAgencCli: () => { throw new Error("Unexpected CLI execution"); },
  resolveAgencCliCwd: () => "/fixture/project", spawnPathEnv: () => ({ ...mocks.pathEnv }),
}));
// The Windows case below checks the session environment only; Git Bash is another test's subject.
vi.mock("../src/main/windowsShell.js", async original => ({
  ...await original<typeof import("../src/main/windowsShell.js")>(), windowsShellPrerequisite: () => undefined,
}));
vi.mock("../src/main/daemon/plugins.js", () => ({ createPluginBridgeFields: () => ({ mcpAuthRuns: new Map() }), pluginStatus: async () => ({ errors: [] }) }));
vi.mock("../src/vendor/agenc-sdk/index.js", async original => ({
  ...await original<typeof import("../src/vendor/agenc-sdk/index.js")>(),
  resolveAgencHome: () => "/fixture/agenc", resolveDaemonSocketPath: () => "/fixture/agenc/socket", connect: mocks.connect,
}));
import { DaemonBridge } from "../src/main/daemon.js";
import { PROVIDER_SECRET_ENV_NAMES } from "../src/main/providerEnvOverrides.js";

/** Endpoint variables these cases touch; the developer's shell must not set them. */
const ENDPOINTS_USED = ["OPENAI_BASE_URL", "OPENAI_API_BASE", "OPENAI_COMPATIBLE_BASE_URL", "DEEPSEEK_BASE_URL"];

const canonical = "conv-endpoint", live = "session_original", resumedLive = "session_resumed";
const cwd = "/fixture/project", time = "2026-09-23T08:00:00.000Z";
const proxyKey = "fixture-proxy-gate-token-not-a-real-key";
const savedKey = "fixture-saved-openai-key-not-a-real-key";
const proxyUrl = "http://127.0.0.1:8800/v1";
const row = (sessionId = live) => ({ sessionId, agentId: canonical, cwd, status: "idle", createdAt: time });
const rolloutPath = `/fixture/agenc/projects/project/sessions/${canonical}/rollout-001.jsonl`;
const rollout = Buffer.from('{"fixture":"canonical history"}\n');
const missingAgent = () => Object.assign(new Error("Missing agent"), { data: { code: "AGENT_NOT_FOUND" } });
let bridge: DaemonBridge;

async function sessionEnvironments(): Promise<Record<string, string>[]> {
  await bridge.createSession({ cwd, provider: "openai", model: "gpt-6-luna", permissionMode: "default" });
  mocks.rows = [row()]; await bridge.refresh();
  mocks.resume.mockRejectedValueOnce(missingAgent());
  await bridge.resumeSession(canonical);
  const create = mocks.rpc.find(call => call.method === "agent.create");
  expect(mocks.spawn).toHaveBeenCalledTimes(1);
  expect(create).toBeDefined();
  return [mocks.spawn.mock.calls[0]![0].envOverrides ?? {}, (create!.params.envOverrides ?? {}) as Record<string, string>];
}

beforeEach(async () => {
  mocks.protocol = "1.21.0";
  mocks.pathEnv = { PATH: "/fixture/node/bin:/usr/bin:/bin" };
  vi.resetAllMocks(); mocks.rows = []; mocks.rpc = []; mocks.stored = {};
  for (const name of [...PROVIDER_SECRET_ENV_NAMES, ...ENDPOINTS_USED]) vi.stubEnv(name, "");
  mocks.readdir.mockImplementation(async (path: string) => path === "/fixture/agenc/projects" ? ["project"]
    : path === `/fixture/agenc/projects/project/sessions/${canonical}` ? ["rollout-001.jsonl"] : []);
  mocks.readFile.mockImplementation(async (path: string) => { if (path !== rolloutPath) throw new Error("Unexpected fixture read"); return rollout; });
  mocks.stat.mockImplementation(async (path: string) => { if (![cwd, rolloutPath].includes(path)) throw new Error("Unexpected stat"); return { dev: 1, ino: path === cwd ? 2 : 3, size: rollout.length }; });
  mocks.spawn.mockImplementation(async () => { mocks.rows = [row()]; return { agentId: canonical, sessionId: live, createdAt: time, objective: "Interactive session" }; });
  mocks.attach.mockImplementation(async () => ({ attach: { agentId: canonical, sessionIds: mocks.rows.map(entry => entry.sessionId) } }));
  mocks.request.mockImplementation(async (method: string) => {
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: mocks.rows };
    if (method === "agent.create") { mocks.rows = [row(resumedLive)]; return { agentId: canonical, sessionId: resumedLive }; }
    throw new Error(`Unexpected RPC ${method}`);
  });
  mocks.connect.mockImplementation(async () => ({
    get negotiatedProtocolVersion() { return mocks.protocol; },
    serverProtocolVersion: "1.21.0",
    request: (method: string, params: JsonObject = {}) => { mocks.rpc.push({ method, params }); return mocks.request(method, params); },
    close: async () => {}, listAgents: async () => ({ agents: [] }), onNotification: () => () => {},
    onSessionNotification: () => () => {}, spawnAgent: mocks.spawn, resumeSession: mocks.resume, attachAgent: mocks.attach,
  }));
  bridge = new DaemonBridge(); bridge.setPush(() => {});
  await bridge.start(); mocks.rpc = [];
});
afterEach(async () => { await bridge.stop(); vi.unstubAllEnvs(); });

describe("session environment keeps a provider key with its endpoint", () => {
  it.each(["1.20.0", "1.20.99", "1.9.0", undefined])("forwards expanded PATH for new and cold-resumed legacy sessions (%s)", async version => {
    mocks.protocol = version;
    mocks.stored = { OPENAI_API_KEY: savedKey };
    for (const environment of await sessionEnvironments()) {
      expect(environment.PATH).toBe("/fixture/node/bin:/usr/bin:/bin");
      expect(environment.OPENAI_API_KEY).toBe(savedKey);
    }
    expect(bridge.snapshot.negotiatedProtocolVersion).toBe(version ?? null);
  });
  it("forwards the expanded search path on Windows too, where a copy of the environment spells it Path", async () => {
    mocks.protocol = "1.20.0";
    mocks.pathEnv = { Path: "C:\\fixture\\node;C:\\Windows\\System32\\OpenSSH", SystemRoot: "C:\\Windows" };
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    try {
      for (const environment of await sessionEnvironments()) {
        expect(environment.PATH).toBe("C:\\fixture\\node;C:\\Windows\\System32\\OpenSSH");
      }
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
  });
  it.each(["1.21.0", "1.22.0", "2.0.0"])("keeps the daemon tool PATH for new and cold-resumed desktop-icon chats (%s)", async version => {
    mocks.protocol = version;
    vi.stubEnv("PATH", "/usr/bin:/bin");
    vi.stubEnv("UNRELATED_PROCESS_SECRET", "must-not-forward");
    mocks.stored = { OPENAI_API_KEY: savedKey };
    for (const environment of await sessionEnvironments()) {
      expect(environment.OPENAI_API_KEY).toBe(savedKey);
      expect(environment).not.toHaveProperty("PATH");
      expect(environment).not.toHaveProperty("UNRELATED_PROCESS_SECRET");
    }
  });

  it("gives new and cold-resumed sessions the proxy's key together with its base URL", async () => {
    vi.stubEnv("OPENAI_API_KEY", proxyKey);
    vi.stubEnv("OPENAI_BASE_URL", proxyUrl);
    for (const environment of await sessionEnvironments()) {
      expect(environment).toMatchObject({ OPENAI_API_KEY: proxyKey, OPENAI_BASE_URL: proxyUrl });
    }
  });

  it("does not send a key saved in the app to an endpoint set where the app started", async () => {
    vi.stubEnv("OPENAI_BASE_URL", proxyUrl);
    mocks.stored = { OPENAI_API_KEY: savedKey };
    for (const environment of await sessionEnvironments()) {
      expect(environment.OPENAI_API_KEY).toBeUndefined();
      expect(environment.OPENAI_BASE_URL).toBeUndefined();
      expect(JSON.stringify(environment)).not.toContain(savedKey);
    }
  });

  it("keeps a saved key without a base URL working as before", async () => {
    mocks.stored = { OPENAI_API_KEY: savedKey };
    for (const environment of await sessionEnvironments()) {
      expect(environment.OPENAI_API_KEY).toBe(savedKey);
      expect(environment.OPENAI_BASE_URL).toBeUndefined();
    }
  });

  it("logs no key value while creating and resuming", async () => {
    vi.stubEnv("OPENAI_API_KEY", proxyKey);
    vi.stubEnv("OPENAI_BASE_URL", proxyUrl);
    mocks.stored = { DEEPSEEK_API_KEY: savedKey };
    const logged = (["log", "info", "warn", "error", "debug"] as const).map(method => vi.spyOn(console, method).mockImplementation(() => {}));
    await sessionEnvironments();
    const output = JSON.stringify(logged.flatMap(spy => spy.mock.calls));
    expect(output).not.toContain(proxyKey);
    expect(output).not.toContain(savedKey);
  });
});
