import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GoalRunStatus } from "../src/shared/types.js";
import { forgetSavedGoalRun, savedGoalRun, watchGoalStatus } from "../src/renderer/src/goalRunRecovery.js";
import { goalClosingMessage, goalDeliveredCommit, goalRunEndNotice, goalStageChildRunId, goalStageNarration } from "../src/renderer/src/goalNarration.js";

const status = (terminal = false): GoalRunStatus => ({
  runId: "wf-saved", status: terminal ? "completed" : "running", terminal,
  startedAt: "2026-09-29T06:00:00.000Z", costUsd: 0.17, tokens: 50, steps: [],
  finalMessage: `verified change completed at ${"a".repeat(40)}`,
});
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("durable Goal tracking", () => {
  it("restores old and new identities without accepting damaged storage", () => {
    expect(savedGoalRun("wf-saved")).toEqual({ runId: "wf-saved" });
    const saved = { runId: "wf-saved", sessionId: "chat", cwd: "/repo", check: "npm test", startedAtMs: 50 };
    expect(savedGoalRun(JSON.stringify(saved))).toEqual(saved);
    for (const raw of [null, "", "{broken", "{}", "null", "[]", '{"runId":3}']) expect(savedGoalRun(raw)).toBeNull();
  });

  it("serializes reads even when a status request takes longer than the poll interval", async () => {
    let resolve!: (value: GoalRunStatus) => void;
    const read = vi.fn(() => new Promise<GoalRunStatus>(done => { resolve = done; }));
    const onStatus = vi.fn();
    const dispose = watchGoalStatus({ read, onStatus, onError: vi.fn() });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(read).toHaveBeenCalledTimes(1);
    resolve(status());
    await vi.advanceTimersByTimeAsync(4000);
    expect(onStatus).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(2);
    dispose();
    resolve(status());
    await vi.advanceTimersByTimeAsync(8000);
    expect(onStatus).toHaveBeenCalledTimes(1);
  });

  it("retries disconnection without inventing a terminal outcome, then stops at a real result", async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error("connection closed")).mockResolvedValue(status(true));
    const onStatus = vi.fn();
    const onError = vi.fn();
    watchGoalStatus({ read, onStatus, onError });
    await vi.advanceTimersByTimeAsync(0);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onStatus).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(onStatus).toHaveBeenCalledExactlyOnceWith(status(true));
  });

  it("only clears the recovery pointer that belongs to the delivered result", () => {
    const storage = { getItem: vi.fn(() => '{"runId":"wf-new"}'), removeItem: vi.fn() };
    forgetSavedGoalRun(storage, "goal", "wf-old");
    expect(storage.removeItem).not.toHaveBeenCalled();
    forgetSavedGoalRun(storage, "goal", "wf-new");
    expect(storage.removeItem).toHaveBeenCalledExactlyOnceWith("goal");
    storage.getItem.mockImplementation(() => { throw new Error("storage blocked"); });
    expect(() => forgetSavedGoalRun(storage, "goal", "wf-new")).not.toThrow();
  });
});

