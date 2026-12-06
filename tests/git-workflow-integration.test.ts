import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GitWorkflowPreferences } from "../src/shared/gitWorkflow.js";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";

const mocks = vi.hoisted(() => ({
  request: vi.fn(), spawn: vi.fn(), resume: vi.fn(), attach: vi.fn(), connect: vi.fn(),
  rows: [] as Record<string, unknown>[], home: "", sequence: 0,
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
  resolveAgencCliCwd: () => mocks.home, spawnPathEnv: () => ({}),
}));
vi.mock("../src/main/daemon/plugins.js", () => ({ createPluginBridgeFields: () => ({ mcpAuthRuns: new Map() }), pluginStatus: async () => ({ errors: [] }) }));
vi.mock("../src/vendor/agenc-sdk/index.js", async original => ({
  ...await original<typeof import("../src/vendor/agenc-sdk/index.js")>(),
  resolveAgencHome: () => mocks.home, resolveDaemonSocketPath: () => path.join(mocks.home, "socket"), connect: mocks.connect,
}));
import { DaemonBridge } from "../src/main/daemon.js";
import { createGitWorkflowService } from "../src/main/gitWorkflow.js";

const exec = promisify(execFile);
const time = "2026-09-09T12:00:00.000Z";
let temporary: string, source: string, storage: string;
let environment: NodeJS.ProcessEnv;
let service: ReturnType<typeof createGitWorkflowService>;
let bridge: DaemonBridge;
const calls = (method: string) => mocks.request.mock.calls.filter(([name]) => name === method);
const row = (agentId: string, sessionId: string, cwd: string) => ({ sessionId, agentId, cwd, status: "idle", createdAt: time });
async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await exec("git", args, { cwd, env: environment, encoding: "utf8" })).stdout.trimEnd();
}
async function save(preferences: Partial<GitWorkflowPreferences>) {
  const project = await service.getProject(source);
  return service.savePreferences({ cwd: source, expectedRevision: project.revision, preferences: { ...project.preferences, ...preferences } });
}
async function startBridge(): Promise<void> {
  bridge = new DaemonBridge(); bridge.setPush(() => {});
  bridge.configureGitWorkflow(service);
  await bridge.start();
}
async function restartBridge(): Promise<void> {
  await bridge.stop();
  service = createGitWorkflowService(storage, { env: environment });
  await startBridge();
}
async function prompt(sessionId: string, content: string): Promise<JsonObject> {
  const id = `turn-${++mocks.sequence}`;
  const previous = calls("message.send").length;
  expect(bridge.prompt({ sessionId, content, operationId: id, clientMessageId: id })).toMatchObject({ accepted: true });
  await vi.waitFor(() => expect(bridge.snapshot.activeTurns).toHaveLength(0));
  expect(calls("message.send")).toHaveLength(previous + 1);
  return calls("message.send").at(-1)![1];
}
async function writeRollout(sessionId: string) {
  const directory = path.join(mocks.home, "projects", "fixture-project", "sessions", sessionId);
  await fs.mkdir(directory, { recursive: true });
  const file = path.join(directory, "rollout-001.jsonl");
  await fs.writeFile(file, '{"fixture":"canonical history, no provider access"}\n');
  return file;
}

