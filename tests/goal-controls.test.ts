import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { supportsGoalControls } from "../src/shared/goalControls.js";
import type { GoalRunControl, GoalRunStatus } from "../src/shared/types.js";
import { readGoalFrozenProvider } from "../src/main/goalRunDetails.js";

vi.mock("react-dom", async original => ({ ...await original<typeof import("react-dom")>(), createPortal: (node: ReactNode) => node }));
import { GoalStageLine } from "../src/renderer/src/components/GoalStageLine.js";
afterEach(() => vi.unstubAllGlobals());
const capabilities = { "daemon.methods": { "run.pause": true, "run.resume": true } };
const runId = "wf-1420ce58-8cf6-4ab3-a06d-5bbbd07934f9";

describe("Goal control capability", () => {
  it("requires both negotiated version and actual installed methods", () => {
    expect(supportsGoalControls("1.23.0", capabilities)).toBe(true);
    for (const version of [undefined, null, "bad", "1.22.0"]) expect(supportsGoalControls(version, capabilities)).toBe(false);
    for (const value of [undefined, {}, { "daemon.methods": ["run.pause", "run.resume"] }, { "daemon.methods": { "run.pause": true } }])
      expect(supportsGoalControls("1.23.0", value)).toBe(false);
  });
});

const app = ts.createSourceFile("App.tsx", readFileSync(new URL("../src/renderer/src/App.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let changeSource = "";
function collect(node: ts.Node): void {
  if (ts.isVariableDeclaration(node) && node.name.getText(app) === "changeGoalControl") changeSource = node.initializer!.getText(app);
  ts.forEachChild(node, collect);
}
collect(app);
function controlHarness() {
  const goalRunRef: { current: GoalRunStatus } = { current: { runId, status: "running", terminal: false,
    controlsAvailable: true, control: { runId, state: "running" }, costUsd: 0.5, tokens: 100, steps: [] } };
  const goalPause = vi.fn(async (_runId: string, requestId: string): Promise<GoalRunControl> => ({ runId, state: "pause_requested", requestId }));
  const goalResume = vi.fn(async (): Promise<GoalRunControl> => ({ runId, state: "running" }));
  const goalControlPendingRef = { current: null as { runId: string; token: string } | null };
  const goalPauseRequestRef = { current: null as { runId: string; requestId: string } | null };
  const goalStatusGenerationRef = { current: 0 };
  const setSessionNotice = vi.fn();
  const setGoalControlPending = vi.fn();
  let id = 0;
  const change = runInNewContext(ts.transpileModule(`const change = ${changeSource}; change;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText, {
    goalRunRef, goalControlPendingRef, goalPauseRequestRef, goalStatusGenerationRef,
    goalCancelledByUserRef: { current: null }, goalSessionRef: { current: "original-chat" }, activeSessionIdRef: { current: "original-chat" },
    setGoalRun: vi.fn(), setGoalControlPending, setGoalControlRevision: vi.fn(), setSessionNotice, narrateGoal: vi.fn(), uid: () => `request-${++id}`,
    window: { agenc: { goalPause, goalResume } },
  }) as (action: "pause" | "resume") => Promise<void>;
  return { change, goalRunRef, goalPause, goalResume, goalControlPendingRef, goalPauseRequestRef, goalStatusGenerationRef, setSessionNotice, setGoalControlPending };
}

describe("Desktop checkpoint controls", () => {
  it("pauses once and resumes the exact same run and suspension without new bounds", async () => {
    const h = controlHarness();
    await h.change("pause");
    expect(h.goalPause).toHaveBeenCalledExactlyOnceWith(runId, expect.any(String));
    expect(h.goalRunRef.current.control?.state).toBe("pause_requested");
    await h.change("pause");
    expect(h.goalPause).toHaveBeenCalledTimes(1);
    h.goalRunRef.current = { ...h.goalRunRef.current, control: { runId, state: "paused", suspensionId: "suspension-1" } };
    await h.change("resume");
    expect(h.goalResume).toHaveBeenCalledExactlyOnceWith(runId, "suspension-1");
    expect(h.goalRunRef.current.control?.state).toBe("running");
    expect(h.goalRunRef.current.costUsd).toBe(0.5);
    expect(h.goalPauseRequestRef.current).toBeNull();
    expect(h.goalStatusGenerationRef.current).toBeGreaterThan(0);
  });

  it("keeps an idempotent pause key after an uncertain transport failure", async () => {
    const h = controlHarness();
    h.goalPause.mockRejectedValueOnce(new Error("connection closed"));
    await h.change("pause");
    const requestId = h.goalPause.mock.calls[0]![1];
    expect(h.goalRunRef.current.control?.state).toBe("running");
    expect(h.setSessionNotice).toHaveBeenCalledWith(expect.objectContaining({ text: expect.stringContaining("could not pause") }));
    await h.change("pause");
    expect(h.goalPause).toHaveBeenLastCalledWith(runId, requestId);
  });

  it("can pause again after resume commits but its acknowledgement is lost", async () => {
    const h = controlHarness();
    await h.change("pause");
    const firstKey = h.goalPause.mock.calls[0]![1];
    h.goalRunRef.current = { ...h.goalRunRef.current,
      control: { runId, state: "paused", suspensionId: "suspension-1" } };
    h.goalResume.mockRejectedValueOnce(new Error("connection closed after resume"));
    await h.change("resume");
    // The next status poll discovers the committed resume.
    h.goalRunRef.current = { ...h.goalRunRef.current, control: { runId, state: "running" } };
    await h.change("pause");
    expect(h.goalPause).toHaveBeenCalledTimes(2);
    expect(h.goalPause.mock.calls[1]![1]).not.toBe(firstKey);
    expect(h.goalRunRef.current.control?.state).toBe("pause_requested");
  });

  it("refuses duplicate in-flight control actions and ignores a late reply for an old run", async () => {
    const h = controlHarness();
    let resolve!: (value: GoalRunControl) => void;
    h.goalPause.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const pending = h.change("pause");
    await h.change("pause");
    expect(h.goalPause).toHaveBeenCalledTimes(1);
    h.goalRunRef.current = { ...h.goalRunRef.current, runId: "wf-new" };
    resolve({ runId, state: "paused", suspensionId: "old-suspension" });
    await pending;
    expect(h.goalRunRef.current.runId).toBe("wf-new");
    expect(h.goalRunRef.current.control?.state).toBe("running");
  });

  it("does not call missing or unsupported methods", async () => {
    const h = controlHarness();
    h.goalRunRef.current = { ...h.goalRunRef.current, controlsAvailable: false };
    await h.change("pause");
    h.goalRunRef.current = { ...h.goalRunRef.current, controlsAvailable: true, control: { runId, state: "paused" } };
    await h.change("resume");
    expect(h.goalPause).not.toHaveBeenCalled();
    expect(h.goalResume).not.toHaveBeenCalled();
  });
});

it("words paused, pending and legacy controls honestly", () => {
  vi.stubGlobal("document", { body: {} });
  const render = (control: GoalRunControl, supported = true) => renderToStaticMarkup(createElement(GoalStageLine, {
    stage: "workflow.implement", control, onCancel: vi.fn(), ...(supported ? { onPause: vi.fn(), onResume: vi.fn() } : {}),
  }));
  const pending = render({ runId, state: "pause_requested" });
  expect(pending).toContain("Goal pausing");
  expect(pending).toContain("Finishes this stage first.");
  const paused = render({ runId, state: "paused", suspensionId: "suspension-1" });
  expect(paused).toContain("Goal paused");
  expect(paused).toContain("Resume keeps its limits.");
  expect(paused).toContain("The time limit keeps counting while paused.");
  expect(paused).toContain('aria-label="Resume Goal with original limits"');
  expect(paused).toContain('aria-label="Cancel Goal"');
  expect(paused).not.toContain('aria-label="Pause Goal"');
  expect(render({ runId, state: "running" }, false)).not.toContain('aria-label="Pause Goal"');
});

const daemon = ts.createSourceFile("daemon.ts", readFileSync(new URL("../src/main/daemon.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const methods: string[] = [];
function collectMethods(node: ts.Node): void {
  if (ts.isMethodDeclaration(node) && ["runPause", "runResume"].includes(node.name.getText(daemon))) methods.push(node.getText(daemon));
  ts.forEachChild(node, collectMethods);
}
collectMethods(daemon);

it("refreshes only the frozen Goal provider on resume and sends no new run budget", async () => {
  const request = vi.fn(async () => ({ runId, state: "running" }));
  const suppliedClient = {
    negotiatedProtocolVersion: "1.23.0", serverCapabilities: capabilities, request,
    replayRun: async () => ({ source: { kind: "run_journal" }, gap: null, hasMore: false, nextAfterSequence: 1,
      events: [{ kind: "effect_result", payload: { stepId: "workflow.intake", outcome: "committed", evidence: { spec: { provider: "deepseek" } } } }] }),
  };
  const goalProviderEnvOverrides = vi.fn((provider: string) => ({ TEST_PROVIDER: provider }));
  const code = ts.transpileModule(`class Bridge { #requireClient() { return suppliedClient; } ${methods.join("\n")} } new Bridge();`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  const requireOrdinaryChat = vi.fn();
  const bridge = runInNewContext(code, {
    suppliedClient, requireOrdinaryChat, supportsGoalControls, readGoalFrozenProvider, goalProviderEnvOverrides,
    process: { env: {} }, decryptProviderKeys: () => ({}), listProviderKeys: () => [], providerAuthEnvOverrides: () => ({}),
    DAEMON_METHOD: { runPause: "run.pause", runResume: "run.resume" },
  }) as { runResume: (runId: string, suspensionId: string) => Promise<GoalRunControl>; runPause: (runId: string, requestId: string) => Promise<GoalRunControl> };
  await bridge.runResume(runId, "suspension-1");
  expect(requireOrdinaryChat).toHaveBeenCalledWith(runId);
  expect(goalProviderEnvOverrides).toHaveBeenCalledWith("deepseek", {}, {}, []);
  expect(request).toHaveBeenCalledExactlyOnceWith("run.resume", { runId, suspensionId: "suspension-1", envOverrides: { TEST_PROVIDER: "deepseek" } });
  suppliedClient.serverCapabilities = { "daemon.methods": {} } as typeof capabilities;
  await expect(bridge.runPause(runId, "request-1")).rejects.toThrow("updated AgenC Core");
  expect(request).toHaveBeenCalledTimes(1);
});


it("hides controls and displays retained work for a worker that stopped before saving its result", async () => {
  const runtimeFailure = { state: "stopped" as const, reason: "terminal_persistence_failed" as const,
    observedAt: "2026-09-29T07:00:00.000Z", message: "Goal stopped, but its final status could not be saved." };
  const h = controlHarness();
  h.goalRunRef.current = { ...h.goalRunRef.current, runtimeFailure };
  await h.change("pause");
  expect(h.goalPause).not.toHaveBeenCalled();
  vi.stubGlobal("document", { body: {} });
  const html = renderToStaticMarkup(createElement(GoalStageLine, {
    stage: "workflow.implement", runtimeFailure, recovery: { worktreePath: "/saved/worktree" },
    onPause: vi.fn(), onResume: vi.fn(), onCancel: vi.fn(),
  }));
  expect(html).toContain("Goal stopped");
  expect(html).toContain("Its final status could not be saved");
  expect(html).toContain("Retained work:");
  expect(html).toContain("/saved/worktree");
  expect(html).not.toContain("<button");
  expect(html).toContain("goal-stage-paused");
});
