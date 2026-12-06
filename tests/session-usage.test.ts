import { afterEach, describe, expect, it, vi } from "vitest";
import type { TranscriptSnapshot, UsageInfo } from "../src/shared/types.js";
import {
  acceptSessionUsage,
  beginSessionUsageTurn,
  createSessionUsage,
  finishSessionUsageTurn,
  hydrateSessionUsage,
  invalidateSessionUsageObservation,
  lastSessionTurnUsage,
  matchContextMeasurement,
  measuredContextTokens,
  observeSessionUsageCall,
  sessionSpendFromUsage,
} from "../src/renderer/src/sessionUsage.js";
import { createRendererState, rendererReducer, transcriptForSession } from "../src/renderer/src/store.js";
import { listDays, recordTurnUsage } from "../src/renderer/src/usageLocal.js";

const usage = (input: number, output = 0, costUsd = 0): UsageInfo => ({
  inputTokens: input, outputTokens: output, totalTokens: input + output, costUsd,
});

const call = (eventId: string, model: string, input = 10, output = 2) => ({
  type: "context_usage" as const,
  eventId,
  model,
  provider: "openai",
  promptTokens: input,
  completionTokens: output,
  totalTokens: input + output,
});

function history(turnResults: TranscriptSnapshot["turnResults"]): TranscriptSnapshot {
  return { schemaVersion: 2, sessionId: "s", entries: [], turnResults };
}

afterEach(() => vi.unstubAllGlobals());

