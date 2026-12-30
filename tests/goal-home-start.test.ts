import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import { composerModesAfterSend, stripModePrefixes } from "../src/renderer/src/components/composerModes.js";
import { goalStartErrorNotice, goalStartModel, sendGoalStart } from "../src/renderer/src/goalStart.js";
import { NO_AUTOMATION } from "../src/shared/chatRefusals.js";

// Run App's actual callbacks with in-memory state and IPC. No browser or
// Electron is needed to exercise asynchronous failure and the next send.
const app = ts.createSourceFile("App.tsx", readFileSync(new URL("../src/renderer/src/App.tsx", import.meta.url), "utf8"),
  ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const names = ["startGoalRun", "divertToGoal", "quickStart"];
const callbacks = new Map<string, string>();
function collect(node: ts.Node): void {
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && names.includes(node.name.text) && node.initializer) {
    callbacks.set(node.name.text, `const ${node.name.text} = ${node.initializer.getText(app)};`);
  }
  ts.forEachChild(node, collect);
}
collect(app);
const script = ts.transpileModule(names.map(name => callbacks.get(name)).join("\n"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText + "\nquickStart;";

it("keeps the dispatched provider in a delayed missing-key rejection after the home pick changes", async () => {
  const settingsRef = { current: { defaultProvider: "deepseek", defaultModel: "deepseek-flash" } };
  let rejectStart!: (error: Error) => void;
  const goalStart = vi.fn(() => new Promise<never>((_resolve, reject) => { rejectStart = reject; }));
  const setSessionNotice = vi.fn();
  const startScript = ts.transpileModule(callbacks.get("startGoalRun")!, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText + "\nstartGoalRun;";
  const startGoalRun = runInNewContext(startScript, {
    settings: settingsRef.current, settingsRef, draftSettingsRef: settingsRef,
    stateRef: { current: { snapshot: null } },
    goalNoticeGenerationRef: { current: 0 },
    goalStartErrorNotice, goalStartModel, sendGoalStart,
    sessionPermission: "default",
    createSession: async () => "goal-chat",
    trustForBypass: async () => {},
    clearComposer: vi.fn(), narrateGoal: vi.fn(),
    setModesBySession: vi.fn(), setHomeModes: vi.fn(),
    changeSessionMeta: vi.fn(), titleFromPrompt: (text: string) => text,
    uid: () => "id-1", goalRunBounds: () => ({}),
    goalVerification: (check: string) => [{ label: check, script: check }],
    setSessionNotice,
    window: { agenc: { goalStart } },
  }) as (goal: string, cwd: string, check: string) => void;
  startGoalRun("Fix addition", "/repo", "npm test");
  await vi.waitFor(() => expect(goalStart).toHaveBeenCalledTimes(1));
  expect(goalStart).toHaveBeenCalledWith(expect.objectContaining({ provider: "deepseek", model: "deepseek-flash" }));
  settingsRef.current = { defaultProvider: "openai", defaultModel: "gpt-5.6-sol" };
  rejectStart(new Error("deepseek authentication failed (HTTP 401): deepseek provider requires credentials. Set DEEPSEEK_API_KEY."));
  await vi.waitFor(() => expect(setSessionNotice).toHaveBeenCalledExactlyOnceWith({
    tone: "error",
    text: "DeepSeek has no API key in AgenC. Add it in Settings > Providers, then try again.",
  }));
});

it.each(["repository setup", "blocked workspace", "session refused", "session rejected"])(
  "keeps Goal armed after %s fails so retry sends a Goal, then clears home on handoff",
  async (failure) => {
    expect(callbacks.size).toBe(names.length);
    let fail = true;
    let draft = "Add a helper";
    let modes: readonly string[] = ["goal"];
    let sessionModes: Record<string, readonly string[]> = {};
    const context = { root: "/repo", checks: ["npm test"], blocked: false };
    const goalStart = vi.fn(async () => ({ runId: "run-1" }));
    const setSessionNotice = vi.fn();
    const clearComposer = vi.fn(() => { draft = ""; });
    const createSession = vi.fn(async () => {
      if (fail && failure === "session rejected") throw new Error("Session unavailable");
      if (fail && failure === "session refused") return null;
      return "goal-chat";
    });
    const settings = { defaultProjectMode: "folder", defaultCwd: "/repo", defaultProvider: "gemini", defaultModel: "test-model" };
    const quickStart = runInNewContext(script, {
      useCallback: (fn: unknown) => fn,
      remote: null,
      settings, draftSettings: settings, draftSettingsRef: { current: settings },
      welcomeAgent: "agenc", welcomeModelUsable: true,
      createAgentChat: vi.fn(), commitSessionNavigation: vi.fn(), sendPrompt: vi.fn(),
      settingsRef: { current: settings },
      stateRef: { current: { snapshot: null } },
      goalStartErrorNotice,
      goalStartModel,
      sendGoalStart,
      snapshot: null,
      configuredProjectCwd: () => "/repo",
      changeSettings: vi.fn(),
      welcomeVerbosityRef: { current: null },
      pickWelcomeVerbosity: vi.fn(),
      get composerModeKeys() { return modes; },
      homeModesRef: { get current() { return modes; } },
      composerModesAfterSend,
      stripModePrefixes,
      setHomeModes: (next: readonly string[]) => { modes = next; },
      setModesBySession: (update: (current: typeof sessionModes) => typeof sessionModes) => { sessionModes = update(sessionModes); },
      setWelcomeDraftKept: vi.fn(),
      clearComposer,
      createSession,
      setSessionNotice,
      sessionPermission: "default",
      trustForBypass: async () => {},
      narrateGoal: vi.fn(),
      changeSessionMeta: vi.fn(),
      titleFromPrompt: (text: string) => text,
      cleanTurnError: (text: string) => text,
      uid: () => "id-1",
      goalCheckForFolder: (check: string) => check,
      goalRunBounds: () => ({}),
      goalVerification: (check: string) => ({ command: check }),
      GOAL_RUN_KEY: "goal-run",
      goalSessionRef: { current: null },
      goalNoticeGenerationRef: { current: 0 },
      goalStartPendingRef: { current: false },
      goalRunRef: { current: null },
      returnPromptToComposer: (text: string) => { draft = text; },
      goalCwdRef: { current: null },
      setGoalStartedAt: vi.fn(), setGoalStatusWarning: vi.fn(),
      setGoalRun: vi.fn(),
      window: {
        localStorage: { setItem: vi.fn() },
        agenc: {
          goalContext: vi.fn(async () => fail && failure === "repository setup"
            ? { ...context, root: null }
            : { ...context, blocked: fail && failure === "blocked workspace" }),
          goalInitRepo: vi.fn(async () => ({ ok: false, error: "Cannot initialize repository" })),
          goalStart,
        },
      },
    }) as (text: string) => Promise<void>;

    await quickStart(draft);
    // Drain the asynchronous workspace check and attempted session handoff.
    await new Promise(resolve => setImmediate(resolve));
    expect(goalStart).not.toHaveBeenCalled();
    expect(modes).toEqual(["goal"]);
    expect(draft).toBe("Add a helper");
    expect(clearComposer).not.toHaveBeenCalled();
    if (failure !== "session refused") expect(setSessionNotice).toHaveBeenCalled();

    fail = false;
    await quickStart(draft);
    await vi.waitFor(() => expect(goalStart).toHaveBeenCalledTimes(1));
    expect(goalStart).toHaveBeenCalledWith(expect.objectContaining({ goal: "Add a helper", cwd: "/repo", provider: "gemini", model: "test-model" }));
    expect(createSession).toHaveBeenLastCalledWith(expect.objectContaining({ provider: "gemini", model: "test-model" }));
    expect(sessionModes["goal-chat"]).toEqual([]);
    expect(modes).toEqual([]);
    expect(draft).toBe("");
    // The clear names the Goal's chat, so it never empties another chat's box.
    expect(clearComposer).toHaveBeenCalledExactlyOnceWith("goal-chat");
  },
);

function goalLifecycleHarness(light: { readonly defaultLightMode?: boolean } = {}) {
  let modes: readonly string[] = ["goal"];
  let sessionModes: Readonly<Record<string, readonly string[]>> = { chat: modes };
  const goalRunRef: { current: { runId: string; terminal: boolean } | null } = { current: null };
  const goalStartPendingRef = { current: false };
  const stateRef: { current: { snapshot: null | { sessions: { sessionId: string; walletOff?: boolean }[] } } } = { current: { snapshot: null } };
  const goalContext = vi.fn(async () => ({ root: "/repo", checks: ["npm test"], blocked: false }));
  const goalStart = vi.fn(async () => ({ runId: "run-1" }));
  const setSessionNotice = vi.fn();
  const clearComposer = vi.fn();
  const localStorage = { setItem: vi.fn() };
  const settings = { defaultProvider: "deepseek", defaultModel: "deepseek-flash", ...light };
  const code = ts.transpileModule([callbacks.get("startGoalRun"), callbacks.get("divertToGoal")].join("\n"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText + "\n({ startGoalRun, divertToGoal });";
  const handlers = runInNewContext(code, {
    settings, settingsRef: { current: settings }, stateRef, NO_AUTOMATION,
    persistedSessionMetaRef: { current: {} }, sessionMetaRef: { current: {} },
    goalNoticeGenerationRef: { current: 0 }, goalStartPendingRef, goalRunRef,
    goalSessionRef: { current: null }, goalCwdRef: { current: null },
    get composerModeKeys() { return modes; },
    setModesBySession: (update: (current: typeof sessionModes) => typeof sessionModes) => {
      sessionModes = update(sessionModes);
      modes = sessionModes.chat ?? [];
    },
    setHomeModes: vi.fn(), setSessionNotice, clearComposer,
    goalStartErrorNotice, goalStartModel, sendGoalStart, stripModePrefixes,
    goalCheckForFolder: (check: string) => check,
    goalRunBounds: () => ({}), goalVerification: () => [],
    sessionPermission: "default", trustForBypass: async () => {},
    changeSessionMeta: vi.fn(), narrateGoal: vi.fn(), uid: () => "ask",
    setGoalStartedAt: vi.fn(), setGoalStatusWarning: vi.fn(), setGoalRun: vi.fn(), GOAL_RUN_KEY: "goal-run",
    window: { localStorage, agenc: { goalContext, goalStart } },
  }) as { divertToGoal: (text: string, cwd: string, inSession?: string) => boolean | undefined };
  return {
    ...handlers, goalContext, goalStart, goalRunRef, goalStartPendingRef, stateRef,
    setSessionNotice, clearComposer, localStorage,
    modes: () => modes, armGoal: () => { modes = ["goal"]; },
  };
}

it("refuses a second Goal during setup and while a run is live, without routing it to chat", async () => {
  const h = goalLifecycleHarness();
  let finishContext!: (value: { root: string; checks: string[]; blocked: boolean }) => void;
  h.goalContext.mockImplementationOnce(() => new Promise(resolve => { finishContext = resolve; }));
  expect(h.divertToGoal("First Goal", "/repo", "chat")).toBe(true);
  expect(h.divertToGoal("Second Goal", "/other-repo", "other-chat")).toBe(false);
  expect(h.goalContext).toHaveBeenCalledTimes(1);
  expect(h.clearComposer).not.toHaveBeenCalled();
  finishContext({ root: "/repo", checks: ["npm test"], blocked: false });
  await vi.waitFor(() => expect(h.goalStartPendingRef.current).toBe(false));
  expect(h.goalStart).toHaveBeenCalledTimes(1);
  expect(JSON.parse(h.localStorage.setItem.mock.calls[0]![1])).toMatchObject({
    runId: "run-1", sessionId: "chat", cwd: "/repo", startedAtMs: expect.any(Number),
  });
  expect(h.modes()).toEqual([]);
  expect(h.divertToGoal("Explain this plan", "/repo", "chat")).toBeUndefined();
  h.armGoal();
  expect(h.divertToGoal("Second Goal", "/repo", "chat")).toBe(false);
  expect(h.setSessionNotice).toHaveBeenLastCalledWith(expect.objectContaining({ text: expect.stringContaining("Remove the Goal tag to ask in chat") }));
  h.goalRunRef.current = { runId: "run-1", terminal: true };
  expect(h.divertToGoal("Explicit new Goal", "/repo", "chat")).toBe(true);
  await vi.waitFor(() => expect(h.goalStart).toHaveBeenCalledTimes(2));
});

it("refuses a Goal in a chat that talks with other people before it touches the project's folder", async () => {
  const h = goalLifecycleHarness();
  h.stateRef.current.snapshot = { sessions: [{ sessionId: "chat", walletOff: true }, { sessionId: "other-chat" }] };
  expect(h.divertToGoal("Fix the bug", "/repo", "chat")).toBe(false);
  expect(h.setSessionNotice).toHaveBeenCalledExactlyOnceWith({ tone: "error", text: NO_AUTOMATION });
  expect(h.goalContext).not.toHaveBeenCalled();
  expect(h.goalStart).not.toHaveBeenCalled();
  expect(h.clearComposer).not.toHaveBeenCalled();
  // The Goal tag stays, so the same words can go to another chat.
  expect(h.modes()).toEqual(["goal"]);
  expect(h.divertToGoal("Fix the bug", "/repo", "other-chat")).toBe(true);
  await vi.waitFor(() => expect(h.goalStart).toHaveBeenCalledTimes(1));
});

it.each(["context", "dispatch"])("releases Goal admission after %s failure and preserves the draft and selection", async (failure) => {
  const h = goalLifecycleHarness();
  if (failure === "context") h.goalContext.mockRejectedValueOnce(new Error("connection closed"));
  else h.goalStart.mockRejectedValueOnce(new Error("connection closed"));
  expect(h.divertToGoal("Fix the bug", "/repo", "chat")).toBe(true);
  await vi.waitFor(() => expect(h.goalStartPendingRef.current).toBe(false));
  expect(h.clearComposer).not.toHaveBeenCalled();
  expect(h.modes()).toEqual(["goal"]);
  expect(h.setSessionNotice).toHaveBeenCalled();
  expect(h.divertToGoal("Fix the bug", "/repo", "chat")).toBe(true);
  await vi.waitFor(() => expect(h.modes()).toEqual([]));
  expect(h.goalRunRef.current?.runId).toBe("run-1");
});

it("keeps an accepted Goal tracked and blocks duplicates when local storage is full", async () => {
  const h = goalLifecycleHarness();
  h.localStorage.setItem.mockImplementation(() => { throw new Error("QuotaExceededError"); });
  expect(h.divertToGoal("Fix the bug", "/repo", "chat")).toBe(true);
  await vi.waitFor(() => expect(h.goalStartPendingRef.current).toBe(false));
  expect(h.goalRunRef.current?.runId).toBe("run-1");
  expect(h.modes()).toEqual([]);
  expect(h.setSessionNotice).toHaveBeenLastCalledWith(expect.objectContaining({ text: expect.stringContaining("Goal is running") }));
  h.armGoal();
  expect(h.divertToGoal("Duplicate", "/repo", "chat")).toBe(false);
  expect(h.goalStart).toHaveBeenCalledTimes(1);
});

it.each([true, false])("starts a Goal in the mode Settings names, Light %s", async (defaultLightMode) => {
  const h = goalLifecycleHarness({ defaultLightMode });
  expect(h.divertToGoal("Fix the bug", "/repo", "chat")).toBe(true);
  await vi.waitFor(() => expect(h.goalStart).toHaveBeenCalledTimes(1));
  expect(h.goalStart).toHaveBeenCalledWith(expect.objectContaining({ goal: "Fix the bug", lightMode: defaultLightMode }));
});
