import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IpcEvent } from "../src/shared/types.js";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";

// A new chat's Core session made while its first message is typed. The fixture is
// desktop-tool-daemon.test.ts's: control and turn clients over one fake daemon, no Electron, daemon or
// model; the app's data folder is a temporary one per test (the retired ids kept for the next app run).
const mocks = vi.hoisted(() => ({
  request: vi.fn(), spawn: vi.fn(), attach: vi.fn(), connect: vi.fn(), mcpAdd: vi.fn(), send: vi.fn(), stop: vi.fn(), resume: vi.fn(),
  rows: [] as Record<string, unknown>[],
  /** The app's data folder, one per test: what one app run keeps for the next. */
  userData: "",
  rpc: [] as { client: string; method: string; params: Record<string, unknown> }[],
  /** Runs once when the bridge opens a review session's rollout (a refresh reads it to find a Goal run's sessions). */
  onRolloutOpen: undefined as undefined | (() => void),
}));
vi.mock("node:fs/promises", async original => {
  const actual = await original<typeof import("node:fs/promises")>();
  return { ...actual, open: async (...args: Parameters<typeof actual.open>) => {
    const hook = mocks.onRolloutOpen;
    if (hook !== undefined && String(args[0]).endsWith("review-rollout.jsonl")) {
      mocks.onRolloutOpen = undefined;
      hook();
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    return actual.open(...args);
  } };
});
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
import { DaemonBridge } from "../src/main/daemon.js";
import { UNUSED_PREWARM_STOP_REASON } from "../src/main/preparedSession.js";

const cwd = "/fixture/project", time = "2026-11-20T09:00:00.000Z";
const config = { name: "agenc-desktop-control", transport: "http" as const, endpoint: "http://127.0.0.1:43118/mcp",
  headers: { Authorization: "Bearer fixture-token" }, localOnly: true, required: true };
const options = { cwd, provider: "deepseek", model: "deepseek-flash", permissionMode: "acceptEdits" as const,
  lightMode: true, origin: "settings-default" as const };
const calls = (method: string) => mocks.rpc.filter(call => call.method === method);
let bridge: DaemonBridge;
let events: IpcEvent[];
let made: number;

beforeEach(async () => {
  vi.resetAllMocks(); events = []; made = 0; mocks.rows = []; mocks.rpc = [];
  mocks.userData = mkdtempSync(join(tmpdir(), "prepared-session-"));
  // Each agent.create makes a new agent and a new live session.
  mocks.spawn.mockImplementation(async () => {
    made += 1;
    const agentId = `conv-new-${made}`, sessionId = `session_live_${made}`;
    mocks.rows = [...mocks.rows, { sessionId, agentId, cwd, status: "idle", createdAt: time }];
    return { agentId, sessionId, createdAt: time, objective: "Interactive session" };
  });
  mocks.attach.mockImplementation(async (agentId: string) => ({ attach: { agentId, sessionIds: mocks.rows.filter(row => row.agentId === agentId).map(row => row.sessionId) } }));
  mocks.mcpAdd.mockImplementation(async (params: JsonObject) => ({ sessionId: String(params.sessionId), serverName: config.name, success: true, toolCount: 34 }));
  mocks.send.mockResolvedValue({ messageId: "message-one", disposition: "accepted", terminal: { code: 0, message: "done" } });
  mocks.resume.mockImplementation(async (sessionId: string) => ({ sessionId }));
  mocks.stop.mockImplementation(async (agentId: string) => {
    mocks.rows = mocks.rows.filter(row => row.agentId !== agentId);
    return { agentId, stopped: true };
  });
  mocks.request.mockImplementation(async (method: string, params: JsonObject = {}) => {
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: mocks.rows };
    if (method === "session.mcp.addServer") return mocks.mcpAdd(params);
    if (method === "message.send") return mocks.send(params);
    if (method === "session.applyConfig") return { applied: true, sessionId: params.sessionId };
    throw new Error(`Unexpected RPC ${method}`);
  });
  mocks.connect.mockImplementation(async ({ clientName }: { clientName: string }) => {
    const client = `${clientName}#${mocks.connect.mock.calls.length}`;
    return { request: (method: string, params: JsonObject = {}) => {
      mocks.rpc.push({ client, method, params }); return mocks.request(method, params);
    }, close: async () => {}, listAgents: async () => ({ agents: mocks.rows.map(row => ({ agentId: row.agentId, objective: "Interactive session", status: "running", createdAt: time, cwd })) }),
    onNotification: () => () => {}, onSessionNotification: () => () => {}, daemonIdentity: { instanceId: "instance-a" },
    spawnAgent: mocks.spawn, attachAgent: mocks.attach, stopAgent: mocks.stop, resumeSession: mocks.resume };
  });
  bridge = new DaemonBridge(); bridge.setPush(event => events.push(event));
  bridge.setDesktopToolConfig(vi.fn(() => config));
  await bridge.start(); mocks.rpc = [];
});
afterEach(async () => { await bridge.stop(); rmSync(mocks.userData, { recursive: true, force: true }); });

