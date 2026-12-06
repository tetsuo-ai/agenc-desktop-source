import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_GIT_WORKFLOW, type GitWorkflowSessionContext } from "../src/shared/gitWorkflow.js";
import type { JsonObject, MessageContent } from "../src/vendor/agenc-sdk/index.js";

/*
 * The name from Settings > Profile reaches the AI with a new chat's first
 * message (Core's agent.create `instructions` is only another name for the
 * objective, and a resume refuses it). These drive the real DaemonBridge
 * against a fake Core and read what it was sent.
 */
const mocks = vi.hoisted(() => ({
  request: vi.fn(), spawn: vi.fn(), resume: vi.fn(), attach: vi.fn(), connect: vi.fn(),
  prepare: vi.fn(), record: vi.fn(), restore: vi.fn(),
  rows: [] as Record<string, unknown>[],
  sendError: null as Error | null,
}));
vi.mock("electron", () => ({ app: { getVersion: () => "test" }, shell: {} }));
vi.mock("../src/main/keystore.js", () => ({ decryptProviderKeys: () => ({}), listProviderKeys: () => [] }));
vi.mock("../src/main/providerEnvOverrides.js", async (importOriginal) => ({ ...await importOriginal<Record<string, unknown>>(), providerEnvOverrides: () => ({}) }));
vi.mock("../src/main/compactionEnvOverrides.js", () => ({ compactionEnvOverrides: () => ({}) }));
vi.mock("../src/main/providerAuth.js", () => ({ providerAuthEnvOverrides: () => ({}), getProviderAuthState: () => ({}) }));
vi.mock("../src/main/daemon/cli.js", () => ({
  packagedWhisperEngineError: () => undefined, agencSpawnEnv: () => ({}), resolveAgencCommand: () => "/never-executed-core",
  createCliBridgeFields: () => ({}), providerStatus: async () => [],
  runAgencCli: () => { throw new Error("Unexpected CLI execution"); },
  resolveAgencCliCwd: () => "/fixture/source", spawnPathEnv: () => ({}),
}));
vi.mock("../src/main/daemon/plugins.js", () => ({ createPluginBridgeFields: () => ({ mcpAuthRuns: new Map() }), pluginStatus: async () => ({ errors: [] }) }));
vi.mock("../src/vendor/agenc-sdk/index.js", async original => ({
  ...await original<typeof import("../src/vendor/agenc-sdk/index.js")>(),
  resolveAgencHome: () => "/fixture/agenc", resolveDaemonSocketPath: () => "/fixture/agenc/socket", connect: mocks.connect,
}));
import { DaemonBridge } from "../src/main/daemon.js";

const time = "2026-11-22T12:00:00.000Z";
const options = { cwd: "/fixture/source", provider: "openai", model: "gpt-6.2", permissionMode: "default" as const };
const note = "The person you are working with is called Mary.";
const calls = (method: string) => mocks.request.mock.calls.filter(([name]) => name === method);
const sent = (index: number): JsonObject => calls("message.send")[index]![1] as JsonObject;
let bridge: DaemonBridge;
let chats = 0;
let turns = 0;

async function prompt(sessionId: string, content: string, native?: MessageContent): Promise<void> {
  const id = `name-turn-${++turns}`;
  expect(bridge.prompt({ sessionId, content, operationId: id, clientMessageId: id }, native)).toMatchObject({ accepted: true });
  await vi.waitFor(() => expect(bridge.snapshot.activeTurns).toHaveLength(0));
}

beforeEach(async () => {
  vi.resetAllMocks(); mocks.rows = []; mocks.sendError = null; chats = 0; turns = 0;
  mocks.spawn.mockImplementation(async (params: { cwd: string }) => {
    const chat = `conv-name-${++chats}`;
    mocks.rows = [...mocks.rows, { sessionId: `session_${chats}`, agentId: chat, cwd: params.cwd, status: "idle", createdAt: time }];
    return { agentId: chat, sessionId: `session_${chats}`, createdAt: time, objective: "Interactive session" };
  });
  mocks.attach.mockImplementation(async (agentId: string) => ({ attach: { agentId,
    sessionIds: mocks.rows.filter(row => row.agentId === agentId).map(row => row.sessionId) } }));
  mocks.resume.mockImplementation(async (sessionId: string) => ({ sessionId }));
  mocks.request.mockImplementation(async (method: string) => {
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: mocks.rows };
    if (method === "session.mcp.addServer") return {};
    if (method === "message.send") {
      if (mocks.sendError) throw mocks.sendError;
      return { messageId: `message-${turns}`, disposition: "accepted", terminal: { code: 0, message: "done" } };
    }
    throw new Error(`Unexpected RPC ${method}`);
  });
  mocks.connect.mockImplementation(async () => ({ request: mocks.request, close: async () => {}, listAgents: async () => ({ agents: [] }),
    onNotification: () => () => {}, onSessionNotification: () => () => {}, spawnAgent: mocks.spawn, resumeSession: mocks.resume, attachAgent: mocks.attach }));
  bridge = new DaemonBridge(); await bridge.start();
  mocks.request.mockClear();
});
afterEach(async () => { await bridge.stop(); });

