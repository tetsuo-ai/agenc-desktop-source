import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";

// Core before agenc-core #3609 could split a chat's record across two project
// databases. After a daemon restart Core (0.19.38, and with the split read)
// lists that chat four times: a run row and a thread row from each database.
// The second database's rows are the newest and name no folder, so Desktop
// kept one of them and a reopen failed with "has no recorded workspace". The
// rows below are what Core listed for such a chat on this PC. No Electron
// process, real daemon or file is involved: the daemon is a fixture.
const mocks = vi.hoisted(() => ({
  request: vi.fn(), connect: vi.fn(), readFile: vi.fn(), readdir: vi.fn(), stat: vi.fn(),
  rpc: [] as { method: string; params: JsonObject }[],
}));
vi.mock("electron", () => ({ app: { getVersion: () => "test", getPath: () => "/unused/split-reopen-test" }, shell: {} }));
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

const chat = "conv-mwnz99aq";
const cwd = "/fixture/site/app";
const rolloutPath = `/fixture/agenc/projects/first/sessions/${chat}/rollout-001.jsonl`;
const rollout = Buffer.from(`${JSON.stringify({ type: "session_meta", payload: { sessionId: chat, cwd, originator: "agenc-cli", source: "interactive-root" } })}\n`);
/** session.list of a fresh daemon for the split chat, in Core's order. */
const listed = [
  { sessionId: "session_08e974a8-9356-4329-a3e2-b5bf89fbe074", agentId: chat, status: "waiting", createdAt: "2026-11-19T20:03:05.526Z", cwd },
  { sessionId: "session_9b3aa23e-4051-4d2a-94c1-0ee3f16db537", agentId: chat, status: "waiting", createdAt: "2026-11-19T20:03:05.502Z" },
  { sessionId: chat, agentId: "agent_default", status: "waiting", createdAt: "2026-11-19T20:03:05.502Z", cwd },
  { sessionId: chat, agentId: "agent_default", status: "waiting", createdAt: "2026-11-19T20:03:12.394Z" },
];
let bridge: DaemonBridge;
const switchBefore = process.env.AGENC_DESKTOP_TIMELINE;

async function startBridge(timeline: boolean): Promise<void> {
  if (timeline) process.env.AGENC_DESKTOP_TIMELINE = "1";
  else delete process.env.AGENC_DESKTOP_TIMELINE;
  bridge = new DaemonBridge(); bridge.setPush(() => {});
  await bridge.start();
  await bridge.refresh();
}

beforeEach(() => {
  vi.resetAllMocks(); mocks.rpc = [];
  mocks.readdir.mockImplementation(async (path: string) => path === "/fixture/agenc/projects" ? ["first", "folder"]
    : path === `/fixture/agenc/projects/first/sessions/${chat}` ? ["rollout-001.jsonl"] : []);
  mocks.readFile.mockImplementation(async (path: string) => { if (path !== rolloutPath) throw new Error("Unexpected fixture read"); return rollout; });
  mocks.stat.mockImplementation(async (path: string, options?: { bigint?: boolean }) => {
    if (![cwd, rolloutPath].includes(path)) throw new Error("Unexpected stat");
    const ino = path === cwd ? 11 : 12;
    return options?.bigint === true ? { dev: 7n, ino: BigInt(ino), size: BigInt(rollout.length) } : { dev: 7, ino, size: rollout.length };
  });
  mocks.request.mockImplementation(async (method: string, params: JsonObject = {}) => {
    mocks.rpc.push({ method, params });
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: listed };
    if (method === "agent.create") throw new Error("fixture: stop at agent.create");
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
});
afterEach(async () => {
  await bridge.stop();
  if (switchBefore === undefined) delete process.env.AGENC_DESKTOP_TIMELINE;
  else process.env.AGENC_DESKTOP_TIMELINE = switchBefore;
});

describe("reopening a chat whose record an earlier restart split", () => {
  it("resumes it in the folder its other rows name, with the chat look", async () => {
    await startBridge(true);
    await bridge.transcript(chat).catch(() => undefined);
    const create = mocks.rpc.find((call) => call.method === "agent.create");
    expect(create?.params).toMatchObject({ cwd, resumeSessionId: chat, resumeRolloutPath: rolloutPath });
  });

  it("fails as before with the switch off", async () => {
    await startBridge(false);
    await expect(bridge.transcript(chat)).rejects.toThrow(`session ${chat} has no recorded workspace`);
    expect(mocks.rpc.some((call) => call.method === "agent.create")).toBe(false);
  });
});