describe("session usage accounting", () => {
  it("replaces cumulative snapshots and derives only the current turn delta", () => {
    let state = acceptSessionUsage(createSessionUsage(), usage(0));
    state = beginSessionUsageTurn(state, "op-1");
    state = finishSessionUsageTurn(state, "t1", "op-1", usage(80, 20));
    state = beginSessionUsageTurn(state, "op-2");
    state = finishSessionUsageTurn(state, "t2", "op-2", usage(200, 50));
    expect(sessionSpendFromUsage(state)).toMatchObject({
      turns: 2, inputTokens: 200, outputTokens: 50, totalTokens: 250,
      costKnown: false, unattributedTokens: 250,
    });
    expect(lastSessionTurnUsage(state)).toMatchObject({ inputTokens: 120, outputTokens: 30, totalTokens: 150 });
    expect(finishSessionUsageTurn(state, "t2", "op-2", usage(200, 50))).toBe(state);
    expect(acceptSessionUsage(state, usage(80, 20))).toBe(state);
  });

  it("keeps a turn's baseline when a newer hydration arrives mid-turn", () => {
    let state = acceptSessionUsage(createSessionUsage(), usage(100));
    state = beginSessionUsageTurn(state, "op");
    state = acceptSessionUsage(state, usage(180));
    state = finishSessionUsageTurn(state, "t", "op", usage(250));
    expect(lastSessionTurnUsage(state)?.totalTokens).toBe(150);
    expect(sessionSpendFromUsage(state).totalTokens).toBe(250);
  });

  it("does not invent a last-turn delta for an unobserved resumed baseline", () => {
    const state = finishSessionUsageTurn(createSessionUsage(), "t", "op", usage(600, 90));
    expect(lastSessionTurnUsage(state)).toBeUndefined();
    expect(sessionSpendFromUsage(state)).toMatchObject({ totalTokens: 690, turns: 1, unattributedTokens: 690 });
  });

  it("uses fully observed calls for a first turn without a loaded cumulative baseline", () => {
    let state = beginSessionUsageTurn(createSessionUsage(), "op");
    state = observeSessionUsageCall(state, "op", call("e1", "a", 10, 2));
    state = observeSessionUsageCall(state, "t", call("e2", "b", 20, 4));
    state = finishSessionUsageTurn(state, "t", "op", usage(30, 6));
    expect(lastSessionTurnUsage(state)).toMatchObject({ inputTokens: 30, outputTokens: 6, totalTokens: 36, costKnown: false });
    expect(sessionSpendFromUsage(state)).toMatchObject({ totalTokens: 36, turns: 1, unattributedTokens: 0 });
  });

  it("attests first-turn cost when complete observed calls exactly cover trusted cumulative usage", () => {
    let state = beginSessionUsageTurn(createSessionUsage(), "op");
    state = observeSessionUsageCall(state, "t", call("e", "kimi-k3", 22769, 30));
    state = finishSessionUsageTurn(state, "t", "op", { ...usage(22769, 30, 0.068757), costKnown: true });
    expect(lastSessionTurnUsage(state)).toMatchObject({ totalTokens: 22799, costUsd: 0.068757, costKnown: true });
  });

  it.each([
    { ...usage(22800, 30, 0.068757), costKnown: true },
    { ...usage(22768, 31, 0.068757), costKnown: true },
    { ...usage(22769, 30, 0.068757), costKnown: false },
  ])("does not attest first-turn cost when cumulative counters or provenance differ: %j", (cumulative) => {
    let state = beginSessionUsageTurn(createSessionUsage(), "op");
    state = observeSessionUsageCall(state, "t", call("e", "kimi-k3", 22769, 30));
    state = finishSessionUsageTurn(state, "t", "op", cumulative);
    expect(lastSessionTurnUsage(state)).toMatchObject({ totalTokens: 22799, costUsd: 0, costKnown: false });
  });

  it("does not infer whole-turn cost after partial observation, even when token totals match", () => {
    let state = beginSessionUsageTurn(createSessionUsage(), "op");
    state = observeSessionUsageCall(state, "t", call("e", "kimi-k3", 22769, 30));
    state = invalidateSessionUsageObservation(state);
    state = finishSessionUsageTurn(state, "t", "op", { ...usage(22769, 30, 0.068757), costKnown: true });
    expect(lastSessionTurnUsage(state)).toBeUndefined();
  });

  it("does not attribute resumed session cost to a new fully observed turn", () => {
    let state = invalidateSessionUsageObservation(createSessionUsage(), true);
    state = beginSessionUsageTurn(state, "op");
    state = observeSessionUsageCall(state, "t", call("e", "kimi-k3", 22769, 30));
    state = finishSessionUsageTurn(state, "t", "op", { ...usage(22769, 30, 0.068757), costKnown: true });
    expect(lastSessionTurnUsage(state)).toMatchObject({ totalTokens: 22799, costUsd: 0, costKnown: false });
  });

  it("does not borrow cost from an earlier completed turn with missing token evidence", () => {
    let state = hydrateSessionUsage(createSessionUsage(), history([
      { turnId: "earlier", committedSequence: 1, outcome: "completed" },
    ]));
    state = beginSessionUsageTurn(state, "op");
    state = observeSessionUsageCall(state, "t", call("e", "kimi-k3", 22769, 30));
    state = finishSessionUsageTurn(state, "t", "op", { ...usage(22769, 30, 0.068757), costKnown: true });
    expect(lastSessionTurnUsage(state)).toMatchObject({ totalTokens: 22799, costUsd: 0, costKnown: false });
  });

  it("does not claim an exact last turn when reconnect interrupted its observation", () => {
    let state = beginSessionUsageTurn(createSessionUsage(), "op");
    state = observeSessionUsageCall(state, "t", call("e1", "a"));
    state = invalidateSessionUsageObservation(state);
    state = observeSessionUsageCall(state, "t", call("e2", "b"));
    state = finishSessionUsageTurn(state, "t", "op", usage(100, 20));
    expect(lastSessionTurnUsage(state)).toBeUndefined();
    expect(sessionSpendFromUsage(state)).toMatchObject({ totalTokens: 120, unattributedTokens: 96 });
  });

  it("does not assign another client's intervening spend to this fully observed turn", () => {
    let state = beginSessionUsageTurn(acceptSessionUsage(createSessionUsage(), usage(100)), "op");
    state = observeSessionUsageCall(state, "t", call("e", "a", 50, 10));
    state = finishSessionUsageTurn(state, "t", "op", usage(500, 100));
    expect(lastSessionTurnUsage(state)).toMatchObject({ totalTokens: 60, costKnown: false });
    expect(sessionSpendFromUsage(state)).toMatchObject({ totalTokens: 600, unattributedTokens: 540 });
  });

  it("restores turn tokens but leaves latest-model-only historical attribution unknown", () => {
    let state = hydrateSessionUsage(createSessionUsage(), history([
      { turnId: "t1", committedSequence: 10, outcome: "completed", inputTokens: 100, outputTokens: 20, totalTokens: 120, provider: "openai", model: "a" },
      { turnId: "t2", committedSequence: 20, outcome: "completed", inputTokens: 200, outputTokens: 30, totalTokens: 230, provider: "openai", model: "b" },
    ]));
    state = acceptSessionUsage(state, { ...usage(300, 50), turnCount: 17 });
    expect(sessionSpendFromUsage(state)).toMatchObject({
      turns: 2, turnsKnown: true, totalTokens: 350, modelUsage: [], unattributedTokens: 350, costKnown: false,
    });
    expect(lastSessionTurnUsage(state)).toMatchObject({ totalTokens: 230, costKnown: false });
    state = acceptSessionUsage(state, usage(400, 70));
    expect(sessionSpendFromUsage(state)).toMatchObject({ totalTokens: 470, turns: 2 });
  });

  it("attributes distinct observed calls to their actual models and ignores replay", () => {
    let state = beginSessionUsageTurn(acceptSessionUsage(createSessionUsage(), usage(0)), "op");
    state = observeSessionUsageCall(state, "t", call("e1", "a"));
    state = observeSessionUsageCall(state, "t", call("e2", "a"));
    const replayed = observeSessionUsageCall(state, "t", call("e1", "a"));
    expect(replayed).toBe(state);
    state = observeSessionUsageCall(state, "t", call("e3", "b", 20, 4));
    state = finishSessionUsageTurn(state, "t", "op", usage(40, 8));
    expect(sessionSpendFromUsage(state)).toMatchObject({
      totalTokens: 48, unattributedTokens: 0,
      modelUsage: [
        { provider: "openai", model: "a", totalTokens: 24, turns: 1 },
        { provider: "openai", model: "b", totalTokens: 24, turns: 1 },
      ],
    });
  });

  it("retains known call attribution when history refreshes the same turn", () => {
    let state = observeSessionUsageCall(createSessionUsage(), "t", call("e", "a"));
    state = finishSessionUsageTurn(state, "t", undefined, usage(10, 2));
    state = hydrateSessionUsage(state, history([
      { turnId: "t", committedSequence: 10, outcome: "completed", inputTokens: 10, outputTokens: 2, totalTokens: 12, model: "b", provider: "openai" },
    ]));
    expect(sessionSpendFromUsage(state).modelUsage).toEqual([
      { model: "a", provider: "openai", inputTokens: 10, outputTokens: 2, totalTokens: 12, turns: 1 },
    ]);
  });

  it("accepts growing tokens with a reduced legacy cost, but never reports a negative cost delta", () => {
    let state = acceptSessionUsage(createSessionUsage(), usage(100, 0, 10));
    state = beginSessionUsageTurn(state, "op");
    state = finishSessionUsageTurn(state, "t", "op", usage(200, 0, 2));
    expect(sessionSpendFromUsage(state)).toMatchObject({ totalTokens: 200, costUsd: 2, costKnown: false });
    expect(lastSessionTurnUsage(state)).toMatchObject({ totalTokens: 100, costUsd: 0, costKnown: false });
  });

  it("derives costs only when both snapshots explicitly attest known cost", () => {
    let state = acceptSessionUsage(createSessionUsage(), { ...usage(100, 0, 1), costKnown: true });
    state = beginSessionUsageTurn(state, "op");
    state = finishSessionUsageTurn(state, "t", "op", { ...usage(200, 0, 1.5), costKnown: true });
    expect(lastSessionTurnUsage(state)).toMatchObject({ costUsd: 0.5, costKnown: true });
  });

  it("accepts the terminal snapshot after history already completed the active turn", () => {
    let state = beginSessionUsageTurn(acceptSessionUsage(createSessionUsage(), usage(100)), "op");
    state = hydrateSessionUsage(state, history([
      { turnId: "prior", committedSequence: 1, outcome: "completed", inputTokens: 100, outputTokens: 0, totalTokens: 100 },
      { turnId: "t", committedSequence: 10, outcome: "completed", inputTokens: 50, outputTokens: 0, totalTokens: 50 },
    ]));
    state = finishSessionUsageTurn(state, "t", "op", usage(150));
    expect(sessionSpendFromUsage(state)).toMatchObject({ totalTokens: 150, turns: 2, totalsKnown: true });
    expect(lastSessionTurnUsage(state)?.totalTokens).toBe(50);
    expect(state.activeOperationId).toBeUndefined();
    expect(state.baseline).toBeUndefined();
    expect(finishSessionUsageTurn(state, "t", "op", usage(150))).toBe(state);
  });

  it("keeps proven historical tokens when cold-resume counters restart at zero", () => {
    let state = hydrateSessionUsage(createSessionUsage(), history([
      { turnId: "past", committedSequence: 10, outcome: "completed", inputTokens: 300, outputTokens: 50, totalTokens: 350 },
    ]));
    state = acceptSessionUsage(state, usage(0));
    expect(sessionSpendFromUsage(state)).toMatchObject({ inputTokens: 300, outputTokens: 50, totalTokens: 350, totalsKnown: false, costKnown: false });
    state = beginSessionUsageTurn(state, "op");
    state = observeSessionUsageCall(state, "new", call("e", "a", 50, 10));
    state = finishSessionUsageTurn(state, "new", "op", usage(50, 10));
    expect(sessionSpendFromUsage(state)).toMatchObject({ totalTokens: 410, turns: 2, totalsKnown: false });
    expect(lastSessionTurnUsage(state)?.totalTokens).toBe(60);
  });

  it("accepts lower counters in a new connection without discarding earlier evidence", () => {
    let state = acceptSessionUsage(createSessionUsage(), usage(300, 50));
    state = invalidateSessionUsageObservation(state, true);
    expect(state.cumulative).toBeUndefined();
    state = acceptSessionUsage(state, usage(0));
    expect(state.cumulative?.totalTokens).toBe(0);
    expect(sessionSpendFromUsage(state)).toMatchObject({ totalTokens: 350, totalsKnown: false });
    state = acceptSessionUsage(state, usage(50, 10));
    expect(state.cumulative?.totalTokens).toBe(60);
    expect(sessionSpendFromUsage(state)).toMatchObject({ totalTokens: 350, totalsKnown: false });
  });

  it("trusts a whole-session snapshot again after a daemon restart", () => {
    const known = (input: number, output: number, costUsd: number): UsageInfo => ({ ...usage(input, output, costUsd), costKnown: true });
    let state = hydrateSessionUsage(createSessionUsage(), history([
      { turnId: "past", committedSequence: 10, outcome: "completed", inputTokens: 300, outputTokens: 50, totalTokens: 350 },
    ]));
    state = acceptSessionUsage(state, known(300, 50, 0.01));
    expect(sessionSpendFromUsage(state)).toMatchObject({ totalTokens: 350, totalsKnown: true, costKnown: true, costUsd: 0.01 });
    // The daemon restarts and the app reconnects.
    state = invalidateSessionUsageObservation(state, true);
    // Core (agenc-core #3607) answers for the resumed session with its whole totals and a known cost.
    const chatLook = { trustWholeSession: true };
    // With the chat look off the accounting stays as on main: a lower bound.
    expect(sessionSpendFromUsage(acceptSessionUsage(state, known(300, 50, 0.01)))).toMatchObject({ totalsKnown: false, costKnown: false });
    state = acceptSessionUsage(state, known(300, 50, 0.01), chatLook);
    expect(sessionSpendFromUsage(state)).toMatchObject({ totalTokens: 350, totalsKnown: true, costKnown: true, costUsd: 0.01 });
    state = beginSessionUsageTurn(state, "op");
    state = finishSessionUsageTurn(state, "new", "op", known(360, 60, 0.012), undefined, chatLook);
    expect(sessionSpendFromUsage(state)).toMatchObject({ totalTokens: 420, turns: 2, totalsKnown: true, costKnown: true, costUsd: 0.012 });
    expect(lastSessionTurnUsage(state)).toMatchObject({ totalTokens: 70, costKnown: true });
    expect(lastSessionTurnUsage(state)?.costUsd).toBeCloseTo(0.002);
  });

  it("ends a reconnect's doubt only with the chat look on, so the app with the switches off counts as on main", () => {
    const known: UsageInfo = { ...usage(300, 50, 0.01), costKnown: true };
    const afterReconnect = () => {
      let state = rendererReducer(createRendererState(), { type: "usage", sessionId: "s", usage: known });
      state = rendererReducer(state, { type: "ipc", receivedAt: 2, event: { kind: "session-observer-invalidated", sessionId: "s" } as never });
      state = rendererReducer(state, { type: "usage", sessionId: "s", usage: known });
      return state.sessionSpend.s;
    };
    expect(afterReconnect()).toMatchObject({ totalTokens: 350, totalsKnown: false, costKnown: false });
    vi.stubGlobal("window", { agenc: { timeline: true } });
    expect(afterReconnect()).toMatchObject({ totalTokens: 350, totalsKnown: true, costKnown: true, costUsd: 0.01 });
  });

  it("keeps a restarted counter a lower bound unless it covers everything seen before with a known cost", () => {
    const seen = (input: number, output: number, costUsd: number, costKnown: boolean): UsageInfo => ({ ...usage(input, output, costUsd), costKnown });
    const chatLook = { trustWholeSession: true };
    let state = acceptSessionUsage(createSessionUsage(), seen(300, 50, 0.01, true), chatLook);
    state = invalidateSessionUsageObservation(state, true);
    // Older Core: this process's tokens only, the restored cost, and "cost unknown".
    state = acceptSessionUsage(state, seen(0, 0, 0.01, false), chatLook);
    expect(sessionSpendFromUsage(state)).toMatchObject({ totalTokens: 350, totalsKnown: false, costKnown: false });
    // A known cost on counters below the earlier evidence proves nothing about the whole session.
    state = invalidateSessionUsageObservation(state, true);
    state = acceptSessionUsage(state, seen(100, 10, 0.003, true), chatLook);
    expect(sessionSpendFromUsage(state)).toMatchObject({ totalTokens: 350, totalsKnown: false, costKnown: false });
  });

  it("keeps partial observed calls as a lower bound when the terminal snapshot is unavailable", () => {
    let state = beginSessionUsageTurn(createSessionUsage(), "op");
    state = observeSessionUsageCall(state, "t", call("e", "a"));
    state = invalidateSessionUsageObservation(state);
    state = finishSessionUsageTurn(state, "t", "op", undefined);
    expect(lastSessionTurnUsage(state)).toBeUndefined();
    expect(sessionSpendFromUsage(state)).toMatchObject({
      totalTokens: 12, totalsKnown: false, modelUsage: [{ model: "a", totalTokens: 12 }],
    });
  });
});

