import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";
import { isGoalRunSession } from "../src/shared/goalRunSessions.js";
import { archivedSessionRowIsVisible, sessionRowIsVisible } from "../src/renderer/src/sessionMeta.js";
import type { SessionInfo } from "../src/shared/types.js";

// A Goal run's own sessions are Core's machinery: the run session (id = run
// id), the plan, implement and verify children in the run's worktree, and the
// independent reviewer. session.list returns them next to the user's chats,
// and the sidebar showed each as a chat named after the folder. Opening the
// run's row failed with "could not verify its agent after a resume attempt"
// (2026-09-25 Goal E2E, runs wf-1420ce58 and later). The reviewer's id shape
// (review-<sha256>) is shared by every review delegate, including a chat's
// own /review, so only the run Core recorded as its admission owner marks it.
// No Electron process, real daemon or model is involved: the daemon is a
// fixture, and the rollouts are files written by the test.
const mocks = vi.hoisted(() => ({
  request: vi.fn(), connect: vi.fn(),
  connectOptions: [] as { onDisconnect?: (error?: Error) => void }[],
  status: undefined as JsonObject | undefined,
  sessions: [] as JsonObject[],
  /** A status read held back by the test, answered later. */
  heldStatus: undefined as Promise<JsonObject> | undefined,
  approveError: undefined as Error | undefined,
}));
vi.mock("electron", () => ({ app: { getVersion: () => "test" }, shell: {} }));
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
import { DaemonBridge, rolloutParentRunId } from "../src/main/daemon.js";

const time = "2026-09-25T18:50:37.443Z";
const project = "/fixture/project";
const run = "wf-1420ce58-8cf6-4ab3-a06d-5bbbd07934f9";
const worktree = `${project}/.agenc-worktrees/m5-wf1420ce588c`;
const chat = "conv-muhbg7hf";
// The run's reviewer, and a /review a user ran in a normal chat: same id shape.
const reviewer = "review-896e4353242dd0e5f08d26c6f1c7bdfa66086d32a4cba81431fe0a67c59e737e";
const chatReview = "review-0f3a7c1e9b2d4c6a8e0f1a3b5c7d9e1f2a4b6c8d0e2f4a6b8c0d2e4f6a8b0c2d";
const rollouts = mkdtempSync(join(tmpdir(), "goal-run-sessions-"));
afterAll(() => rmSync(rollouts, { recursive: true, force: true }));
/** A rollout whose first line is the session_meta Core writes (fields as on disk). */
const rollout = (sessionId: string, parentRunId?: string): string => {
  const path = join(rollouts, `rollout-${sessionId}.jsonl`);
  const meta = { timestamp: time, type: "session_meta", payload: {
    id: sessionId, timestamp: time, cwd: project, originator: "agenc-review-delegate", agencVersion: "0.1.0",
    ...(parentRunId !== undefined ? { admissionOwner: { workspaceId: "/fixture/agenc/projects/p", runId: sessionId, parentRunId } } : {}),
  } };
  writeFileSync(path, `${JSON.stringify(meta)}\n{"type":"event_msg","payload":{}}\n`);
  return path;
};
const recovered = (sessionId: string, cwd: string, rolloutPath?: string): JsonObject => ({
  sessionId, agentId: "agent_default", status: "waiting", createdAt: time, cwd,
  metadata: { model: "deepseek-flash", modelProvider: "deepseek", recovered: true, ...(rolloutPath !== undefined ? { rolloutPath } : {}) },
});
/** The chat the Goal was sent from, as Core lists a live one. */
const liveChat: JsonObject = {
  sessionId: "session_fd8d0aae-982b-4daf-a146-f33c469e1aed", agentId: chat, status: "idle", createdAt: time, cwd: project,
  metadata: { model: "deepseek-flash", provider: "deepseek", permissionMode: "default", source: "agent.start" },
};
/** Marked sessions by id, as the store holds them. */
const marks = (sessions: readonly SessionInfo[]): Record<string, boolean> =>
  Object.fromEntries(sessions.map((session) => [session.sessionId, session.goalRunSession === true]));
