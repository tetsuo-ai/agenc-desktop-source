import { rmSync } from "node:fs";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IpcEvent } from "../src/shared/types.js";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";

// The Desktop tool daemon fixture (tests/desktop-tool-daemon.test.ts), with app data in a
// temporary folder so that a second bridge over the same daemon is the app started again.
// No Electron process, real daemon or model is involved.
const userData = vi.hoisted(() => `${process.env.TMPDIR ?? "/tmp"}/desktop-tool-reload-${process.pid}-${Date.now()}`);
const mocks = vi.hoisted(() => ({
  request: vi.fn(), spawn: vi.fn(), resume: vi.fn(), attach: vi.fn(), connect: vi.fn(), mcpAdd: vi.fn(), send: vi.fn(),
  readFile: vi.fn(), readdir: vi.fn(), stat: vi.fn(),
  notify: undefined as ((message: JsonObject) => void) | undefined,
  rows: [] as Record<string, unknown>[],
  rpc: [] as { client: string; method: string; params: Record<string, unknown> }[],
}));
vi.mock("electron", () => ({ app: { getVersion: () => "test", getPath: () => userData }, shell: {} }));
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

const canonical = "conv-desktop-tools", live = "session_original", resumedLive = "session_resumed";
const cwd = "/fixture/project", time = "2026-09-09T12:00:00.000Z";
const config = { name: "agenc-desktop-control", transport: "http" as const, endpoint: "http://127.0.0.1:43118/mcp",
  headers: { Authorization: "Bearer private-desktop-token" }, localOnly: true, required: true };
const find = "mcp.agenc-desktop-control.market_find";
const post = "mcp.agenc-desktop-control.market_post";
const row = (sessionId = live) => ({ sessionId, agentId: canonical, cwd, status: "idle", createdAt: time });
const options = { cwd, provider: "deepseek", model: "deepseek-flash", permissionMode: "default" as const };
const rolloutPath = `/fixture/agenc/projects/project/sessions/${canonical}/rollout-001.jsonl`;
const rollout = Buffer.from('{"fixture":"canonical history"}\n');
const missingAgent = () => Object.assign(new Error("Missing agent"), { data: { code: "AGENT_NOT_FOUND" } });
const calls = (method: string) => mocks.rpc.filter(call => call.method === method);
const sent = () => calls("message.send").map(call => call.params.content);
let bridge: DaemonBridge;
let events: IpcEvent[];
let sequence: number;

function begin(content: string) {
  const id = `reload-turn-${++sequence}`;
  expect(bridge.prompt({ sessionId: canonical, content, operationId: id, clientMessageId: id }).accepted).toBe(true);
  return id;
}
async function idle() { await vi.waitFor(() => expect(bridge.snapshot.activeTurns).toHaveLength(0)); }
async function prompt(content: string) { begin(content); await idle(); }

/** One turn in which the model loads Desktop tools the way Core reports it: tool requests and tool starts. */
async function promptLoading(content: string, calls: readonly { readonly toolName: string; readonly input: JsonObject }[]) {
  let finishSend: ((result: unknown) => void) | undefined;
  mocks.send.mockImplementationOnce(() => new Promise(resolve => { finishSend = resolve; }));
  const id = begin(content);
  await vi.waitFor(() => expect(finishSend).toBeDefined());
  const turnId = `turn-${id}`;
  mocks.notify!({ method: "event.session_event", params: { event: { type: "user_message", payload: { messageId: id } } } });
  mocks.notify!({ method: "event.session_event", params: { clientMessageId: id, turnId, event: { type: "turn_started", payload: { turnId, clientMessageId: id } } } });
  calls.forEach((call, index) => {
    const callId = `${id}-call-${index}`;
    mocks.notify!(index % 2 === 0
      ? { method: "event.tool_request", params: { sessionId: canonical, clientMessageId: id, turnId, requestId: callId, toolName: call.toolName, input: call.input } }
      : { method: "event.session_event", params: { clientMessageId: id, turnId,
        event: { type: "tool_call_started", payload: { callId, toolName: call.toolName, args: JSON.stringify(call.input) } } } });
  });
  await vi.waitFor(() => expect(events.filter(event => event.kind === "turn-event" && event.event.type === "tool_call")).toHaveLength(calls.length));
  finishSend!({ messageId: `message-${id}`, disposition: "accepted", terminal: { code: 0, message: "done" } });
  await idle();
}

