import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import { newChatFailure } from "../src/renderer/src/coreRefusal.js";
import { personStayed } from "../src/renderer/src/createdChatView.js";
import { cleanPersonName } from "../src/shared/personName.js";
import { goalChatRunId } from "../src/renderer/src/goalChatAssociation.js";
import { goalStartErrorNotice, goalStartModel, sendGoalStart } from "../src/renderer/src/goalStart.js";
import { existingSessionLightMode } from "../src/renderer/src/sessionRecovery.js";
import { updateSessionMeta, type SessionMetaMap } from "../src/renderer/src/sessionMeta.js";
import type { GoalRunStatus, PromptRequest } from "../src/shared/types.js";

const runId = "wf-1420ce58-8cf6-4ab3-a06d-5bbbd07934f9";
const laterRunId = "wf-2420ce58-8cf6-4ab3-a06d-5bbbd07934f9";
const source = ts.createSourceFile("App.tsx", readFileSync(new URL("../src/renderer/src/App.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const names = ["changeSessionMeta", "sendPrompt", "createSession", "startGoalRun", "forkSession"];
const callbacks = new Map<string, string>();
function collect(node: ts.Node): void {
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && names.includes(node.name.text) && node.initializer)
    callbacks.set(node.name.text, `const ${node.name.text} = ${node.initializer.getText(source)};`);
  ts.forEachChild(node, collect);
}
collect(source);

// Execute the actual home Goal start, ordinary prompt and fresh-session
// callbacks together. A model-only cache must never shadow Goal metadata.
function harness(initial: SessionMetaMap = {}) {
  expect(callbacks.size).toBe(names.length);
  let metadata = initial;
  const persistedSessionMetaRef = { current: initial };
  const sessionMetaRef: { current: Record<string, { provider: string; model: string }> } = { current: {} };
  const goalChatRunIdsRef = { current: new Map<string, string>() };
  const goalRunRef = { current: null as GoalRunStatus | null };
  const directoryExists = vi.fn(async (_cwd: string) => true);
  let sessionCount = 0;
  const create = vi.fn(async (request: { cwd: string }) => ({ sessionId: `fresh-${++sessionCount}`, cwd: request.cwd, lightMode: false }));
  const goalStart = vi.fn(async () => ({ runId }));
  const prompt = vi.fn(async (_request: PromptRequest) => ({ accepted: true }));
  const setCreateError = vi.fn();
  const moveChatDraft = vi.fn();
  const settings = { defaultProvider: "deepseek", defaultModel: "deepseek-flash", defaultLightMode: false, defaultProjectMode: "project", defaultCwd: "/fixture", defaultPermissionMode: "default" };
  let serial = 0;
  const context = {
    useCallback: (callback: unknown) => callback,
    cleanPersonName, goalChatRunId, goalStartModel, sendGoalStart, goalStartErrorNotice, updateSessionMeta, existingSessionLightMode,
    sessionMeta: initial,
    agentTransferSource: { current: null }, draftSettingsRef: { current: settings }, setDraftModel: vi.fn(), finishTransfer: vi.fn(),
    settings, settingsRef: { current: settings }, persistedSessionMetaRef, sessionMetaRef, goalChatRunIdsRef, goalRunRef,
    setSessionMeta: (change: (current: SessionMetaMap) => SessionMetaMap) => { metadata = change(metadata); },
    // Intentionally do not update persistedSessionMetaRef until a simulated
    // render. Immediate recovery resends must work before that render.
    rememberedGoalItems: () => [],
    stateRef: { current: { snapshot: { defaultProvider: "deepseek", defaultModel: "deepseek-flash", providers: [], sessions: [] }, sessions: {}, connectionGeneration: 1 } },
    goalNoticeGenerationRef: { current: 0 }, goalSessionRef: { current: null }, goalCwdRef: { current: null },
    goalRunBounds: () => ({ maxCostUsd: 1 }), goalVerification: () => [], sessionPermission: "default",
    setGoalStartedAt: vi.fn(), setGoalStatusWarning: vi.fn(), setGoalRun: vi.fn(), setSessionNotice: vi.fn(),
    setModesBySession: vi.fn(), setHomeModes: vi.fn(), clearComposer: vi.fn(), returnPromptToComposer: vi.fn(), moveChatDraft, narrateGoal: vi.fn(), GOAL_RUN_KEY: "goal-run",
    submissionLatchesRef: { current: new Set() }, modelSwitchesInFlightRef: { current: new Set() }, sessionIsBusy: () => false,
    sessionEffort: { ready: () => true, resolve: () => null, submitted: vi.fn(), forget: vi.fn(), pick: vi.fn(), complete: vi.fn() },
    sessionVerbosity: { shown: () => null, toSend: () => undefined, pick: vi.fn(), restore: vi.fn(), values: new Map(), pending: new Set() },
    expectedSessionLightMode: () => false, nativeImageDelivery: (content: string) => ({ content, imageAttachments: [] }), nativeImageCapability: () => null, catalogVision: () => null,
    lastPromptRef: { current: {} }, admissionRetriesRef: { current: new Map() }, dispatch: vi.fn(),
    uid: () => `id-${++serial}`, titleFromPrompt: (text: string) => text, stripModePrefixes: (text: string) => text,
    // The outside agents branch checks effort through effortReady; Core chats ask sessionEffort.
    effortReady: () => true,
    // The lineage edge of a fork or a move (pw-lineage); the timeline switch is off here, as by default.
    lineageFromRef: { current: null },
    effortRef: { current: null }, worktreeNextRef: { current: false }, timelineEnabled: () => false, setCreating: vi.fn(), setCreateError, trustForBypass: vi.fn(async () => {}),
    snapshotProviderRef: { current: "deepseek" }, recoverySessionRequestsRef: { current: {} },
    createdSessionModelMetadata: (defaults: { defaultProvider: string; defaultModel: string }) => ({ provider: defaults.defaultProvider, model: defaults.defaultModel }),
    resolvedEffort: () => null, nextPermissionRef: { current: null }, setPendingPermission: vi.fn(),
    sessionNavigationRef: { current: { current: null } }, replaceSessionNavigation: () => ({}), visitSessionNavigation: () => ({}), commitSessionNavigation: vi.fn(),
    sidebarWorkspaceLabel: () => ({ name: "fixture" }), setSettings: vi.fn(),
    // A new chat's refusal in the agent menu's words opens Settings' Add key: createSession lists setView.
    newChatFailure, setSettingsSection: vi.fn(), setView: vi.fn(),
    // createSession keeps the chat the person opened meanwhile (personStayed, whisperNavigationEpochRef).
    personStayed, whisperNavigationEpochRef: { current: 0 },
    window: { agenc: { platform: "linux", directoryExists, createSession: create, goalStart, prompt }, localStorage: { setItem: vi.fn() } },
  };
  const code = ts.transpileModule(`${names.map(name => callbacks.get(name)).join("\n")}\n({${names.join(",")}});`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const app = runInNewContext(code, context) as {
    startGoalRun: (goal: string, cwd: string, check: string) => Promise<void>;
    sendPrompt: (sessionId: string, text: string) => boolean;
    createSession: (request: object, prompt?: string | { content: string; composerText?: string }, images?: string[], model?: undefined, guard?: undefined, oldSessionId?: string) => Promise<string | null>;
    forkSession: (session: { sessionId: string; cwd: string; lightMode: boolean }) => void;
  };
  return { app, prompt, goalStart, create, directoryExists, setCreateError, moveChatDraft, sessionMetaRef, goalChatRunIdsRef, persistedSessionMetaRef,
    metadata: () => metadata, render: () => { persistedSessionMetaRef.current = metadata; } };
}

it("keeps the composer's own words separate from attachments and never infers them on recovery", async () => {
  const h = harness();
  const composerText = "Agree a meeting time";
  const content = `Plan mode\n${composerText}\n\nAttached file: /fixture/chart`;
  const options = { cwd: "/fixture", provider: "deepseek", model: "deepseek-flash", permissionMode: "default" };
  await h.app.createSession({ ...options, origin: "settings-default" }, { content, composerText });
  expect(h.prompt.mock.calls[0]?.[0]).toMatchObject({ content, composerText });
  await h.app.createSession({ ...options, origin: "continuation" }, content);
  expect(h.prompt.mock.calls[1]?.[0]).toMatchObject({ content });
  expect(h.prompt.mock.calls[1]?.[0]).not.toHaveProperty("composerText");
});

it("keeps a newly started home Goal associated with an ordinary live follow-up", async () => {
  const h = harness();
  await h.app.startGoalRun("Fix clamp bounds", "/fixture", "npm test");
  expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ origin: "settings-default" }));
  expect(h.goalStart).toHaveBeenCalledTimes(1);
  expect(h.sessionMetaRef.current["fresh-1"]).toEqual({ provider: "deepseek", model: "deepseek-flash" });
  expect(h.metadata()["fresh-1"]?.goalRunId).toBe(runId);
  h.render();
  expect(h.app.sendPrompt("fresh-1", "What is the Goal doing?")).toBe(true);
  expect(h.prompt).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "fresh-1", goalRunId: runId, content: "What is the Goal doing?" }));
  expect(h.goalStart).toHaveBeenCalledTimes(1);
});

