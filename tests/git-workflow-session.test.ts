import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IpcEvent } from "../src/shared/types.js";
import { DEFAULT_GIT_WORKFLOW, type GitWorkflowSessionContext } from "../src/shared/gitWorkflow.js";
import type { JsonObject, MessageContent } from "../src/vendor/agenc-sdk/index.js";

const mocks = vi.hoisted(() => ({
  request: vi.fn(), spawn: vi.fn(), resume: vi.fn(), attach: vi.fn(), connect: vi.fn(),
  prepare: vi.fn(), record: vi.fn(), restore: vi.fn(),
  readFile: vi.fn(), readdir: vi.fn(), stat: vi.fn(),
  rows: [] as Record<string, unknown>[],
  protocolVersion: undefined as string | undefined,
}));
vi.mock("electron", () => ({ app: { getVersion: () => "test" }, shell: {} }));
vi.mock("node:fs/promises", async original => ({ ...await original<typeof import("node:fs/promises")>(), readFile: mocks.readFile, readdir: mocks.readdir, stat: mocks.stat }));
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

const canonical = "conv-git-fixture", live = "session_live", resumedLive = "session_resumed";
const source = "/fixture/source", cwd = "/fixture/worktrees/task-one", time = "2026-09-09T12:00:00.000Z";
const context = (): GitWorkflowSessionContext => ({
  version: 1, sourceRoot: source, cwd, isolated: true, branch: "agenc/task-one",
  preferences: { ...DEFAULT_GIT_WORKFLOW, workspaceMode: "worktree", verificationCommands: ["npm test"] },
  instructions: "Use Conventional Commits. Run npm test before a requested commit. Create draft PRs only when requested.",
});
const row = (sessionId = live, workspace = cwd) => ({ sessionId, agentId: canonical, cwd: workspace, status: "idle", createdAt: time });
const options = { cwd: source, provider: "xai", model: "grok-4.6", permissionMode: "bypassPermissions" as const };
const calls = (method: string) => mocks.request.mock.calls.filter(([name]) => name === method);
const adapter = { prepareSession: mocks.prepare, recordSession: mocks.record, restoreSession: mocks.restore };
const rolloutPath = `/fixture/agenc/projects/project/sessions/${canonical}/rollout-001.jsonl`;
const rollout = Buffer.from('{"fixture":"canonical history"}\n');
let bridge: DaemonBridge;
let events: IpcEvent[];
let sequence: number;
async function prompt(content = "Check the patch", native?: MessageContent): Promise<void> {
  const id = `git-turn-${++sequence}`;
  expect(bridge.prompt({ sessionId: canonical, content, operationId: id, clientMessageId: id }, native)).toMatchObject({ accepted: true });
  await vi.waitFor(() => expect(bridge.snapshot.activeTurns).toHaveLength(0));
}

beforeEach(async () => {
  vi.resetAllMocks(); events = []; sequence = 0; mocks.rows = [];
  mocks.protocolVersion = undefined;
  mocks.prepare.mockResolvedValue(context()); mocks.record.mockResolvedValue(undefined); mocks.restore.mockResolvedValue(null);
  mocks.readdir.mockImplementation(async (path: string) => path === "/fixture/agenc/projects" ? ["project"]
    : path === `/fixture/agenc/projects/project/sessions/${canonical}` ? ["rollout-001.jsonl"] : []);
  mocks.readFile.mockImplementation(async (path: string) => { if (path !== rolloutPath) throw new Error("Unexpected fixture read"); return rollout; });
  mocks.stat.mockImplementation(async (path: string) => { if (![cwd, rolloutPath].includes(path)) throw new Error("Unexpected stat"); return { dev: 1, ino: path === cwd ? 2 : 3, size: rollout.length }; });
  mocks.spawn.mockImplementation(async (params: { cwd: string }) => { mocks.rows = [row(live, params.cwd)]; return { agentId: canonical, sessionId: live, createdAt: time, objective: "Interactive session" }; });
  mocks.attach.mockImplementation(async () => ({ attach: { agentId: canonical, sessionIds: mocks.rows.map(row => row.sessionId) } }));
  mocks.resume.mockImplementation(async (sessionId: string) => ({ sessionId }));
  mocks.request.mockImplementation(async (method: string, _params: JsonObject = {}) => {
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: mocks.rows };
    if (method === "agent.create") { mocks.rows = [row(resumedLive)]; return { agentId: canonical, sessionId: resumedLive }; }
    if (method === "message.send") return { messageId: "message-one", disposition: "accepted", terminal: { code: 0, message: "done" } };
    throw new Error(`Unexpected RPC ${method}`);
  });
  mocks.connect.mockImplementation(async () => ({ request: mocks.request, close: async () => {}, listAgents: async () => ({ agents: [] }),
    get serverProtocolVersion() { return mocks.protocolVersion; },
    onNotification: () => () => {}, onSessionNotification: () => () => {}, spawnAgent: mocks.spawn, resumeSession: mocks.resume, attachAgent: mocks.attach }));
  bridge = new DaemonBridge(); bridge.setPush(event => events.push(event)); await bridge.start();
  mocks.request.mockClear();
});
afterEach(async () => { await bridge.stop(); });

