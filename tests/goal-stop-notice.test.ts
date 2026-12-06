import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { goalClosingMessage, goalRunEndNotice } from "../src/renderer/src/goalNarration.js";
import { goalStartErrorNotice, goalStartModel, sendGoalStart } from "../src/renderer/src/goalStart.js";
import { forgetSavedGoalRun, watchGoalStatus } from "../src/renderer/src/goalRunRecovery.js";

// Exercise App's actual callbacks with deferred IPC, without Electron.
const app = ts.createSourceFile("App.tsx", readFileSync(new URL("../src/renderer/src/App.tsx", import.meta.url), "utf8"),
  ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const callbacks = new Map<string, string>();
function collect(node: ts.Node): void {
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)
    && node.name.text === "startGoalRun" && node.initializer) {
    callbacks.set("start", node.initializer.getText(app));
  }
  if (ts.isCallExpression(node) && node.expression.getText(app) === "useEffect") {
    const callback = node.arguments[0]?.getText(app) ?? "";
    if (callback.includes("return watchGoalStatus(")) callbacks.set("poll", callback);
    if (callback.includes("modelReappliedRef.current.has(sessionId)")) callbacks.set("navigate", callback);
  }
  ts.forEachChild(node, collect);
}
collect(app);
const script = ts.transpileModule(`({${[...callbacks].map(([name, body]) => `${name}: ${body}`).join(",")}})`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText;
const drain = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

async function pendingStop() {
  expect([...callbacks.keys()].sort()).toEqual(["navigate", "poll", "start"]);
  const detail = deferred<string | null>();
  const nextRun = deferred<{ runId: string }>();
  const activeSessionIdRef = { current: "chat-1" };
  const state = { activeSessionId: "chat-1" };
  const setSessionNotice = vi.fn();
  const narrateGoal = vi.fn();
  const setGoalRun = vi.fn();
  const goalStart = vi.fn(() => nextRun.promise);
  const goalStopDetail = vi.fn(() => detail.promise);
  const handlers = runInNewContext(script, {
    goalRun: { runId: "run-1", terminal: false, check: "npm test" },
    goalRunRef: { current: { runId: "run-1", terminal: false, check: "npm test" } },
    goalMessagesRef: { current: new Map() },
    goalStatusGenerationRef: { current: 0 },
    goalSessionRef: { current: "chat-1" },
    goalNoticeGenerationRef: { current: 0 },
    goalCancelledByUserRef: { current: null },
    goalCwdRef: { current: "/repo" },
    goalToldRef: { current: new Set() },
    activeSessionIdRef,
    state,
    remote: null,
    modelReappliedRef: { current: new Set(["chat-1", "chat-2"]) },
    // The outside agents branch: a notice left by an agent switch (none here).
    agentSwitchNoticeRef: { current: null },
    GOAL_RUN_KEY: "goal-run",
    setGoalRun,
    setGoalStage: vi.fn(),
    setGoalThought: vi.fn(),
    setGoalStartedAt: vi.fn(),
    setGoalStatusWarning: vi.fn(),
    setModesBySession: vi.fn(),
    setHomeModes: vi.fn(),
    setSessionNotice,
    narrateGoal,
    changeSessionMeta: vi.fn(),
    goalClosingMessage,
    goalRunEndNotice,
    goalStartErrorNotice,
    goalStartModel,
    sendGoalStart,
    watchGoalStatus,
    forgetSavedGoalRun,
    clearComposer: vi.fn(),
    uid: () => "ask-2",
    trustForBypass: async () => {},
    settingsRef: { current: { defaultProvider: "agenc", defaultModel: "test-model" } },
    stateRef: { current: state },
    persistedSessionMetaRef: { current: {} },
    sessionMetaRef: { current: {} },
    sessionPermission: "default",
    settings: {},
    goalRunBounds: () => ({}),
    goalVerification: (check: string) => ({ command: check }),
    cleanTurnError: (text: string) => text,
    window: {
      localStorage: { getItem: () => null, removeItem: vi.fn(), setItem: vi.fn() },
      agenc: {
        goalStatus: async () => ({ runId: "run-1", terminal: true, status: "failed",
          stopReason: "step_retries_exhausted", steps: [] }),
        goalStopDetail,
        goalStepMessage: async () => null,
        goalStart,
      },
    },
  }) as { poll: () => () => void; start: (goal: string, cwd: string, check: string, session: string) => void;
    navigate: () => void };
  const cleanup = handlers.poll();
  await drain();
  cleanup();
  expect(goalStopDetail).toHaveBeenCalledWith("run-1");
  expect(setSessionNotice).not.toHaveBeenCalled();
  return { detail, nextRun, handlers, activeSessionIdRef, state, setSessionNotice, narrateGoal, goalStart, setGoalRun };
}

describe("Goal stop notice ownership", () => {
  it.each([false, true])("ignores the previous stop detail after a second Goal starts (start resolved: %s)", async (started) => {
    const test = await pendingStop();
    test.handlers.start("Second Goal", "/repo", "npm test", "chat-1");
    await drain();
    expect(test.goalStart).toHaveBeenCalledOnce();
    if (started) {
      test.nextRun.resolve({ runId: "run-2" });
      await drain();
      expect(test.setGoalRun).toHaveBeenLastCalledWith(expect.objectContaining({ runId: "run-2" }));
    }
    test.setSessionNotice({ tone: "pending", text: "Second Goal in progress." });
    test.detail.resolve("zai error: insufficient balance");
    await drain();
    expect(test.setSessionNotice).toHaveBeenCalledTimes(1);
    expect(test.setSessionNotice).toHaveBeenLastCalledWith({ tone: "pending", text: "Second Goal in progress." });
    // The old run's closing transcript still belongs in its original chat.
    expect(test.narrateGoal).toHaveBeenLastCalledWith("chat-1", [expect.objectContaining({ id: "goal-result:run-1" })]);
  });

  it.each([false, true])("ignores a stop detail after switching chats (returned: %s)", async (returned) => {
    const test = await pendingStop();
    test.state.activeSessionId = test.activeSessionIdRef.current = "chat-2";
    test.handlers.navigate();
    if (returned) {
      test.state.activeSessionId = test.activeSessionIdRef.current = "chat-1";
      test.handlers.navigate();
    }
    test.setSessionNotice.mockClear();
    test.detail.resolve("zai error: insufficient balance");
    await drain();
    expect(test.setSessionNotice).not.toHaveBeenCalled();
  });

  it("applies the detail when the same chat and Goal still own the notice", async () => {
    const test = await pendingStop();
    const detail = "zai error: insufficient balance";
    test.detail.resolve(detail);
    await drain();
    expect(test.setSessionNotice).toHaveBeenCalledExactlyOnceWith(goalRunEndNotice({
      status: "failed", stopReason: "step_retries_exhausted", detail,
    }));
  });
});