it("captures the old Goal before recovery awaits and preserves it for immediate resends and reload", async () => {
  const h = harness({ old: { goalRunId: runId, sourceProjectCwd: "/fixture" } });
  h.sessionMetaRef.current.old = { provider: "deepseek", model: "deepseek-flash" };
  let resolveDirectory!: (exists: boolean) => void;
  h.directoryExists.mockImplementationOnce(() => new Promise(resolve => { resolveDirectory = resolve; }));
  const pending = h.app.createSession({ cwd: "/fixture", provider: "deepseek", model: "deepseek-flash", permissionMode: "default", origin: "continuation" }, "Which checks passed?", [], undefined, undefined, "old");
  h.goalChatRunIdsRef.current.set("old", laterRunId);
  h.persistedSessionMetaRef.current = { old: { goalRunId: laterRunId } };
  resolveDirectory(true);
  expect(await pending).toBe("fresh-1");
  expect(h.setCreateError).not.toHaveBeenCalledWith(expect.any(String));
  expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ continueGitSessionId: "old", cwd: "/fixture", provider: "deepseek", model: "deepseek-flash", origin: "continuation" }));
  expect(h.prompt).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "fresh-1", goalRunId: runId, content: "Which checks passed?" }));
  expect(h.metadata()["fresh-1"]?.goalRunId).toBe(runId);
  // What the person was typing goes on in the chat that takes over.
  expect(h.moveChatDraft).toHaveBeenCalledExactlyOnceWith("old", "fresh-1");
  const reloaded = harness(h.metadata());
  expect(reloaded.app.sendPrompt("fresh-1", "Where is the result?")).toBe(true);
  expect(reloaded.prompt).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "fresh-1", goalRunId: runId, content: "Where is the result?" }));
  expect(h.goalStart).not.toHaveBeenCalled();
});

it("does not attach another chat's Goal to a fresh independent conversation", async () => {
  const h = harness({ unrelated: { goalRunId: runId } });
  await h.app.createSession({ cwd: "/fixture", provider: "deepseek", model: "deepseek-flash", permissionMode: "default", origin: "settings-default" }, "Explain clamp");
  expect(h.prompt).toHaveBeenCalledWith(expect.not.objectContaining({ goalRunId: expect.anything() }));
  expect(h.metadata()["fresh-1"]).not.toHaveProperty("goalRunId");
});

it("passes a fork's preserved Light profile through the create request", async () => {
  const h = harness();
  h.app.forkSession({ sessionId: "light-chat", cwd: "/fixture", lightMode: true });
  await vi.waitFor(() => expect(h.create).toHaveBeenCalledWith(expect.objectContaining({
    origin: "fork", lightMode: true,
  })));
});