async function startBridge(): Promise<DaemonBridge> {
  const started = new DaemonBridge(); started.setPush(event => events.push(event));
  started.setDesktopToolConfig(() => config);
  await started.start();
  return started;
}
/** The app quits and starts again over the same daemon: a new bridge with the same app data. */
async function relaunch() { await bridge.stop(); bridge = await startBridge(); mocks.rpc = []; events = []; }

beforeEach(async () => {
  vi.resetAllMocks(); events = []; sequence = 0; mocks.rows = []; mocks.rpc = []; mocks.notify = undefined;
  rmSync(userData, { recursive: true, force: true });
  mocks.readdir.mockImplementation(async (path: string) => path === "/fixture/agenc/projects" ? ["project"]
    : path === `/fixture/agenc/projects/project/sessions/${canonical}` ? ["rollout-001.jsonl"] : []);
  mocks.readFile.mockImplementation(async (path: string) => { if (path !== rolloutPath) throw new Error("Unexpected fixture read"); return rollout; });
  mocks.stat.mockImplementation(async (path: string) => { if (![cwd, rolloutPath].includes(path)) throw new Error("Unexpected stat"); return { dev: 1, ino: path === cwd ? 2 : 3, size: rollout.length }; });
  mocks.spawn.mockImplementation(async () => { mocks.rows = [row()]; return { agentId: canonical, sessionId: live, createdAt: time, objective: "Interactive session" }; });
  mocks.attach.mockImplementation(async () => ({ attach: { agentId: canonical, sessionIds: mocks.rows.map(row => row.sessionId) } }));
  mocks.resume.mockImplementation(async (sessionId: string) => ({ sessionId }));
  mocks.mcpAdd.mockImplementation(async (params: JsonObject) => ({ sessionId: params.sessionId, serverName: config.name, success: true, toolCount: 34 }));
  mocks.send.mockResolvedValue({ messageId: "message-one", disposition: "accepted", terminal: { code: 0, message: "done" } });
  mocks.request.mockImplementation(async (method: string, params: JsonObject = {}) => {
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: mocks.rows };
    if (method === "agent.create") { mocks.rows = [row(resumedLive)]; return { agentId: canonical, sessionId: resumedLive }; }
    if (method === "session.mcp.addServer") return mocks.mcpAdd(params);
    if (method === "message.send") return mocks.send(params);
    throw new Error(`Unexpected RPC ${method}`);
  });
  mocks.connect.mockImplementation(async ({ clientName }: { clientName: string }) => {
    const client = `${clientName}#${mocks.connect.mock.calls.length}`;
    return { request: (method: string, params: JsonObject = {}) => {
      mocks.rpc.push({ client, method, params }); return mocks.request(method, params);
    }, close: async () => {}, listAgents: async () => ({ agents: [] }), onNotification: () => () => {},
    onSessionNotification: (_id: string, listener: (message: JsonObject) => void) => { mocks.notify = listener; return () => {}; },
    spawnAgent: mocks.spawn, resumeSession: mocks.resume, attachAgent: mocks.attach };
  });
  bridge = await startBridge(); mocks.rpc = [];
});
afterEach(async () => { await bridge.stop(); });
afterAll(() => { rmSync(userData, { recursive: true, force: true }); });

