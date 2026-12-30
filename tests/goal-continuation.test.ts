import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { assertCorePermission } from "../src/shared/sessionPermission.js";
import { supportsGoalContinuation, supportsGoalLightMode } from "../src/shared/goalControls.js";
import type { GoalApplyTarget } from "../src/renderer/src/sessionProjection.js";
import type { GoalContinuationDraft } from "../src/renderer/src/goalContinuation.js";
import { continuationStorageKey, goalContinuationError, prepareGoalContinuation, readPendingGoalContinuation } from "../src/renderer/src/goalContinuation.js";
import { GoalContinueForm } from "../src/renderer/src/components/GoalContinue.js";
import type { GoalRunStatus, GoalRunRequest } from "../src/shared/types.js";

const sourceRunId = "wf-1420ce58-8cf6-4ab3-a06d-5bbbd07934f9";
const target = { runId: sourceRunId, commit: "a".repeat(40), cwd: "/original/repo" };
const draft = { goal: "Add CSV export with quoted-field tests", maxCostUsd: "2.5", maxHours: "0.5" };
const capabilities = { "daemon.methods": { "run.start": true }, "workflow.continuation.v1": true };

describe("explicit Goal continuation", () => {
  it("requires a negotiated additive capability and actual start service", () => {
    expect(supportsGoalContinuation("1.25.0", capabilities)).toBe(true);
    for (const version of [null, "1.24.0", "bad"]) expect(supportsGoalContinuation(version, capabilities)).toBe(false);
    for (const value of [{}, { "daemon.methods": { "run.start": true } }, { "workflow.continuation.v1": true }])
      expect(supportsGoalContinuation("1.25.0", value)).toBe(false);
  });

  it("requires fresh explicit bounds and creates a fixed deadline without default allowances", () => {
    const input = { target, sessionId: "chat", draft, requestId: "request-1", now: 1_000_000, model: { provider: "deepseek", model: "default" }, verification: [] };
    const pending = prepareGoalContinuation(input);
    expect(pending.request).toMatchObject({ continuation: { sourceRunId, requestId: "request-1" }, goal: draft.goal, maxCostUsd: 2.5, deadlineAt: new Date(2_800_000).toISOString(), verification: [] });
    expect(pending.request).not.toHaveProperty("model");
    expect(pending.request).not.toHaveProperty("envOverrides");
    for (const invalid of [{ ...draft, goal: " " }, { ...draft, maxCostUsd: "" }, { ...draft, maxCostUsd: "0" }, { ...draft, maxHours: "" }, { ...draft, maxHours: "Infinity" }])
      expect(() => prepareGoalContinuation({ ...input, draft: invalid })).toThrow();
    expect(readPendingGoalContinuation(sourceRunId, { getItem: () => JSON.stringify(pending) })).toEqual(pending);
  });

  it("reviews the source and unknown cost with empty inputs before a new request", () => {
    const html = renderToStaticMarkup(createElement(GoalContinueForm, {
      source: { runId: sourceRunId, status: "completed", terminal: true, tokens: 100, steps: [], costUnknown: "unavailable",
        completedResult: { headCommit: target.commit, baseCommit: "b".repeat(40), specDigest: "digest", cumulativeCostUsd: null } },
      pending: null, draft: { goal: "", maxCostUsd: "", maxHours: "" }, busy: false, error: null,
      onDraft: vi.fn(), onSubmit: vi.fn(), onClose: vi.fn(),
    }));
    expect(html).toContain(target.commit);
    expect(html).toContain("Cost unavailable");
    expect(html).toContain("Additional cost limit (USD)");
    expect(html).toContain("Time limit (hours)");
    expect(html).toContain("Start continuation");
    expect(html).not.toContain('value="20"');
    expect(html).not.toContain('value="3"');
    expect(html).not.toContain("$0.00");
  });

  it.each(["failed", "cancelled", "running", "stopped"])("does not offer a continuation for a %s source", status => {
    const html = renderToStaticMarkup(createElement(GoalContinueForm, {
      source: { runId: sourceRunId, status, terminal: status !== "running", tokens: 0, steps: [],
        completedResult: { headCommit: target.commit, baseCommit: "b".repeat(40), specDigest: "digest", cumulativeCostUsd: null } },
      pending: null, draft, busy: false, error: "Only a completed Goal can be continued.",
      onDraft: vi.fn(), onSubmit: vi.fn(), onClose: vi.fn(),
    }));
    expect(html).not.toContain("Start continuation");
    expect(html).not.toContain("<input");
  });
});