/** The sidebar's main list, with the options App.tsx passes. */
const sidebar = (sessions: readonly SessionInfo[]): string[] => sessions.filter((session) =>
  sessionRowIsVisible(undefined, {
    showAllSessions: true, isMine: false,
    isChild: session.parentThreadId !== undefined, isGoalRunSession: session.goalRunSession === true,
  })).map((session) => session.sessionId);
let bridge: DaemonBridge;

beforeEach(async () => {
  vi.resetAllMocks(); mocks.connectOptions = []; mocks.sessions = [];
  mocks.request.mockImplementation(async (method: string) => {
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: structuredClone(mocks.sessions) };
    if (method === "session.snapshot" || method === "session.applyConfig") return {};
    throw new Error(`Unexpected RPC ${method}`);
  });
  mocks.connect.mockImplementation(async (options: (typeof mocks.connectOptions)[number]) => {
    mocks.connectOptions.push(options);
    return {
      request: mocks.request, close: async () => {}, listAgents: async () => ({ agents: [] }), onNotification: () => () => {},
      onSessionNotification: () => () => {}, stopAgent: async () => {},
    };
  });
  bridge = new DaemonBridge(); bridge.setPush(() => {});
  await bridge.start();
});
afterEach(async () => { await bridge.stop(); });

describe("a Goal run's own sessions", () => {
  it("stay in the store, marked, and the sidebar leaves them out; the chat and the user's other sessions are listed", async () => {
    mocks.sessions = [
      liveChat,
      // Exactly what Core listed for run wf-1420ce58 on 2026-09-25.
      { ...recovered(run, project), metadata: { source: "cli_main", model: "deepseek-flash", modelProvider: "deepseek", recovered: true } },
      recovered("528660b7-c20e-4587-b66b-1b9506e8496d", worktree),
      recovered("ad98f461-8c73-4d8b-a78d-a27087dc4325", worktree),
      recovered("de058e72-dada-435a-a497-337fe6feeec8", worktree),
      // The reviewer works in the project folder, not the worktree: only its
      // admission owner says it is the run's.
      recovered(reviewer, project, rollout(reviewer, run)),
      // Look-alikes that are the user's: a folder named wf-..., and an isolated
      // session's own worktree, which is not a Goal run's.
      recovered("conv-notes", "/fixture/wf-notes"),
      recovered("conv-isolated", `${project}/.agenc-worktrees/fix-login`),
    ];
    await bridge.refresh();
    expect(marks(bridge.snapshot.sessions)).toEqual({
      [chat]: false,
      [run]: true,
      "528660b7-c20e-4587-b66b-1b9506e8496d": true,
      "ad98f461-8c73-4d8b-a78d-a27087dc4325": true,
      "de058e72-dada-435a-a497-337fe6feeec8": true,
      [reviewer]: true,
      "conv-notes": false,
      "conv-isolated": false,
    });
    expect(sidebar(bridge.snapshot.sessions)).toEqual([chat, "conv-notes", "conv-isolated"]);
  });

  it("leave a /review child session of a normal chat listed", async () => {
    mocks.sessions = [
      liveChat,
      // A chat's /review: Core records the chat as its admission owner.
      recovered(chatReview, project, rollout(chatReview, chat)),
      // A review delegate whose rollout names no owner, or cannot be read.
      recovered(`review-${"1".repeat(64)}`, project, rollout(`review-${"1".repeat(64)}`)),
      recovered(`review-${"2".repeat(64)}`, project),
    ];
    await bridge.refresh();
    expect(marks(bridge.snapshot.sessions)).toEqual({
      [chat]: false, [chatReview]: false, [`review-${"1".repeat(64)}`]: false, [`review-${"2".repeat(64)}`]: false,
    });
    expect(sidebar(bridge.snapshot.sessions)).toEqual([chat, chatReview, `review-${"1".repeat(64)}`, `review-${"2".repeat(64)}`]);
  });

  it("mark the reviewer once its rollout can be read", async () => {
    const path = join(rollouts, "rollout-late-reviewer.jsonl");
    mocks.sessions = [liveChat, recovered(reviewer, project, path)];
    await bridge.refresh();
    expect(marks(bridge.snapshot.sessions)[reviewer]).toBe(false);
    writeFileSync(path, readFileSync(rollout(reviewer, run)));
    await bridge.refresh();
    expect(marks(bridge.snapshot.sessions)[reviewer]).toBe(true);
  });
});