describe("a chat's Desktop tools after the app relaunches", () => {
  it("names the Desktop tools the chat had loaded in its first message after the relaunch, and only there", async () => {
    await bridge.createSession(options);
    // The model's first search names the tool without its server (Core loads nothing),
    // the second loads it, then the model calls it.
    await promptLoading("Use the market_find tool to look for a haiku service", [
      { toolName: "system.searchTools", input: { select: "market_find", query: "market_find" } },
      { toolName: "system.searchTools", input: { select: find, query: "market_find" } },
      { toolName: find, input: { query: "writes a haiku" } },
    ]);
    await prompt("Thanks");
    expect(sent()).toEqual(["Use the market_find tool to look for a haiku service", "Thanks"]);

    await relaunch();
    await prompt("Use market_find again, for a translation service");
    await prompt("And one more");
    const attachment = calls("session.mcp.addServer")[0]!, sends = calls("message.send");
    expect(attachment.params).toMatchObject({ sessionId: live, replace: true });
    expect(mocks.rpc.indexOf(attachment)).toBeLessThan(mocks.rpc.indexOf(sends[0]!));
    // Core loads a tool the message names before it builds the request, so the chat's
    // next request carries it again instead of telling the model it disconnected.
    expect(sent()).toEqual([
      `Desktop tools this chat has loaded: ${find}.\n\nUse market_find again, for a translation service`,
      "And one more",
    ]);
    expect(sends[0]!.params.metadata).toMatchObject({ displayUserMessage: "Use market_find again, for a translation service" });
    expect(sends[1]!.params.metadata).not.toHaveProperty("displayUserMessage");
  });

  it("names nothing for a chat that loaded no Desktop tool", async () => {
    await bridge.createSession(options);
    await promptLoading("Run date", [{ toolName: "exec_command", input: { cmd: `date # ${find}` } }]);
    await relaunch();
    await prompt("Run it again");
    expect(sent()).toEqual(["Run it again"]);
  });

  it("takes the Desktop tools a chat from before this app kept them called from its transcript", async () => {
    await bridge.createSession(options);
    await prompt("Hello");
    await relaunch();
    const request = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => method === "session.transcript.v2"
      ? { schemaVersion: 3, sessionId: canonical, runId: "run", historyEpoch: "epoch", asOfSequence: 4, planModeSequence: 0, messages: [],
        turns: [{ turnId: "turn-old", toolCalls: [
          { callId: "call-1", toolName: "system.searchTools" },
          { callId: "call-2", toolName: find },
          { callId: "call-3", toolName: "exec_command" },
          { callId: "call-4", toolName: find },
        ] }] }
      : request(method, params));
    await bridge.transcript(canonical);
    await prompt("Use it again");
    expect(sent()).toEqual([`Desktop tools this chat has loaded: ${find}.\n\nUse it again`]);
  });

  it("keeps the tools a message named, and names them again after a daemon reconnect", async () => {
    await bridge.createSession(options);
    await prompt(`Try ${post} for a moon sentence`);
    await prompt("Thanks");
    await bridge.reconnect();
    await prompt("Post another one");
    expect(sent()).toEqual([`Try ${post} for a moon sentence`, "Thanks",
      `Desktop tools this chat has loaded: ${post}.\n\nPost another one`]);
  });

  it("renews an hour-old attachment without naming the tools again: the runtime is the same", async () => {
    await bridge.createSession(options);
    await promptLoading("Find a haiku service", [{ toolName: "system.searchTools", input: { select: find } }]);
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 61 * 60_000);
    await prompt("And a limerick service?");
    expect(calls("session.mcp.addServer")).toHaveLength(2);
    expect(sent()).toEqual(["Find a haiku service", "And a limerick service?"]);
  });

  it("sends the same message again after a revival during the send, and names the tools in the next one", async () => {
    await bridge.createSession(options);
    await promptLoading("Find a haiku service", [{ toolName: "system.searchTools", input: { select: [find, post] } }]);
    mocks.rpc = [];
    mocks.send.mockRejectedValueOnce(missingAgent());
    await prompt("Find another");
    expect(calls("session.mcp.addServer").map(call => call.params.sessionId)).toEqual([resumedLive]);
    const [failed, retried] = calls("message.send");
    expect(retried!.params).toEqual({ ...failed!.params, sessionId: resumedLive });
    expect(retried!.params.content).toBe("Find another");
    await prompt("And now?");
    expect(sent().at(-1)).toBe(`Desktop tools this chat has loaded: ${find}, ${post}.\n\nAnd now?`);
  });
});

it("omits both remembered Messages tools after relaunch with agent access off", async () => {
  await bridge.createSession(options);
  await promptLoading("Find a translation", [
    { toolName: "system.searchTools", input: { select: [find, "desktop_messages_*"] } },
  ]);
  await relaunch();
  await prompt("Continue");
  expect(sent()).toEqual([`Desktop tools this chat has loaded: ${find}.\n\nContinue`]);
});