beforeEach(async () => {
  vi.resetAllMocks(); mocks.sequence = 0; mocks.rows = [];
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), "agenc-git-integration-"));
  source = path.join(temporary, "source"); storage = path.join(temporary, "workflow");
  const home = path.join(temporary, "isolated-home"); mocks.home = path.join(temporary, "core-fixture");
  await Promise.all([fs.mkdir(source), fs.mkdir(home), fs.mkdir(mocks.home)]);
  environment = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: "1" };
  for (const key of Object.keys(environment)) if (key.startsWith("GIT_") && key !== "GIT_CONFIG_NOSYSTEM") delete environment[key];
  await fs.writeFile(path.join(home, ".gitconfig"), "[user]\n\tname = Fixture Author\n\temail = fixture@example.invalid\n[commit]\n\tgpgSign = false\n");
  await git(source, "init", "-b", "main");
  await fs.writeFile(path.join(source, "tracked.txt"), "original\n");
  await git(source, "add", "tracked.txt"); await git(source, "commit", "-m", "Initial fixture");
  source = await fs.realpath(source);
  mocks.spawn.mockImplementation(async (params: { cwd: string }) => {
    const n = ++mocks.sequence, agentId = `conv-git-${n}`, sessionId = `session_live_${n}`;
    mocks.rows.unshift(row(agentId, sessionId, params.cwd));
    return { agentId, sessionId, createdAt: time, objective: "Interactive session" };
  });
  // Core's agent.attach names the agent and its live sessions. The bridge
  // reads a session's effort through it and refuses a prompt without it.
  mocks.attach.mockImplementation(async (agentId: string) => ({ attach: {
    agentId, sessionIds: mocks.rows.filter(item => item.agentId === agentId).map(item => item.sessionId),
  } }));
  mocks.resume.mockImplementation(async (sessionId: string) => ({ sessionId }));
  mocks.request.mockImplementation(async (method: string, params: JsonObject = {}) => {
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: mocks.rows };
    if (method === "agent.create") {
      const agentId = String(params.resumeSessionId), sessionId = `session_resumed_${++mocks.sequence}`;
      mocks.rows = mocks.rows.filter(item => item.agentId !== agentId);
      mocks.rows.unshift(row(agentId, sessionId, String(params.cwd)));
      return { agentId, sessionId };
    }
    if (method === "message.send") return { messageId: "fixture-message", disposition: "accepted", terminal: { code: 0, message: "done" } };
    throw new Error(`Unexpected RPC ${method}`);
  });
  mocks.connect.mockImplementation(async () => ({ request: mocks.request, close: async () => {}, listAgents: async () => ({ agents: [] }),
    onNotification: () => () => {}, onSessionNotification: () => () => {}, spawnAgent: mocks.spawn, resumeSession: mocks.resume, attachAgent: mocks.attach }));
  service = createGitWorkflowService(storage, { env: environment });
  await startBridge();
});
afterEach(async () => { await bridge.stop(); await fs.rm(temporary, { recursive: true, force: true }); });