describe("the person's name in a new chat", () => {
  it("goes with the first message only, as one sentence the chat does not show", async () => {
    const chat = await bridge.createSession({ ...options, personName: "Mary" });
    await prompt(chat.sessionId, "Fix the build");
    expect(sent(0).content).toBe(`${note}\n\nFix the build`);
    expect((sent(0).metadata as JsonObject).displayUserMessage).toBe("Fix the build");
    await prompt(chat.sessionId, "Thanks");
    expect(sent(1).content).toBe("Thanks");
    expect(sent(1).metadata).not.toHaveProperty("displayUserMessage");
  });

  it("is never an agent.create field, so the made-ahead session and Core's objective stay as they were", async () => {
    await bridge.createSession({ ...options, personName: "Mary" });
    const params = mocks.spawn.mock.calls[0]![0] as Record<string, unknown>;
    expect(params).not.toHaveProperty("instructions");
    expect(params).not.toHaveProperty("personName");
    expect(params.objective).toBe("Interactive session");
    expect(JSON.stringify(params)).not.toContain("Mary");
  });

  it.each([["absent", undefined], ["empty", ""], ["only spaces", "  \n\t "]])("sends nothing when the name is %s", async (_label, personName) => {
    const chat = await bridge.createSession({ ...options, ...(personName !== undefined ? { personName } : {}) });
    await prompt(chat.sessionId, "Fix the build");
    expect(sent(0).content).toBe("Fix the build");
    expect(sent(0).metadata).not.toHaveProperty("displayUserMessage");
  });

  it("sends the name as Settings keeps it: one line, at most 60 characters", async () => {
    const chat = await bridge.createSession({ ...options, personName: `  Mary\n${"x".repeat(80)}  ` });
    await prompt(chat.sessionId, "Hello");
    expect(sent(0).content).toBe(`The person you are working with is called Mary ${"x".repeat(55)}.\n\nHello`);
  });

  it("belongs to the chat it was made with, not to another one", async () => {
    const named = await bridge.createSession({ ...options, personName: "Mary" });
    const other = await bridge.createSession(options);
    await prompt(other.sessionId, "Other chat");
    expect(sent(0).content).toBe("Other chat");
    await prompt(named.sessionId, "Named chat");
    expect(sent(1).content).toBe(`${note}\n\nNamed chat`);
  });

  it("waits for a first message Core accepts", async () => {
    const chat = await bridge.createSession({ ...options, personName: "Mary" });
    mocks.sendError = new Error("The provider refused the request");
    const first = `name-turn-${++turns}`;
    expect(bridge.prompt({ sessionId: chat.sessionId, content: "Fix the build", operationId: first, clientMessageId: first })).toMatchObject({ accepted: true });
    await vi.waitFor(() => expect(bridge.snapshot.activeTurns).toHaveLength(0));
    expect(sent(0).content).toBe(`${note}\n\nFix the build`);
    mocks.sendError = null;
    await prompt(chat.sessionId, "Try again");
    expect(sent(1).content).toBe(`${note}\n\nTry again`);
    await prompt(chat.sessionId, "And again");
    expect(sent(2).content).toBe("And again");
  });

  it("comes first, before Git workflow guidance and native attachment blocks", async () => {
    const context: GitWorkflowSessionContext = {
      version: 1, sourceRoot: "/fixture/source", cwd: "/fixture/source", isolated: false, branch: "main",
      preferences: { ...DEFAULT_GIT_WORKFLOW }, instructions: "Use Conventional Commits.",
    };
    mocks.prepare.mockResolvedValue(context); mocks.record.mockResolvedValue(undefined); mocks.restore.mockResolvedValue(null);
    bridge.configureGitWorkflow({ prepareSession: mocks.prepare, recordSession: mocks.record, restoreSession: mocks.restore });
    const chat = await bridge.createSession({ ...options, personName: "Mary" });
    const native = [{ type: "text" as const, text: "Inspect this" }, { type: "image_url" as const, image_url: { url: "data:image/png;base64,YQ==" } }];
    await prompt(chat.sessionId, "Inspect this\n![attachment](/fixture/picture.png)", native);
    const content = sent(0).content as readonly { readonly type: string; readonly text?: string }[];
    expect(content[0]!.text).toMatch(new RegExp(`^${note.replace(/\./g, "\\.")}\\n\\nUser-configured project Git workflow preferences`));
    expect(content[0]!.text).toContain("Use Conventional Commits.");
    expect(content[0]!.text!.endsWith("Current user request:\n")).toBe(true);
    expect(content.slice(1)).toEqual(native);
    expect((sent(0).metadata as JsonObject).displayUserMessage).toBe("Inspect this\n![attachment](/fixture/picture.png)");
  });
});