describe("context provenance", () => {
  it("ignores usage promises launched in an earlier connection generation", () => {
    const state = createRendererState({ connectionGeneration: 2 });
    const stale = rendererReducer(state, { type: "usage", sessionId: "s", usage: usage(900), connectionGeneration: 1 });
    expect(stale).toBe(state);
    const current = rendererReducer(state, { type: "usage", sessionId: "s", usage: usage(10), connectionGeneration: 2 });
    expect(current.sessionSpend.s?.totalTokens).toBe(10);
  });
  it("matches the model and provider and normalizes only additive cache semantics", () => {
    const measurement = { promptTokens: 10, totalTokens: 12, provider: "anthropic", model: "a", cachedInputTokens: 30, cacheCreationInputTokens: 8 };
    expect(matchContextMeasurement(measurement, "anthropic", "b")).toBeUndefined();
    expect(matchContextMeasurement(measurement, "openai", "a")).toBeUndefined();
    expect(matchContextMeasurement({ promptTokens: 10, totalTokens: 12 }, "anthropic", "a")).toBeUndefined();
    expect(measuredContextTokens(measurement)).toBe(50);
    expect(measuredContextTokens({ ...measurement, provider: "openai" })).toBe(12);
  });

  it("invalidates on each model switch and rejects old event replay", () => {
    let state = rendererReducer(createRendererState(), {
      type: "promptSubmitted", sessionId: "s", operationId: "op", clientMessageId: "c", itemId: "u", content: "hi", submittedAt: 1,
    });
    const event = { kind: "turn-event" as const, sessionId: "s", operationId: "op", turnId: "t", event: { ...call("e", "a"), sequence: 1 } };
    state = rendererReducer(state, { type: "ipc", event, receivedAt: 2 });
    expect(state.liveContext.s).toMatchObject({ model: "a", totalTokens: 12 });
    state = rendererReducer(state, { type: "invalidateContext", sessionId: "s" });
    expect(state.liveContext.s).toBeUndefined();
    state = rendererReducer(state, { type: "ipc", event, receivedAt: 3 });
    expect(state.liveContext.s).toBeUndefined();
  });

  it("puts delta usage, never cumulative usage, on the transcript marker", () => {
    let state = rendererReducer(createRendererState(), { type: "usage", sessionId: "s", usage: usage(100) });
    state = rendererReducer(state, {
      type: "promptSubmitted", sessionId: "s", operationId: "op", clientMessageId: "c", itemId: "u", content: "hi", submittedAt: 1,
    });
    state = rendererReducer(state, { type: "ipc", receivedAt: 2, event: {
      kind: "turn-result", sessionId: "s", operationId: "op", turnId: "t",
      result: { stopReason: "completed", exitCode: 0, finalMessage: "ok", usage: usage(150, 10) },
    } });
    expect(state.sessionSpend.s?.totalTokens).toBe(160);
    expect(transcriptForSession(state, "s").find((item) => item.kind === "turn-result")).toMatchObject({ usage: { totalTokens: 60 } });
  });

  it("rejects context measurements and attribution when their sequence collides", () => {
    let state = rendererReducer(createRendererState(), {
      type: "promptSubmitted", sessionId: "s", operationId: "op", clientMessageId: "c", itemId: "u", content: "hi", submittedAt: 1,
    });
    state = rendererReducer(state, { type: "ipc", receivedAt: 2, event: {
      kind: "turn-event", sessionId: "s", operationId: "op", turnId: "t",
      event: { type: "text", delta: "hello", eventId: "text", sequence: 5 },
    } });
    state = rendererReducer(state, { type: "ipc", receivedAt: 3, event: {
      kind: "turn-event", sessionId: "s", operationId: "op", turnId: "t",
      event: { ...call("usage", "a", 100, 10), sequence: 5 },
    } });
    expect(state.sessions.s?.needsResync?.code).toBe("cursor_conflict");
    expect(state.liveContext.s).toBeUndefined();
    expect(state.usageAccounting.s?.turns.t).toBeUndefined();
  });

  it("reconciles usage when transcript hydration beats the local result event", () => {
    let state = rendererReducer(createRendererState(), { type: "usage", sessionId: "s", usage: usage(100) });
    state = rendererReducer(state, {
      type: "promptSubmitted", sessionId: "s", operationId: "op", clientMessageId: "c", itemId: "u", content: "hi", submittedAt: 1,
    });
    state = rendererReducer(state, { type: "hydrateStarted", sessionId: "s", requestId: "h" });
    state = rendererReducer(state, { type: "hydrateSucceeded", sessionId: "s", requestId: "h", snapshot: {
      schemaVersion: 2, sessionId: "s", runId: "r", historyEpoch: "e", asOfSequence: 10,
      entries: [{ id: "c", role: "user", text: "hi", sequence: 1, turnId: "t", clientMessageId: "c" }],
      turnResults: [
        { turnId: "t", committedSequence: 10, outcome: "completed", inputTokens: 50, outputTokens: 0, totalTokens: 50 },
      ],
    } });
    state = rendererReducer(state, { type: "ipc", receivedAt: 3, event: {
      kind: "turn-result", sessionId: "s", operationId: "op", turnId: "t",
      result: { stopReason: "completed", exitCode: 0, finalMessage: "ok", usage: usage(150) },
    } });
    expect(state.sessionSpend.s?.totalTokens).toBe(150);
    expect(state.usage.s?.totalTokens).toBe(50);
    expect(state.usageAccounting.s?.activeOperationId).toBeUndefined();
    expect(state.usageAccounting.s?.baseline).toBeUndefined();
  });
});

describe("local usage ledger", () => {
  it("records a turn once across duplicate delivery, including after midnight", () => {
    const entries = new Map<string, string>();
    vi.stubGlobal("window", { localStorage: {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
      key: (index: number) => [...entries.keys()][index] ?? null,
      get length() { return entries.size; },
    } });
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-09-01T12:00:00Z"));
      recordTurnUsage({ ...usage(10, 2, 5), costKnown: false }, "openai", "a", "s:t");
      vi.setSystemTime(new Date("2026-09-02T12:00:00Z"));
      recordTurnUsage({ ...usage(10, 2), costKnown: false }, "openai", "a", "s:t");
      expect(listDays()).toHaveLength(1);
      expect(listDays()[0]).toMatchObject({
        turns: 1, totalTokens: 12, costUsd: 0, costKnown: false,
        byProvider: { openai: { totalTokens: 12, costUsd: 0 } },
      });
    } finally { vi.useRealTimers(); }
  });
});