describe("the sidebar", () => {
  it("never lists a Goal run's session, in any view or in Archived", () => {
    for (const options of [
      { showAllSessions: true, isMine: false },
      { showAllSessions: false, isMine: true },
    ]) {
      expect(sessionRowIsVisible({ title: "Opened once" }, { ...options, isGoalRunSession: true })).toBe(false);
      expect(sessionRowIsVisible({ title: "Opened once" }, { ...options, isGoalRunSession: false })).toBe(true);
    }
    expect(archivedSessionRowIsVisible({ archived: true }, { isGoalRunSession: true })).toBe(false);
    expect(archivedSessionRowIsVisible({ archived: true }, { isGoalRunSession: false })).toBe(true);
  });
});

describe("isGoalRunSession", () => {
  it.each([
    [run, project, undefined, true],
    ["WF-1420CE58-8CF6-4AB3-A06D-5BBBD07934F9", project, undefined, true],
    [reviewer, project, run, true],
    [reviewer, project, chat, false],
    [reviewer, project, undefined, false],
    ["528660b7-c20e-4587-b66b-1b9506e8496d", worktree, undefined, true],
    ["528660b7-c20e-4587-b66b-1b9506e8496d", `${worktree}/src`, undefined, true],
    ["528660b7-c20e-4587-b66b-1b9506e8496d", "C:\\Users\\ada\\app\\.agenc-worktrees\\m5-wf1420ce588c", undefined, true],
    [chat, project, undefined, false],
    [chat, project, run, false],
    ["wf-notes", project, undefined, false],
    ["review-draft", project, run, false],
    ["conv-isolated", `${project}/.agenc-worktrees/fix-login`, undefined, false],
    ["conv-x", "/fixture/m5-wf1420ce588c", undefined, false],
  ])("%s in %s owned by %s -> %s", (sessionId, cwd, parentRunId, expected) => {
    expect(isGoalRunSession({ sessionId, cwd, parentRunId })).toBe(expected);
  });
});

describe("rolloutParentRunId", () => {
  it("reads the admission owner from the session_meta line", async () => {
    await expect(rolloutParentRunId({ rolloutPath: rollout(reviewer, run) })).resolves.toBe(run);
    await expect(rolloutParentRunId({ canonicalRolloutPath: rollout(chatReview, chat) })).resolves.toBe(chat);
    await expect(rolloutParentRunId({ rolloutPath: rollout("review-none") })).resolves.toBeNull();
  });

  it("says unknown, so it is asked again, while the first line cannot be read", async () => {
    await expect(rolloutParentRunId({})).resolves.toBeUndefined();
    await expect(rolloutParentRunId({ rolloutPath: join(rollouts, "missing.jsonl") })).resolves.toBeUndefined();
    const partial = join(rollouts, "partial.jsonl");
    writeFileSync(partial, '{"type":"session_meta","payload":{"admissionOwner":');
    await expect(rolloutParentRunId({ rolloutPath: partial })).resolves.toBeUndefined();
  });

  it("says no owner for a first line that is not session_meta", async () => {
    const other = join(rollouts, "other.jsonl");
    writeFileSync(other, `${JSON.stringify({ type: "event_msg", payload: { admissionOwner: { parentRunId: run } } })}\n`);
    await expect(rolloutParentRunId({ rolloutPath: other })).resolves.toBeNull();
  });
});
