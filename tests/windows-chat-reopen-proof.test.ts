import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";

// Reopening a chat after a restart sends Core a proof of the rollout's and the
// folder's file ids (agent.create with resumeSourceProof), which Core checks
// against exact bigint stats. NTFS ids pass 2^53, where a plain number rounds:
// these are real ids from the Windows lab VM (a project folder and a session
// folder), and a chat whose files had such ids could never be reopened. No
// Electron process, real daemon or file is involved: the daemon is a fixture.
const mocks = vi.hoisted(() => ({
  request: vi.fn(), connect: vi.fn(), readFile: vi.fn(), readdir: vi.fn(), stat: vi.fn(),
  rpc: [] as { method: string; params: JsonObject }[],
}));
vi.mock("electron", () => ({ app: { getVersion: () => "test", getPath: () => "/unused/windows-reopen-test" }, shell: {} }));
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

const chat = "conv-mui9cfen";
const cwd = "/fixture/fresh-workspace";
const rolloutPath = `/fixture/agenc/projects/project/sessions/${chat}/rollout-001.jsonl`;
const rollout = Buffer.from(`${JSON.stringify({ type: "session_meta", payload: { sessionId: chat, cwd, originator: "agenc-cli", source: "interactive-root" } })}\n`);
/** Exact ids above 2^53; as numbers they read ...224 and ...212. */
const ids = { dev: 1682464306n, rollout: 9570149208199225n, cwd: 20829148276621211n };
let bridge: DaemonBridge;

beforeEach(async () => {
  vi.resetAllMocks(); mocks.rpc = [];
  mocks.readdir.mockImplementation(async (path: string) => path === "/fixture/agenc/projects" ? ["project"]
    : path === `/fixture/agenc/projects/project/sessions/${chat}` ? ["rollout-001.jsonl"] : []);
  mocks.readFile.mockImplementation(async (path: string) => { if (path !== rolloutPath) throw new Error("Unexpected fixture read"); return rollout; });
  // What fs.stat reports for these ids on Windows: exact as bigints, rounded as numbers.
  mocks.stat.mockImplementation(async (path: string, options?: { bigint?: boolean }) => {
    if (![cwd, rolloutPath].includes(path)) throw new Error("Unexpected stat");
    const ino = path === cwd ? ids.cwd : ids.rollout;
    return options?.bigint === true
      ? { dev: ids.dev, ino, size: BigInt(rollout.length) }
      : { dev: Number(ids.dev), ino: Number(ino), size: rollout.length };
  });
  mocks.request.mockImplementation(async (method: string, params: JsonObject = {}) => {
    mocks.rpc.push({ method, params });
    if (method === "health.ready") return { uptimeMs: 1 };
    // What Core lists after a restart: the chat as a stored thread, not live.
    if (method === "session.list") return { sessions: [{ sessionId: chat, agentId: "agent_default", status: "waiting", createdAt: "2026-09-26T10:39:27.938Z", cwd }] };
    if (method === "agent.create") throw new Error("agent.create resume rollout no longer matches the trusted source proof");
    if (method === "session.snapshot" || method === "session.applyConfig") return {};
    throw new Error(`Unexpected RPC ${method}`);
  });
  mocks.connect.mockImplementation(async () => ({
    request: mocks.request, close: async () => {}, listAgents: async () => ({ agents: [] }), onNotification: () => () => {},
    onSessionNotification: () => () => {}, stopAgent: async () => {},
    resumeSession: async () => {
      throw Object.assign(new Error(`AgenC daemon agent recovered without a live runtime: ${chat}`), { data: { code: "BACKGROUND_RUNNER_UNAVAILABLE" } });
    },
  }));
  bridge = new DaemonBridge(); bridge.setPush(() => {});
  await bridge.start();
  await bridge.refresh();
});
afterEach(async () => { await bridge.stop(); });

describe("reopening a chat after a restart", () => {
  it("proves the rollout and folder by their exact file ids", async () => {
    await bridge.transcript(chat).catch(() => undefined);
    const create = mocks.rpc.find((call) => call.method === "agent.create");
    expect(create?.params).toMatchObject({
      cwd,
      resumeSessionId: chat,
      resumeRolloutPath: rolloutPath,
      resumeSourceProof: {
        dev: "1682464306",
        ino: "9570149208199225",
        size: String(rollout.length),
        cwdDev: "1682464306",
        cwdIno: "20829148276621211",
      },
    });
  });
});