async function prepared(count = 1) {
  await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledTimes(count));
  await vi.waitFor(() => expect(calls("session.mcp.addServer")).toHaveLength(count));
}

describe("a new chat's session made before its first message", () => {
  it("is the session the first send uses, with its Desktop tools already attached", async () => {
    await bridge.prepareNewSession(options);
    await prepared();
    const session = await bridge.createSession(options);
    expect(mocks.spawn).toHaveBeenCalledTimes(1);
    expect(session).toMatchObject({ sessionId: "conv-new-1", agentId: "conv-new-1", cwd });
    expect(bridge.prompt({ sessionId: session.sessionId, content: "Hi", operationId: "op-1", clientMessageId: "op-1" }).accepted).toBe(true);
    await vi.waitFor(() => expect(bridge.snapshot.activeTurns).toHaveLength(0));
    // Attached once, while the message was typed; the send found it attached.
    expect(calls("session.mcp.addServer")).toHaveLength(1);
    expect(calls("message.send")).toHaveLength(1);
    expect(calls("message.send")[0]!.params).toMatchObject({ sessionId: "session_live_1" });
    expect(mocks.stop).not.toHaveBeenCalled();
  });

  it("gives the session to one send only", async () => {
    await bridge.prepareNewSession(options);
    await prepared();
    const first = await bridge.createSession(options);
    const second = await bridge.createSession(options);
    expect(first.sessionId).not.toBe(second.sessionId);
    expect(mocks.spawn).toHaveBeenCalledTimes(2);
  });

  it("is retired with Core's unused-prewarm stop when the send uses other settings", async () => {
    await bridge.prepareNewSession(options);
    await prepared();
    const session = await bridge.createSession({ ...options, model: "deepseek-v4-pro" });
    expect(session.sessionId).toBe("conv-new-2");
    await vi.waitFor(() => expect(mocks.stop).toHaveBeenCalledWith("conv-new-1", UNUSED_PREWARM_STOP_REASON));
  });

  it("is made again, and the first one retired, when the settings change before the send", async () => {
    await bridge.prepareNewSession(options);
    await prepared();
    await bridge.prepareNewSession({ ...options, permissionMode: "default" });
    await prepared(2);
    await vi.waitFor(() => expect(mocks.stop).toHaveBeenCalledWith("conv-new-1", UNUSED_PREWARM_STOP_REASON));
    const session = await bridge.createSession({ ...options, permissionMode: "default" });
    expect(session.sessionId).toBe("conv-new-2");
    expect(mocks.spawn).toHaveBeenCalledTimes(2);
  });

  it("is made once when the composer gets focus again with the same settings", async () => {
    await bridge.prepareNewSession(options);
    await prepared();
    await bridge.prepareNewSession(options);
    await bridge.prepareNewSession(options);
    expect(mocks.spawn).toHaveBeenCalledTimes(1);
  });

  it("stays out of the chat and agent lists until a send takes it", async () => {
    await bridge.prepareNewSession(options);
    await prepared();
    await bridge.refresh();
    expect(bridge.snapshot.sessions.map(row => row.sessionId)).not.toContain("conv-new-1");
    expect(bridge.snapshot.agents.map(agent => agent.agentId)).not.toContain("conv-new-1");
    await bridge.createSession(options);
    await bridge.refresh();
    expect(bridge.snapshot.sessions.map(row => row.sessionId)).toContain("conv-new-1");
  });

  it("leaves the lists when Core names it, also after a refresh that ran while it was being made", async () => {
    // Seen on the final heads (look runs, 2026-11-20): the first refresh after the app started ran while agent.create
    // was in flight, so Core listed the session before Desktop knew its id, and the empty chat named after the folder
    // stayed in the sidebar until the next refresh, about 10 s later.
    let answer!: () => void;
    mocks.spawn.mockImplementationOnce(async () => {
      made += 1;
      const agentId = `conv-new-${made}`, sessionId = `session_live_${made}`;
      mocks.rows = [...mocks.rows, { sessionId, agentId, cwd, status: "idle", createdAt: time }];
      await new Promise<void>(resolve => { answer = resolve; });
      return { agentId, sessionId, createdAt: time, objective: "Interactive session" };
    });
    await bridge.prepareNewSession(options);
    await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledTimes(1));
    await bridge.refresh();
    expect(bridge.snapshot.sessions.map(row => row.sessionId)).toContain("conv-new-1");
    events = [];
    answer();
    await prepared();
    expect(bridge.snapshot.sessions.map(row => row.sessionId)).not.toContain("conv-new-1");
    expect(bridge.snapshot.agents.map(agent => agent.agentId)).not.toContain("conv-new-1");
    const pushed = events.filter(event => event.kind === "sessions-updated").at(-1);
    expect(pushed && "sessions" in pushed ? pushed.sessions.map(row => row.sessionId) : null).toEqual([]);
  });

  it("stays out of the lists when Core names it while a refresh is reading files", async () => {
    // From the review of 9d8f9260: a refresh that listed the session before Core named it reads a /review session's
    // rollout before it writes the lists (the first refresh after the app starts always reads it), and Core's answer
    // to agent.create came during that read; the refresh then wrote the empty chat back.
    let answer!: () => void;
    mocks.spawn.mockImplementationOnce(async () => {
      made += 1;
      const agentId = `conv-new-${made}`, sessionId = `session_live_${made}`;
      mocks.rows = [...mocks.rows, { sessionId, agentId, cwd, status: "idle", createdAt: time }];
      await new Promise<void>(resolve => { answer = resolve; });
      return { agentId, sessionId, createdAt: time, objective: "Interactive session" };
    });
    const rollout = join(mocks.userData, "review-rollout.jsonl");
    writeFileSync(rollout, JSON.stringify({ type: "session_meta", payload: {} }) + "\n");
    const review = `review-${"a".repeat(64)}`;
    mocks.rows = [{ sessionId: review, agentId: review, cwd, status: "closed", createdAt: time, metadata: { rolloutPath: rollout } }];
    mocks.onRolloutOpen = () => answer();
    await bridge.prepareNewSession(options);
    await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledTimes(1));
    events = [];
    await bridge.refresh();
    await prepared();
    expect(mocks.onRolloutOpen).toBeUndefined();
    expect(bridge.snapshot.sessions.map(row => row.sessionId)).toEqual([review]);
    expect(bridge.snapshot.agents.map(agent => agent.agentId)).toEqual([review]);
    const pushed = events.filter(event => event.kind === "sessions-updated").at(-1);
    expect(pushed && "sessions" in pushed ? pushed.sessions.map(row => row.sessionId) : null).toEqual([review]);
  });

  it("leaves the lists when Core names it after the settings changed while it was being made", async () => {
    // From the review of 9d8f9260: retired before Core answered its agent.create, it was hidden only once its whole
    // setup had ended, and nothing dropped the row a refresh had listed meanwhile.
    let answer!: () => void;
    mocks.spawn.mockImplementationOnce(async () => {
      made += 1;
      const agentId = `conv-new-${made}`, sessionId = `session_live_${made}`;
      mocks.rows = [...mocks.rows, { sessionId, agentId, cwd, status: "idle", createdAt: time }];
      await new Promise<void>(resolve => { answer = resolve; });
      return { agentId, sessionId, createdAt: time, objective: "Interactive session" };
    });
    let stopped!: () => void;
    mocks.stop.mockImplementationOnce(async (agentId: string) => {
      await new Promise<void>(resolve => { stopped = resolve; });
      mocks.rows = mocks.rows.filter(row => row.agentId !== agentId);
      return { agentId, stopped: true };
    });
    await bridge.prepareNewSession(options);
    await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledTimes(1));
    await bridge.refresh();
    expect(bridge.snapshot.sessions.map(row => row.sessionId)).toContain("conv-new-1");
    await bridge.prepareNewSession({ ...options, model: "deepseek-v4-pro" });
    await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledTimes(2));
    answer();
    await vi.waitFor(() => expect(mocks.stop).toHaveBeenCalledWith("conv-new-1", UNUSED_PREWARM_STOP_REASON));
    expect(bridge.snapshot.sessions.map(row => row.sessionId)).not.toContain("conv-new-1");
    expect(bridge.snapshot.agents.map(agent => agent.agentId)).not.toContain("conv-new-1");
    stopped();
  });

  it("leaves the lists when a send took it and the connection closed before Core named it", async () => {
    // From the review of 9d8f9260: the send that took it retires it on a new connection, and the row a refresh
    // listed while Core was making it stayed until the next refresh.
    let answer!: () => void;
    mocks.spawn.mockImplementationOnce(async () => {
      made += 1;
      const agentId = `conv-new-${made}`, sessionId = `session_live_${made}`;
      mocks.rows = [...mocks.rows, { sessionId, agentId, cwd, status: "idle", createdAt: time }];
      await new Promise<void>(resolve => { answer = resolve; });
      return { agentId, sessionId, createdAt: time, objective: "Interactive session" };
    });
    await bridge.prepareNewSession(options);
    await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledTimes(1));
    const sending = bridge.createSession(options).catch(() => null);
    await bridge.refresh();
    expect(bridge.snapshot.sessions.map(row => row.sessionId)).toContain("conv-new-1");
    const main = mocks.connect.mock.calls.map(call => call[0] as { clientName: string; onDisconnect?: (error?: Error) => void })
      .filter(call => call.clientName === "agenc-desktop").at(-1);
    main?.onDisconnect?.(new Error("daemon restarted"));
    await vi.waitFor(() => expect(bridge.snapshot.status).toBe("disconnected"));
    answer();
    await sending;
    expect(bridge.snapshot.sessions.map(row => row.sessionId)).not.toContain("conv-new-1");
    expect(bridge.snapshot.agents.map(agent => agent.agentId)).not.toContain("conv-new-1");
  });

  it("is retired and stays out of the lists when Core makes it but its session cannot be attached", async () => {
    // From the review of 9d8f9260 (older than it): a failed agent.attach ended the make step with an error, so the
    // session was no longer hidden and was never stopped, and the next refresh listed it as an empty chat.
    mocks.spawn.mockImplementationOnce(async () => {
      made += 1;
      const agentId = `conv-new-${made}`, sessionId = `session_live_${made}`;
      mocks.rows = [...mocks.rows, { sessionId, agentId, cwd, status: "idle", createdAt: time }];
      return { agentId, createdAt: time, objective: "Interactive session" };
    });
    mocks.attach.mockRejectedValueOnce(new Error("agent.attach failed"));
    mocks.stop.mockImplementation(async (agentId: string) => {
      mocks.rows = mocks.rows.map(row => row.agentId === agentId ? { ...row, status: "closed" } : row);
      return { agentId, stopped: true };
    });
    await bridge.prepareNewSession(options);
    await vi.waitFor(() => expect(mocks.stop).toHaveBeenCalledWith("conv-new-1", UNUSED_PREWARM_STOP_REASON));
    await bridge.refresh();
    expect(bridge.snapshot.sessions.map(row => row.sessionId)).not.toContain("conv-new-1");
    expect(bridge.snapshot.agents.map(agent => agent.agentId)).not.toContain("conv-new-1");
    // The send makes a session of its own.
    const session = await bridge.createSession(options);
    expect(session.sessionId).toBe("conv-new-2");
  });

  it("does not hold up the send that took it while Core answers the stop of a session it could not attach", async () => {
    // From the review of 251bae37: the make step waited for that stop before it ended, so a send that took the
    // session meanwhile waited too (up to the request timeout) before making its own.
    mocks.spawn.mockImplementationOnce(async () => {
      made += 1;
      const agentId = `conv-new-${made}`, sessionId = `session_live_${made}`;
      mocks.rows = [...mocks.rows, { sessionId, agentId, cwd, status: "idle", createdAt: time }];
      return { agentId, createdAt: time, objective: "Interactive session" };
    });
    mocks.attach.mockRejectedValueOnce(new Error("agent.attach failed"));
    let stopped!: () => void;
    mocks.stop.mockImplementationOnce(async (agentId: string) => {
      await new Promise<void>(resolve => { stopped = resolve; });
      return { agentId, stopped: true };
    });
    await bridge.prepareNewSession(options);
    await vi.waitFor(() => expect(mocks.stop).toHaveBeenCalledWith("conv-new-1", UNUSED_PREWARM_STOP_REASON));
    const session = await Promise.race([bridge.createSession(options), new Promise(resolve => setTimeout(() => resolve("still waiting"), 1_000))]);
    expect(session).toMatchObject({ sessionId: "conv-new-2" });
    stopped();
  });

  it("stays out of the lists while it is being retired", async () => {
    await bridge.prepareNewSession(options);
    await prepared();
    let stopped!: () => void;
    mocks.stop.mockImplementationOnce(async (agentId: string) => {
      await new Promise<void>(resolve => { stopped = resolve; });
      mocks.rows = mocks.rows.filter(row => row.agentId !== agentId);
      return { agentId, stopped: true };
    });
    await bridge.prepareNewSession({ ...options, model: "deepseek-v4-pro" });
    await vi.waitFor(() => expect(mocks.stop).toHaveBeenCalledWith("conv-new-1", UNUSED_PREWARM_STOP_REASON));
    await bridge.refresh();
    expect(bridge.snapshot.sessions.map(row => row.sessionId)).not.toContain("conv-new-1");
    stopped();
  });

  it("leaves no chat when Core refuses the send: the session made ahead with the earlier settings stays out of the lists", async () => {
    // Core's answer, measured on 2026-11-20 (the lead's Cores d6e7a4f8b and 054297ccf): a stopped session
    // stays listed until its daemon restarts. The lead's case: made ahead on DeepSeek, sent on xAI Grok with no key.
    mocks.stop.mockImplementation(async (agentId: string) => {
      mocks.rows = mocks.rows.map(row => row.agentId === agentId ? { ...row, status: "closed" } : row);
      return { agentId, stopped: true };
    });
    const make = mocks.spawn.getMockImplementation()!;
    mocks.spawn.mockImplementation(async (params: { provider?: string }) => {
      if (params.provider === "grok") throw new Error("grok authentication failed (HTTP 401): grok provider requires credentials. Set XAI_API_KEY or GROK_API_KEY.");
      return make(params);
    });
    await bridge.prepareNewSession(options);
    await prepared();
    await expect(bridge.createSession({ ...options, provider: "grok", model: "grok-4.6" })).rejects.toThrow(/grok provider requires credentials/);
    await vi.waitFor(() => expect(mocks.stop).toHaveBeenCalledWith("conv-new-1", UNUSED_PREWARM_STOP_REASON));
    await new Promise(resolve => setTimeout(resolve, 20));
    await bridge.refresh();
    expect(bridge.snapshot.sessions.map(row => row.sessionId)).toEqual([]);
    expect(bridge.snapshot.agents.map(agent => agent.agentId)).not.toContain("conv-new-1");
  });

  it("stays out of the lists after an app restart while the same daemon still lists it", async () => {
    // Core's answer (2026-11-20): a stopped session stays listed until its daemon restarts, and a daemon started
    // on its own (the TUI, `agenc daemon start`) outlives the app. Seen live on Core ff6adb8a4: after the app
    // restarted on the same daemon, the retired session made ahead showed as an empty chat named after the folder.
    mocks.stop.mockImplementation(async (agentId: string) => {
      mocks.rows = mocks.rows.map(row => row.agentId === agentId ? { ...row, status: "closed" } : row);
      return { agentId, stopped: true };
    });
    await bridge.prepareNewSession(options);
    await prepared();
    await bridge.stop();
    expect(mocks.stop).toHaveBeenCalledWith("conv-new-1", UNUSED_PREWARM_STOP_REASON);
    // The app again, on the same daemon and data folder.
    bridge = new DaemonBridge(); bridge.setPush(event => events.push(event));
    bridge.setDesktopToolConfig(vi.fn(() => config));
    await bridge.start();
    await bridge.refresh();
    expect(bridge.snapshot.sessions.map(row => row.sessionId)).not.toContain("conv-new-1");
    expect(bridge.snapshot.agents.map(agent => agent.agentId)).not.toContain("conv-new-1");
    // A chat the person makes in that run is listed as before.
    await bridge.createSession(options);
    await bridge.refresh();
    expect(bridge.snapshot.sessions.map(row => row.sessionId)).toContain("conv-new-2");
  });

  it("does not hold up the quit while Core has not answered its agent.create", async () => {
    mocks.spawn.mockImplementationOnce(() => new Promise(() => {}));
    await bridge.prepareNewSession(options);
    await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledTimes(1));
    const started = Date.now();
    await bridge.stop();
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  it("is retired when the app quits without using it", async () => {
    await bridge.prepareNewSession(options);
    await prepared();
    await bridge.stop();
    expect(mocks.stop).toHaveBeenCalledWith("conv-new-1", UNUSED_PREWARM_STOP_REASON);
  });

  it.each([
    ["bypass, whose send also trusts the folder", { ...options, permissionMode: "bypassPermissions" as const }],
    ["a worktree asked for, named from the message", { ...options, worktree: { hint: "" } }],
    ["a continuation", { ...options, origin: "continuation" as const }],
  ])("is not made for %s", async (_label, request) => {
    vi.stubEnv("AGENC_DESKTOP_TIMELINE", "1");
    try {
      await bridge.prepareNewSession(request);
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(mocks.spawn).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
  });
});
