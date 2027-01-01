import { readFileSync } from "node:fs";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionInfo, StateSnapshot, TranscriptSnapshot } from "../src/shared/types.js";
import { describeChatOpenFailure } from "../src/renderer/src/chatOpenErrorText.js";
import { chatClosedSentence } from "../src/shared/chatClosed.js";
import { materializeTranscript } from "../src/renderer/src/sessionProjection.js";
import { projectionResyncSignature } from "../src/renderer/src/resync.js";
import { createRendererState, rendererReducer, transcriptForSession } from "../src/renderer/src/store.js";

// Run App's actual callbacks with its real reducer, fake IPC and a fake clock.
// No Electron, DOM or queued message drives these opens. Resync is opt-in.
const source = ts.createSourceFile("App.tsx", readFileSync(
  new URL("../src/renderer/src/App.tsx", import.meta.url), "utf8",
), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function callback<T>(name: string, scope: Record<string, unknown>): T {
  let expression: ts.Expression | undefined;
  function visit(node: ts.Node): void {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === name
      && node.initializer && ts.isCallExpression(node.initializer)
      && node.initializer.expression.getText(source) === "useCallback") {
      expression = node.initializer.arguments[0];
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  if (!expression) throw new Error(`Missing App callback: ${name}`);
  const code = ts.transpileModule(`const result = ${expression.getText(source)};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return new Function(...Object.keys(scope), `${code}\nreturn result;`)(...Object.values(scope)) as T;
}

function resyncEffect(scope: Record<string, unknown>): void {
  let effect: ts.CallExpression | undefined;
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node) && node.expression.getText(source) === "useEffect"
      && node.arguments[0]?.getText(source).includes("projection.needsResync")) effect = node;
    ts.forEachChild(node, visit);
  }
  visit(source);
  if (!effect) throw new Error("Missing App resync effect");
  const code = ts.transpileModule(effect.getText(source), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function(...Object.keys(scope), code)(...Object.values(scope));
}

const session: SessionInfo = { sessionId: "restored-chat", cwd: "/tmp/project", status: "idle", createdAt: "2026-09-26T00:00:00Z" };
const transcript: TranscriptSnapshot = { schemaVersion: 2, sessionId: session.sessionId, historyEpoch: "history", asOfSequence: 0, entries: [] };
type Hydrate = (id: string, force?: boolean) => Promise<string>;
function fixture(withResync = false, timeline = false) {
  const stateRef = { current: createRendererState({ snapshot: { status: "connected", sessions: [session] } as StateSnapshot }) };
  let failures: Record<string, boolean> = {};
  let nextId = 0;
  let transcriptReadRevision = 0;
  let render = () => {};
  const scheduleRender = () => { if (withResync) queueMicrotask(() => render()); };
  const transcriptRead = vi.fn<() => Promise<TranscriptSnapshot>>().mockResolvedValue(transcript);
  const usage = vi.fn().mockResolvedValue({ inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0 });
  const hydrateSessionRef = { current: null as Hydrate | null };
  const authorityBudgetsRef = { current: new Map<string, { generation: number; attempts: number; deadline: number }>() };
  const authorityReadGenerationsRef = { current: new Map<string, number>() };
  const deletedSessionIdsRef = { current: new Set<string>() };
  const scope = {
    setChatDraft: vi.fn(),
    stateRef, authorityBudgetsRef, authorityReadGenerationsRef, deletedSessionIdsRef, hydrateSessionRef,
    pendingTranscriptsRef: { current: new Set<string>() },
    queuedHydrationsRef: { current: new Set<string>() },
    authorityReadsRef: { current: new Map<string, { cancel: () => void }>() },
    resyncRetryTimersRef: { current: new Map() },
    resyncAttemptedRef: { current: new Map() },
    resyncFailureCountsRef: { current: new Map() },
    routineSessionMetaRef: { current: {} },
    setAuthorityFailures: (update: (value: Record<string, boolean>) => Record<string, boolean>) => { failures = update(failures); scheduleRender(); },
    setTranscriptReadRevision: (update: (value: number) => number) => { transcriptReadRevision = update(transcriptReadRevision); scheduleRender(); },
    dispatch: (action: Parameters<typeof rendererReducer>[1]) => { stateRef.current = rendererReducer(stateRef.current, action); scheduleRender(); },
    expectedSessionLightMode: () => false,
    sessionEffort: { revision: () => 0, beginHydration: () => 1, isCurrentHydration: () => true, restore: vi.fn(), complete: vi.fn() },
    uid: () => String(++nextId),
    window: { agenc: { transcript: transcriptRead, usage, terminateSession: vi.fn().mockResolvedValue(undefined) }, dispatchEvent: vi.fn() },
    CustomEvent: class { constructor(public type: string) {} },
    EFFECT_REVIEWS_CHANGED: "reviews-changed",
    describeChatOpenFailure,
    chatClosedSentence,
    timelineEnabled: () => timeline,
    restoreAnsweredAsks: vi.fn(),
    // The timeline's snapshot hook (it does nothing with the switch off).
    noteTranscriptSnapshot: vi.fn(),
    changeSessionMeta: vi.fn(),
    remote: null,
  };
  const cancelAuthorityRead = callback<(id: string) => void>("cancelAuthorityRead", scope);
  const hydrateSession = callback<Hydrate>("hydrateSession", { ...scope, cancelAuthorityRead });
  hydrateSessionRef.current = hydrateSession;
  if (withResync) {
    const clearResyncRetry = callback<(id: string, clearFailures: boolean) => void>("clearResyncRetry", scope);
    const runResync = callback<(id: string, signature: string, retry: boolean) => void>("runResync", {
      ...scope, clearResyncRetry, hydrateSession, scheduleResyncRetry: vi.fn(),
    });
    let previousDependencies: unknown[] | undefined;
    render = () => resyncEffect({
      ...scope, state: stateRef.current, transcriptReadRevision,
      clearResyncRetry, runResync, projectionResyncSignature,
      useEffect: (effect: () => void, dependencies: unknown[]) => {
        const changed = !previousDependencies
          || dependencies.some((value, index) => !Object.is(value, previousDependencies![index]));
        previousDependencies = dependencies;
        if (changed) effect();
      },
    });
  }
  const activateSession = callback<(value: SessionInfo) => void>("activateSession", { ...scope, cancelAuthorityRead, hydrateSession });
  const retryChatOpen = callback<(id: string) => void>("retryChatOpen", { ...scope, activateSession });
  const terminate = () => callback<(value: SessionInfo) => void>("terminateSession", {
    ...scope, cancelAuthorityRead, state: stateRef.current,
    clearBlockRunsForSession: vi.fn(), replaceNavigationDestination: vi.fn(),
    setSessionMeta: vi.fn(), updateSessionMeta: vi.fn(),
    updateQueueState: vi.fn(), steeredRef: { current: new Set() },
  })(session);
  return {
    ...scope,
    terminate,
    retry: () => retryChatOpen(session.sessionId),
    open: () => activateSession(session),
    hydrate: (force = false) => hydrateSession(session.sessionId, force),
    cancel: () => cancelAuthorityRead(session.sessionId),
    transcriptRead, usage, stateRef, authorityBudgetsRef,
    failed: () => failures[session.sessionId] === true,
    projection: () => stateRef.current.sessions[session.sessionId]!,
  };
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(0); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe("manually retrying a restored chat", () => {
  it("schedules no retry after a failed open and Try again reopens the same chat", async () => {
    const chat = fixture();
    chat.transcriptRead.mockRejectedValueOnce(new Error("agent.create internal failure"));
    chat.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(chat.projection().hydration.status).toBe("failed");
    expect(materializeTranscript(chat.projection())).toEqual([
      expect.objectContaining({ text: "Couldn't open this chat." }),
    ]);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(chat.transcriptRead).toHaveBeenCalledTimes(1);
    chat.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(chat.transcriptRead).toHaveBeenCalledTimes(2);
    expect(chat.transcriptRead).toHaveBeenLastCalledWith(session.sessionId, false);
    expect(chat.usage).toHaveBeenCalledTimes(1);
    expect(chat.projection().hydration.status).toBe("ready");
    expect(materializeTranscript(chat.projection())).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("shows Core's sentence for a chat Core closed for good, and takes no message, with the chat look", async () => {
    // Core with agenc-core #3613: the reopen of a chat whose saved compaction summary is damaged. The main
    // process marks the error (ChatClosedByCore), and Electron hands on its name and message.
    const sentence = "This chat cannot be opened because the summary saved when it was compacted is damaged.";
    const closed = new Error(`Error invoking remote method 'agenc:transcript': ChatClosedByCore: ${sentence}`);
    const chat = fixture(false, true);
    chat.transcriptRead.mockRejectedValueOnce(closed);
    chat.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(chat.projection().hydration.status).toBe("failed");
    expect(materializeTranscript(chat.projection())).toEqual([expect.objectContaining({ text: sentence })]);
    // Core closed it: the composer takes no message, and App offers no Try again for it.
    expect(chat.projection().closedByCore).toBe(true);
    expect(chat.usage).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    // The next open's outcome replaces the mark: here the daemon is away, and sending resumes when it is back.
    chat.transcriptRead.mockRejectedValueOnce(new Error("Error invoking remote method 'agenc:transcript': Error: AgenC daemon is not connected"));
    await chat.hydrate(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(materializeTranscript(chat.projection())).toEqual([expect.objectContaining({
      text: "This chat is waiting for AgenC's local service, which is reconnecting. Sending resumes when it is back." })]);
    expect(chat.projection().closedByCore).toBeUndefined();
    // And an open that succeeds clears it too.
    const later = fixture(false, true);
    later.transcriptRead.mockRejectedValueOnce(closed);
    later.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(later.projection().closedByCore).toBe(true);
    await later.hydrate(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(later.projection().hydration.status).toBe("ready");
    expect(later.projection().closedByCore).toBeUndefined();
    // Any other failure keeps today's words, and the chat takes messages.
    const other = fixture(false, true);
    other.transcriptRead.mockRejectedValueOnce(new Error("Error invoking remote method 'agenc:transcript': Error: Session restored-chat could not verify its agent after a resume attempt. Retry opening the conversation."));
    other.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(materializeTranscript(other.projection())).toEqual([expect.objectContaining({ text: "Couldn't open this chat." })]);
    expect(other.projection().closedByCore).toBeUndefined();
    // With the switch off the words are today's, whatever the error says.
    const off = fixture(false, false);
    off.transcriptRead.mockRejectedValueOnce(closed);
    off.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(materializeTranscript(off.projection())).toEqual([expect.objectContaining({ text: "Couldn't open this chat." })]);
    expect(off.projection().closedByCore).toBeUndefined();
  });

  it("hands the answered asks kept with a reopened chat's turns to the ask history, with the chat look only", async () => {
    const ask = { request: { pendingId: "p1", sessionId: session.sessionId, requestId: "r1", turnId: "t1", toolName: "Edit", permissions: [], input: { file_path: "a.js" } },
      decision: { behavior: "allow" as const, scope: "once" as const } };
    const kept = { ...transcript, keptTurnWork: [{ turnId: "t1", startedAt: 1, endedAt: 2, stopReason: "completed" as const, events: [], asks: [ask] }] };
    const on = fixture(false, true);
    on.transcriptRead.mockResolvedValueOnce(kept);
    on.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(on.restoreAnsweredAsks).toHaveBeenCalledWith([ask]);
    const off = fixture(false, false);
    off.transcriptRead.mockResolvedValueOnce(kept);
    off.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(off.restoreAnsweredAsks).not.toHaveBeenCalled();
  });

  it.each(["inactive", "missing"])("ignores Try again when the chat is %s", async condition => {
    const chat = fixture();
    chat.transcriptRead.mockRejectedValueOnce(new Error("open failed"));
    chat.open();
    await vi.advanceTimersByTimeAsync(0);
    if (condition === "inactive") {
      chat.dispatch({ type: "activate", sessionId: "another-chat" });
    } else {
      chat.stateRef.current = { ...chat.stateRef.current,
        snapshot: { ...chat.stateRef.current.snapshot!, sessions: [] } };
    }
    chat.retry();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(chat.transcriptRead).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves nothing pending when the chat is deleted after failure", async () => {
    const chat = fixture();
    chat.transcriptRead.mockRejectedValueOnce(new Error("open failed"));
    chat.open();
    await vi.advanceTimersByTimeAsync(0);
    chat.terminate();
    expect(chat.setChatDraft).toHaveBeenCalledExactlyOnceWith(session.sessionId, "");
    // Even a stale click before React updates its metadata cannot reopen it.
    chat.dispatch({ type: "activate", sessionId: session.sessionId });
    chat.retry();
    expect(await chat.hydrate(true)).toBe("skipped");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(chat.transcriptRead).toHaveBeenCalledTimes(1);
    expect(chat.pendingTranscriptsRef.current.size).toBe(0);
    expect(chat.queuedHydrationsRef.current.size).toBe(0);
    expect(chat.authorityReadsRef.current.size).toBe(0);
    expect(chat.authorityBudgetsRef.current.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reopens after the 30-second budget expires and ignores the late old read", async () => {
    const chat = fixture();
    let finishOld!: (value: TranscriptSnapshot) => void;
    chat.transcriptRead.mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }));
    chat.open();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(chat.projection().hydration.status).toBe("failed");
    expect(chat.failed()).toBe(true);
    expect(await chat.hydrate()).toBe("skipped");
    chat.open();
    expect(chat.authorityBudgetsRef.current.get(session.sessionId)).toMatchObject({ attempts: 1, deadline: 60_000 });
    expect(chat.failed()).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(chat.transcriptRead).toHaveBeenCalledTimes(2);
    expect(chat.projection().hydration.status).toBe("ready");
    finishOld({ ...transcript, notContinuable: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(chat.projection().notContinuable).not.toBe(true);
    expect(chat.usage).toHaveBeenCalledTimes(1);
  });

  it("reuses materialized history until its immutable projection changes", async () => {
    const chat = fixture();
    chat.open();
    await vi.advanceTimersByTimeAsync(0);
    const first = transcriptForSession(chat.stateRef.current, session.sessionId);
    expect(transcriptForSession({ ...chat.stateRef.current }, session.sessionId)).toBe(first);
    chat.dispatch({ type: "hydrateStarted", sessionId: session.sessionId, requestId: "refresh" });
    expect(transcriptForSession(chat.stateRef.current, session.sessionId)).not.toBe(first);
  });

  it("shows the transcript before usage finishes, but keeps effort unready", async () => {
    const chat = fixture();
    let finish!: (value: unknown) => void;
    chat.usage.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    chat.transcriptRead.mockResolvedValueOnce({ ...transcript, entries: [
      { role: "user", text: "Read me now", messageId: "user", committedSequence: 1 },
    ] });
    chat.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(chat.projection().hydration.status).toBe("ready");
    expect(materializeTranscript(chat.projection())).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: "Read me now" }),
    ]));
    expect(chat.sessionEffort.complete).not.toHaveBeenCalled();
    finish(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(chat.sessionEffort.complete).toHaveBeenCalledTimes(1);
  });

  it("resyncs a history reset after deferred usage settles without another projection event", async () => {
    const chat = fixture(true);
    let finishUsage!: (value: unknown) => void;
    chat.usage.mockImplementationOnce(() => new Promise(resolve => { finishUsage = resolve; }));
    chat.transcriptRead.mockResolvedValueOnce({ ...transcript, entries: [
      { role: "user", text: "Old history", messageId: "old", committedSequence: 0 },
    ] }).mockResolvedValueOnce({ ...transcript, historyEpoch: "reset-history", asOfSequence: 1, entries: [
      { role: "user", text: "Refreshed history", messageId: "new", committedSequence: 1 },
    ] });
    chat.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(chat.projection().hydration.status).toBe("ready");
    expect(chat.pendingTranscriptsRef.current.has(session.sessionId)).toBe(true);
    chat.dispatch({ type: "ipc", receivedAt: 1, event: {
      kind: "turn-event", sessionId: session.sessionId,
      event: { type: "history_reset", reason: "rewind", eventId: "reset", sequence: 1, historyEpoch: "reset-history" },
    } });
    await vi.advanceTimersByTimeAsync(0);
    expect(chat.projection().needsResync).toMatchObject({ code: "history_reset" });
    expect(chat.projection().hydration.buffered).toHaveLength(1);
    expect(chat.transcriptRead).toHaveBeenCalledTimes(1);

    finishUsage({ inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0 });
    await vi.advanceTimersByTimeAsync(0);
    expect(chat.transcriptRead).toHaveBeenCalledTimes(2);
    expect(chat.projection().needsResync).toBeUndefined();
    expect(chat.projection().hydration.buffered).toEqual([]);
    expect(materializeTranscript(chat.projection())).toEqual([
      expect.objectContaining({ text: "Refreshed history" }),
    ]);
    expect(chat.pendingTranscriptsRef.current.size).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(chat.transcriptRead).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the transcript and offers the existing retry after usage fails", async () => {
    const chat = fixture();
    chat.transcriptRead.mockResolvedValueOnce({ ...transcript, entries: [
      { role: "user", text: "Keep this history", messageId: "user", committedSequence: 1 },
    ] });
    chat.usage.mockRejectedValueOnce(new Error("usage failed"));
    chat.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(chat.projection().hydration.status).toBe("failed");
    expect(materializeTranscript(chat.projection())).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: "Keep this history" }),
      expect.objectContaining({ text: "Couldn't open this chat." }),
    ]));
    expect(chat.sessionEffort.complete).not.toHaveBeenCalled();
  });

  it("does not interrupt a pending open or reload a ready chat", async () => {
    const chat = fixture();
    let finish!: (value: TranscriptSnapshot) => void;
    chat.transcriptRead.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    chat.open();
    chat.open();
    expect(chat.transcriptRead).toHaveBeenCalledTimes(1);
    expect(chat.projection().hydration.status).toBe("loading");
    finish(transcript);
    await vi.advanceTimersByTimeAsync(0);
    chat.open();
    expect(chat.projection().hydration.status).toBe("ready");
    expect(chat.transcriptRead).toHaveBeenCalledTimes(1);
  });

  it.each(["transcript", "usage", "routine"])("ignores a %s result after deletion", async stage => {
    const chat = fixture();
    let finish!: (value: any) => void;
    const pending = new Promise<any>(resolve => { finish = resolve; });
    const routineOpenSession = vi.fn().mockReturnValue(pending);
    if (stage === "transcript") chat.transcriptRead.mockReturnValueOnce(pending);
    if (stage === "usage") chat.usage.mockReturnValueOnce(pending);
    if (stage === "routine") {
      Object.assign(chat.routineSessionMetaRef.current, { [session.sessionId]: { routineId: "routine", routineRunId: "run" } });
      Object.assign(chat.window.agenc, { routineOpenSession });
    }
    chat.open();
    await vi.advanceTimersByTimeAsync(0);
    await chat.hydrate(true); // Queue a refresh behind the pending read.
    const projectionBeforeDelete = chat.projection();
    chat.terminate();
    finish(stage === "transcript" ? { ...transcript, notContinuable: true } : {});
    await vi.advanceTimersByTimeAsync(0);
    expect(chat.projection()).toBe(projectionBeforeDelete);
    expect(chat.sessionEffort.restore).not.toHaveBeenCalled();
    expect(chat.window.dispatchEvent).not.toHaveBeenCalled();
    expect(chat.transcriptRead).toHaveBeenCalledTimes(stage === "routine" ? 0 : 1);
    expect(chat.usage).toHaveBeenCalledTimes(stage === "usage" ? 1 : 0);
    expect(chat.pendingTranscriptsRef.current.size).toBe(0);
    expect(chat.queuedHydrationsRef.current.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([false, true])("ignores a superseded read's late result (reject=%s)", async reject => {
    const chat = fixture();
    let finish!: (value: any) => void;
    chat.transcriptRead.mockImplementationOnce(() => new Promise((resolve, fail) => { finish = reject ? fail : resolve; }));
    chat.open();
    chat.cancel();
    const currentRead = chat.hydrate(true);
    finish(reject ? new Error("old failure") : { ...transcript, notContinuable: true });
    expect(await currentRead).toBe("succeeded");
    expect(chat.projection().hydration.status).toBe("ready");
    expect(chat.projection().notContinuable).not.toBe(true);
    expect(chat.sessionEffort.restore).toHaveBeenCalledTimes(1);
    expect(chat.window.dispatchEvent).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