// Exercise App's actual restore and observation effects. Their state is held
// in memory here so daemon outages and late asynchronous results are repeatable.
const source = ts.createSourceFile("App.tsx", readFileSync(new URL("../src/renderer/src/App.tsx", import.meta.url), "utf8"),
  ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const effects: string[] = [];
function collect(node: ts.Node): void {
  if (ts.isCallExpression(node) && node.expression.getText(source) === "useEffect" && node.arguments[0]) {
    effects.push(node.arguments[0].getText(source));
  }
  ts.forEachChild(node, collect);
}
collect(source);
const restoreEffect = effects.find(effect => effect.includes("savedGoalRun("))!;
const observeEffect = effects.find(effect => effect.includes("return watchGoalStatus("))!;
function invokeEffect(effect: string, context: Record<string, unknown>): unknown {
  const code = ts.transpileModule(`(${effect})();`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  return runInNewContext(code, context);
}

function appHarness() {
  const saved = { runId: "wf-saved", sessionId: "original-chat", cwd: "/original/repo", check: "npm test", startedAtMs: 10 };
  let raw: string | null = JSON.stringify(saved);
  const goalRunRef: { current: GoalRunStatus | null } = { current: null };
  const goalSessionRef = { current: null as string | null };
  const goalCwdRef = { current: null as string | null };
  const narrateGoal = vi.fn(() => true);
  const setGoalStartedAt = vi.fn();
  const setGoalStatusWarning = vi.fn();
  const goalStatus = vi.fn(async () => status(true));
  const goalStepMessage = vi.fn(async () => `verified change completed at ${"a".repeat(40)}`);
  const context = {
    remote: null, savedGoalRun, watchGoalStatus, forgetSavedGoalRun,
    GOAL_RUN_KEY: "saved-goal", goalRunRef, goalSessionRef, goalCwdRef,
    get goalRun() { return goalRunRef.current; },
    setGoalRun: (value: GoalRunStatus) => { goalRunRef.current = value; },
    setGoalStartedAt, setGoalStatusWarning, setGoalStage: vi.fn(), setGoalThought: vi.fn(),
    goalToldRef: { current: new Set<string>() }, goalMessagesRef: { current: new Map() }, goalCancelledByUserRef: { current: null },
    goalNoticeGenerationRef: { current: 0 }, goalStatusGenerationRef: { current: 0 }, activeSessionIdRef: { current: "original-chat" },
    narrateGoal, setSessionNotice: vi.fn(), changeSessionMeta: vi.fn(),
    goalClosingMessage, goalDeliveredCommit, goalRunEndNotice, goalStageChildRunId, goalStageNarration,
    window: { localStorage: { getItem: () => raw, removeItem: () => { raw = null; } },
      agenc: { goalStatus, goalStepMessage, goalStopDetail: async () => null } },
  };
  invokeEffect(restoreEffect, context);
  return { context, raw: () => raw, goalRunRef, goalStatus, goalStepMessage, narrateGoal, setGoalStartedAt, setGoalStatusWarning,
    observe: () => invokeEffect(observeEffect, context) as () => void };
}

it("delivers the result and Apply action when the run finished while Desktop was closed", async () => {
  const h = appHarness();
  expect(h.goalRunRef.current?.terminal).toBe(false);
  expect(h.setGoalStartedAt).toHaveBeenCalledWith(10);
  h.observe();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.goalStatus).toHaveBeenCalledExactlyOnceWith("wf-saved", "original-chat");
  expect(h.narrateGoal).toHaveBeenCalledWith("original-chat", [expect.objectContaining({
    id: "goal-result:wf-saved", goalApply: { runId: "wf-saved", cwd: "/original/repo", commit: "a".repeat(40) },
  })]);
  expect(h.setGoalStartedAt).toHaveBeenLastCalledWith(Date.parse(status().startedAt!));
  expect(h.raw()).toBeNull();
});

it("keeps the saved identity across a daemon restart and delivers its eventual result", async () => {
  const h = appHarness();
  h.goalStatus.mockRejectedValueOnce(new Error("daemon reconnecting"));
  h.observe();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.raw()).not.toBeNull();
  expect(h.narrateGoal).not.toHaveBeenCalled();
  expect(h.setGoalStatusWarning).toHaveBeenLastCalledWith(expect.stringContaining("may still be working"));
  await vi.advanceTimersByTimeAsync(4000);
  expect(h.narrateGoal).toHaveBeenCalledTimes(1);
  expect(h.raw()).toBeNull();
});

it("keeps delayed results bound to the original repository after a new Goal starts", async () => {
  const h = appHarness();
  let finish!: (message: string) => void;
  h.goalStatus.mockResolvedValueOnce({ ...status(true), finalMessage: undefined });
  h.goalStepMessage.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  h.observe();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.raw()).not.toBeNull();
  h.context.goalCwdRef.current = "/different/repo";
  h.context.goalSessionRef.current = "different-chat";
  h.goalRunRef.current = { ...status(), runId: "wf-new" };
  finish(`verified change completed at ${"b".repeat(40)}`);
  await vi.advanceTimersByTimeAsync(0);
  expect(h.narrateGoal).toHaveBeenCalledWith("original-chat", [expect.objectContaining({
    goalApply: { runId: "wf-saved", cwd: "/original/repo", commit: "b".repeat(40) },
  })]);
});


it("retains the recovery pointer if disk storage cannot save the final result", async () => {
  const h = appHarness();
  h.narrateGoal.mockReturnValue(false);
  h.observe();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.narrateGoal).toHaveBeenCalledTimes(1);
  expect(h.raw()).not.toBeNull();
});


it("keeps a stopped worker tracked until Core can save its final outcome", async () => {
  const h = appHarness();
  h.goalStatus.mockResolvedValueOnce({ ...status(), status: "stopped", runtimeFailure: {
    state: "stopped", reason: "terminal_persistence_failed", observedAt: "2026-09-29T07:00:00.000Z",
    message: "Goal stopped, but its final status could not be saved.",
  } }).mockRejectedValueOnce(new Error("storage reader unavailable"));
  h.observe();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.goalRunRef.current?.runtimeFailure?.state).toBe("stopped");
  expect(h.raw()).not.toBeNull();
  expect(h.narrateGoal).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(4000);
  expect(h.setGoalStatusWarning).toHaveBeenLastCalledWith(expect.stringContaining("last observed state was stopped"));
  expect(h.narrateGoal).not.toHaveBeenCalled();
  expect(h.raw()).not.toBeNull();
  await vi.advanceTimersByTimeAsync(4000);
  expect(h.narrateGoal).toHaveBeenCalledTimes(1);
  expect(h.raw()).toBeNull();
});