const app = ts.createSourceFile("App.tsx", readFileSync(new URL("../src/renderer/src/App.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let startSource = "";
function collect(node: ts.Node): void {
  if (ts.isVariableDeclaration(node) && node.name.getText(app) === "continueGoalRun") startSource = node.initializer!.getText(app);
  ts.forEachChild(node, collect);
}
collect(app);
function harness() {
  const data = new Map<string, string>();
  const localStorage = { getItem: (key: string) => data.get(key) ?? null, setItem: vi.fn((key: string, value: string) => { data.set(key, value); }), removeItem: (key: string) => data.delete(key) };
  const goalStart = vi.fn(async (_request: GoalRunRequest) => ({ runId: "wf-new" }));
  const goalRunRef: { current: GoalRunStatus | null } = { current: null };
  const goalStartPendingRef = { current: false };
  const goalSessionRef = { current: null as string | null };
  const goalCwdRef = { current: null as string | null };
  const goalStartModel = vi.fn(() => ({ model: "deepseek-chat", provider: "deepseek" }));
  const narrateGoal = vi.fn();
  const setSessionNotice = vi.fn();
  let id = 0;
  const context = { remote: null, stateRef: { current: { snapshot: { goalContinuationAvailable: true, sessions: [] } } },
    settingsRef: { current: {} }, persistedSessionMetaRef: { current: {} }, sessionMetaRef: { current: {} }, sessionPermission: "default",
    goalRunRef, goalStartPendingRef, goalSessionRef, goalCwdRef, goalStartModel,
    prepareGoalContinuation, readPendingGoalContinuation, continuationStorageKey, goalContinuationError,
    goalNoticeGenerationRef: { current: 0 }, uid: () => `request-${++id}`, trustForBypass: vi.fn(async () => {}),
    changeSessionMeta: vi.fn(), setModesBySession: vi.fn(), narrateGoal, setGoalStartedAt: vi.fn(), setGoalStatusWarning: vi.fn(), setSessionNotice,
    setGoalRun: (value: GoalRunStatus) => { goalRunRef.current = value; }, GOAL_RUN_KEY: "tracked-goal",
    window: { localStorage, agenc: { goalStart, goalContext: async () => ({ root: target.cwd }) } },
  };
  const start = runInNewContext(ts.transpileModule(`const start = ${startSource}; start;`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText, context) as
    (sessionId: string, target: GoalApplyTarget, draft: GoalContinuationDraft) => Promise<void>;
  return { start, data, localStorage, goalStart, goalRunRef, goalStartPendingRef, goalStartModel, goalSessionRef, goalCwdRef, narrateGoal, setSessionNotice };
}

it("retries the same persisted request and keeps the result in its original chat", async () => {
  const h = harness();
  h.goalStart.mockRejectedValueOnce(new Error("connection closed"));
  await expect(h.start("original-chat", target, draft)).rejects.toThrow("Retry the same request");
  const first = h.goalStart.mock.calls[0]![0];
  expect(h.data.has(continuationStorageKey(sourceRunId))).toBe(true);
  h.goalStartModel.mockReturnValue({ provider: "other", model: "other-model" });
  await h.start("original-chat", target, { ...draft, goal: "Changed but not authorized as a new request" });
  expect(h.goalStart.mock.calls[1]![0]).toEqual(first);
  expect(h.goalStartModel).toHaveBeenCalledTimes(1);
  expect(h.goalSessionRef.current).toBe("original-chat");
  expect(h.goalCwdRef.current).toBe(target.cwd);
  expect(h.narrateGoal).toHaveBeenCalledWith("original-chat", [expect.objectContaining({ text: draft.goal })]);
  expect(h.data.has(continuationStorageKey(sourceRunId))).toBe(false);
});

it("blocks duplicate admissions and refuses to dispatch when the request cannot be saved", async () => {
  const h = harness();
  h.goalStartPendingRef.current = true;
  await expect(h.start("chat", target, draft)).rejects.toThrow("already starting");
  expect(h.goalStart).not.toHaveBeenCalled();
  h.goalStartPendingRef.current = false;
  h.localStorage.setItem.mockImplementationOnce(() => { throw new Error("disk full"); });
  await expect(h.start("chat", target, draft)).rejects.toThrow("could not be saved");
  expect(h.goalStart).not.toHaveBeenCalled();
  expect(h.goalStartPendingRef.current).toBe(false);
});

it("keeps an accepted run tracked when saving its tracking pointer fails", async () => {
  const h = harness();
  h.localStorage.setItem.mockImplementationOnce((key, value) => { h.data.set(key, value); }).mockImplementationOnce(() => { throw new Error("disk full"); });
  await h.start("chat", target, draft);
  expect(h.goalRunRef.current?.runId).toBe("wf-new");
  expect(h.data.has(continuationStorageKey(sourceRunId))).toBe(true);
  expect(h.setSessionNotice).toHaveBeenCalledWith(expect.objectContaining({ text: expect.stringContaining("continuation is running") }));
});

it("passes continuation through the actual bridge with fresh in-memory credentials and a capability gate", async () => {
  const file = ts.createSourceFile("daemon.ts", readFileSync(new URL("../src/main/daemon.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
  let method = "";
  function find(node: ts.Node): void { if (ts.isMethodDeclaration(node) && node.name.getText(file) === "runStart") method = node.getText(file); ts.forEachChild(node, find); }
  find(file);
  const request = vi.fn(async () => ({ runId: "wf-new" }));
  const client = { negotiatedProtocolVersion: "1.25.0", serverCapabilities: capabilities, request };
  const code = ts.transpileModule(`class Bridge { #nonterminalGoalRuns = new Set(); #requireClient() { return client; } ${method} } new Bridge();`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const requireOrdinaryChat = vi.fn((id?: string) => { if (id === "talks-with-others") throw new Error("no goal in this chat"); });
  const inherit = vi.fn();
  const bridge = runInNewContext(code, { client, requireOrdinaryChat, chatWallet: { inherit }, assertCorePermission, supportsGoalContinuation, supportsGoalLightMode, supportsCredentialEnvironment: () => true,
    goalProviderEnvOverrides: () => ({ TEST_CREDENTIAL: "test-only" }), providerAuthEnvOverrides: () => ({}), process: { env: {}, platform: "win32" }, decryptProviderKeys: () => ({}), listProviderKeys: () => [], DAEMON_METHOD: { runStart: "run.start" } }) as { runStart: (request: unknown) => Promise<unknown> };
  const pending = prepareGoalContinuation({ target, sessionId: "chat", draft, requestId: "request-1", now: Date.now(), model: { provider: "deepseek" }, verification: [] });
  await expect(bridge.runStart({ ...pending.request, permissionMode: "bypassPermissions" })).rejects.toThrow("Windows commands require isolation");
  await expect(bridge.runStart({ ...pending.request, chatSessionId: "talks-with-others" })).rejects.toThrow("no goal in this chat");
  expect(request).not.toHaveBeenCalled();
  await bridge.runStart(pending.request);
  expect(inherit.mock.calls).toEqual([[pending.request.chatSessionId, "wf-new"], [pending.request.continuation!.sourceRunId, "wf-new"]]);
  expect(request).toHaveBeenCalledWith("run.start", expect.objectContaining({ continuation: pending.request.continuation, maxCostUsd: 2.5, deadlineAt: pending.request.deadlineAt, envOverrides: { TEST_CREDENTIAL: "test-only" }, requiredVerification: [] }));
  client.serverCapabilities = {} as typeof capabilities;
  await expect(bridge.runStart(pending.request)).rejects.toThrow("updated AgenC Core");
  expect(request).toHaveBeenCalledTimes(1);
});
