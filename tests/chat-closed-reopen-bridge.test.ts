import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";

// Core with agenc-core #3613 refuses to reopen a chat whose saved compaction
// summary fails its digest, for good. The agent.create answer below is Core's
// own for w21-coredigest's damaged rollout d-before-conv-mwo3ep3y (that job's
// evidence/live-damaged-desktop-chat-core-answer.log). Desktop took only
// errors starting "agent.create resume" as Core's refusal, looked for a
// revived agent instead and said "could not verify its agent after a resume
// attempt"; the chat offered "Try again", which can never work. With the chat
// look the bridge keeps Core's sentence and marks the chat closed. No Electron
// process, real daemon or file is involved: the daemon is a fixture.
const mocks = vi.hoisted(() => ({
  request: vi.fn(), connect: vi.fn(), readFile: vi.fn(), readdir: vi.fn(), stat: vi.fn(),
  rpc: [] as { method: string; params: JsonObject }[],
}));
vi.mock("electron", () => ({ app: { getVersion: () => "test", getPath: () => "/unused/chat-closed-test" }, shell: {} }));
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
import { AgencRpcError } from "../src/vendor/agenc-sdk/index.js";
import { DaemonBridge } from "../src/main/daemon.js";
import { chatClosedSentence } from "../src/shared/chatClosed.js";

const damaged = "conv-mwo3ep3y";
const other = "conv-mwothers";
const cwd = "/fixture/project";
const rolloutOf = (chat: string) => `/fixture/agenc/projects/first/sessions/${chat}/rollout-001.jsonl`;
const rollout = (chat: string) => Buffer.from(`${JSON.stringify({ type: "session_meta", payload: { sessionId: chat, cwd, originator: "agenc-cli", source: "interactive-root" } })}\n`);
const SENTENCE = "This chat cannot be opened because the summary saved when it was compacted is damaged.";
/** Core's answer to the reopen of the damaged chat, as the SDK hands it on. */
const coreRefusal = () => new AgencRpcError({ code: -32000, message: SENTENCE, data: { code: "COMPACTION_RECORD_DAMAGED" } }, "agent.create", 5);
/** Some other refusal of another chat, which keeps Desktop's look for a revived agent. */
const otherRefusal = () => new AgencRpcError({ code: -32000, message: "the rollout could not be read", data: { code: "SOME_OTHER_REFUSAL" } }, "agent.create", 6);
let bridge: DaemonBridge;
const switchBefore = process.env.AGENC_DESKTOP_TIMELINE;

async function startBridge(timeline: boolean): Promise<void> {
  if (timeline) process.env.AGENC_DESKTOP_TIMELINE = "1";
  else delete process.env.AGENC_DESKTOP_TIMELINE;
  bridge = new DaemonBridge(); bridge.setPush(() => {});
  await bridge.start();
  await bridge.refresh();
}

/** The RPCs sent after the first agent.create. */
const afterCreate = () => mocks.rpc.slice(mocks.rpc.findIndex((call) => call.method === "agent.create") + 1).map((call) => call.method);

