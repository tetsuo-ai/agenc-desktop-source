import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";

// A daemon restart restores a chat's session and agent records, but not a
// runtime whose provider key only this app holds (DeepSeek, OpenAI from the
// environment). Opening the chat after the reconnect found the chat's agent in
// Core's list, and Core answered the attach with "recovered without a live
// runtime". The bridge turned that into "could not verify its agent after a
// resume attempt", which is not an answer it resumes on, so the chat stayed
// blocked with that text, and the effect review card, which read while the
// daemon was away, said it could not read an action nobody paused on
// (2026-09-26 RC live checks, chat conv-muil5t87). No Electron process, real
// daemon or model is involved: the daemon is a fixture.
const mocks = vi.hoisted(() => ({
  request: vi.fn(), connect: vi.fn(), readFile: vi.fn(), readdir: vi.fn(), stat: vi.fn(),
  connectOptions: [] as { onDisconnect?: (error?: Error) => void }[],
  rows: [] as JsonObject[],
  rpc: [] as { method: string; params: JsonObject }[],
  subscribed: [] as string[],
  attached: [] as string[],
  runtimeLive: false,
  holdNextList: undefined as Promise<void> | undefined,
}));
vi.mock("electron", () => ({ app: { getVersion: () => "test", getPath: () => "/unused/restart-resume-test" }, shell: {} }));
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

const chat = "conv-muil5t87";
const cwd = "/fixture/project";
const time = "2026-09-26T16:10:14.593Z";
const rolloutPath = `/fixture/agenc/projects/project/sessions/${chat}/rollout-001.jsonl`;
const rollout = Buffer.from(`${JSON.stringify({ type: "session_meta", payload: { sessionId: chat, cwd, originator: "agenc-cli", source: "interactive-root" } })}\n`);
const recoveredWithoutRuntime = () => Object.assign(
  new Error(`AgenC daemon agent recovered without a live runtime: ${chat}`),
  { data: { code: "BACKGROUND_RUNNER_UNAVAILABLE" } },
);
const transcriptV2: JsonObject = {
  schemaVersion: 2, sessionId: chat, runId: chat, historyEpoch: `history:${chat}:initial`, asOfSequence: 4,
  messages: [], events: [{ eventId: "usage-1", committedSequence: 1, type: "session_usage", payload: { runId: chat, costUsd: 0 } }],
  planModeActive: false, planModeSequence: 3,
};
let bridge: DaemonBridge;

async function until(check: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("condition not reached");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

beforeEach(async () => {
  vi.resetAllMocks();
  Object.assign(mocks, { connectOptions: [], rpc: [], subscribed: [], attached: [], runtimeLive: false, holdNextList: undefined });
  // What Core lists after the restart: the chat, and its agent's restored session.
  mocks.rows = [
    { sessionId: chat, agentId: "agent_default", status: "waiting", createdAt: time, cwd,
      metadata: { model: "deepseek-flash", modelProvider: "deepseek", rolloutPath, recovered: true, source: "interactive-root" } },
    { sessionId: "session_restored", agentId: chat, status: "waiting", createdAt: time, cwd, metadata: { source: "agent.start" } },
  ];
  mocks.readdir.mockImplementation(async (path: string) => path === "/fixture/agenc/projects" ? ["project"]
    : path === `/fixture/agenc/projects/project/sessions/${chat}` ? ["rollout-001.jsonl"] : []);
  mocks.readFile.mockImplementation(async (path: string) => { if (path !== rolloutPath) throw new Error("Unexpected fixture read"); return rollout; });
  mocks.stat.mockImplementation(async (path: string) => { if (![cwd, rolloutPath].includes(path)) throw new Error("Unexpected stat"); return { dev: 1, ino: path === cwd ? 2 : 3, size: rollout.length }; });
  mocks.request.mockImplementation(async (method: string, params: JsonObject = {}) => {
    mocks.rpc.push({ method, params });
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") {
      const held = mocks.holdNextList;
      if (held !== undefined) { mocks.holdNextList = undefined; await held; }
      return { sessions: structuredClone(mocks.rows) };
    }
    if (method === "agent.create") {
      // The resume rebuilds the runtime under a new session, after the restored one.
      mocks.runtimeLive = true;
      return { agentId: chat, sessionId: "session_resumed", status: "running", activeSessionIds: ["session_restored", "session_resumed"] };
    }
    if (method === "permission.list") {
      if (!mocks.runtimeLive) throw recoveredWithoutRuntime();
      return { permissions: [] };
    }
    if (method === "session.transcript.v2") return structuredClone(transcriptV2);
    if (method === "session.snapshot" || method === "session.applyConfig") return {};
    throw new Error(`Unexpected RPC ${method}`);
  });
  mocks.connect.mockImplementation(async (options: (typeof mocks.connectOptions)[number]) => {
    mocks.connectOptions.push(options);
    return {
      request: mocks.request, close: async () => {}, listAgents: async () => ({ agents: [] }), onNotification: () => () => {},
      serverProtocolVersion: "1.20.0", stopAgent: async () => {},
      onSessionNotification: (sessionId: string) => { mocks.subscribed.push(sessionId); return () => {}; },
      // The restored session record attaches: the chat's history stays reachable.
      resumeSession: async (sessionId: string) => { mocks.attached.push(sessionId); return { sessionId }; },
      attachAgent: async (agentId: string) => {
        mocks.rpc.push({ method: "agent.attach", params: { agentId } });
        if (!mocks.runtimeLive) throw recoveredWithoutRuntime();
        return {
          attach: { agentId, sessionIds: ["session_restored", "session_resumed"], runtimeSettings: { reasoningEffort: "high", permissionMode: "bypassPermissions" } },
          session: null,
        };
      },
    };
  });
  bridge = new DaemonBridge(); bridge.setPush(() => {});
  await bridge.start();
});
afterEach(async () => { await bridge.stop(); });

describe("a chat restored without its runtime, opened after a daemon reconnect", () => {
  it("is resumed by this app and followed on the session the resume names", async () => {
    // The daemon restarts. Until the reconnect lists sessions again, the rows
    // (and their agent ids) are the previous daemon's.
    let release = () => {};
    mocks.holdNextList = new Promise<void>((resolve) => { release = resolve; });
    mocks.connectOptions[0]!.onDisconnect?.(new Error("daemon restarted"));
    await until(() => mocks.connectOptions.length >= 2 && bridge.snapshot.status === "connected");
    try {
      const snapshot = await bridge.transcript(chat);
      expect(snapshot).toMatchObject({ sessionId: chat });
      const methods = mocks.rpc.map((call) => call.method);
      // Core's "recovered without a live runtime" answer led to the one resume.
      expect(methods.filter((method) => method === "agent.create")).toHaveLength(1);
      expect(methods.indexOf("agent.create")).toBeGreaterThan(methods.indexOf("agent.attach"));
      // Events for the resumed turn arrive on the session agent.create named.
      expect(mocks.subscribed.at(-1)).toBe("session_resumed");
      expect(mocks.attached.at(-1)).toBe("session_resumed");
    } finally {
      release();
    }
  }, 30_000);
});

describe("the effect review read", () => {
  it("reports no reviews, not a failed read, while the daemon is not connected", async () => {
    await bridge.stop();
    await expect(bridge.effectReviews(chat)).resolves.toBeNull();
  });
});
