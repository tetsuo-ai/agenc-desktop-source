import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IpcEvent } from "../src/shared/types.js";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";

// Compact (the chat look) over Core's session.compact: the response-detail
// daemon fixture with session.compact in daemon.methods. No Electron process,
// real filesystem, daemon or model is involved.
const mocks = vi.hoisted(() => ({
  request: vi.fn(), spawn: vi.fn(), resume: vi.fn(), attach: vi.fn(), connect: vi.fn(), mcpAdd: vi.fn(), send: vi.fn(), compact: vi.fn(),
  userData: "",
  capabilities: {} as JsonObject,
  rows: [] as Record<string, unknown>[],
  rpc: [] as { client: string; method: string; params: Record<string, unknown> }[],
}));
// The chat look keeps finished Core work under userData: a private temporary folder here.
vi.mock("electron", () => ({ app: { getVersion: () => "test", getPath: () => mocks.userData }, shell: {} }));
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
import { COMPACT_DURING_TURN, DaemonBridge } from "../src/main/daemon.js";

const canonical = "conv-compact", live = "session_compact_live";
const cwd = "/fixture/project", time = "2026-11-19T12:00:00.000Z";
const config = { name: "agenc-desktop-control", transport: "http" as const, endpoint: "http://127.0.0.1:43118/mcp",
  headers: { Authorization: "Bearer fixture-desktop-token" }, localOnly: true, required: true };
const row = (sessionId = live) => ({ sessionId, agentId: canonical, cwd, status: "idle", createdAt: time });
const options = { cwd, provider: "deepseek", model: "deepseek-v4.1-flash", permissionMode: "default" as const };
const ADVERTISED = { "daemon.methods": { "session.compact": true } } as JsonObject;
const calls = (method: string) => mocks.rpc.filter(call => call.method === method);
let bridge: DaemonBridge;
let events: IpcEvent[];

async function restart(capabilities: JsonObject) {
  await bridge.stop();
  mocks.capabilities = capabilities;
  bridge = new DaemonBridge(); bridge.setPush(event => events.push(event));
  bridge.setDesktopToolConfig(vi.fn(() => config));
  await bridge.start();
}
async function openChat() {
  await bridge.createSession(options);
  await bridge.resumeSession(canonical);
  mocks.rpc = [];
}

beforeEach(async () => {
  vi.resetAllMocks(); vi.stubEnv("AGENC_DESKTOP_TIMELINE", "1");
  mocks.userData = mkdtempSync(join(tmpdir(), "compact-bridge-"));
  events = []; mocks.rows = []; mocks.rpc = []; mocks.capabilities = ADVERTISED;
  mocks.spawn.mockImplementation(async () => { mocks.rows = [row()]; return { agentId: canonical, sessionId: live, createdAt: time, objective: "Interactive session" }; });
  mocks.attach.mockResolvedValue({ attach: { agentId: canonical, sessionIds: [live] } });
  mocks.resume.mockImplementation(async (sessionId: string) => ({ sessionId }));
  mocks.mcpAdd.mockImplementation(async (params: JsonObject) => ({ sessionId: String(params.sessionId), serverName: config.name, success: true, toolCount: 34 }));
  mocks.send.mockResolvedValue({ messageId: "message-one", disposition: "accepted", terminal: { code: 0, message: "done" } });
  mocks.compact.mockImplementation(async (params: JsonObject) => ({ sessionId: params.sessionId, ok: true, tokensBefore: 118_400, tokensAfter: 9_216,
    attemptId: "compact-0a8d6a35-5f4c-4c1a-9a43-6b9a3f7d2e10", displayText: "Conversation compacted" }));
  mocks.request.mockImplementation(async (method: string, params: JsonObject = {}) => {
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: mocks.rows };
    if (method === "session.mcp.addServer") return mocks.mcpAdd(params);
    if (method === "message.send") return mocks.send(params);
    if (method === "session.compact") return mocks.compact(params);
    throw new Error(`Unexpected RPC ${method}`);
  });
  mocks.connect.mockImplementation(async ({ clientName }: { clientName: string }) => {
    const client = `${clientName}#${mocks.connect.mock.calls.length}`;
    return { request: (method: string, params: JsonObject = {}) => {
      mocks.rpc.push({ client, method, params }); return mocks.request(method, params);
    }, close: async () => {}, listAgents: async () => ({ agents: [] }), onNotification: () => () => {},
    get serverCapabilities() { return mocks.capabilities; },
    onSessionNotification: () => () => {},
    spawnAgent: mocks.spawn, resumeSession: mocks.resume, attachAgent: mocks.attach };
  });
  bridge = new DaemonBridge(); bridge.setPush(event => events.push(event));
  bridge.setDesktopToolConfig(vi.fn(() => config));
  await bridge.start(); mocks.rpc = [];
});
afterEach(async () => { await bridge.stop(); vi.unstubAllEnvs(); rmSync(mocks.userData, { recursive: true, force: true }); });