beforeEach(() => {
  vi.resetAllMocks(); mocks.rpc = [];
  mocks.readdir.mockImplementation(async (path: string) => path === "/fixture/agenc/projects" ? ["first"]
    : [damaged, other].some((chat) => path === `/fixture/agenc/projects/first/sessions/${chat}`) ? ["rollout-001.jsonl"] : []);
  mocks.readFile.mockImplementation(async (path: string) => {
    const chat = [damaged, other].find((id) => rolloutOf(id) === path);
    if (chat === undefined) throw new Error("Unexpected fixture read");
    return rollout(chat);
  });
  mocks.stat.mockImplementation(async (path: string, options?: { bigint?: boolean }) => {
    if (![cwd, rolloutOf(damaged), rolloutOf(other)].includes(path)) throw new Error("Unexpected stat");
    const ino = path === cwd ? 11 : 12;
    return options?.bigint === true ? { dev: 7n, ino: BigInt(ino), size: 100n } : { dev: 7, ino, size: 100 };
  });
  mocks.request.mockImplementation(async (method: string, params: JsonObject = {}) => {
    mocks.rpc.push({ method, params });
    if (method === "health.ready") return { uptimeMs: 1 };
    // A saved chat after a daemon restart, before any reopen: no live agent of its own.
    if (method === "session.list") return { sessions: [damaged, other].map((chat) => ({ sessionId: chat, agentId: "agent_default", status: "waiting", createdAt: "2026-11-19T21:59:17.733Z", cwd })) };
    if (method === "agent.create") throw params.resumeSessionId === damaged ? coreRefusal() : otherRefusal();
    if (method === "session.snapshot" || method === "session.applyConfig") return {};
    throw new Error(`Unexpected RPC ${method}`);
  });
  mocks.connect.mockImplementation(async () => ({
    request: mocks.request, close: async () => {}, listAgents: async () => ({ agents: [] }), onNotification: () => () => {},
    onSessionNotification: () => () => {}, stopAgent: async () => {},
    resumeSession: async (id: string) => {
      throw Object.assign(new Error(`AgenC daemon agent recovered without a live runtime: ${id}`), { data: { code: "BACKGROUND_RUNNER_UNAVAILABLE" } });
    },
  }));
});
afterEach(async () => {
  await bridge.stop();
  if (switchBefore === undefined) delete process.env.AGENC_DESKTOP_TIMELINE;
  else process.env.AGENC_DESKTOP_TIMELINE = switchBefore;
});

describe("reopening a chat Core closed because its saved compaction summary is damaged", () => {
  it("keeps Core's sentence and marks the chat closed, with the chat look, and looks for no revived agent", async () => {
    await startBridge(true);
    const error = await bridge.transcript(damaged).then(() => undefined, (reason: unknown) => reason);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).name).toBe("ChatClosedByCore");
    expect((error as Error).message).toBe(SENTENCE);
    // What the renderer gets through Electron's IPC: "name: message", wrapped.
    expect(chatClosedSentence(`Error invoking remote method 'agenc:transcript': ${String(error)}`)).toBe(SENTENCE);
    expect(mocks.rpc.find((call) => call.method === "agent.create")?.params).toMatchObject({ resumeSessionId: damaged, resumeRolloutPath: rolloutOf(damaged) });
    // Core answered: nothing was revived, so no listing is read to find an agent.
    expect(afterCreate()).not.toContain("session.list");
  });

  it("shows no actions card for it: no read of its actions can work, and the chat already says why", async () => {
    // Core answers every read of the damaged chat the same way, the actions card's transcript read included.
    // A Core of protocol 1.20 or newer, so the card would otherwise read the chat's run.
    mocks.connect.mockImplementation(async () => ({
      request: async (method: string, params: JsonObject = {}) => {
        if (method === "session.transcript.v2") throw new AgencRpcError({ code: -32000, message: SENTENCE, data: { code: "COMPACTION_RECORD_DAMAGED" } }, "session.transcript.v2", 7);
        return mocks.request(method, params);
      },
      serverProtocolVersion: "1.20.0", replayRun: async () => { throw new Error("the read must stop at the transcript"); },
      close: async () => {}, listAgents: async () => ({ agents: [] }), onNotification: () => () => {},
      onSessionNotification: () => () => {}, stopAgent: async () => {},
      resumeSession: async () => { throw new Error("the actions read must not resume the chat"); },
    }));
    await startBridge(true);
    await expect(bridge.effectReviewRecord(damaged)).resolves.toBeNull();
    // The plain read, which the card uses with the switch off, still fails as before.
    await expect(bridge.effectReviews(damaged)).rejects.toThrow(SENTENCE);
  });

  it("keeps the look for a revived agent for any other refusal, with the chat look", async () => {
    await startBridge(true);
    await expect(bridge.transcript(other)).rejects.toThrow(`Session ${other} could not verify its agent after a resume attempt.`);
    expect(afterCreate()).toContain("session.list");
  });

  it("fails as before with the switch off", async () => {
    await startBridge(false);
    const error = await bridge.transcript(damaged).then(() => undefined, (reason: unknown) => reason);
    expect(String(error)).toBe(`Error: Session ${damaged} could not verify its agent after a resume attempt. Retry opening the conversation.`);
    expect(chatClosedSentence(error)).toBeUndefined();
    expect(afterCreate()).toContain("session.list");
  });
});