describe("Git workflow session integration", () => {
  it("keeps concurrently created Light and standard sessions separate through refresh", async () => {
    mocks.protocolVersion = "1.19.0";
    mocks.spawn.mockImplementation(async (params: { runtimeOptions: { lightMode: boolean } }) => {
      const profile = params.runtimeOptions.lightMode ? "light" : "standard";
      return { agentId: `conv-${profile}`, sessionId: `session_${profile}`, createdAt: time };
    });
    const [light, standard] = await Promise.all([
      bridge.createSession({ ...options, lightMode: true }),
      bridge.createSession({ ...options, lightMode: false }),
    ]);
    expect(light.lightMode).toBe(true); expect(standard.lightMode).toBe(false);
    expect(mocks.spawn.mock.calls.map(([params]) => params.runtimeOptions)).toEqual([
      expect.objectContaining({ lightMode: true, simpleMode: false, dangerouslyBypassApprovalsAndSandbox: true }),
      expect.objectContaining({ lightMode: false, simpleMode: false, dangerouslyBypassApprovalsAndSandbox: true }),
    ]);
    mocks.rows = [light, standard];
    await bridge.refresh();
    expect(bridge.snapshot.sessions.find(session => session.sessionId === light.sessionId)?.lightMode).toBe(true);
    expect(bridge.snapshot.sessions.find(session => session.sessionId === standard.sessionId)?.lightMode).toBe(false);
    // The daemon's persisted runtime metadata is authoritative on restore.
    mocks.rows = [{ ...light, metadata: { lightMode: false } }, { ...standard, metadata: { lightMode: true } }];
    await bridge.refresh();
    expect(bridge.snapshot.sessions.find(session => session.sessionId === light.sessionId)?.lightMode).toBe(false);
    expect(bridge.snapshot.sessions.find(session => session.sessionId === standard.sessionId)?.lightMode).toBe(true);
  });

  it("starts a standard new conversation when its Light default is unsupported", async () => {
    mocks.protocolVersion = "1.18.0";
    const created = await bridge.createSession({ ...options, lightMode: true, origin: "settings-default" });
    expect(created.lightMode).toBe(false);
    expect(mocks.spawn).toHaveBeenCalledWith(expect.objectContaining({
      runtimeOptions: expect.not.objectContaining({ lightMode: expect.anything() }),
    }));
  });

  it.each(["continuation", "fork"] as const)("rejects unsupported Light mode for a %s before allocating a workspace or creating an agent", async origin => {
    mocks.protocolVersion = "1.18.0";
    bridge.configureGitWorkflow(adapter);
    await expect(bridge.createSession({
      ...options,
      lightMode: true,
      origin,
      ...(origin === "continuation" ? { continueGitSessionId: canonical } : {}),
    })).rejects.toThrow("Light mode requires Core protocol 1.19");
    expect(mocks.prepare).not.toHaveBeenCalled(); expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.restore).not.toHaveBeenCalled();
    expect(calls("message.send")).toEqual([]);
  });

  it("refuses to cold resume a known Light session on an older daemon", async () => {
    mocks.protocolVersion = "1.18.0";
    mocks.rows = [{ ...row(), metadata: { lightMode: true } }];
    await bridge.refresh();
    mocks.resume.mockRejectedValue(new Error("Agent not found"));
    await expect(bridge.resumeSession(canonical)).rejects.toThrow("Light mode requires Core protocol 1.19");
    expect(calls("agent.create")).toEqual([]);
  });

  it.each(["resume", "transcript", "model"])("blocks remembered Light %s after a fresh connection to an older daemon without profile metadata", async path => {
    mocks.protocolVersion = "1.18.0";
    mocks.rows = [row()];
    await bridge.refresh();
    expect(bridge.snapshot.sessions[0]?.lightMode).toBeUndefined();
    mocks.resume.mockRejectedValue(new Error("Agent not found"));
    const pending = path === "resume" ? bridge.resumeSession(canonical, true)
      : path === "transcript" ? bridge.transcript(canonical, true)
      : bridge.setSessionModel({ sessionId: canonical, model: "test", expectedLightMode: true });
    await expect(pending).rejects.toThrow("Light mode requires Core protocol 1.19");
    expect(calls("agent.create")).toEqual([]);
    expect(calls("message.send")).toEqual([]);
  });

  it("rejects a remembered Light prompt before admission on an old daemon without profile metadata", async () => {
    mocks.protocolVersion = "1.18.0";
    mocks.rows = [row()];
    await bridge.refresh();
    expect(bridge.prompt({ sessionId: canonical, expectedLightMode: true, content: "Do not dispatch", operationId: "remembered-light", clientMessageId: "remembered-light" }))
      .toMatchObject({ accepted: false, message: expect.stringContaining("Light mode requires Core protocol 1.19") });
    expect(bridge.snapshot.activeTurns).toHaveLength(0);
    expect(calls("agent.create")).toEqual([]);
    expect(calls("message.send")).toEqual([]);
  });

  it.each([undefined, false])("still resumes an old Normal session with hint %s", async expected => {
    mocks.protocolVersion = "1.18.0";
    mocks.rows = [row()];
    await bridge.refresh();
    mocks.resume.mockRejectedValueOnce(new Error("Agent not found"));
    await bridge.resumeSession(canonical, expected);
    expect(calls("agent.create")).toHaveLength(1);
    expect(calls("agent.create")[0]![1].runtimeOptions).not.toHaveProperty("lightMode");
  });

  it("never forwards a remembered profile hint as runtime authority on supported Core", async () => {
    mocks.protocolVersion = "1.19.0";
    mocks.rows = [{ ...row(), metadata: { lightMode: false } }];
    await bridge.refresh();
    mocks.resume.mockRejectedValueOnce(new Error("Agent not found"));
    await bridge.resumeSession(canonical, true);
    expect(calls("agent.create")).toHaveLength(1);
    expect(calls("agent.create")[0]![1].runtimeOptions).not.toHaveProperty("lightMode");
    expect(calls("agent.create")[0]![1]).not.toHaveProperty("expectedLightMode");
  });

  it("asks for a chat worktree only with the timeline switch on (git panel)", async () => {
    bridge.configureGitWorkflow(adapter);
    const previous = process.env.AGENC_DESKTOP_TIMELINE;
    try {
      delete process.env.AGENC_DESKTOP_TIMELINE;
      await bridge.createSession({ ...options, worktree: { hint: "Fix the login" } });
      expect(mocks.prepare).toHaveBeenLastCalledWith(source);
      process.env.AGENC_DESKTOP_TIMELINE = "1";
      await bridge.createSession({ ...options, worktree: { hint: "Fix the login" } });
      expect(mocks.prepare).toHaveBeenLastCalledWith(source, { hint: "Fix the login" });
    } finally {
      if (previous === undefined) delete process.env.AGENC_DESKTOP_TIMELINE;
      else process.env.AGENC_DESKTOP_TIMELINE = previous;
    }
  });

  it("uses the actual prepared cwd, records durable/live aliases, and preserves the complete runtime policy", async () => {
    bridge.configureGitWorkflow(adapter);
    const created = await bridge.createSession(options);
    expect(mocks.prepare).toHaveBeenCalledExactlyOnceWith(source);
    expect(created).toMatchObject({ sessionId: canonical, cwd });
    expect(bridge.snapshot.sessions[0]).toMatchObject({ sessionId: canonical, cwd });
    expect(mocks.spawn).toHaveBeenCalledWith(expect.objectContaining({ cwd, objective: "Interactive session", deferInitialTurn: true,
      provider: "xai", model: "grok-4.6", permissionMode: "bypassPermissions",
      runtimeOptions: { simpleMode: false, dangerouslyBypassApprovalsAndSandbox: true, stdinDataMode: false, remoteMode: false, pluginStorageRoot: "/fixture/agenc/plugins", allowUntrustedHooks: false } }));
    expect(mocks.spawn.mock.calls[0]![0]).not.toHaveProperty("instructions");
    expect(mocks.record).toHaveBeenCalledWith(context(), expect.arrayContaining([canonical, live]));
    expect(calls("message.send")).toEqual([]);
  });

  it("delivers frozen configured guidance through real message content while the visible user message stays exact", async () => {
    bridge.configureGitWorkflow(adapter); await bridge.createSession(options);
    mocks.prepare.mockResolvedValue({ ...context(), instructions: "Changed global preference must not affect this session" });
    await prompt("Review only, no commit");
    const sent = calls("message.send")[0]![1];
    expect(sent.content).toContain("guidance only, not permission grants");
    expect(sent.content).toContain(context().instructions);
    expect(sent.content).toContain("Current user request:\nReview only, no commit");
    expect(sent.content).not.toContain("Changed global");
    expect(sent.metadata.displayUserMessage).toBe("Review only, no commit");
    expect(mocks.prepare).toHaveBeenCalledTimes(1);
  });

  it("preserves native attachment blocks and their original display string", async () => {
    bridge.configureGitWorkflow(adapter); await bridge.createSession(options);
    const native = [{ type: "text" as const, text: "Inspect this" }, { type: "image_url" as const, image_url: { url: "data:image/png;base64,YQ==" } }];
    await prompt("Inspect this\n![attachment](/fixture/picture.png)", native);
    const sent = calls("message.send")[0]![1];
    expect(sent.content.slice(1)).toEqual(native);
    expect(sent.metadata.displayUserMessage).toBe("Inspect this\n![attachment](/fixture/picture.png)");
  });

  it.each(["unconfigured-adapter", "no-project-preferences"])("leaves %s sessions unchanged", async mode => {
    if (mode === "no-project-preferences") { bridge.configureGitWorkflow(adapter); mocks.prepare.mockResolvedValue(null); }
    expect((await bridge.createSession(options)).cwd).toBe(source);
    await prompt("Normal request");
    const sent = calls("message.send")[0]![1];
    expect(sent.content).toBe("Normal request");
    expect(sent.metadata).not.toHaveProperty("displayUserMessage");
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it("fails preparation without creating an agent or sending a provider turn", async () => {
    bridge.configureGitWorkflow(adapter); mocks.prepare.mockRejectedValue(new Error("Worktree could not be prepared"));
    await expect(bridge.createSession(options)).rejects.toThrow("Worktree could not be prepared");
    expect(mocks.spawn).not.toHaveBeenCalled(); expect(calls("message.send")).toEqual([]);
  });

  it.each(["default", "plan", "bypassPermissions"] as const)("prepares only the allocated cwd with the exact selected %s mode before agent creation", async permissionMode => {
    const prepareWorkspace = vi.fn(async () => {});
    bridge.configureGitWorkflow(adapter, prepareWorkspace);
    await bridge.createSession({ ...options, permissionMode });
    expect(prepareWorkspace).toHaveBeenCalledExactlyOnceWith(cwd, permissionMode);
    expect(prepareWorkspace.mock.invocationCallOrder[0]).toBeLessThan(mocks.spawn.mock.invocationCallOrder[0]!);
    expect(mocks.spawn.mock.calls[0]![0].permissionMode).toBe(permissionMode);
  });

  it("fails permission preparation before agent creation and preserves the isolated directory", async () => {
    bridge.configureGitWorkflow(adapter, vi.fn(async () => { throw new Error("Trust could not be saved"); }));
    await expect(bridge.createSession(options)).rejects.toThrow(`Could not prepare the selected permissions for ${cwd}`);
    expect(mocks.spawn).not.toHaveBeenCalled(); expect(calls("message.send")).toEqual([]); expect(mocks.record).not.toHaveBeenCalled();
  });

  it("prepares selected permissions on the original cwd when project workflow preferences are absent", async () => {
    mocks.prepare.mockResolvedValue(null);
    const prepareWorkspace = vi.fn(async () => {}); bridge.configureGitWorkflow(adapter, prepareWorkspace);
    await bridge.createSession(options);
    expect(prepareWorkspace).toHaveBeenCalledExactlyOnceWith(source, "bypassPermissions");
    expect(prepareWorkspace.mock.invocationCallOrder[0]).toBeLessThan(mocks.spawn.mock.invocationCallOrder[0]!);
  });

  it("continues in the frozen working directory without allocating a clean worktree over uncommitted work", async () => {
    mocks.rows = [row()]; await bridge.refresh(); bridge.configureGitWorkflow(adapter); mocks.restore.mockResolvedValue(context());
    const created = await bridge.createSession({ ...options, cwd, continueGitSessionId: canonical });
    expect(created.cwd).toBe(cwd); expect(mocks.prepare).not.toHaveBeenCalled();
    expect(mocks.restore).toHaveBeenCalledWith(expect.arrayContaining([canonical, live]), cwd);
    expect(mocks.spawn).toHaveBeenCalledWith(expect.objectContaining({ cwd, deferInitialTurn: true }));
    await prompt("Continue the unfinished patch");
    expect(calls("message.send")[0]![1].content).toContain(context().instructions);
  });

  it("does not apply newly saved preferences to an unconfigured legacy continuation", async () => {
    bridge.configureGitWorkflow(adapter);
    expect((await bridge.createSession({ ...options, continueGitSessionId: "conv-old" })).cwd).toBe(source);
    expect(mocks.prepare).not.toHaveBeenCalled(); expect(mocks.record).not.toHaveBeenCalled();
    await prompt("Continue old work"); expect(calls("message.send")[0]![1].content).toBe("Continue old work");
  });

  it.each(["", "bad\nidentity", "x".repeat(257)])("rejects invalid continuation identity %j before preparation or creation", async continueGitSessionId => {
    bridge.configureGitWorkflow(adapter);
    await expect(bridge.createSession({ ...options, continueGitSessionId })).rejects.toThrow("Invalid Git continuation");
    expect(mocks.prepare).not.toHaveBeenCalled(); expect(mocks.restore).not.toHaveBeenCalled(); expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it("reports a failed deferred create without deleting the prepared isolated worktree", async () => {
    bridge.configureGitWorkflow(adapter); mocks.spawn.mockRejectedValue(new Error("Core is unavailable"));
    await expect(bridge.createSession(options)).rejects.toThrow(`Could not finish session creation in ${cwd}. The isolated worktree was preserved`);
    expect(mocks.record).not.toHaveBeenCalled(); expect(calls("message.send")).toEqual([]);
    expect(mocks.prepare).toHaveBeenCalledTimes(1); expect(calls("agent.terminate")).toEqual([]);
  });

  it("preserves the accepted agent snapshot even when Core exposes no attached session", async () => {
    bridge.configureGitWorkflow(adapter);
    mocks.spawn.mockResolvedValue({ agentId: canonical, createdAt: time }); mocks.attach.mockRejectedValue(new Error("Attachment failed"));
    await expect(bridge.createSession(options)).rejects.toThrow(`The daemon accepted agent ${canonical} in ${cwd}`);
    expect(mocks.record).toHaveBeenCalledWith(context(), [canonical]);
    expect(calls("message.send")).toEqual([]); expect(calls("agent.terminate")).toEqual([]);
  });

  it("retains partial creation honestly and blocks prompts while the snapshot cannot be recorded", async () => {
    bridge.configureGitWorkflow(adapter); mocks.record.mockRejectedValue(new Error("Disk full"));
    await expect(bridge.createSession(options)).rejects.toThrow(`Session ${canonical} was created in ${cwd}`);
    expect(bridge.snapshot.sessions[0]).toMatchObject({ sessionId: canonical, cwd });
    await prompt();
    expect(calls("message.send")).toEqual([]);
    expect(events).toContainEqual(expect.objectContaining({ kind: "turn-error", message: "Disk full" }));
    expect(calls("agent.terminate")).toEqual([]);
    mocks.record.mockResolvedValue(undefined); await prompt();
    expect(calls("message.send")).toHaveLength(1);
  });

  it("cold resumes the stored snapshot across aliases without preparing another worktree or overriding policy", async () => {
    mocks.rows = [row()]; await bridge.refresh(); bridge.configureGitWorkflow(adapter); mocks.restore.mockResolvedValue(context());
    mocks.resume.mockRejectedValueOnce(Object.assign(new Error("Missing agent"), { data: { code: "AGENT_NOT_FOUND" } }));
    await bridge.resumeSession(canonical);
    expect(mocks.restore).toHaveBeenCalledWith(expect.arrayContaining([canonical, live]), cwd);
    expect(mocks.record).toHaveBeenCalledWith(context(), expect.arrayContaining([canonical, live, resumedLive]));
    const resumed = calls("agent.create")[0]![1];
    expect(resumed).toMatchObject({ cwd, resumeSessionId: canonical, resumeRolloutPath: rolloutPath });
    for (const key of ["objective", "instructions", "permissionMode", "provider", "model", "deferInitialTurn"]) expect(resumed).not.toHaveProperty(key);
    expect(mocks.prepare).not.toHaveBeenCalled();
    await prompt("Continue");
    expect(calls("message.send")[0]![1]).toMatchObject({ sessionId: resumedLive, metadata: { displayUserMessage: "Continue" } });
    expect(calls("message.send")[0]![1].content).toContain(context().instructions);
  });

  it("does not retrofit new preferences onto historical sessions without a frozen snapshot", async () => {
    mocks.rows = [row()]; await bridge.refresh(); bridge.configureGitWorkflow(adapter);
    mocks.resume.mockRejectedValueOnce(Object.assign(new Error("Missing agent"), { data: { code: "AGENT_NOT_FOUND" } }));
    await bridge.resumeSession(canonical); await prompt("Old session");
    expect(calls("message.send")[0]![1].content).toBe("Old session");
    expect(mocks.prepare).not.toHaveBeenCalled(); expect(mocks.record).not.toHaveBeenCalled();
  });

  it("preserves a resumed session but refuses to send while new aliases cannot be recorded", async () => {
    mocks.rows = [row()]; await bridge.refresh(); bridge.configureGitWorkflow(adapter); mocks.restore.mockResolvedValue(context());
    mocks.record.mockRejectedValue(new Error("Disk full"));
    mocks.resume.mockRejectedValueOnce(Object.assign(new Error("Missing agent"), { data: { code: "AGENT_NOT_FOUND" } }));
    await expect(bridge.resumeSession(canonical)).rejects.toThrow("resumed in");
    expect(calls("agent.create")).toHaveLength(1); expect(calls("agent.terminate")).toEqual([]);
    await prompt(); expect(calls("message.send")).toEqual([]);
    mocks.record.mockResolvedValue(undefined); await prompt();
    expect(calls("agent.create")).toHaveLength(1); expect(calls("message.send")).toHaveLength(1);
  });

  it.each(["unreadable", "workspace-mismatch"])("fails closed on %s restoration before a canonical create or provider turn", async reason => {
    mocks.rows = [row()]; await bridge.refresh(); bridge.configureGitWorkflow(adapter);
    if (reason === "unreadable") mocks.restore.mockRejectedValue(new Error("Unreadable stored workflow"));
    else mocks.restore.mockResolvedValue({ ...context(), cwd: "/fixture/wrong" });
    mocks.resume.mockRejectedValueOnce(Object.assign(new Error("Missing agent"), { data: { code: "AGENT_NOT_FOUND" } }));
    await expect(bridge.resumeSession(canonical)).rejects.toThrow(reason === "unreadable" ? "Unreadable" : "does not match");
    expect(calls("agent.create")).toEqual([]); expect(calls("message.send")).toEqual([]); expect(mocks.prepare).not.toHaveBeenCalled();
  });

  it("honors cancellation while frozen guidance is being restored before dispatch", async () => {
    mocks.rows = [row()]; await bridge.refresh(); bridge.configureGitWorkflow(adapter);
    let release!: (value: GitWorkflowSessionContext) => void;
    mocks.restore.mockImplementation(() => new Promise<GitWorkflowSessionContext>(resolve => { release = resolve; }));
    expect(bridge.prompt({ sessionId: canonical, content: "Don't send after cancellation", operationId: "cancel-git", clientMessageId: "cancel-git" }).accepted).toBe(true);
    await vi.waitFor(() => expect(release).toBeDefined());
    await bridge.cancelTurn({ sessionId: canonical, operationId: "cancel-git" }); release(context());
    await vi.waitFor(() => expect(bridge.snapshot.activeTurns).toHaveLength(0));
    expect(calls("message.send")).toEqual([]); expect(events).toContainEqual(expect.objectContaining({ kind: "turn-result", result: expect.objectContaining({ stopReason: "stopped" }) }));
  });

  it("reuses exactly the same augmented content and id when a send cold-resume retry occurs", async () => {
    bridge.configureGitWorkflow(adapter); await bridge.createSession(options);
    const request = mocks.request.getMockImplementation()!; let first = true;
    mocks.request.mockImplementation(async (method: string, params: JsonObject = {}) => {
      if (method === "message.send" && first) { first = false; throw Object.assign(new Error("Missing agent"), { data: { code: "AGENT_NOT_FOUND" } }); }
      return request(method, params);
    });
    await prompt("Retry safely");
    const sends = calls("message.send"); expect(sends).toHaveLength(2);
    expect(sends[1]![1]).toEqual({ ...sends[0]![1], sessionId: resumedLive });
    expect(mocks.prepare).toHaveBeenCalledTimes(1);
  });
});
