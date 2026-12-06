import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { normalizeLegacyTranscript, normalizeTranscriptV2, pendingReviewCallsAfterShutdown } from "../src/main/transcript-snapshot.js";
import { Transcript } from "../src/renderer/src/components/Transcript.js";
import { createSessionProjection, isTurnBusy, isTurnInterruption, materializeTranscript, reduceSessionProjection, type SessionProjection } from "../src/renderer/src/sessionProjection.js";
import { createRendererState, rendererReducer } from "../src/renderer/src/store.js";
import type { StateSnapshot } from "../src/shared/types.js";

const turn = { sessionId: "session-1", operationId: "daemon-turn:turn-1", clientMessageId: "daemon-turn:turn-1",
  turnId: "turn-1", phase: "streaming" as const, startedAt: new Date(1).toISOString(),
  permissionRequestIds: [], elicitationRequestIds: [] };
const base = { schemaVersion: 2, sessionId: "session-1", runId: "run-1", historyEpoch: "epoch-1", asOfSequence: 3,
  messages: [{ messageId: "user-1", commitEventId: "user-event-1", committedSequence: 1,
    turnId: "turn-1", role: "user", text: "Work" }] };
const snapshot = (events: Record<string, unknown>[] = [], active = false) => normalizeTranscriptV2("session-1", {
  ...base, events, ...(active ? { activeTurn: { turnId: "turn-1" } } : {}),
});
const shutdown = { type: "turn_aborted", eventId: "abort-1", committedSequence: 3,
  payload: { turnId: "turn-1", reason: "daemon_shutdown" } };
const daemonState = (activeTurns: StateSnapshot["activeTurns"]): StateSnapshot => ({
  status: "connected", statusDetail: null, agencHome: "/tmp/agenc", homeDir: "/tmp", socketPath: "/tmp/socket",
  appVersion: "test", sessions: [], agents: [], uptimeMs: 1, providers: [], defaultProvider: null,
  defaultModel: null, activeTurns, pendingPermissions: [], pendingElicitations: [],
});