describe("real Git service through the Desktop bridge, with a mocked SDK only", () => {
  it("saves settings, creates a real isolated branch, and delivers frozen guidance without changing source files or runtime policy", async () => {
    await fs.writeFile(path.join(source, "tracked.txt"), "source edits to preserve\n");
    await save({ workspaceMode: "worktree", branchPrefix: "feature/", commitStyle: "conventional", verificationCommands: ["npm test"], prMode: "draft" });
    expect(mocks.spawn).not.toHaveBeenCalled(); expect(calls("message.send")).toEqual([]);
    const created = await bridge.createSession({ cwd: source, provider: "xai", model: "grok-4.6", permissionMode: "plan" });
    expect(created.cwd).not.toBe(source);
    expect(await fs.readFile(path.join(created.cwd, "tracked.txt"), "utf8")).toBe("original\n");
    expect(await git(created.cwd, "branch", "--show-current")).toMatch(/^feature\//);
    expect(await fs.readFile(path.join(source, "tracked.txt"), "utf8")).toBe("source edits to preserve\n");
    expect(mocks.spawn).toHaveBeenCalledWith(expect.objectContaining({ cwd: created.cwd, permissionMode: "plan", provider: "xai", model: "grok-4.6",
      runtimeOptions: expect.objectContaining({ dangerouslyBypassApprovalsAndSandbox: false, allowUntrustedHooks: false }) }));
    await save({ workspaceMode: "current", verificationCommands: ["changed-after-creation"] });
    const sent = await prompt(created.sessionId, "Review only, no commit");
    expect(sent.content).toContain("Conventional Commits"); expect(sent.content).toContain("npm test");
    expect(sent.content).toContain("do not authorize commits, push"); expect(sent.content).not.toContain("changed-after-creation");
    expect(sent.metadata).toMatchObject({ displayUserMessage: "Review only, no commit" });
    expect((await service.restoreSession([created.sessionId], created.cwd))!.preferences.verificationCommands).toEqual(["npm test"]);
  });

  it("continues a dirty isolated worktree after a Desktop restart without creating another branch", async () => {
    await save({ workspaceMode: "worktree", verificationCommands: ["original-check"] });
    const first = await bridge.createSession({ cwd: source });
    await fs.writeFile(path.join(first.cwd, "tracked.txt"), "unfinished patch\n");
    await fs.writeFile(path.join(first.cwd, "untracked.txt"), "keep this too\n");
    const branches = await git(source, "branch", "--format=%(refname:short)");
    await save({ workspaceMode: "worktree", verificationCommands: ["new-default-check"] });
    await restartBridge();
    const continued = await bridge.createSession({ cwd: first.cwd, continueGitSessionId: first.sessionId });
    expect(continued.sessionId).not.toBe(first.sessionId); expect(continued.cwd).toBe(first.cwd);
    expect(await git(source, "branch", "--format=%(refname:short)")).toBe(branches);
    expect(await fs.readFile(path.join(continued.cwd, "tracked.txt"), "utf8")).toBe("unfinished patch\n");
    expect(await fs.readFile(path.join(continued.cwd, "untracked.txt"), "utf8")).toBe("keep this too\n");
    const sent = await prompt(continued.sessionId, "Continue the unfinished patch");
    expect(sent.content).toContain("original-check"); expect(sent.content).not.toContain("new-default-check");
    expect((await service.restoreSession([continued.sessionId], continued.cwd))!.cwd).toBe(first.cwd);
  });

  it("cold-resumes using real rollout files and frozen workflow state, retaining the dirty worktree and new live alias", async () => {
    await save({ workspaceMode: "worktree", verificationCommands: ["frozen-check"] });
    const first = await bridge.createSession({ cwd: source });
    const rollout = await writeRollout(first.sessionId);
    await fs.writeFile(path.join(first.cwd, "tracked.txt"), "unfinished cold-resume patch\n");
    const branches = await git(source, "branch", "--format=%(refname:short)");
    await save({ workspaceMode: "current", verificationCommands: ["not-for-old-session"] });
    await restartBridge();
    mocks.resume.mockRejectedValueOnce(Object.assign(new Error("Missing agent"), { data: { code: "AGENT_NOT_FOUND" } }));
    await bridge.resumeSession(first.sessionId);
    expect(calls("agent.create")).toHaveLength(1);
    const resumed = calls("agent.create")[0]![1];
    expect(resumed).toMatchObject({ cwd: first.cwd, resumeSessionId: first.sessionId, resumeRolloutPath: rollout });
    expect(resumed.resumeSourceProof).toMatchObject({ sha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(resumed).not.toHaveProperty("permissionMode");
    expect(await git(source, "branch", "--format=%(refname:short)")).toBe(branches);
    expect(await fs.readFile(path.join(first.cwd, "tracked.txt"), "utf8")).toBe("unfinished cold-resume patch\n");
    const sent = await prompt(first.sessionId, "Continue after restart");
    expect(sent.content).toContain("frozen-check"); expect(sent.content).not.toContain("not-for-old-session");
    const live = String(mocks.rows.find(item => item.agentId === first.sessionId)!.sessionId);
    expect((await service.restoreSession([live], first.cwd))!.cwd).toBe(first.cwd);
  });

  it("does not retrofit newly configured isolation onto a legacy session continuation", async () => {
    const legacy = await bridge.createSession({ cwd: source });
    expect(legacy.cwd).toBe(source);
    await save({ workspaceMode: "worktree", verificationCommands: ["new-check"] });
    await restartBridge();
    const continued = await bridge.createSession({ cwd: source, continueGitSessionId: legacy.sessionId });
    expect(continued.cwd).toBe(source);
    expect(await git(source, "branch", "--format=%(refname:short)")).toBe("main");
    expect((await prompt(continued.sessionId, "Keep working here")).content).toBe("Keep working here");
  });

  it("fails closed on corrupted persisted workflow before continuation can create an agent or send a turn", async () => {
    await save({ workspaceMode: "worktree" });
    const first = await bridge.createSession({ cwd: source });
    await fs.writeFile(path.join(first.cwd, "tracked.txt"), "preserved\n");
    await fs.writeFile(path.join(storage, "state.json"), "broken");
    await restartBridge();
    mocks.spawn.mockClear();
    await expect(bridge.createSession({ cwd: first.cwd, continueGitSessionId: first.sessionId })).rejects.toThrow("damaged");
    expect(mocks.spawn).not.toHaveBeenCalled(); expect(calls("message.send")).toEqual([]);
    expect(await fs.readFile(path.join(first.cwd, "tracked.txt"), "utf8")).toBe("preserved\n");
  });
});