describe("Compact over session.compact", () => {
  it("is offered only with the chat look on and a Core that lists session.compact", async () => {
    expect(bridge.snapshot.compactAvailable).toBe(true);
    expect(events.filter(event => event.kind === "daemon-status" && event.status === "connected").at(-1))
      .toMatchObject({ compactAvailable: true });
    await restart({ "daemon.methods": { "session.compact": false } });
    expect(bridge.snapshot.compactAvailable).toBe(false);
    await restart({ "daemon.methods": {} });
    expect(bridge.snapshot.compactAvailable).toBe(false);
    vi.stubEnv("AGENC_DESKTOP_TIMELINE", "");
    await restart(ADVERTISED);
    expect(bridge.snapshot.compactAvailable).toBe(false);
  });

  it("compacts an idle chat on its own connection with its live id, leaving the main connection free", async () => {
    await openChat();
    await expect(bridge.compactSession(canonical)).resolves.toEqual({ ok: true, tokensBefore: 118_400, tokensAfter: 9_216 });
    expect(calls("session.compact")).toEqual([{ client: expect.stringMatching(/^agenc-desktop-turn#\d+$/u), method: "session.compact", params: { sessionId: live } }]);
    // The chat's prompts use that same connection.
    expect(bridge.prompt({ sessionId: canonical, content: "Go on", operationId: "op-2", clientMessageId: "op-2" }).accepted).toBe(true);
    await vi.waitFor(() => expect(calls("message.send")).toHaveLength(1));
    expect(calls("message.send")[0]!.client).toBe(calls("session.compact")[0]!.client);
  });

  it("refuses while this app runs a turn in the chat and sends nothing to Core", async () => {
    await openChat();
    let finish!: (value: JsonObject) => void;
    mocks.send.mockReturnValue(new Promise<JsonObject>(resolve => { finish = resolve; }));
    expect(bridge.prompt({ sessionId: canonical, content: "Summarize the repository", operationId: "op-1", clientMessageId: "op-1" }).accepted).toBe(true);
    await vi.waitFor(() => expect(calls("message.send")).toHaveLength(1));
    await expect(bridge.compactSession(canonical)).resolves.toEqual({ ok: false, code: "TURN_IN_PROGRESS", message: COMPACT_DURING_TURN });
    expect(calls("session.compact")).toEqual([]);
    finish({ messageId: "message-one", disposition: "accepted", terminal: { code: 0, message: "done" } });
    await vi.waitFor(() => expect(bridge.snapshot.activeTurns).toHaveLength(0), { timeout: 4000 });
    await expect(bridge.compactSession(canonical)).resolves.toMatchObject({ ok: true });
  });

  it("says Core's refusal in the same words, and its other refusals in Core's", async () => {
    await openChat();
    mocks.compact.mockResolvedValueOnce({ sessionId: live, ok: false, code: "ACTIVE_TURN", message: "Cannot compact right now: a turn is running. Wait for it to finish, then compact." });
    await expect(bridge.compactSession(canonical)).resolves.toEqual({ ok: false, code: "ACTIVE_TURN", message: COMPACT_DURING_TURN });
    mocks.compact.mockResolvedValueOnce({ sessionId: live, ok: false, code: "MESSAGE_NOT_FOUND", message: "The selected message is no longer in the active conversation." });
    await expect(bridge.compactSession(canonical)).resolves.toEqual({ ok: false, code: "MESSAGE_NOT_FOUND", message: "The selected message is no longer in the active conversation." });
    mocks.compact.mockRejectedValueOnce(new Error("Compaction could not shrink the conversation: it is already as short as it can be."));
    await expect(bridge.compactSession(canonical)).resolves.toEqual({ ok: false, code: "FAILED", message: "Compaction could not shrink the conversation: it is already as short as it can be." });
  });

  it("says Core's sentence without its attempt ID and keeps the whole text in the main log", async () => {
    // The lead's live test, 2026-11-20: Core declined a one-turn chat and the notice ended on the ID.
    await openChat();
    const sentence = "Nothing to compact yet. A summary would not reduce this conversation enough; history was not changed.";
    const whole = `${sentence}\nCompaction attempt ID: compact-feecce1e-2f3c-4a8e-9a43-6b9a3f7d2e10`;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    // Core throws it (what the live test met), or answers it as a refusal.
    mocks.compact.mockRejectedValueOnce(new Error(whole));
    await expect(bridge.compactSession(canonical)).resolves.toEqual({ ok: false, code: "FAILED", message: sentence });
    mocks.compact.mockResolvedValueOnce({ sessionId: live, ok: false, code: "NO_SHRINK", message: whole });
    await expect(bridge.compactSession(canonical)).resolves.toEqual({ ok: false, code: "NO_SHRINK", message: sentence });
    const logged = log.mock.calls.map(call => call.join(" ")).filter(line => line.includes("compact on"));
    expect(logged).toHaveLength(2);
    for (const line of logged) expect(line).toContain(whole);
  });

  it("never sends the request to a Core that did not list it", async () => {
    await restart({ "daemon.methods": {} });
    await openChat();
    await expect(bridge.compactSession(canonical)).resolves.toMatchObject({ ok: false, code: "UNSUPPORTED" });
    expect(calls("session.compact")).toEqual([]);
  });
});