describe("restart turn reconciliation", () => {
  it.each(["daemon_shutdown", "process_killed"] as const)(
    "pairs a snapshot-first %s abort with its late live notice and clears Continue on resume",
    (reason) => {
      let state = reduceSessionProjection(createSessionProjection(), { type: "turn_state", activeTurn: turn });
      state = reduceSessionProjection(state, { type: "hydrate_started", requestId: "first" });
      state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "first",
        snapshot: snapshot([{ ...shutdown, payload: { turnId: "turn-1", reason } }]), marks: [] });
      state = reduceSessionProjection(state, { type: "turn_error", turnId: turn.turnId,
        operationId: turn.operationId, message: "The daemon stopped during this turn.", receivedAt: 1 });
      expect(materializeTranscript(state).filter(isTurnInterruption)).toHaveLength(1);

      state = reduceSessionProjection(state, { type: "connection_invalidated" });
      state = reduceSessionProjection(state, { type: "hydrate_started", requestId: "refresh" });
      state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "refresh",
        snapshot: snapshot([{ ...shutdown, payload: { turnId: "turn-1", reason } }]), marks: [] });
      expect(materializeTranscript(state).filter(isTurnInterruption)).toHaveLength(1);
      state = reduceSessionProjection(state, { type: "turn_state", activeTurn: turn });
      state = reduceSessionProjection(state, { type: "turn_result", turnId: turn.turnId, operationId: turn.operationId,
        result: { stopReason: "completed", exitCode: 0, finalMessage: "Done" }, receivedAt: 2 });
      const notices = materializeTranscript(state).filter(isTurnInterruption);
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({ abortReason: reason, continued: true });
      const markup = renderToStaticMarkup(createElement(Transcript, {
        items: materializeTranscript(state), streaming: false, sessionKey: "session-1", cwd: "/tmp", onContinue: () => true,
      }));
      expect(markup).not.toContain(">Continue</button>");
    },
  );

  it("pairs a late event-identified abort with its exact durable failure", () => {
    const second = { type: "turn_aborted", eventId: "abort-2", committedSequence: 5,
      payload: { turnId: "turn-1", reason: "process_killed" } };
    let state = reduceSessionProjection(createSessionProjection(), { type: "turn_state", activeTurn: turn });
    state = reduceSessionProjection(state, { type: "hydrate_started", requestId: "first" });
    state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "first",
      snapshot: normalizeTranscriptV2("session-1", { ...base, asOfSequence: 5,
        events: [shutdown, second] }), marks: [] });
    state = reduceSessionProjection(state, { type: "turn_error", turnId: turn.turnId,
      operationId: turn.operationId, eventId: "abort-2",
      message: "The daemon stopped during this turn.", receivedAt: 1 });
    expect(materializeTranscript(state).filter(isTurnInterruption)).toHaveLength(2);
    expect(state.canonical.filter(entry => entry.interruptionClaimed).map(entry => entry.eventId)).toEqual(["abort-2"]);
  });

  it("upgrades a transport notice when Core later names the same abort", () => {
    let state = reduceSessionProjection(createSessionProjection(), { type: "turn_state", activeTurn: turn });
    state = reduceSessionProjection(state, { type: "turn_error", turnId: turn.turnId,
      operationId: turn.operationId, message: "The daemon stopped during this turn.", receivedAt: 1 });
    state = reduceSessionProjection(state, { type: "turn_error", turnId: turn.turnId,
      operationId: turn.operationId, eventId: "abort-1",
      message: "The daemon stopped during this turn.", receivedAt: 2 });
    expect(state.overlay.filter(entry => entry.item.kind === "error")).toHaveLength(1);
    expect(state.overlay.find(entry => entry.item.kind === "error")?.eventId).toBe("abort-1");
    state = reduceSessionProjection(state, { type: "hydrate_started", requestId: "first" });
    state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "first",
      snapshot: snapshot([shutdown]), marks: [] });
    expect(materializeTranscript(state).filter(isTurnInterruption)).toHaveLength(1);
  });

  it("keeps only the second snapshot-first restart actionable for the same turn", () => {
    const second = { type: "turn_aborted", eventId: "abort-2", committedSequence: 5,
      payload: { turnId: "turn-1", reason: "process_killed" } };
    let state = reduceSessionProjection(createSessionProjection(), { type: "turn_state", activeTurn: turn });
    state = reduceSessionProjection(state, { type: "hydrate_started", requestId: "first" });
    state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "first",
      snapshot: snapshot([shutdown]), marks: [] });
    state = reduceSessionProjection(state, { type: "turn_error", turnId: turn.turnId,
      operationId: turn.operationId, eventId: "abort-1",
      message: "The daemon stopped during this turn.", receivedAt: 1 });
    state = reduceSessionProjection(state, { type: "connection_invalidated" });
    state = reduceSessionProjection(state, { type: "turn_state", activeTurn: turn });
    expect(materializeTranscript(state).filter(isTurnInterruption)).toMatchObject([{ continued: true }]);

    state = reduceSessionProjection(state, { type: "hydrate_started", requestId: "second" });
    state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "second",
      snapshot: normalizeTranscriptV2("session-1", { ...base, asOfSequence: 5,
        events: [shutdown, second] }), marks: [] });
    state = reduceSessionProjection(state, { type: "turn_error", turnId: turn.turnId,
      operationId: turn.operationId, eventId: "abort-2",
      message: "The daemon stopped during this turn.", receivedAt: 2 });
    const notices = materializeTranscript(state).filter(isTurnInterruption);
    expect(notices).toHaveLength(2);
    expect(notices).toMatchObject([{ continued: true }, { continued: false }]);
    const markup = renderToStaticMarkup(createElement(Transcript, {
      items: materializeTranscript(state), streaming: false, sessionKey: "session-1", cwd: "/tmp", onContinue: () => true,
    }));
    expect(markup.match(/>Continue<\/button>/gu)).toHaveLength(1);
  });

  it("keeps the next turn's own notice while an earlier turn's notice is still unpaired", () => {
    const render = (state: SessionProjection) => renderToStaticMarkup(createElement(Transcript, {
      items: materializeTranscript(state), streaming: false, sessionKey: "session-1", cwd: "/tmp", onContinue: () => true,
    }));
    let state = reduceSessionProjection(createSessionProjection(), { type: "turn_state",
      activeTurn: { ...turn, operationId: "op-1", clientMessageId: "cm-1" } });
    state = reduceSessionProjection(state, { type: "turn_error", turnId: "turn-1", operationId: "op-1",
      message: "The daemon stopped during this turn.", receivedAt: 1 });
    // No hydration has paired it yet. The user sends again, Core takes it as
    // turn-2, and a second restart interrupts that turn too.
    state = reduceSessionProjection(state, { type: "submit_requested", operationId: "op-2", clientMessageId: "cm-2",
      itemId: "user-cm-2", content: "Next", submittedAt: 2 });
    state = reduceSessionProjection(state, { type: "turn_state",
      activeTurn: { ...turn, operationId: "op-2", clientMessageId: "cm-2", turnId: "turn-2" } });
    state = reduceSessionProjection(state, { type: "turn_error", turnId: "turn-2", operationId: "op-2",
      message: "The daemon stopped during this turn.", receivedAt: 3 });
    expect(materializeTranscript(state).filter(isTurnInterruption)).toMatchObject([{ turnId: "turn-1" }, { turnId: "turn-2" }]);
    expect(render(state).match(/>Continue<\/button>/gu)).toHaveLength(1);
    // A second delivery of turn-2's notice is still the same notice.
    state = reduceSessionProjection(state, { type: "turn_error", turnId: "turn-2", operationId: "op-2",
      message: "The daemon stopped during this turn.", receivedAt: 4 });
    expect(materializeTranscript(state).filter(isTurnInterruption)).toHaveLength(2);
  });

  it("pairs a transport notice with its abort although a later event of the session reached the renderer first", () => {
    let state = reduceSessionProjection(createSessionProjection(), { type: "hydrate_started", requestId: "open" });
    state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "open",
      snapshot: normalizeTranscriptV2("session-1", { ...base, asOfSequence: 1, events: [] }), marks: [] });
    state = reduceSessionProjection(state, { type: "turn_state",
      activeTurn: { ...turn, operationId: "op-1", clientMessageId: "cm-1" } });
    // Core wrote the abort at 3, then the aborted call's token count at 4,
    // which reached the renderer before main's transport notice.
    state = reduceSessionProjection(state, { type: "live_event", receivedAt: 2, envelope: {
      operationId: "op-1", turnId: "turn-1", event: { type: "context_usage", promptTokens: 10, totalTokens: 12,
        eventId: "usage-4", sequence: 4, runId: "run-1", historyEpoch: "epoch-1" } } });
    expect(state.appliedCursor).toBe(4);
    state = reduceSessionProjection(state, { type: "turn_error", turnId: "turn-1", operationId: "op-1",
      message: "The daemon stopped during this turn.", receivedAt: 3 });
    state = reduceSessionProjection(state, { type: "connection_invalidated" });
    state = reduceSessionProjection(state, { type: "hydrate_started", requestId: "reconnect" });
    state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "reconnect",
      snapshot: normalizeTranscriptV2("session-1", { ...base, asOfSequence: 4, events: [shutdown] }), marks: [] });
    expect(materializeTranscript(state).filter(isTurnInterruption)).toMatchObject([{ abortReason: "daemon_shutdown" }]);
    const markup = renderToStaticMarkup(createElement(Transcript, {
      items: materializeTranscript(state), streaming: false, sessionKey: "session-1", cwd: "/tmp", onContinue: () => true,
    }));
    expect(markup.match(/>Continue<\/button>/gu)).toHaveLength(1);
  });

  it.each(["process_killed", "daemon_shutdown"] as const)(
    "renders one actionable interruption after a live disconnect hydrates as %s",
    (reason) => {
      let state = reduceSessionProjection(createSessionProjection(), { type: "turn_state", activeTurn: turn });
      state = reduceSessionProjection(state, { type: "turn_error", turnId: turn.turnId,
        operationId: turn.operationId, message: "The daemon stopped during this turn.", receivedAt: 1 });
      state = reduceSessionProjection(state, { type: "connection_invalidated" });
      state = reduceSessionProjection(state, { type: "hydrate_started", requestId: "reconnect" });
      state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "reconnect",
        snapshot: snapshot([{ ...shutdown, payload: { turnId: "turn-1", reason } }]), marks: [] });

      const notices = materializeTranscript(state).filter(item => item.kind === "error" &&
        item.text === "The daemon stopped during this turn.");
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({ abortReason: reason });
      const markup = renderToStaticMarkup(createElement(Transcript, {
        items: materializeTranscript(state), streaming: false, sessionKey: "session-1", cwd: "/tmp", onContinue: () => true,
      }));
      expect(markup.match(/The daemon stopped during this turn\./gu)).toHaveLength(1);
      expect(markup.match(/>Continue<\/button>/gu)).toHaveLength(1);
    },
  );

  it.each(["daemon_shutdown", "process_killed"] as const)(
    "keeps only the second interruption actionable when it hydrates as %s",
    (secondReason) => {
      let state = reduceSessionProjection(createSessionProjection(), { type: "turn_state", activeTurn: turn });
      state = reduceSessionProjection(state, { type: "turn_error", turnId: turn.turnId,
        operationId: turn.operationId, message: "The daemon stopped during this turn.", receivedAt: 1 });
      state = reduceSessionProjection(state, { type: "connection_invalidated" });
      state = reduceSessionProjection(state, { type: "hydrate_started", requestId: "first" });
      state = reduceSessionProjection(state, { type: "turn_state", activeTurn: turn });
      expect(materializeTranscript(state).filter(item => item.kind === "error")).toMatchObject([{ continued: true }]);
      state = reduceSessionProjection(state, { type: "turn_error", turnId: turn.turnId,
        operationId: turn.operationId, message: "The daemon stopped during this turn.", receivedAt: 2 });
      const liveNotices = materializeTranscript(state).filter(item => item.kind === "error");
      expect(liveNotices).toHaveLength(2);
      expect(liveNotices[0]).toMatchObject({ continued: true });
      expect(liveNotices[1]).not.toMatchObject({ continued: true });
      state = reduceSessionProjection(state, { type: "connection_invalidated" });
      state = reduceSessionProjection(state, { type: "hydrate_started", requestId: "second" });
      // The old request can finish after the second disconnect; only the latest
      // request may install the two durable aborts.
      state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "first",
        snapshot: snapshot([shutdown]), marks: [] });
      const both = normalizeTranscriptV2("session-1", { ...base, asOfSequence: 5,
        events: [shutdown, { type: "turn_aborted", eventId: "abort-2", committedSequence: 5,
          payload: { turnId: "turn-1", reason: secondReason } }] });
      state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "second",
        snapshot: snapshot([shutdown]), marks: [] });
      expect(materializeTranscript(state).filter(isTurnInterruption)).toHaveLength(2);
      state = reduceSessionProjection(state, { type: "connection_invalidated" });
      state = reduceSessionProjection(state, { type: "hydrate_started", requestId: "third" });
      state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "third",
        snapshot: both, marks: [] });
      const notices = materializeTranscript(state).filter(isTurnInterruption);
      expect(notices).toMatchObject([{ continued: true }, { continued: false }]);
      const render = () => renderToStaticMarkup(createElement(Transcript, {
        items: materializeTranscript(state), streaming: false, sessionKey: "session-1", cwd: "/tmp", onContinue: () => true,
      }));
      expect(render().match(/>Continue<\/button>/gu)).toHaveLength(1);
      state = reduceSessionProjection(state, { type: "connection_invalidated" });
      state = reduceSessionProjection(state, { type: "hydrate_started", requestId: "fourth" });
      state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "fourth",
        snapshot: both, marks: [] });
      expect(render().match(/>Continue<\/button>/gu)).toHaveLength(1);
    },
  );

  it("keeps a streaming turn busy when a legacy transcript has no active-turn authority", () => {
    for (const legacy of [normalizeLegacyTranscript("session-1", []),
      normalizeLegacyTranscript("session-1", [{ role: "user", text: "Still working" }])]) {
      let state = reduceSessionProjection(createSessionProjection(), { type: "turn_state", activeTurn: turn });
      state = reduceSessionProjection(state, { type: "hydrate_started", requestId: "legacy" });
      state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "legacy", snapshot: legacy, marks: [] });
      expect(state.turn.phase).toBe("streaming");
      expect(isTurnBusy(state.turn)).toBe(true);
    }
  });
  it("keeps a turn Desktop reserved but Core has not taken when the transcript names no active turn", () => {
    // Core's transcript can only name a turn Core took. After a reload, the
    // reservation is known from the daemon state alone.
    const reserved = { sessionId: "session-1", operationId: "op-10", clientMessageId: "message-10",
      phase: "submitting" as const, startedAt: new Date(1).toISOString(),
      permissionRequestIds: [], elicitationRequestIds: [] };
    let state = createRendererState({ sessions: { "session-1": createSessionProjection() } });
    state = rendererReducer(state, { type: "state", snapshot: daemonState([reserved]) });
    state = rendererReducer(state, { type: "hydrateStarted", sessionId: "session-1", requestId: "reload" });
    state = rendererReducer(state, { type: "hydrateSucceeded", sessionId: "session-1", requestId: "reload",
      snapshot: snapshot() });
    expect(state.sessions["session-1"]!.turn).toMatchObject({ phase: "submitting", operationId: "op-10" });

    // The send then fails before Core takes it, and the turn ends there.
    state = rendererReducer(state, { type: "ipc", event: { kind: "turn-error", sessionId: "session-1",
      operationId: "op-10", clientMessageId: "message-10", code: "PROMPT_FAILED", retryable: true,
      message: "Core could not start the turn" }, receivedAt: 2 });
    expect(isTurnBusy(state.sessions["session-1"]!.turn)).toBe(false);
    expect(state.sessions["session-1"]!.turn.lastOutcome).toMatchObject({ operationId: "op-10" });
  });
  it("keeps a send main has not reserved yet when a fresh daemon state lists no turn for it", () => {
    let state = createRendererState({ sessions: { "session-1": createSessionProjection() } });
    state = rendererReducer(state, { type: "promptSubmitted", sessionId: "session-1", operationId: "op-11",
      clientMessageId: "message-11", itemId: "item-11", content: "Eleventh", submittedAt: 1 });
    expect(isTurnBusy(state.sessions["session-1"]!.turn)).toBe(true);
    state = rendererReducer(state, { type: "state", snapshot: daemonState([]) });
    expect(state.sessions["session-1"]!.turn).toMatchObject({ phase: "submitting", operationId: "op-11" });
  });
  it("keeps a resumed turn that arrived while an older idle transcript was loading", () => {
    let state = createRendererState();
    state = rendererReducer(state, { type: "hydrateStarted", sessionId: "session-1", requestId: "reconnect" });
    state = rendererReducer(state, { type: "ipc", event: { kind: "turn-state", turn }, receivedAt: 1 });
    expect(isTurnBusy(state.sessions["session-1"]!.turn)).toBe(true);

    state = rendererReducer(state, { type: "hydrateSucceeded", sessionId: "session-1", requestId: "reconnect",
      snapshot: snapshot([shutdown]) });
    expect(state.sessions["session-1"]!.turn).toMatchObject({ phase: "streaming", operationId: turn.operationId });
    state = rendererReducer(state, { type: "ipc", event: {
      kind: "turn-event", sessionId: "session-1", operationId: turn.operationId, turnId: turn.turnId,
      event: { type: "text_delta", delta: "Still working", eventId: "text-4", sequence: 4,
        runId: "run-1", historyEpoch: "epoch-1" },
    }, receivedAt: 2 });
    expect(isTurnBusy(state.sessions["session-1"]!.turn)).toBe(true);
    state = rendererReducer(state, { type: "stopRequested", sessionId: "session-1", operationId: turn.operationId });
    expect(state.sessions["session-1"]!.turn.phase).toBe("stopping");
    state = rendererReducer(state, { type: "ipc", event: {
      kind: "turn-result", sessionId: "session-1", operationId: turn.operationId, turnId: turn.turnId,
      result: { stopReason: "completed", exitCode: 0, finalMessage: "Still working. Done." },
    }, receivedAt: 3 });
    const projection = state.sessions["session-1"]!;
    expect(projection.turn.phase).toBe("completed");
    const items = materializeTranscript(projection);
    expect(items).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "error", abortReason: "daemon_shutdown", continued: true }),
    ]));
    const markup = renderToStaticMarkup(createElement(Transcript, {
      items, streaming: false, sessionKey: "session-1", cwd: "/tmp", onContinue: () => true,
    }));
    expect(markup).not.toContain(">Continue</button>");

    state = rendererReducer(state, { type: "hydrateStarted", sessionId: "session-1", requestId: "refresh" });
    state = rendererReducer(state, { type: "hydrateSucceeded", sessionId: "session-1", requestId: "refresh",
      snapshot: snapshot([shutdown]) });
    const refreshedMarkup = renderToStaticMarkup(createElement(Transcript, {
      items: materializeTranscript(state.sessions["session-1"]!), streaming: false,
      sessionKey: "session-1", cwd: "/tmp", onContinue: () => true,
    }));
    expect(refreshedMarkup).not.toContain(">Continue</button>");
  });

  it("keeps a late shutdown snapshot non-actionable when the resumed turn completed during hydration", () => {
    let state = createRendererState();
    state = rendererReducer(state, { type: "hydrateStarted", sessionId: "session-1", requestId: "reconnect" });
    state = rendererReducer(state, { type: "ipc", event: { kind: "turn-state", turn }, receivedAt: 1 });
    state = rendererReducer(state, { type: "ipc", event: {
      kind: "turn-event", sessionId: "session-1", operationId: turn.operationId, turnId: turn.turnId,
      event: { type: "text_delta", delta: "Finished", eventId: "text-4", sequence: 4,
        runId: "run-1", historyEpoch: "epoch-1" },
    }, receivedAt: 2 });
    state = rendererReducer(state, { type: "ipc", event: {
      kind: "turn-result", sessionId: "session-1", operationId: turn.operationId, turnId: turn.turnId,
      result: { stopReason: "completed", exitCode: 0, finalMessage: "Finished" },
    }, receivedAt: 3 });
    state = rendererReducer(state, { type: "hydrateSucceeded", sessionId: "session-1", requestId: "reconnect",
      snapshot: snapshot([shutdown]) });
    const markup = renderToStaticMarkup(createElement(Transcript, {
      items: materializeTranscript(state.sessions["session-1"]!), streaming: false,
      sessionKey: "session-1", cwd: "/tmp", onContinue: () => true,
    }));
    expect(markup).toContain("Finished");
    expect(markup).not.toContain(">Continue</button>");
  });

  it("clears a daemon-started turn when the authoritative reconnect state and transcript have no active turn", () => {
    let state = createRendererState({ sessions: { "session-1": reduceSessionProjection(createSessionProjection(),
      { type: "turn_state", activeTurn: turn }) } });
    state = rendererReducer(state, { type: "state", snapshot: daemonState([]) });
    expect(isTurnBusy(state.sessions["session-1"]!.turn)).toBe(false);
    state = rendererReducer(state, { type: "hydrateStarted", sessionId: "session-1", requestId: "reconnect" });
    state = rendererReducer(state, { type: "hydrateSucceeded", sessionId: "session-1", requestId: "reconnect",
      snapshot: snapshot([shutdown]) });
    expect(isTurnBusy(state.sessions["session-1"]!.turn)).toBe(false);
  });

  it("keeps a review pending after Core records a pending remains_unknown resolution", async () => {
    const review = { version: 1, kind: "effect_review_resolution", disposition: "remains_unknown",
      actorKind: "system_settlement", actorId: "core", evidenceKind: "idempotency_lookup",
      evidenceRef: "lookup:unknown", evidenceSha256: "a".repeat(64), reviewedAt: new Date(2).toISOString(),
      workflowStatus: "pending" };
    const replay = vi.fn(async () => ({ runId: "run-1", afterSequence: 0, limit: 200, hasMore: false,
      nextAfterSequence: 4, gap: null, source: { kind: "run_journal" as const, available: true, sequenceScope: "run" as const },
      events: [
        { sequence: 2, eventId: "unknown-1", runId: "run-1", category: "run", kind: "effect_unknown_outcome",
          event: "effect_unknown_outcome", payload: { runId: "run-1", stepId: "step-1", callId: "call-7", requiresReview: true } },
        { sequence: 4, eventId: "review-1", runId: "run-1", category: "run", kind: "effect_review_resolved",
          event: "effect_review_resolved", payload: { runId: "run-1", stepId: "step-1", callId: "call-7", resolution: review } },
      ],
    }));
    expect(await pendingReviewCallsAfterShutdown(snapshot([shutdown]), replay)).toEqual(["call-7"]);
  });

  it("finds a pending review after an abrupt kill, not only after a graceful shutdown", async () => {
    const killed = { ...shutdown, payload: { turnId: "turn-1", reason: "process_killed" } };
    const replay = vi.fn(async () => ({ runId: "run-1", afterSequence: 0, limit: 200, hasMore: false,
      nextAfterSequence: 2, gap: null, source: { kind: "run_journal" as const, available: true, sequenceScope: "run" as const },
      events: [
        { sequence: 2, eventId: "unknown-1", runId: "run-1", category: "run", kind: "effect_unknown_outcome",
          event: "effect_unknown_outcome", payload: { runId: "run-1", stepId: "step-1", callId: "call-7", requiresReview: true } },
      ],
    }));
    expect(await pendingReviewCallsAfterShutdown(snapshot([killed]), replay)).toEqual(["call-7"]);
  });

  it("clears a call after an operator decides its outcome stays unknown", async () => {
    const review = { version: 1, kind: "effect_review_resolution", disposition: "remains_unknown",
      actorKind: "operator", actorId: "user", evidenceKind: "operator_evidence",
      evidenceRef: "note:abandon", evidenceSha256: "c".repeat(64), reviewedAt: new Date(2).toISOString(),
      workflowStatus: "abandoned" };
    const replay = vi.fn(async () => ({ runId: "run-1", afterSequence: 0, limit: 200, hasMore: false,
      nextAfterSequence: 4, gap: null, source: { kind: "run_journal" as const, available: true, sequenceScope: "run" as const },
      events: [
        { sequence: 2, eventId: "unknown-1", runId: "run-1", category: "run", kind: "effect_unknown_outcome",
          event: "effect_unknown_outcome", payload: { runId: "run-1", stepId: "step-1", callId: "call-7", requiresReview: true } },
        { sequence: 4, eventId: "review-1", runId: "run-1", category: "run", kind: "effect_review_resolved",
          event: "effect_review_resolved", payload: { runId: "run-1", stepId: "step-1", callId: "call-7", resolution: review } },
      ],
    }));
    expect(await pendingReviewCallsAfterShutdown(snapshot([shutdown]), replay)).toEqual([]);
  });

  it("does not let legacy review evidence lift Core's review gate", async () => {
    const replay = vi.fn(async () => ({ runId: "run-1", afterSequence: 0, limit: 200, hasMore: false,
      nextAfterSequence: 4, gap: null, source: { kind: "run_journal" as const, available: true, sequenceScope: "run" as const },
      events: [
        { sequence: 2, eventId: "unknown-1", runId: "run-1", category: "run", kind: "effect_unknown_outcome",
          event: "effect_unknown_outcome", payload: { callId: "call-7", requiresReview: true } },
        { sequence: 3, eventId: "legacy-1", runId: "run-1", category: "run", kind: "effect_review_resolved",
          event: "effect_review_resolved", payload: { callId: "call-7", resolution: "operator checked" } },
        { sequence: 4, eventId: "legacy-2", runId: "run-1", category: "run", kind: "effect_review_resolved",
          event: "effect_review_resolved", payload: { callId: "call-7" } },
      ],
    }));
    expect(await pendingReviewCallsAfterShutdown(snapshot([shutdown]), replay)).toEqual(["call-7"]);
  });

  it("clears a call after a confirmed terminal review", async () => {
    const replay = vi.fn(async () => ({ runId: "run-1", afterSequence: 0, limit: 200, hasMore: false,
      nextAfterSequence: 4, gap: null, source: { kind: "run_journal" as const, available: true, sequenceScope: "run" as const },
      events: [
        { sequence: 2, eventId: "unknown-1", runId: "run-1", category: "run", kind: "effect_unknown_outcome",
          event: "effect_unknown_outcome", payload: { callId: "call-7", requiresReview: true } },
        { sequence: 4, eventId: "review-1", runId: "run-1", category: "run", kind: "effect_review_resolved",
          event: "effect_review_resolved", payload: { callId: "call-7", resolution: {
            version: 1, kind: "effect_review_resolution", disposition: "confirmed_no_effect",
            actorKind: "operator", actorId: "owner", evidenceKind: "operator_evidence", evidenceRef: "ticket-1",
            evidenceSha256: "a".repeat(64), reviewedAt: new Date(2).toISOString(), workflowStatus: "resolved",
            domainAction: "retry_new_attempt",
          } } },
      ],
    }));
    expect(await pendingReviewCallsAfterShutdown(snapshot([shutdown]), replay)).toEqual([]);
  });

  it("accepts an authoritative resumption after a generic shutdown cancellation and shows one notice", () => {
    let state = createSessionProjection();
    state = reduceSessionProjection(state, { type: "turn_state", activeTurn: { ...turn, operationId: "send-1", clientMessageId: "client-1" } });
    state = reduceSessionProjection(state, { type: "turn_error", turnId: "turn-1", operationId: "send-1",
      message: "The request was cancelled. Send the message again.", receivedAt: 2 });
    state = reduceSessionProjection(state, { type: "connection_invalidated" });
    state = reduceSessionProjection(state, { type: "hydrate_started", requestId: "reconnect" });
    state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "reconnect",
      snapshot: snapshot([
        { type: "turn_failed", eventId: "cancelled-1", committedSequence: 2,
          payload: { turnId: "turn-1", code: "request_cancelled",
            message: "The request was cancelled. Send the message again." } },
        shutdown,
      ], true), marks: [] });
    state = reduceSessionProjection(state, { type: "turn_state", activeTurn: turn });
    const errors = materializeTranscript(state).filter(item => item.kind === "error");
    expect(state.turn.phase).toBe("streaming");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ text: "The daemon stopped during this turn.", continued: true });
    state = reduceSessionProjection(state, { type: "turn_result", turnId: "turn-1", operationId: turn.operationId,
      result: { stopReason: "completed", exitCode: 0, finalMessage: "Done" }, receivedAt: 4 });
    state = reduceSessionProjection(state, { type: "turn_state", activeTurn: turn });
    expect(isTurnBusy(state.turn)).toBe(false);
  });

  it("recognizes a new daemon operation for the same turn across connections without relying on a notice", () => {
    let state = reduceSessionProjection(createSessionProjection(), { type: "turn_state", activeTurn: {
      ...turn, operationId: "send-1", clientMessageId: "client-1",
    } });
    state = reduceSessionProjection(state, { type: "turn_result", operationId: "send-1", turnId: "turn-1",
      result: { stopReason: "errored", exitCode: 1, finalMessage: "Send the message again." }, receivedAt: 2 });
    state = reduceSessionProjection(state, { type: "connection_invalidated" });
    state = reduceSessionProjection(state, { type: "turn_state", activeTurn: turn });
    expect(state.turn.phase).toBe("streaming");
    expect(state.turn.operationId).toBe("daemon-turn:turn-1");
  });

  it("accepts the same logical turn on a second restart although the synthetic operation id repeats", () => {
    let state = reduceSessionProjection(createSessionProjection(), { type: "turn_state", activeTurn: turn });
    state = reduceSessionProjection(state, { type: "turn_error", operationId: turn.operationId,
      turnId: turn.turnId, message: "The request was cancelled. Send the message again.", receivedAt: 2 });
    state = reduceSessionProjection(state, { type: "connection_invalidated" });
    state = reduceSessionProjection(state, { type: "turn_state", activeTurn: turn });
    expect(state.turn.phase).toBe("streaming");
  });
});
