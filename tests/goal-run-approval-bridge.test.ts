import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IpcEvent, PendingPermission } from "../src/shared/types.js";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";
import { goalChildStep } from "../src/main/goalApprovals.js";

// A Goal run's children ask for approval through the run: Core holds the
// request on the workflow's own session and lists it on `run.status`, and
// `tool.approve` with the run id answers it. In the default permission mode
// the implement step asks before its first command, and before this fix the
// app dropped the listing: nothing was shown, nothing answered, and the run
// sat at "making the change" until its deadline (2026-09-25, run
// wf-9caea2de, implement child f2571796). No Electron process, real daemon
// or model is involved: the daemon is a fixture.
const mocks = vi.hoisted(() => ({
  request: vi.fn(), connect: vi.fn(),
  connectOptions: [] as { onDisconnect?: (error?: Error) => void }[],
  status: undefined as JsonObject | undefined,
  result: undefined as JsonObject | undefined,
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
import { DaemonBridge } from "../src/main/daemon.js";

const runId = "wf-9caea2de-7fdd-4596-bf7b-425bf0a6a4f2";
const implementChild = "f2571796-678f-40cf-965a-7ff8c359d2ca";
const verifyChild = "0c1d2e3f-verify-child";
const chat = "conv-goal-chat";
const otherChat = "conv-other-chat";
const time = "2026-09-25T16:43:22.000Z";
let bridge: DaemonBridge;
let events: IpcEvent[];

function implementRequest(requestId = "child-approval:4f1a:event:151"): JsonObject {
  return {
    ownerRunId: runId, sessionId: implementChild, requestId, toolName: "exec_command",
    turnId: `sub-${implementChild}-0`, sourceAgentPath: "/root/wf_9caea2de_7fdd_4596_bf7b_425bf0a6a4f2_implement_1",
    input: { cmd: "pwd && git rev-parse --show-toplevel && ls public test" },
    reason: "Permission required to use exec_command",
  };
}
function verifyRequest(requestId = "child-approval:77c0:event:9"): JsonObject {
  return {
    ownerRunId: runId, sessionId: verifyChild, requestId, toolName: "exec_command",
    turnId: `sub-${verifyChild}-0`, sourceAgentPath: "/root/wf_9caea2de_7fdd_4596_bf7b_425bf0a6a4f2_verify_agent_1",
    input: { cmd: "npm test" }, reason: "Permission required to use exec_command",
  };
}
function running(stage: string, pendingRequests: readonly JsonObject[]): JsonObject {
  return {
    runId, status: "running", terminal: false, statusSource: "agent_run",
    durableRun: { objective: "Add a login page with email and password checks.", status: "running", startedAt: time, lastActiveAt: time },
    admission: { actualCostUsd: 0.07, usedTokens: 35_842 },
    workflow: { steps: [
      { stepId: "workflow.plan", stage: "workflow.plan", status: "committed", attempts: 1 },
      { stepId: stage, stage, status: "running", attempts: 1 },
    ] },
    pendingRequests: [...pendingRequests],
  };
}
function finished(): JsonObject {
  return { runId, status: "cancelled", terminal: true, statusSource: "run_terminal_result",
    admission: {}, workflow: { steps: [], stopReason: "workflow cancelled during implement" }, pendingRequests: [] };
}
function cards(): PendingPermission[] {
  return events.filter((event): event is Extract<IpcEvent, { kind: "permission-request" }> => event.kind === "permission-request")
    .map(event => event.permission);
}
function resolved(): string[] {
  return events.filter((event): event is Extract<IpcEvent, { kind: "permission-resolved" }> => event.kind === "permission-resolved")
    .map(event => event.pendingId);
}
const rpcs = (method: string) => mocks.request.mock.calls.filter(([name]) => name === method).map(([, params]) => params as JsonObject);

beforeEach(async () => {
  vi.resetAllMocks(); events = []; mocks.connectOptions = []; mocks.status = undefined; mocks.result = undefined;
  mocks.heldStatus = undefined; mocks.approveError = undefined;
  mocks.request.mockImplementation(async (method: string) => {
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: [] };
    if (method === "run.status") {
      const held = mocks.heldStatus;
      mocks.heldStatus = undefined;
      return held !== undefined ? await held : structuredClone(mocks.status);
    }
    if (method === "run.result") return structuredClone(mocks.result ?? { runId, output: { available: false } });
    if (method === "tool.approve") {
      if (mocks.approveError !== undefined) throw mocks.approveError;
      return { decision: "approved" };
    }
    if (method === "tool.deny") return { decision: "denied" };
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
  bridge = new DaemonBridge(); bridge.setPush(event => events.push(event));
  await bridge.start();
});
afterEach(async () => { await bridge.stop(); });

describe("Goal run approvals", () => {
  it("shows a default-mode run's blocked implement step in the run's chat and answers the run, for the rest of the run", async () => {
    mocks.status = running("workflow.implement", [implementRequest()]);
    const status = await bridge.runStatus(runId, chat);
    expect(status).toMatchObject({ runId, terminal: false, pendingApprovals: 1 });
    expect(cards()).toEqual([expect.objectContaining({
      sessionId: chat, requestId: "child-approval:4f1a:event:151", toolName: "exec_command",
      input: { cmd: "pwd && git rev-parse --show-toplevel && ls public test" },
      turnId: `sub-${implementChild}-0`,
      goalRun: { runId, step: "implement" },
      subAgent: expect.objectContaining({ sessionId: implementChild }),
    })]);
    // Nothing goes back to the daemon until the user answers.
    expect(rpcs("tool.approve")).toEqual([]);

    // Answered "Allow for this run": the run holds the request, so the run is named.
    expect(bridge.respondPermission(cards()[0]!.pendingId, { behavior: "allow", scope: "session" })).toBe(true);
    await vi.waitFor(() => expect(rpcs("tool.approve")).toEqual([
      { sessionId: runId, requestId: "child-approval:4f1a:event:151", scope: "session" },
    ]));
    expect(rpcs("tool.approve")[0]).not.toHaveProperty("sessionId", chat);

    // A read that crossed the answer still lists it: no second card.
    await bridge.runStatus(runId, chat);
    expect(cards()).toHaveLength(1);

    // Core released it, the step went on and the verify step asked in turn.
    mocks.status = running("workflow.verify", [verifyRequest()]);
    expect((await bridge.runStatus(runId, chat)).pendingApprovals).toBe(1);
    expect(cards()).toHaveLength(2);
    expect(cards()[1]).toMatchObject({ sessionId: chat, goalRun: { runId, step: "verify" }, input: { cmd: "npm test" } });
    expect(bridge.respondPermission(cards()[1]!.pendingId, { behavior: "allow", scope: "once" })).toBe(true);
    await vi.waitFor(() => expect(rpcs("tool.approve")).toHaveLength(2));
    expect(rpcs("tool.approve")[1]).toEqual({ sessionId: runId, requestId: "child-approval:77c0:event:9", scope: "once" });

    mocks.status = running("workflow.review", []);
    expect((await bridge.runStatus(runId, chat)).pendingApprovals).toBeUndefined();
  });

  it("denies through the run, and retires a card Core stopped holding or a run that ended", async () => {
    mocks.status = running("workflow.implement", [implementRequest(), verifyRequest("child-approval:nested:event:3")]);
    await bridge.runStatus(runId, chat);
    expect(cards()).toHaveLength(2);
    expect(bridge.respondPermission(cards()[0]!.pendingId, { behavior: "deny", reason: "denied in AgenC Desktop" })).toBe(true);
    await vi.waitFor(() => expect(rpcs("tool.deny")).toEqual([
      { sessionId: runId, requestId: "child-approval:4f1a:event:151", reason: "denied in AgenC Desktop" },
    ]));

    // The other request was answered elsewhere (the TUI's workflow panel).
    mocks.status = running("workflow.implement", [implementRequest()]);
    await bridge.runStatus(runId, chat);
    expect(resolved()).toContain(cards()[1]!.pendingId);
    expect(bridge.snapshot.pendingPermissions).toEqual([]);

    // A new request, then the run ends with it unanswered: the card goes too.
    mocks.status = running("workflow.implement", [implementRequest("child-approval:4f1a:event:170")]);
    await bridge.runStatus(runId, chat);
    const last = cards().at(-1)!;
    expect(last.requestId).toBe("child-approval:4f1a:event:170");
    mocks.status = finished();
    const ended = await bridge.runStatus(runId, chat);
    expect(ended.terminal).toBe(true);
    expect(resolved()).toContain(last.pendingId);
    expect(bridge.snapshot.pendingPermissions).toEqual([]);
    expect(bridge.respondPermission(last.pendingId, { behavior: "allow", scope: "once" })).toBe(false);
  });

  it("ignores an older status reply that lands after a newer one", async () => {
    let releaseOld: ((value: JsonObject) => void) | undefined;
    mocks.heldStatus = new Promise<JsonObject>(resolve => { releaseOld = resolve; });
    const stale = bridge.runStatus(runId, chat);
    mocks.status = finished();
    await bridge.runStatus(runId, chat);
    releaseOld!(running("workflow.implement", [implementRequest()]));
    await stale;
    expect(cards()).toEqual([]);
  });

  it("raises nothing without the run's chat, and shows the card only in that chat", async () => {
    mocks.status = running("workflow.implement", [implementRequest()]);
    expect((await bridge.runStatus(runId)).pendingApprovals).toBe(1);
    expect(cards()).toEqual([]);
    await bridge.runStatus(runId, chat);
    expect(cards().map(card => card.sessionId)).toEqual([chat]);
    expect(cards().map(card => card.sessionId)).not.toContain(otherChat);
  });

  it("offers the card again when the answer could not be delivered", async () => {
    mocks.status = running("workflow.implement", [implementRequest()]);
    await bridge.runStatus(runId, chat);
    mocks.approveError = new Error("request timed out");
    expect(bridge.respondPermission(cards()[0]!.pendingId, { behavior: "allow", scope: "once" })).toBe(true);
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    expect(cards()[1]).toMatchObject({ requestId: "child-approval:4f1a:event:151", responseError: "request timed out", goalRun: { runId } });
    mocks.approveError = undefined;
    expect(bridge.respondPermission(cards()[1]!.pendingId, { behavior: "allow", scope: "once" })).toBe(true);
    await vi.waitFor(() => expect(rpcs("tool.approve")).toHaveLength(2));

    // A request Core no longer holds is not offered again.
    mocks.status = running("workflow.implement", [implementRequest("child-approval:4f1a:event:180")]);
    await bridge.runStatus(runId, chat);
    mocks.approveError = new Error("AgenC daemon tool request is not pending: child-approval:4f1a:event:180");
    expect(bridge.respondPermission(cards()[2]!.pendingId, { behavior: "allow", scope: "once" })).toBe(true);
    await vi.waitFor(() => expect(rpcs("tool.approve")).toHaveLength(3));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(cards()).toHaveLength(3);
  });

  it("brings an unanswered card back after the daemon connection drops", async () => {
    mocks.status = running("workflow.implement", [implementRequest()]);
    await bridge.runStatus(runId, chat);
    const first = cards()[0]!;
    mocks.connectOptions[0]!.onDisconnect!(new Error("socket closed"));
    await vi.waitFor(() => expect(resolved()).toContain(first.pendingId));
    await vi.waitFor(() => expect(bridge.snapshot.status).toBe("disconnected"));
    await vi.waitFor(() => expect(bridge.snapshot.status).toBe("connected"), { timeout: 12_000 });
    await bridge.runStatus(runId, chat);
    expect(cards()).toHaveLength(2);
    expect(cards()[1]).toMatchObject({ requestId: first.requestId, sessionId: chat, goalRun: { runId, step: "implement" } });
    expect(bridge.respondPermission(cards()[1]!.pendingId, { behavior: "allow", scope: "once" })).toBe(true);
    await vi.waitFor(() => expect(rpcs("tool.approve")).toEqual([
      { sessionId: runId, requestId: first.requestId, scope: "once" },
    ]));
  }, 20_000);
});

describe("Goal step names", () => {
  it("reads the step from the child's agent path, a nested child's too, else from the running stage", () => {
    const path = "/root/wf_9caea2de_7fdd_4596_bf7b_425bf0a6a4f2";
    expect(goalChildStep(runId, `${path}_implement_1`, undefined)).toBe("implement");
    expect(goalChildStep(runId, `${path}_plan_2`, undefined)).toBe("plan");
    expect(goalChildStep(runId, `${path}_verify_agent_1`, undefined)).toBe("verify");
    expect(goalChildStep(runId, `${path}_implement_2/explorer`, undefined)).toBe("implement");
    expect(goalChildStep(runId, "/root/someone_else", "workflow.verify")).toBe("verify");
    expect(goalChildStep(runId, undefined, undefined)).toBeUndefined();
  });
});


it("retries a terminal status when its result read fails instead of losing the handoff", async () => {
  mocks.status = { ...finished(), status: "completed" };
  const request = mocks.request.getMockImplementation()!;
  let unavailable = true;
  mocks.request.mockImplementation(async (method: string, ...args: unknown[]) => {
    if (method === "run.result") {
      if (unavailable) throw new Error("connection closed while reading result");
      return { runId, output: { available: true, finalMessage: `verified change completed at ${"a".repeat(40)}` } };
    }
    return request(method, ...args);
  });
  await expect(bridge.runStatus(runId, chat)).rejects.toThrow("connection closed");
  unavailable = false;
  expect(await bridge.runStatus(runId, chat)).toMatchObject({ terminal: true,
    finalMessage: `verified change completed at ${"a".repeat(40)}` });
});

it("reports a worker storage stop without inventing a durable result or retaining stale approvals", async () => {
  mocks.status = running("workflow.implement", [implementRequest()]);
  await bridge.runStatus(runId, chat);
  const card = cards()[0]!;
  const previous = running("workflow.implement", [implementRequest()]);
  mocks.status = { ...previous, status: "stopped", statusSource: "runtime_observation",
    admission: { actualCostUsd: 0.01, costEstimated: true, usedTokens: 1 },
    workflow: { ...(previous.workflow as JsonObject), runtimeFailure: {
      state: "stopped", reason: "terminal_persistence_failed", observedAt: time,
      message: "Goal stopped, but its final status could not be saved.",
      worktree: { path: process.cwd(), branch: "goal-retained" },
      usage: { inputTokens: 200, outputTokens: 100, totalTokens: 300, costUsd: 0.17 },
    } },
  };
  const stopped = await bridge.runStatus(runId, chat);
  expect(stopped).toMatchObject({ status: "stopped", terminal: false, costUsd: 0.17, tokens: 300,
    runtimeFailure: { state: "stopped", reason: "terminal_persistence_failed" },
    recovery: { worktreePath: process.cwd(), branch: "goal-retained" },
  });
  expect(stopped.costEstimated).toBeUndefined();
  expect(stopped.controlsAvailable).toBeUndefined();
  expect(stopped.finalMessage).toBeUndefined();
  expect(stopped.pendingApprovals).toBeUndefined();
  expect(resolved()).toContain(card.pendingId);
  expect(bridge.hasNonterminalGoalRuns).toBe(true);
  expect(rpcs("run.result")).toEqual([]);
  mocks.status = running("workflow.verify", [verifyRequest()]);
  expect((await bridge.runStatus(runId, chat)).pendingApprovals).toBe(1);
});


it("preserves terminal spend when the status has no admission accounting", async () => {
  mocks.status = { ...finished(), admission: undefined };
  mocks.result = { runId, output: { available: true, finalMessage: "Stopped after verification.",
    usage: { inputTokens: 200, outputTokens: 100, totalTokens: 300, costUsd: 0.0032, costEstimated: true } } };
  const terminal = await bridge.runStatus(runId, chat);
  expect(terminal).toMatchObject({ terminal: true, costUsd: 0.0032, costEstimated: true, tokens: 300, finalMessage: "Stopped after verification." });
  expect(terminal.costUnknown).toBeUndefined();
});

it("exposes a continuation source only after durable completion and preserves estimated series cost", async () => {
  const completedResult = { headCommit: "a".repeat(40), baseCommit: "b".repeat(40), specDigest: "c".repeat(64), cumulativeCostUsd: 0.004, cumulativeCostEstimated: true };
  const continuationOf = { sourceRunId: "wf-source", sourceHeadCommit: "d".repeat(40), previousCostUsd: null, previousCostEstimated: true };
  for (const status of ["failed", "cancelled", "stopped", "running"]) {
    mocks.status = { ...finished(), status, terminal: status === "failed" || status === "cancelled", workflow: { steps: [], completedResult, continuationOf } };
    expect((await bridge.runStatus(runId)).completedResult).toBeUndefined();
  }
  mocks.status = { ...finished(), status: "completed", terminal: true, workflow: { steps: [], completedResult, continuationOf } };
  expect(await bridge.runStatus(runId)).toMatchObject({ completedResult, continuationOf });
});
