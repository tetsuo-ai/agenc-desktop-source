import { describe, expect, it } from "vitest";

import { checklistWrittenInLatestTurn, latestTodos } from "../src/renderer/src/components/TodoCard.js";

import { inspectTurnNotification, toUiTurnEventFromNotification } from "../src/main/turn-notification.js";
import { normalizeTranscriptV2 } from "../src/main/transcript-snapshot.js";
import { unansweredUserItem } from "../src/renderer/src/sessionRecovery.js";

import type {
  PromptAdmission,
  StateSnapshot,
  TranscriptSnapshot,
  UiTurnEvent,
} from "../src/shared/types.js";
import {
  createSessionProjection,
  isTurnBusy,
  materializeTranscript,
  reduceSessionProjection,
  type LiveEventEnvelope,
  type SessionProjection,
} from "../src/renderer/src/sessionProjection.js";
import {
  createRendererState,
  rendererReducer,
  transcriptForSession,
} from "../src/renderer/src/store.js";
import {
  RESYNC_RETRY_MAX_MS,
  resyncRetryDelay,
} from "../src/renderer/src/resync.js";

const NOW = Date.parse("2026-08-17T00:00:00.000Z");

function daemonState(status: StateSnapshot["status"]): StateSnapshot {
  return {
    status,
    statusDetail: null,
    agencHome: "/tmp/agenc",
    homeDir: "/tmp",
    socketPath: "/tmp/agenc.sock",
    appVersion: "test",
    sessions: [],
    agents: [],
    uptimeMs: 1,
    providers: [],
    defaultProvider: null,
    defaultModel: null,
    activeTurns: [],
    pendingPermissions: [],
    pendingElicitations: [],
  };
}

function submit(
  state: SessionProjection,
  operationId = "op-1",
  clientMessageId = "client-1",
  content = "hello",
): SessionProjection {
  return reduceSessionProjection(state, {
    type: "submit_requested",
    operationId,
    clientMessageId,
    itemId: `user-${clientMessageId}`,
    content,
    submittedAt: NOW,
  });
}

function live(
  state: SessionProjection,
  event: UiTurnEvent,
  overrides: Partial<LiveEventEnvelope> = {},
): SessionProjection {
  return reduceSessionProjection(state, {
    type: "live_event",
    envelope: {
      event,
      operationId: "op-1",
      clientMessageId: "client-1",
      turnId: "turn-1",
      ...overrides,
    },
    receivedAt: NOW + 10,
  });
}

function snapshot(
  entries: TranscriptSnapshot["entries"],
  options: Partial<TranscriptSnapshot> = {},
): TranscriptSnapshot {
  return {
    schemaVersion: 2,
    sessionId: "session-1",
    historyEpoch: "epoch-1",
    asOfSequence: 10,
    entries,
    ...options,
  };
}

describe("session projection turn state", () => {
  it("reopens a real canonical terminal snapshot with its failure detail, without a live event", () => {
    const reason = "Auto-compaction failed: invalid summary";
    const reopened = normalizeTranscriptV2("session-1", {
      schemaVersion: 2, sessionId: "session-1", runId: "run-1", historyEpoch: "epoch-1", asOfSequence: 3,
      messages: [{ messageId: "user-1", commitEventId: "event-1", committedSequence: 1,
        turnId: "turn-1", role: "user", text: "Read the file" }],
      turnResults: [{ turnId: "turn-1", committedSequence: 3, outcome: "errored" }],
      events: [{ type: "turn_failed", eventId: "failed-1", committedSequence: 3,
        payload: { turnId: "turn-1", code: "compact_failed", message: reason } }],
    });
    const hydrate = (state: SessionProjection) => reduceSessionProjection(
      reduceSessionProjection(state, { type: "hydrate_started", requestId: "reopen" }),
      { type: "hydrate_succeeded", requestId: "reopen", snapshot: reopened, marks: [] },
    );
    const restored = hydrate(createSessionProjection());
    const items = materializeTranscript(restored);
    expect(items.map(item => item.kind)).toEqual(["user", "error", "turn-result"]);
    expect(items[1]).toMatchObject({ text: reason });
    expect(items[2]).toMatchObject({ kind: "turn-result", failureDetailShown: true });
    expect(unansweredUserItem(items)).toBeUndefined();
    expect(materializeTranscript(hydrate(restored)).filter(item => item.kind === "error")).toHaveLength(1);
    expect(isTurnBusy(restored.turn)).toBe(false);

    const withNewUser = submit(restored, "op-new", "client-new", "try something else");
    expect(unansweredUserItem(materializeTranscript(withNewUser))?.text).toBe("try something else");
  });

  it("replaces a matching live error with one canonical error while preserving partial output", () => {
    const reason = "Provider could not finish";
    let state = live(submit(createSessionProjection()), { type: "text_delta", delta: "Partial answer" });
    state = reduceSessionProjection(state, { type: "turn_error", operationId: "op-1",
      turnId: "turn-1", message: reason, receivedAt: NOW + 30 });
    state = reduceSessionProjection(state, { type: "hydrate_started", requestId: "reopen" });
    state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "reopen", marks: [],
      snapshot: snapshot([], { turnFailures: [{ turnId: "turn-1", eventId: "failed-1",
        committedSequence: 3, reason }] }) });
    const items = materializeTranscript(state);
    expect(items.filter(item => item.kind === "error")).toHaveLength(1);
    expect(items.some(item => item.kind === "assistant" && item.text === "Partial answer")).toBe(true);
  });

  it("silences only a same-turn generic terminal marker, retaining other failures and assistant text", () => {
    const projection = createSessionProjection({ canonical: [
      { layer: "canonical", turnId: "turn-1", sequence: 1,
        item: { kind: "assistant", id: "partial", text: "Partial answer" } },
      { layer: "canonical", turnId: "turn-1", sequence: 2,
        item: { kind: "error", id: "detail", text: "Compaction could not shrink the context enough" } },
      { layer: "canonical", turnId: "turn-1", orderAfterSequence: 2,
        item: { kind: "turn-result", id: "same", ok: false, text: "turn errored" } },
      { layer: "canonical", turnId: "turn-2", orderAfterSequence: 3,
        item: { kind: "turn-result", id: "other", ok: false, text: "turn errored" } },
      { layer: "canonical", turnId: "turn-1", orderAfterSequence: 4,
        item: { kind: "turn-result", id: "specific", ok: false, text: "Connection lost" } },
    ] });
    const items = materializeTranscript(projection);
    expect(items.find(item => item.id === "same")).toHaveProperty("failureDetailShown", true);
    expect(items.find(item => item.id === "other")).not.toHaveProperty("failureDetailShown");
    expect(items.find(item => item.id === "specific")).not.toHaveProperty("failureDetailShown");
    expect(items.find(item => item.id === "partial")).toMatchObject({ kind: "assistant", text: "Partial answer" });
    expect(items.find(item => item.id === "detail")).toMatchObject({ kind: "error" });
  });

  it("retains the normalized Core failure through terminal rendering and clears it on retry", () => {
    const reason = "Auto-compaction failed: invalid summary";
    const event = toUiTurnEventFromNotification(inspectTurnNotification({
      method: "event.session_event",
      params: { turnId: "turn-1", event: {
        type: "turn_failed", payload: { turnId: "turn-1", code: "compact_failed", message: reason },
      } },
    }), null);
    expect(event).not.toBeNull();
    const streaming = live(submit(createSessionProjection()), event!);
    const failed = reduceSessionProjection(streaming, {
      type: "turn_result",
      operationId: "op-1",
      turnId: "turn-1",
      result: { stopReason: "errored", exitCode: 1, finalMessage: reason },
      receivedAt: NOW + 50,
    });
    expect(failed.streamFailure).toBe(reason);
    expect(failed.turn.phase).toBe("idle");
    expect(materializeTranscript(failed).some(item => item.kind === "assistant")).toBe(false);
    expect(submit(failed, "op-2", "client-2").streamFailure).toBeUndefined();
  });

  it("atomically inserts one optimistic row and rejects same-tick re-entry", () => {
    const first = submit(createSessionProjection());
    const second = submit(first, "op-2", "client-2", "must not enqueue");

    expect(first.turn.phase).toBe("submitting");
    expect(isTurnBusy(first.turn)).toBe(true);
    expect(second).toBe(first);
    expect(materializeTranscript(second)).toMatchObject([
      {
        kind: "user",
        text: "hello",
        delivery: "submitting",
        operationId: "op-1",
      },
    ]);
  });

  it("makes rejected admission idle and leaves a retryable failed message", () => {
    const admission: PromptAdmission = {
      accepted: false,
      operationId: "op-1",
      clientMessageId: "client-1",
      code: "DAEMON_OFFLINE",
      message: "daemon disconnected",
    };
    const failed = reduceSessionProjection(submit(createSessionProjection()), {
      type: "admission_received",
      admission,
      receivedAt: NOW + 1,
    });

    expect(failed.turn).toMatchObject({
      phase: "idle",
      lastOutcome: { operationId: "op-1", outcome: "failed" },
    });
    expect(materializeTranscript(failed)[0]).toMatchObject({
      kind: "user",
      delivery: "failed",
      failure: "daemon disconnected",
      clientMessageId: "client-1",
    });
  });

  it("does not let a stale terminal clear a newer operation", () => {
    const current = submit(createSessionProjection(), "op-new", "client-new");
    const stale = reduceSessionProjection(current, {
      type: "turn_result",
      operationId: "op-old",
      turnId: "turn-old",
      result: {
        stopReason: "completed",
        exitCode: 0,
        finalMessage: "stale output",
      },
      receivedAt: NOW + 50,
    });

    expect(stale).toBe(current);
    expect(stale.turn).toMatchObject({ phase: "submitting", operationId: "op-new" });
    expect(materializeTranscript(stale)).toHaveLength(1);
  });

  it("does not let stale turn-state replace a newer busy operation", () => {
    let current = submit(createSessionProjection(), "op-new", "client-new");
    current = live(
      current,
      {
        type: "text_delta",
        delta: "new output",
        eventId: "new-event",
        messageId: "new-message",
      },
      { operationId: "op-new", clientMessageId: "client-new", turnId: "turn-new" },
    );
    const stale = reduceSessionProjection(current, {
      type: "turn_state",
      activeTurn: {
        sessionId: "session-1",
        operationId: "op-old",
        clientMessageId: "client-old",
        turnId: "turn-old",
        phase: "streaming",
        startedAt: new Date(NOW - 1_000).toISOString(),
        permissionRequestIds: [],
        elicitationRequestIds: [],
      },
    });
    expect(stale).toBe(current);
    expect(stale.turn).toMatchObject({
      phase: "streaming",
      operationId: "op-new",
      turnId: "turn-new",
    });
  });

  it("keeps one terminal row when a re-adopted daemon turn reports its result twice", () => {
    // Seen on a real session: the app adopted a daemon-started turn, closed it
    // as errored, adopted it again from a stale snapshot and closed it again as
    // completed. Both markers carried the id turn-result-daemon-turn:<turn>,
    // and React grew a stale DOM row per render under the duplicate key.
    const adopt = (state: SessionProjection, at: number) =>
      reduceSessionProjection(state, {
        type: "turn_state",
        activeTurn: {
          sessionId: "session-1",
          operationId: "daemon-turn:turn-9",
          clientMessageId: "daemon-turn:turn-9",
          turnId: "turn-9",
          phase: "streaming",
          startedAt: new Date(at).toISOString(),
          permissionRequestIds: [],
          elicitationRequestIds: [],
        },
      });
    const close = (state: SessionProjection, stopReason: "errored" | "completed", at: number) =>
      reduceSessionProjection(state, {
        type: "turn_result",
        operationId: "daemon-turn:turn-9",
        turnId: "turn-9",
        result: { stopReason, exitCode: stopReason === "completed" ? 0 : 1, finalMessage: "" },
        receivedAt: at,
      });
    const once = close(adopt(createSessionProjection(), NOW), "errored", NOW + 10);
    expect(materializeTranscript(once).filter((item) => item.kind === "turn-result")).toHaveLength(1);
    const twice = close(adopt(once, NOW + 20), "completed", NOW + 30);
    const markers = materializeTranscript(twice).filter((item) => item.kind === "turn-result");
    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({ id: "turn-result-daemon-turn:turn-9" });
    const ids = materializeTranscript(twice).map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("collapses overlay rows that arrive twice under one id", () => {
    const row = (text: string) => ({ kind: "status" as const, id: "status-dup", text });
    let state = reduceSessionProjection(createSessionProjection(), { type: "append_local", items: [row("first")] });
    state = reduceSessionProjection(state, { type: "append_local", items: [row("second")] });
    const rows = materializeTranscript(state).filter((item) => item.id === "status-dup");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ text: "second" });
  });

  it("does not resurrect a completed operation from a late state event", () => {
    let state = submit(createSessionProjection());
    state = reduceSessionProjection(state, {
      type: "turn_result",
      operationId: "op-1",
      turnId: "turn-1",
      result: { stopReason: "completed", exitCode: 0, finalMessage: "done" },
      receivedAt: NOW + 1,
    });
    const completed = state;
    state = reduceSessionProjection(state, {
      type: "turn_state",
      activeTurn: {
        sessionId: "session-1",
        operationId: "op-1",
        clientMessageId: "client-1",
        turnId: "turn-1",
        phase: "streaming",
        startedAt: new Date(NOW).toISOString(),
        permissionRequestIds: [],
        elicitationRequestIds: [],
      },
    });
    expect(state).toBe(completed);
    expect(state.turn.phase).toBe("completed");
  });

  it("tracks keyed blockers without losing the active turn identity", () => {
    let state = submit(createSessionProjection());
    state = reduceSessionProjection(state, {
      type: "permission_requested",
      pendingId: "permission-1",
    });
    state = reduceSessionProjection(state, {
      type: "elicitation_requested",
      pendingId: "question-1",
    });
    expect(state.turn).toMatchObject({
      phase: "awaiting_user",
      operationId: "op-1",
      permissionRequestIds: ["permission-1"],
      elicitationRequestIds: ["question-1"],
    });

    state = reduceSessionProjection(state, {
      type: "permission_resolved",
      pendingId: "permission-1",
    });
    expect(state.turn.phase).toBe("awaiting_user");
    state = reduceSessionProjection(state, {
      type: "elicitation_resolved",
      pendingId: "question-1",
    });
    expect(state.turn.phase).toBe("streaming");
  });

  it("ignores a delayed blocker correlated to an older operation", () => {
    let state = submit(createSessionProjection(), "op-new", "client-new");
    state = live(
      state,
      { type: "text_delta", delta: "new", eventId: "new", messageId: "assistant" },
      { operationId: "op-new", clientMessageId: "client-new", turnId: "turn-new" },
    );
    const stale = reduceSessionProjection(state, {
      type: "permission_requested",
      pendingId: "permission-old",
      operationId: "op-old",
      clientMessageId: "client-old",
      turnId: "turn-old",
    });
    expect(stale).toBe(state);
    expect(stale.turn).toMatchObject({
      phase: "streaming",
      permissionRequestIds: [],
    });
  });
});

describe("the turn's closing line stays at the end of its turn", () => {
  it("sorts after content the turn persists once it has already reported", () => {
    // The shape from a real session: an assistant message, the turn result,
    // and then a verification pass that keeps writing under the same turn.
    // Its rows carry higher sequences, so they used to sort below the timing
    // line — leaving it stranded mid-conversation and the final message with
    // nothing under it.
    const projection = {
      ...createSessionProjection(),
      canonical: [
        {
          item: { kind: "assistant", id: "a1", text: "Built Neon Drift" },
          sequence: 10,
          turnId: "turn-1",
        },
        {
          item: { kind: "assistant", id: "a2", text: "Fixed the findings" },
          sequence: 30,
          turnId: "turn-1",
        },
      ],
      overlay: [
        {
          item: {
            kind: "turn-result",
            id: "turn-result-1",
            ok: true,
            text: "turn complete",
            durationMs: 286_000,
          },
          orderAfterSequence: 10,
          turnId: "turn-1",
        },
      ],
    } as unknown as Parameters<typeof materializeTranscript>[0];

    expect(materializeTranscript(projection).map((item) => item.id)).toEqual([
      "a1",
      "a2",
      "turn-result-1",
    ]);
  });

  it("leaves another turn's closing line where it belongs", () => {
    // Two turns interleaved by sequence: each marker closes its own turn and
    // does not slide past the next turn's content.
    const projection = {
      ...createSessionProjection(),
      canonical: [
        { item: { kind: "assistant", id: "a1", text: "one" }, sequence: 10, turnId: "turn-1" },
        { item: { kind: "assistant", id: "a2", text: "two" }, sequence: 30, turnId: "turn-2" },
      ],
      overlay: [
        {
          item: { kind: "turn-result", id: "r1", ok: true, text: "turn complete" },
          orderAfterSequence: 10,
          turnId: "turn-1",
        },
        {
          item: { kind: "turn-result", id: "r2", ok: true, text: "turn complete" },
          orderAfterSequence: 30,
          turnId: "turn-2",
        },
      ],
    } as unknown as Parameters<typeof materializeTranscript>[0];

    expect(materializeTranscript(projection).map((item) => item.id)).toEqual([
      "a1",
      "r1",
      "a2",
      "r2",
    ]);
  });
});

describe("timing survives a reopened session", () => {
  function hydratedWith(
    marks: readonly {
      readonly turnId: string;
      readonly sequence: number;
      readonly ok: boolean;
      readonly stopReason?: "completed" | "errored" | "stopped";
      readonly durationMs?: number;
    }[],
    overlaySeed?: SessionProjection,
  ): SessionProjection {
    const loading = reduceSessionProjection(
      overlaySeed ?? createSessionProjection(),
      { type: "hydrate_started", requestId: "req-1" },
    );
    return reduceSessionProjection(loading, {
      type: "hydrate_succeeded",
      requestId: "req-1",
      snapshot: snapshot([
        { id: "1", role: "user", text: "build it" },
        { id: "2", role: "assistant", text: "built" },
      ]),
      marks,
    });
  }

  it("replays a recalled mark into history that carries none", () => {
    // The snapshot the daemon returns has role, text and ids and nothing
    // about the turn, so a reopened session used to show every turn untimed.
    const items = materializeTranscript(
      hydratedWith([
        { turnId: "turn-1", sequence: 2, ok: true, durationMs: 4_000 },
      ]),
    );

    expect(items.map((item) => item.kind)).toEqual([
      "user",
      "assistant",
      "turn-result",
    ]);
    expect(items[items.length - 1]).toMatchObject({ durationMs: 4_000 });
  });

  it("carries no marker for a session that has none recalled", () => {
    expect(
      materializeTranscript(hydratedWith([])).map((item) => item.kind),
    ).toEqual(["user", "assistant"]);
  });

  it("rehydrates a stopped marker as a silent structural boundary", () => {
    const items = materializeTranscript(
      hydratedWith([
        {
          turnId: "turn-stopped",
          sequence: 2,
          ok: false,
          stopReason: "stopped",
        },
      ]),
    );

    expect(items[items.length - 1]).toMatchObject({
      kind: "turn-result",
      ok: false,
      stopReason: "stopped",
      text: "turn interrupted",
    });
  });

  it("replays daemon-reconstructed turn results and lets them win over local marks", () => {
    const loading = reduceSessionProjection(createSessionProjection(), {
      type: "hydrate_started",
      requestId: "req-1",
    });
    const hydrated = reduceSessionProjection(loading, {
      type: "hydrate_succeeded",
      requestId: "req-1",
      snapshot: snapshot(
        [
          { id: "1", role: "user", text: "build it" },
          { id: "2", role: "assistant", text: "built" },
        ],
        {
          turnResults: [
            {
              turnId: "turn-1",
              committedSequence: 2,
              outcome: "completed",
              durationMs: 4_137,
              inputTokens: 300,
              outputTokens: 100,
              totalTokens: 400,
            },
          ],
        },
      ),
      // A stale local mark for the same turn must not double or override.
      marks: [
        { turnId: "turn-1", sequence: 2, ok: true, durationMs: 9_999 },
        { turnId: "turn-legacy", sequence: 1, ok: true, durationMs: 1_000 },
      ],
    });

    const items = materializeTranscript(hydrated);
    const results = items.filter((item) => item.kind === "turn-result");
    expect(results).toHaveLength(2);
    expect(results.find((item) => item.id === "turn-result-turn-1")).toMatchObject({
      ok: true,
      stopReason: "completed",
      durationMs: 4_137,
      usage: { inputTokens: 300, outputTokens: 100, totalTokens: 400 },
    });
    expect(
      results.find((item) => item.id === "turn-result-turn-legacy"),
    ).toMatchObject({ durationMs: 1_000 });
  });

  it("rehydrates an aborted turn result as a silent stopped boundary", () => {
    const loading = reduceSessionProjection(createSessionProjection(), {
      type: "hydrate_started",
      requestId: "req-1",
    });
    const hydrated = reduceSessionProjection(loading, {
      type: "hydrate_succeeded",
      requestId: "req-1",
      snapshot: snapshot(
        [{ id: "1", role: "user", text: "build it" }],
        {
          turnResults: [
            { turnId: "turn-1", committedSequence: 1, outcome: "aborted" },
          ],
        },
      ),
      marks: [],
    });

    expect(
      materializeTranscript(hydrated)[
        materializeTranscript(hydrated).length - 1
      ],
    ).toMatchObject({
      kind: "turn-result",
      ok: true,
      stopReason: "stopped",
      text: "turn interrupted",
    });
  });

  it("does not double a mark whose live marker survived the hydrate", () => {
    const seeded = {
      ...createSessionProjection(),
      overlay: [
        {
          layer: "ephemeral",
          item: {
            kind: "turn-result",
            id: "turn-result-turn-1",
            ok: true,
            text: "turn complete",
            durationMs: 4_000,
          },
          orderAfterSequence: 2,
          turnId: "turn-1",
        },
      ],
    } as unknown as SessionProjection;

    expect(
      materializeTranscript(
        hydratedWith(
          [{ turnId: "turn-1", sequence: 2, ok: true, durationMs: 4_000 }],
          seeded,
        ),
      ).filter((item) => item.kind === "turn-result"),
    ).toHaveLength(1);
  });
});

describe("session projection hydration", () => {
  it("uses bounded exponential retry delays for transcript resync", () => {
    expect([1, 2, 3, 4].map(resyncRetryDelay)).toEqual([
      250,
      500,
      1_000,
      2_000,
    ]);
    expect(resyncRetryDelay(100)).toBe(RESYNC_RETRY_MAX_MS);
  });

  it("invalidates hydrated observer generations on daemon reconnect", () => {
    let state = createRendererState({
      snapshot: daemonState("connected"),
      activeSessionId: "session-1",
    });
    for (const sessionId of ["session-1", "session-2"]) {
      const requestId = `hydrate-${sessionId}`;
      state = rendererReducer(state, {
        type: "hydrateStarted",
        sessionId,
        requestId,
      });
      state = rendererReducer(state, {
        type: "hydrateSucceeded",
        sessionId,
        requestId,
        snapshot: snapshot(
          [{ id: `message-${sessionId}`, role: "assistant", text: sessionId }],
          { sessionId },
        ),
      });
    }
    const before = {
      first: transcriptForSession(state, "session-1"),
      second: transcriptForSession(state, "session-2"),
    };
    state = rendererReducer(state, {
      type: "ipc",
      event: {
        kind: "daemon-status",
        status: "disconnected",
        detail: "socket closed",
        uptimeMs: null,
      },
      receivedAt: NOW,
    });
    state = rendererReducer(state, {
      type: "ipc",
      event: {
        kind: "daemon-status",
        status: "connected",
        detail: null,
        uptimeMs: 2,
      },
      receivedAt: NOW + 1,
    });

    expect(state.connectionGeneration).toBe(1);
    expect(state.sessions["session-1"]?.hydration.status).toBe("unloaded");
    expect(state.sessions["session-2"]?.hydration.status).toBe("unloaded");
    expect(transcriptForSession(state, "session-1")).toEqual(before.first);
    expect(transcriptForSession(state, "session-2")).toEqual(before.second);

    for (const sessionId of ["session-1", "session-2"]) {
      const requestId = `reattach-${sessionId}`;
      state = rendererReducer(state, {
        type: "hydrateStarted",
        sessionId,
        requestId,
      });
      state = rendererReducer(state, {
        type: "hydrateSucceeded",
        sessionId,
        requestId,
        snapshot: snapshot(
          [{ id: `message-${sessionId}`, role: "assistant", text: sessionId }],
          { sessionId },
        ),
      });
    }
    state = rendererReducer(state, {
      type: "ipc",
      event: {
        kind: "session-observer-invalidated",
        sessionId: "session-2",
      },
      receivedAt: NOW + 2,
    });
    expect(state.connectionGeneration).toBe(2);
    expect(state.sessions["session-1"]?.hydration.status).toBe("ready");
    expect(state.sessions["session-2"]?.hydration.status).toBe("unloaded");
  });

  it("requests an authoritative refresh for an idle history boundary", () => {
    const state = live(
      createSessionProjection({
        runId: "old-run",
        historyEpoch: "old-epoch",
        hydration: { status: "ready", buffered: [] },
      }),
      {
        type: "history_reset",
        reason: "rewind",
        eventId: "reset-1",
        sequence: 1,
        runId: "new-run",
        historyEpoch: "new-epoch",
      },
      { operationId: undefined, clientMessageId: undefined, turnId: undefined },
    );

    expect(state.turn.phase).toBe("idle");
    expect(state.needsResync).toMatchObject({ code: "history_reset" });
    expect(state.hydration.buffered).toHaveLength(1);
    expect(materializeTranscript(state)).toHaveLength(0);
  });

  it("shows a transcript notice when the daemon compacts, and none for a rewind", () => {
    const compacted = live(
      createSessionProjection({
        runId: "run-1",
        historyEpoch: "epoch-1",
        hydration: { status: "ready", buffered: [] },
      }),
      {
        type: "history_reset",
        reason: "partial_compact",
        eventId: "reset-2",
        sequence: 2,
        runId: "run-1",
        historyEpoch: "epoch-2",
      },
      { operationId: undefined, clientMessageId: undefined, turnId: undefined },
    );
    expect(compacted.needsResync).toMatchObject({ code: "history_reset" });
    const notices = materializeTranscript(compacted).filter(
      (item) => item.kind === "status",
    );
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      kind: "status",
      id: "compaction-reset-2",
    });
    expect("text" in notices[0]! ? notices[0].text : "").toContain("Context compacted");

    const rolledBack = live(
      compacted,
      {
        type: "history_reset",
        reason: "compaction_rollback",
        eventId: "reset-3",
        sequence: 3,
        runId: "run-1",
        historyEpoch: "epoch-3",
      },
      { operationId: undefined, clientMessageId: undefined, turnId: undefined },
    );
    expect(
      materializeTranscript(rolledBack)
        .filter((item) => item.kind === "status")
        .map((item) => ("text" in item ? item.text : "")),
    ).toEqual([
      expect.stringContaining("Context compacted"),
      expect.stringContaining("Compaction rolled back"),
    ]);

    // The notice is only useful if it is still there after the refresh the
    // reset itself demands. A compaction carries a new history epoch, and the
    // resync that follows replaces every canonical item, so an overlay the
    // snapshot drops would leave compaction as silent as it was before (#178).
    const loading = reduceSessionProjection(compacted, {
      type: "hydrate_started",
      requestId: "req-compaction",
    });
    const refreshed = reduceSessionProjection(loading, {
      type: "hydrate_succeeded",
      requestId: "req-compaction",
      snapshot: snapshot(
        [{ id: "s1", role: "assistant", text: "carrying on from the summary" }],
        { historyEpoch: "epoch-2" },
      ),
      marks: [],
    });
    expect(
      materializeTranscript(refreshed)
        .filter((item) => item.kind === "status")
        .map((item) => ("text" in item ? item.text : "")),
    ).toEqual([expect.stringContaining("Context compacted")]);
  });

  it("retains a new history boundary when the first refresh snapshot is stale", () => {
    let state = createSessionProjection({
      runId: "old-run",
      historyEpoch: "old-epoch",
      snapshotCursor: 40,
      appliedCursor: 40,
      hydration: { status: "ready", buffered: [] },
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_started",
      requestId: "stale-refresh",
    });
    state = live(
      state,
      {
        type: "history_reset",
        reason: "partial_compact",
        eventId: "reset-new",
        sequence: 1,
        runId: "new-run",
        historyEpoch: "new-epoch",
      },
      { operationId: undefined, clientMessageId: undefined, turnId: undefined },
    );
    state = live(
      state,
      {
        type: "text_delta",
        delta: "new edge",
        eventId: "new-edge",
        sequence: 2,
        runId: "new-run",
        historyEpoch: "new-epoch",
        messageId: "new-assistant",
      },
      { operationId: undefined, clientMessageId: undefined, turnId: "new-turn" },
    );

    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "stale-refresh",
      snapshot: snapshot([], {
        runId: "old-run",
        historyEpoch: "old-epoch",
        asOfSequence: 40,
      }),
    });
    expect(state).toMatchObject({
      runId: "old-run",
      historyEpoch: "old-epoch",
      resyncVersion: 1,
      needsResync: { code: "history_reset" },
    });
    expect(state.hydration.buffered).toHaveLength(2);
    // The stale snapshot contributes nothing; only the compaction notice shows.
    expect(
      materializeTranscript(state).filter((item) => item.kind !== "status"),
    ).toHaveLength(0);
    expect(
      materializeTranscript(state).filter((item) => item.kind === "status"),
    ).toHaveLength(1);

    state = reduceSessionProjection(state, {
      type: "hydrate_started",
      requestId: "authoritative-refresh",
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "authoritative-refresh",
      snapshot: snapshot([], {
        runId: "new-run",
        historyEpoch: "new-epoch",
        asOfSequence: 1,
      }),
    });
    expect(state).toMatchObject({
      runId: "new-run",
      historyEpoch: "new-epoch",
      snapshotCursor: 1,
      appliedCursor: 2,
    });
    expect(state.needsResync).toBeUndefined();
    expect(state.hydration.buffered).toHaveLength(0);
    // The notice outlives the authoritative refresh too: it is the only record
    // that the agent's memory changed at this point in the transcript (#178).
    expect(materializeTranscript(state)).toMatchObject([
      { kind: "status", id: "compaction-reset-new" },
      { kind: "assistant", text: "new edge" },
    ]);
  });

  it("preserves a completed final correlated to a held new-epoch delta", () => {
    let state = submit(
      createSessionProjection({
        runId: "old-run",
        historyEpoch: "old-epoch",
        hydration: { status: "ready", buffered: [] },
      }),
    );
    state = reduceSessionProjection(state, {
      type: "hydrate_started",
      requestId: "terminal-reset",
    });
    state = live(state, {
      type: "text_delta",
      delta: "partial",
      eventId: "new-delta",
      sequence: 2,
      runId: "new-run",
      historyEpoch: "new-epoch",
      messageId: "new-assistant",
      turnId: "turn-1",
    });
    state = reduceSessionProjection(state, {
      type: "turn_result",
      operationId: "op-1",
      turnId: "turn-1",
      result: { stopReason: "completed", exitCode: 0, finalMessage: "final" },
      receivedAt: NOW + 20,
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "terminal-reset",
      snapshot: snapshot([], {
        runId: "new-run",
        historyEpoch: "new-epoch",
        asOfSequence: 1,
      }),
    });

    expect(state.needsResync).toBeUndefined();
    expect(
      materializeTranscript(state)
        .filter((item) => item.kind === "assistant")
        .map((item) => item.text),
    ).toEqual(["final"]);
  });

  it("ignores a replayed reset boundary already covered by the snapshot", () => {
    const ready = createSessionProjection({
      runId: "new-run",
      historyEpoch: "new-epoch",
      snapshotCursor: 10,
      appliedCursor: 10,
      hydration: { status: "ready", buffered: [] },
    });
    const duplicate = live(
      ready,
      {
        type: "history_reset",
        reason: "rewind",
        eventId: "covered-reset",
        sequence: 10,
        runId: "new-run",
        historyEpoch: "new-epoch",
      },
      { operationId: undefined, clientMessageId: undefined, turnId: undefined },
    );

    expect(duplicate).toBe(ready);
    expect(duplicate.needsResync).toBeUndefined();
    expect(duplicate.hydration.buffered).toHaveLength(0);
  });

  it("buffers and preserves optimistic/live work that races a snapshot", () => {
    let state = reduceSessionProjection(createSessionProjection(), {
      type: "hydrate_started",
      requestId: "hydrate-1",
    });
    state = submit(state);
    state = live(state, {
      type: "text_delta",
      delta: "new answer",
      eventId: "event-11",
      sequence: 11,
      messageId: "assistant-new",
      turnId: "turn-1",
    });
    expect(state.hydration.buffered).toHaveLength(1);

    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "hydrate-1",
      snapshot: snapshot([
        { id: "old-user", role: "user", text: "old prompt", sequence: 1 },
        { id: "old-answer", role: "assistant", text: "old answer", sequence: 2 },
      ]),
    });

    expect(state.hydration).toMatchObject({ status: "ready", buffered: [] });
    expect(materializeTranscript(state).map((item) => ("text" in item ? item.text : null))).toEqual([
      "old prompt",
      "old answer",
      "hello",
      "new answer",
    ]);
  });

  it("records the work a tool call belonged to when only its answer names it", () => {
    // The call event does not always carry the turn; its answer does. The card
    // reads whose work a call was off the row, so the row has to end up with it.
    const todos = [{ content: "Verify", status: "in_progress", activeForm: "Verifying" }];
    let state = createSessionProjection({ runId: "run-1", historyEpoch: "epoch-1" });
    state = live(
      state,
      {
        type: "tool_call",
        requestId: "plan",
        toolName: "TodoWrite",
        input: { todos },
        eventId: "tool-event",
        sequence: 1,
        runId: "run-1",
        historyEpoch: "epoch-1",
      } as UiTurnEvent,
      { turnId: undefined, operationId: "op-A" },
    );
    const before = materializeTranscript(state).find((item) => item.kind === "tool");
    expect(before).toMatchObject({ toolName: "TodoWrite", state: "running" });
    expect(before).not.toHaveProperty("settled");
    expect(before).not.toHaveProperty("turnId");
    state = live(
      state,
      {
        type: "tool_result",
        requestId: "plan",
        output: "ok",
        eventId: "tool-result-event",
        sequence: 2,
        runId: "run-1",
        historyEpoch: "epoch-1",
      } as UiTurnEvent,
      { turnId: "turn-9", operationId: "op-A" },
    );
    const settled = materializeTranscript(state).find((item) => item.kind === "tool");
    expect(settled).toMatchObject({
      settled: true,
      turnId: "turn-9",
      operationId: "op-A",
      input: { todos },
    });
    // The card follows from that row: the write is the running work's own.
    expect(
      checklistWrittenInLatestTurn(materializeTranscript(state), {
        turnId: "turn-9",
        operationId: "op-A",
      }),
    ).toBe(true);
  });

  it("keeps a rebuilt failure's turn on the row, not only on its placement", () => {
    // A live failure names its turn on the row; one rebuilt from a snapshot is
    // assembled from the snapshot's fields. A reader asking whose work ended
    // must not see that identity appear and disappear with the source.
    const todos = [{ content: "Verify", status: "in_progress", activeForm: "Verifying" }];
    let state = createSessionProjection({ runId: "run-1", historyEpoch: "epoch-1" });
    state = live(
      state,
      {
        type: "tool_call",
        requestId: "plan",
        toolName: "TodoWrite",
        input: { todos },
        eventId: "plan-call",
        sequence: 1,
        runId: "run-1",
        historyEpoch: "epoch-1",
      } as UiTurnEvent,
      { turnId: "turn-B", operationId: "op-B" },
    );
    state = live(
      state,
      {
        type: "tool_result",
        requestId: "plan",
        output: "ok",
        eventId: "plan-result",
        sequence: 2,
        runId: "run-1",
        historyEpoch: "epoch-1",
      } as UiTurnEvent,
      { turnId: "turn-B", operationId: "op-B" },
    );
    state = reduceSessionProjection(state, { type: "hydrate_started", requestId: "h" });
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "h",
      snapshot: snapshot([], {
        asOfSequence: 4,
        turnFailures: [
          { turnId: "turn-A", eventId: "failed-A", committedSequence: 3, reason: "Connection lost" },
        ],
      }),
    });
    const failure = materializeTranscript(state).find((item) => item.kind === "error");
    expect(failure).toMatchObject({ turnId: "turn-A" });
    // B is still working, and A's ending is not B's.
    expect(
      checklistWrittenInLatestTurn(materializeTranscript(state), {
        turnId: "turn-B",
        operationId: "op-B",
      }),
    ).toBe(true);
  });

  it("drops a waiting answer when the history it came from is cleared", () => {
    const todos = [{ content: "Verify", status: "in_progress", activeForm: "Verifying" }];
    let state = createSessionProjection({});
    state = live(state, { type: "tool_result", requestId: "reuse", output: "old result" } as UiTurnEvent, {});
    state = live(state, { type: "history_reset", reason: "cleared" } as unknown as UiTurnEvent, {});
    state = reduceSessionProjection(state, { type: "hydrate_started", requestId: "h" });
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "h",
      snapshot: snapshot([]),
    });
    state = live(
      state,
      { type: "tool_call", requestId: "reuse", toolName: "TodoWrite", input: { todos }, eventId: "new-plan" } as UiTurnEvent,
      { turnId: undefined, operationId: undefined, clientMessageId: undefined },
    );
    const plan = materializeTranscript(state).find((item) => item.kind === "tool" && item.toolName === "TodoWrite");
    expect(plan).not.toHaveProperty("settled");
    expect(latestTodos(materializeTranscript(state))).toEqual([]);
  });

  it("is not confused by a request id that names a property of every object", () => {
    let state = createSessionProjection({ runId: "run-1", historyEpoch: "epoch-1" });
    state = live(
      state,
      { type: "tool_call", requestId: "constructor", toolName: "Read", eventId: "read-1" } as UiTurnEvent,
      { turnId: "turn-A", operationId: "op-A" },
    );
    const tool = materializeTranscript(state).find((item) => item.kind === "tool");
    expect(tool).not.toHaveProperty("settled");
  });

  it("leaves a newer call open when an older call with the same id fails late", () => {
    const todos = [{ content: "Ship", status: "completed", activeForm: "Shipping" }];
    let state = createSessionProjection({ runId: "run-1", historyEpoch: "epoch-1" });
    const ev = (event: Record<string, unknown>) =>
      ({ ...event, runId: "run-1", historyEpoch: "epoch-1" }) as UiTurnEvent;
    state = live(
      state,
      ev({ type: "tool_call", requestId: "reuse", toolName: "TodoWrite", input: { todos }, eventId: "plan-B", sequence: 1 }),
      { turnId: "turn-B", operationId: "op-B" },
    );
    state = live(
      state,
      ev({ type: "tool_result", requestId: "reuse", output: "File not found", isError: true, eventId: "late-A", sequence: 2 }),
      { turnId: "turn-A", operationId: "op-A" },
    );
    expect(materializeTranscript(state).find((item) => item.kind === "tool")).toMatchObject({
      id: "plan-B", state: "running",
    });
    state = live(
      state,
      ev({ type: "tool_result", requestId: "reuse", output: "Todos have been modified successfully", eventId: "plan-B-result", sequence: 3 }),
      { turnId: "turn-B", operationId: "op-B" },
    );
    const tool = materializeTranscript(state).find((item) => item.kind === "tool");
    expect(tool).toMatchObject({ settled: true, isError: false, acceptedAnswer: true });
    expect(latestTodos(materializeTranscript(state))).toEqual([
      { content: "Ship", status: "completed", activeForm: "Shipping" },
    ]);
  });

  it("keeps an accepted plan when an unrelated call later fails under the same id", () => {
    // A failure from another turn must leave the accepted plan alone.
    const todos = [{ content: "Ship", status: "in_progress", activeForm: "Shipping" }];
    let state = createSessionProjection({ runId: "run-1", historyEpoch: "epoch-1" });
    const ev = (event: Record<string, unknown>) =>
      ({ ...event, runId: "run-1", historyEpoch: "epoch-1" }) as UiTurnEvent;
    state = live(
      state,
      ev({ type: "tool_call", requestId: "reuse", toolName: "TodoWrite", input: { todos }, eventId: "plan-A", sequence: 1 }),
      { turnId: "turn-A", operationId: "op-A" },
    );
    state = live(state, ev({ type: "tool_result", requestId: "reuse", output: "ok", eventId: "plan-A-result", sequence: 2 }), {
      turnId: "turn-A",
      operationId: "op-A",
    });
    expect(latestTodos(materializeTranscript(state))).toEqual([
      { content: "Ship", status: "in_progress", activeForm: "Shipping" },
    ]);
    state = live(state, ev({ type: "tool_call", requestId: "reuse", toolName: "Read", eventId: "read-B", sequence: 3 }), {
      turnId: "turn-B",
      operationId: "op-B",
    });
    state = live(
      state,
      ev({ type: "tool_result", requestId: "reuse", output: "File not found", isError: true, eventId: "read-B-result", sequence: 4 }),
      { turnId: "turn-B", operationId: "op-B" },
    );
    expect(latestTodos(materializeTranscript(state))).toEqual([
      { content: "Ship", status: "in_progress", activeForm: "Shipping" },
    ]);
  });

  it("merges a retained sequenced tool before the snapshot message that follows it", () => {
    let state = createSessionProjection({
      runId: "run-1",
      historyEpoch: "epoch-1",
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_started",
      requestId: "tool-race",
    });
    state = live(state, {
      type: "tool_call",
      requestId: "tool-1",
      toolName: "lookup",
      eventId: "tool-event",
      sequence: 4,
      runId: "run-1",
      historyEpoch: "epoch-1",
      turnId: "turn-1",
    });
    state = live(state, {
      type: "message_committed",
      text: "final answer",
      eventId: "commit-final",
      sequence: 5,
      runId: "run-1",
      historyEpoch: "epoch-1",
      messageId: "assistant-final",
      turnId: "turn-1",
    });
    state = reduceSessionProjection(state, {
      type: "turn_result",
      operationId: "op-1",
      turnId: "turn-1",
      result: { stopReason: "completed", exitCode: 0, finalMessage: "final answer" },
      receivedAt: NOW + 1,
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "tool-race",
      snapshot: snapshot(
        [
          { id: "user-1", role: "user", text: "question", sequence: 1 },
          {
            id: "assistant-final",
            role: "assistant",
            text: "final answer",
            commitEventId: "commit-final",
            sequence: 5,
            turnId: "turn-1",
          },
        ],
        { runId: "run-1", historyEpoch: "epoch-1", asOfSequence: 5 },
      ),
    });

    expect(
      materializeTranscript(state).map((item) =>
        item.kind === "assistant" ? `${item.kind}:${item.text}` : item.kind,
      ),
    ).toEqual([
      "user",
      "tool",
      "assistant:final answer",
      "turn-result",
    ]);
  });

  it("accepts a delayed tool below the snapshot cursor when messages cannot cover it", () => {
    let state = reduceSessionProjection(
      createSessionProjection({ runId: "run-1", historyEpoch: "epoch-1" }),
      { type: "hydrate_started", requestId: "ready" },
    );
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "ready",
      snapshot: snapshot(
        [
          { id: "user-1", role: "user", text: "question", sequence: 1 },
          { id: "final", role: "assistant", text: "answer", sequence: 5 },
        ],
        { runId: "run-1", historyEpoch: "epoch-1", asOfSequence: 5 },
      ),
    });
    state = live(state, {
      type: "tool_call",
      requestId: "delayed-tool",
      toolName: "lookup",
      eventId: "delayed-tool-event",
      sequence: 4,
      runId: "run-1",
      historyEpoch: "epoch-1",
    });

    expect(materializeTranscript(state).map((item) => item.kind)).toEqual([
      "user",
      "tool",
      "assistant",
    ]);
  });

  it("accepts an uncommitted partial below the snapshot cursor", () => {
    let state = reduceSessionProjection(
      createSessionProjection({ runId: "run-1", historyEpoch: "epoch-1" }),
      { type: "hydrate_started", requestId: "ready" },
    );
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "ready",
      snapshot: snapshot(
        [{ id: "prior", role: "assistant", text: "prior answer", sequence: 5 }],
        { runId: "run-1", historyEpoch: "epoch-1", asOfSequence: 5 },
      ),
    });
    state = live(state, {
      type: "text_delta",
      delta: "active partial",
      eventId: "delayed-partial",
      sequence: 4,
      runId: "run-1",
      historyEpoch: "epoch-1",
      messageId: "active-message",
    });

    expect(
      materializeTranscript(state)
        .filter((item) => item.kind === "assistant")
        .map((item) => item.text),
    ).toEqual(["active partial", "prior answer"]);
  });

  it("keeps a partial message even when the snapshot cursor covers its delta", () => {
    let state = reduceSessionProjection(createSessionProjection(), {
      type: "hydrate_started",
      requestId: "active-partial",
    });
    state = submit(state);
    state = live(state, {
      type: "text_delta",
      delta: "partial output",
      eventId: "partial-5",
      sequence: 5,
      messageId: "active-assistant",
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "active-partial",
      snapshot: snapshot([], { asOfSequence: 5 }),
    });
    expect(
      materializeTranscript(state).find((item) => item.kind === "assistant"),
    ).toMatchObject({ text: "partial output" });
  });

  it("rebases exact committed identities at the snapshot cursor", () => {
    let state = reduceSessionProjection(createSessionProjection(), {
      type: "hydrate_started",
      requestId: "hydrate-1",
    });
    state = submit(state);
    state = live(state, {
      type: "text_delta",
      delta: "answer",
      eventId: "event-11",
      sequence: 11,
      messageId: "assistant-new",
      turnId: "turn-1",
    });
    state = live(state, {
      type: "message_committed",
      text: "answer",
      eventId: "event-12",
      sequence: 12,
      messageId: "assistant-new",
      turnId: "turn-1",
    });

    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "hydrate-1",
      snapshot: snapshot(
        [
          {
            id: "user-new",
            role: "user",
            text: "hello",
            sequence: 10,
            clientMessageId: "client-1",
          },
          {
            id: "assistant-new",
            role: "assistant",
            text: "answer",
            sequence: 12,
            commitEventId: "event-12",
            turnId: "turn-1",
          },
        ],
        { asOfSequence: 12 },
      ),
    });

    expect(materializeTranscript(state).map((item) => ("text" in item ? item.text : null))).toEqual([
      "hello",
      "answer",
    ]);
  });

  it("lets a canonical commit absorb its same-message provisional delta", () => {
    let state = reduceSessionProjection(createSessionProjection(), {
      type: "hydrate_started",
      requestId: "partial-covered",
    });
    state = live(state, {
      type: "text_delta",
      delta: "partial",
      eventId: "delta-1",
      sequence: 4,
      messageId: "assistant-1",
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "partial-covered",
      snapshot: snapshot(
        [
          {
            id: "assistant-1",
            role: "assistant",
            text: "complete answer",
            commitEventId: "commit-1",
            sequence: 5,
          },
        ],
        { asOfSequence: 5 },
      ),
    });

    expect(state.needsResync).toBeUndefined();
    expect(
      materializeTranscript(state)
        .filter((item) => item.kind === "assistant")
        .map((item) => item.text),
    ).toEqual(["complete answer"]);
  });

  it("does not replay an identity-less legacy event already shown during hydration", () => {
    let state = reduceSessionProjection(createSessionProjection(), {
      type: "hydrate_started",
      requestId: "legacy-hydrate",
    });
    state = submit(state);
    state = live(state, { type: "text", delta: "one copy" });
    expect(state.hydration.buffered).toHaveLength(1);
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "legacy-hydrate",
      snapshot: snapshot([], { schemaVersion: 1, asOfSequence: undefined }),
    });
    expect(
      materializeTranscript(state)
        .filter((item) => item.kind === "assistant")
        .map((item) => item.text),
    ).toEqual(["one copy"]);
  });

  it("ignores stale hydrate completion and keeps the newer request", () => {
    let state = reduceSessionProjection(createSessionProjection(), {
      type: "hydrate_started",
      requestId: "old",
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_started",
      requestId: "new",
    });
    const stale = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "old",
      snapshot: snapshot([{ id: "stale", role: "user", text: "stale" }]),
    });
    expect(stale).toBe(state);
    expect(stale.hydration).toMatchObject({ status: "loading", requestId: "new" });
  });

  it("resets identity namespaces and replays the new-epoch buffered edge", () => {
    let state = createSessionProjection({
      runId: "old-run",
      historyEpoch: "old-epoch",
      snapshotCursor: 80,
      appliedCursor: 81,
      eventFingerprints: { "reused-event": "old payload" },
      sequenceEventIds: { 81: "old-event" },
      hydration: { status: "ready", buffered: [] },
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_started",
      requestId: "hydrate-new-epoch",
    });
    state = live(
      state,
      {
        type: "text_delta",
        delta: "survives reset",
        eventId: "reused-event",
        sequence: 3,
        runId: "new-run",
        historyEpoch: "new-epoch",
        messageId: "new-assistant",
      },
      { operationId: "op-new", turnId: "turn-new" },
    );
    expect(state.hydration.buffered).toHaveLength(1);
    expect(materializeTranscript(state)).toHaveLength(0);

    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "hydrate-new-epoch",
      snapshot: snapshot([], {
        runId: "new-run",
        historyEpoch: "new-epoch",
        asOfSequence: 2,
      }),
    });

    expect(state).toMatchObject({
      runId: "new-run",
      historyEpoch: "new-epoch",
      snapshotCursor: 2,
      appliedCursor: 3,
      eventFingerprints: { "reused-event": expect.any(String) },
      sequenceEventIds: { 3: "reused-event" },
    });
    expect(state.sequenceEventIds[81]).toBeUndefined();
    expect(materializeTranscript(state)).toMatchObject([
      { kind: "assistant", text: "survives reset" },
    ]);
  });

  it("preserves a preexisting failed outbox row across an epoch reset", () => {
    let state = submit(
      createSessionProjection({ runId: "old-run", historyEpoch: "old-epoch" }),
    );
    state = reduceSessionProjection(state, {
      type: "admission_failed",
      operationId: "op-1",
      message: "not admitted",
      failedAt: NOW + 1,
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_started",
      requestId: "new-epoch",
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "new-epoch",
      snapshot: snapshot([], {
        runId: "new-run",
        historyEpoch: "new-epoch",
        asOfSequence: 1,
      }),
    });
    expect(materializeTranscript(state)).toMatchObject([
      {
        kind: "user",
        text: "hello",
        delivery: "failed",
        clientMessageId: "client-1",
      },
    ]);
  });

  it("removes an outbox row proven committed by a new-epoch snapshot", () => {
    let state = submit(
      createSessionProjection({ runId: "old-run", historyEpoch: "old-epoch" }),
    );
    state = reduceSessionProjection(state, {
      type: "hydrate_started",
      requestId: "new-epoch",
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "new-epoch",
      snapshot: snapshot(
        [
          {
            id: "daemon-user",
            role: "user",
            text: "hello",
            clientMessageId: "client-1",
          },
        ],
        {
          runId: "new-run",
          historyEpoch: "new-epoch",
          asOfSequence: 1,
        },
      ),
    });
    expect(materializeTranscript(state)).toMatchObject([
      { kind: "user", text: "hello", delivery: "committed" },
    ]);
    expect(materializeTranscript(state)).toHaveLength(1);
  });

  it("scopes client message identity to the canonical user row", () => {
    let state = submit(createSessionProjection());
    state = reduceSessionProjection(state, {
      type: "hydrate_started",
      requestId: "shared-client-id",
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "shared-client-id",
      snapshot: snapshot([
        {
          id: "daemon-user",
          role: "user",
          text: "hello",
          clientMessageId: "client-1",
          sequence: 1,
        },
        {
          id: "assistant-1",
          role: "assistant",
          text: "answer",
          clientMessageId: "client-1",
          sequence: 2,
        },
      ]),
    });

    expect(state.needsResync).toBeUndefined();
    expect(materializeTranscript(state).map((item) => ("text" in item ? item.text : null))).toEqual([
      "hello",
      "answer",
    ]);
  });

  it("drops retired live identities before comparing a new epoch", () => {
    let state = live(
      submit(
        createSessionProjection({
          runId: "old-run",
          historyEpoch: "old-epoch",
        }),
      ),
      {
        type: "message_committed",
        text: "old answer",
        eventId: "old-commit",
        sequence: 2,
        messageId: "reused-message",
        runId: "old-run",
        historyEpoch: "old-epoch",
      },
    );
    state = reduceSessionProjection(state, {
      type: "hydrate_started",
      requestId: "new-epoch-reuse",
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "new-epoch-reuse",
      snapshot: snapshot(
        [
          {
            id: "reused-message",
            role: "assistant",
            text: "new answer",
            sequence: 1,
          },
        ],
        { runId: "new-run", historyEpoch: "new-epoch", asOfSequence: 1 },
      ),
    });

    expect(state.needsResync).toBeUndefined();
    expect(
      materializeTranscript(state)
        .filter((item) => item.kind === "assistant")
        .map((item) => item.text),
    ).toEqual(["new answer"]);
  });

  it("does not absorb an optimistic user when a snapshot reuses its id with new text", () => {
    let state = submit(createSessionProjection());
    state = reduceSessionProjection(state, {
      type: "hydrate_started",
      requestId: "conflicting-user",
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "conflicting-user",
      snapshot: snapshot([
        {
          id: "daemon-user",
          role: "user",
          text: "changed text",
          clientMessageId: "client-1",
          sequence: 1,
        },
      ]),
    });

    expect(state.needsResync).toMatchObject({ code: "snapshot_conflict" });
    expect(
      materializeTranscript(state)
        .filter((item) => item.kind === "user")
        .map((item) => item.text),
    ).toEqual(["changed text", "hello"]);
  });

  it("does not absorb an assistant when a snapshot reuses its message id with new text", () => {
    let state = live(submit(createSessionProjection()), {
      type: "message_committed",
      text: "live answer",
      eventId: "live-commit",
      sequence: 2,
      messageId: "assistant-1",
      turnId: "turn-1",
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_started",
      requestId: "conflicting-assistant",
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "conflicting-assistant",
      snapshot: snapshot([
        {
          id: "assistant-1",
          role: "assistant",
          text: "different answer",
          commitEventId: "other-commit",
          sequence: 2,
          turnId: "turn-1",
        },
      ]),
    });

    expect(state.needsResync).toMatchObject({ code: "snapshot_conflict" });
    expect(
      materializeTranscript(state)
        .filter((item) => item.kind === "assistant")
        .map((item) => item.text),
    ).toEqual(["different answer", "live answer"]);
  });

  describe("unresolved text artifact previews", () => {
    const full = "Complete answer. " + "A".repeat(408 * 1024 - 17);
    const preview = `${full.slice(0, 17)}\n\nFull answer could not be loaded.`;
    const committed = {
      type: "message_committed" as const,
      text: full,
      eventId: "large-commit",
      sequence: 2,
      messageId: "large-answer",
      turnId: "turn-1",
    };
    const partial = snapshot([{
      id: "large-answer", role: "assistant", text: preview,
      textPreview: true, commitEventId: "large-commit",
      sequence: 2, turnId: "turn-1",
    }], { asOfSequence: 2 });
    const hydrate = (state: SessionProjection, requestId: string) =>
      reduceSessionProjection(
        reduceSessionProjection(state, { type: "hydrate_started", requestId }),
        { type: "hydrate_succeeded", requestId, snapshot: partial },
      );
    const answers = (state: SessionProjection) => materializeTranscript(state)
      .filter((item) => item.kind === "assistant");

    it("keeps the complete live commit when preview hydration arrives later", () => {
      const state = hydrate(live(createSessionProjection(), committed), "preview-after-live");
      expect(state.needsResync).toBeUndefined();
      expect(answers(state)).toMatchObject([{ text: full }]);
      expect(answers(state)).toHaveLength(1);
    });

    it.each([false, true])("adopts commit identity after a delta and terminal fallback (hydrating: %s)", (hydrating) => {
      let state = submit(createSessionProjection());
      state = live(state, {
        type: "text_delta", delta: full.slice(0, 17),
        eventId: "large-delta", sequence: 1,
        messageId: "large-answer", turnId: "turn-1",
      });
      state = reduceSessionProjection(state, {
        type: "turn_result", operationId: "op-1", turnId: "turn-1",
        result: { stopReason: "completed", exitCode: 0, finalMessage: full },
        receivedAt: NOW + 20,
      });
      expect(state.overlay.find(entry => entry.item.kind === "assistant")).toMatchObject({
        eventId: "large-delta", sequence: 1, messageStartSequence: 1,
        terminalFallback: true,
      });
      if (hydrating) {
        state = reduceSessionProjection(state, {
          type: "hydrate_started", requestId: "fallback-preview-first",
        });
      }
      state = live(state, committed);
      expect(state.overlay.find(entry => entry.item.kind === "assistant")).toMatchObject({
        messageId: "large-answer", eventId: "large-commit", sequence: 2,
        messageStartSequence: 1,
      });
      state = hydrating
        ? reduceSessionProjection(state, {
            type: "hydrate_succeeded", requestId: "fallback-preview-first",
            snapshot: partial,
          })
        : hydrate(state, "fallback-preview-first");
      expect(state.needsResync).toBeUndefined();
      expect(state.canonical.find(entry => entry.item.kind === "assistant")).toMatchObject({
        eventId: "large-commit", sequence: 2, messageStartSequence: 1,
      });
      expect(answers(state)).toMatchObject([{ text: full }]);
      expect(answers(state)).toHaveLength(1);
      state = hydrate(state, "fallback-preview-second");
      expect(state.needsResync).toBeUndefined();
      expect(state.canonical.find(entry => entry.item.kind === "assistant")).toMatchObject({
        eventId: "large-commit", sequence: 2, messageStartSequence: 1,
      });
      expect(answers(state)).toMatchObject([{ text: full }]);
      expect(answers(state)).toHaveLength(1);
      state = live(state, committed);
      expect(state.needsResync).toBeUndefined();
      expect(answers(state)).toHaveLength(1);
    });

    it("upgrades a hydrated preview when the live commit arrives later", () => {
      const state = live(hydrate(createSessionProjection(), "preview-before-live"), committed);
      expect(state.needsResync).toBeUndefined();
      expect(answers(state)).toMatchObject([{ text: full }]);
      expect(answers(state)).toHaveLength(1);
      const refreshed = hydrate(state, "preview-refresh");
      expect(refreshed.needsResync).toBeUndefined();
      expect(answers(refreshed)).toMatchObject([{ text: full }]);
      expect(answers(refreshed)).toHaveLength(1);
    });

    it("absorbs a terminal fallback after a buffered commit upgrades a preview", () => {
      let state = createSessionProjection({
        runId: "old-run", historyEpoch: "old-epoch",
        hydration: { status: "ready", buffered: [] },
      });
      state = live(state, { ...committed, runId: "new-run", historyEpoch: "new-epoch" });
      expect(state.hydration.buffered).toHaveLength(1);
      state = reduceSessionProjection(state, {
        type: "turn_result", operationId: "op-1", turnId: "turn-1",
        result: { stopReason: "completed", exitCode: 0, finalMessage: full },
        receivedAt: NOW + 20,
      });
      const newHistoryPreview = { ...partial, runId: "new-run", historyEpoch: "new-epoch" };
      const refresh = (current: SessionProjection, requestId: string) =>
        reduceSessionProjection(
          reduceSessionProjection(current, { type: "hydrate_started", requestId }),
          { type: "hydrate_succeeded", requestId, snapshot: newHistoryPreview },
        );
      state = refresh(state, "new-history-preview");
      expect(state.needsResync).toBeUndefined();
      expect(answers(state)).toMatchObject([{ text: full }]);
      expect(answers(state)).toHaveLength(1);
      state = refresh(state, "second-preview");
      expect(state.needsResync).toBeUndefined();
      expect(answers(state)).toMatchObject([{ text: full }]);
      expect(answers(state)).toHaveLength(1);
    });

    it.each([true, false])("keeps one complete answer when a preview snapshot lands between the turn result and the commit (streamed: %s)", (streamed) => {
      let state = submit(createSessionProjection());
      if (streamed) {
        state = live(state, {
          type: "text_delta", delta: full.slice(0, 17),
          eventId: "large-delta", sequence: 1,
          messageId: "large-answer", turnId: "turn-1",
        });
      }
      state = reduceSessionProjection(state, {
        type: "turn_result", operationId: "op-1", turnId: "turn-1",
        result: { stopReason: "completed", exitCode: 0, finalMessage: full },
        receivedAt: NOW + 20,
      });
      state = hydrate(state, "preview-before-commit");
      expect(state.needsResync).toBeUndefined();
      expect(answers(state)).toMatchObject([{ text: full }]);
      expect(answers(state)).toHaveLength(1);
      expect(state.overlay.some(entry => entry.terminalFallback === true)).toBe(false);
      state = hydrate(state, "preview-before-commit-again");
      expect(state.needsResync).toBeUndefined();
      expect(answers(state)).toMatchObject([{ text: full }]);
      expect(answers(state)).toHaveLength(1);
      state = live(state, committed);
      expect(state.needsResync).toBeUndefined();
      expect(answers(state)).toMatchObject([{ text: full }]);
      expect(answers(state)).toHaveLength(1);
    });

    it("does not give a turn's final text to an earlier preview that it does not continue", () => {
      let state = submit(createSessionProjection());
      state = reduceSessionProjection(state, {
        type: "turn_result", operationId: "op-1", turnId: "turn-1",
        result: { stopReason: "completed", exitCode: 0, finalMessage: "A different closing answer." },
        receivedAt: NOW + 20,
      });
      state = hydrate(state, "stale-preview");
      expect(answers(state).map(item => item.text).sort()).toEqual(["A different closing answer.", preview]);
    });

    it("keeps the notice when the full answer never arrives", () => {
      const state = hydrate(createSessionProjection(), "preview-only");
      expect(state.needsResync).toBeUndefined();
      expect(answers(state)).toMatchObject([{ text: preview }]);
      expect(answers(state)).toHaveLength(1);
    });
  });

  describe("unresolved user text artifact previews", () => {
    const full = "Complete user message. " + "U".repeat(408 * 1024);
    const preview = `${full.slice(0, 22)}\n\nFull answer could not be loaded.`;
    const committed = {
      type: "user_message_committed" as const,
      text: full, eventId: "large-user-commit", sequence: 1,
      messageId: "large-user", clientMessageId: "client-1", turnId: "turn-1",
    };
    const partial = snapshot([{
      id: "large-user", role: "user", text: preview, textPreview: true,
      commitEventId: "large-user-commit", sequence: 1,
      clientMessageId: "client-1", turnId: "turn-1",
    }], { asOfSequence: 1 });
    const hydrate = (state: SessionProjection, requestId: string) =>
      reduceSessionProjection(
        reduceSessionProjection(state, { type: "hydrate_started", requestId }),
        { type: "hydrate_succeeded", requestId, snapshot: partial },
      );
    const users = (state: SessionProjection) => materializeTranscript(state)
      .filter((item) => item.kind === "user");

    it("keeps one complete row when the commit precedes preview hydration", () => {
      const state = hydrate(live(submit(createSessionProjection(), "op-1", "client-1", full), committed), "user-after-live");
      expect(state.needsResync).toBeUndefined();
      expect(users(state)).toMatchObject([{ text: full, delivery: "committed" }]);
      expect(users(state)).toHaveLength(1);
    });

    it("keeps the user commit identity through a second preview hydration", () => {
      let state = live(submit(createSessionProjection(), "op-1", "client-1", full), committed);
      expect(state.overlay.find(entry => entry.item.kind === "user")).toMatchObject({
        messageId: "large-user", eventId: "large-user-commit", sequence: 1,
      });
      state = hydrate(state, "user-after-live-first");
      state = hydrate(state, "user-after-live-second");
      expect(state.needsResync).toBeUndefined();
      expect(users(state)).toMatchObject([{ text: full, delivery: "committed" }]);
      expect(users(state)).toHaveLength(1);
    });

    it("upgrades a preview when the user commit arrives and keeps it on refresh", () => {
      const state = live(hydrate(createSessionProjection(), "user-before-live"), committed);
      expect(state.needsResync).toBeUndefined();
      expect(users(state)).toMatchObject([{ text: full }]);
      expect(users(state)).toHaveLength(1);
      const refreshed = hydrate(state, "user-preview-refresh");
      expect(refreshed.needsResync).toBeUndefined();
      expect(users(refreshed)).toMatchObject([{ text: full }]);
      expect(users(refreshed)).toHaveLength(1);
    });

    it("preserves a complete canonical user message on preview rehydration", () => {
      const complete = { ...partial, entries: [{ ...partial.entries[0]!, text: full, textPreview: undefined }] };
      let state = reduceSessionProjection(createSessionProjection(), { type: "hydrate_started", requestId: "complete-user" });
      state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "complete-user", snapshot: complete });
      state = hydrate(state, "failed-user-read");
      expect(state.needsResync).toBeUndefined();
      expect(users(state)).toMatchObject([{ text: full }]);
      expect(users(state)).toHaveLength(1);
    });

    it("absorbs a full optimistic user row during preview hydration", () => {
      const state = hydrate(submit(createSessionProjection(), "op-1", "client-1", full), "user-optimistic");
      expect(state.needsResync).toBeUndefined();
      expect(users(state)).toMatchObject([{ text: full, delivery: "committed" }]);
      expect(users(state)).toHaveLength(1);
    });
  });

  it("retains held events across a failed resync and can retry on a later edge", () => {
    let state = createSessionProjection({
      runId: "old-run",
      historyEpoch: "old-epoch",
      hydration: { status: "ready", buffered: [] },
    });
    state = live(state, {
      type: "text_delta",
      delta: "first",
      eventId: "new-1",
      sequence: 3,
      runId: "new-run",
      historyEpoch: "new-epoch",
      messageId: "new-assistant",
    });
    expect(state.hydration.buffered).toHaveLength(1);
    state = reduceSessionProjection(state, {
      type: "hydrate_started",
      requestId: "failed-refresh",
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_failed",
      requestId: "failed-refresh",
      message: "offline",
    });
    expect(state.needsResync).toMatchObject({ code: "cursor_conflict" });
    expect(state.hydration.buffered).toHaveLength(1);

    state = live(state, {
      type: "text_delta",
      delta: " second",
      eventId: "new-2",
      sequence: 4,
      runId: "new-run",
      historyEpoch: "new-epoch",
      messageId: "new-assistant",
    });
    expect(state.hydration.buffered).toHaveLength(2);
    state = reduceSessionProjection(state, {
      type: "hydrate_started",
      requestId: "successful-refresh",
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "successful-refresh",
      snapshot: snapshot([], {
        runId: "new-run",
        historyEpoch: "new-epoch",
        asOfSequence: 2,
      }),
    });
    expect(
      materializeTranscript(state).find((item) => item.kind === "assistant"),
    ).toMatchObject({ text: "first second" });
  });

  it("preserves identical messages that have distinct stable IDs", () => {
    let state = reduceSessionProjection(createSessionProjection(), {
      type: "hydrate_started",
      requestId: "hydrate-1",
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "hydrate-1",
      snapshot: snapshot([
        { id: "one", role: "assistant", text: "same" },
        { id: "two", role: "assistant", text: "same" },
      ]),
    });
    expect(materializeTranscript(state).map((item) => ("text" in item ? item.text : null))).toEqual([
      "same",
      "same",
    ]);
  });

  it("keeps an identity-less v1 racing row instead of guessing by role and text", () => {
    let state = reduceSessionProjection(createSessionProjection(), {
      type: "hydrate_started",
      requestId: "legacy-refresh",
    });
    state = live(state, { type: "text", delta: "same legacy answer" });
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "legacy-refresh",
      snapshot: {
        schemaVersion: 1,
        sessionId: "session-1",
        entries: [
          { id: "legacy-ordinal-1", role: "assistant", text: "same legacy answer" },
        ],
      },
    });

    // v1 carries no event/message cursor that can prove these are the same
    // row. Preserving both is the lossless legacy fallback; modern snapshots
    // reconcile by stable identity and do not use a role/text heuristic.
    expect(materializeTranscript(state).map((item) => ("text" in item ? item.text : null))).toEqual([
      "same legacy answer",
      "same legacy answer",
    ]);
  });
});

describe("session projection event reconciliation", () => {
  it("projects an unowned co-driver event without making the local FSM busy", () => {
    const state = reduceSessionProjection(createSessionProjection(), {
      type: "live_event",
      envelope: {
        event: {
          type: "message_committed",
          text: "external answer",
          eventId: "external-1",
          sequence: 1,
          messageId: "external-message",
          turnId: "external-turn",
        },
        turnId: "external-turn",
      },
      receivedAt: NOW,
    });
    expect(state.turn.phase).toBe("idle");
    expect(isTurnBusy(state.turn)).toBe(false);
    expect(materializeTranscript(state)).toMatchObject([
      { kind: "assistant", text: "external answer" },
    ]);
  });

  it("marks an uncommitted optimistic row retryable on setup error", () => {
    const state = reduceSessionProjection(submit(createSessionProjection()), {
      type: "turn_error",
      operationId: "op-1",
      clientMessageId: "client-1",
      message: "resume failed",
      retryable: true,
      receivedAt: NOW + 1,
    });
    expect(state.turn.phase).toBe("idle");
    expect(materializeTranscript(state)[0]).toMatchObject({
      kind: "user",
      delivery: "failed",
      failure: "resume failed",
    });
  });

  it("keeps one row when a retried send fails with the identical reason", () => {
    // A failed send that is retried reports the same daemon string under a
    // new operationId. Stacking one red row per attempt printed the same
    // sentence three times for a single message the user sent once.
    let state = reduceSessionProjection(submit(createSessionProjection()), {
      type: "turn_error",
      operationId: "op-1",
      clientMessageId: "client-1",
      message: "agent.create resume rollout failed strict canonical validation",
      retryable: true,
      receivedAt: NOW + 1,
    });
    state = reduceSessionProjection(submit(state, "op-2", "client-2", "retry"), {
      type: "turn_error",
      operationId: "op-2",
      clientMessageId: "client-2",
      message: "agent.create resume rollout failed strict canonical validation",
      retryable: true,
      receivedAt: NOW + 2,
    });

    const errors = materializeTranscript(state).filter(
      (item) => item.kind === "error",
    );
    expect(errors).toHaveLength(1);
  });

  it("still reports a second failure that says something different", () => {
    let state = reduceSessionProjection(submit(createSessionProjection()), {
      type: "turn_error",
      operationId: "op-1",
      clientMessageId: "client-1",
      message: "resume failed",
      retryable: true,
      receivedAt: NOW + 1,
    });
    state = reduceSessionProjection(submit(state, "op-2", "client-2", "retry"), {
      type: "turn_error",
      operationId: "op-2",
      clientMessageId: "client-2",
      message: "context window exceeded",
      retryable: true,
      receivedAt: NOW + 2,
    });

    expect(
      materializeTranscript(state)
        .filter((item) => item.kind === "error")
        .map((item) => item.text),
    ).toEqual(["resume failed", "context window exceeded"]);
  });

  it("commits the optimistic user row in place by clientMessageId", () => {
    let state = submit(createSessionProjection());
    state = live(state, {
      type: "user_message_committed",
      text: "hello",
      eventId: "user-event-1",
      sequence: 1,
      messageId: "daemon-user-1",
      clientMessageId: "client-1",
      turnId: "turn-1",
    });
    const users = materializeTranscript(state).filter((item) => item.kind === "user");
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({
      id: "user-client-1",
      text: "hello",
      delivery: "committed",
      clientMessageId: "client-1",
    });
  });

  it("fails closed when committed user text conflicts with its outbox row", () => {
    const state = live(submit(createSessionProjection()), {
      type: "user_message_committed",
      text: "different",
      eventId: "user-event-1",
      sequence: 1,
      messageId: "daemon-user-1",
      clientMessageId: "client-1",
    });
    expect(state.needsResync).toMatchObject({ code: "event_conflict" });
    expect(materializeTranscript(state)).toMatchObject([
      { kind: "user", text: "hello", delivery: "submitting" },
    ]);
  });

  it("appends legitimate repeated short deltas exactly", () => {
    let state = submit(createSessionProjection());
    state = live(state, {
      type: "text_delta",
      delta: "ha",
      eventId: "event-1",
      sequence: 1,
      messageId: "assistant-1",
    });
    state = live(state, {
      type: "text_delta",
      delta: "ha",
      eventId: "event-2",
      sequence: 2,
      messageId: "assistant-1",
    });

    expect(
      materializeTranscript(state).find((item) => item.kind === "assistant"),
    ).toMatchObject({ text: "haha" });
  });

  it("preserves a committed segment and retains a conflicting completed final", () => {
    let state = submit(createSessionProjection());
    state = live(state, {
      type: "text_delta",
      delta: "partial",
      eventId: "event-1",
      sequence: 1,
      messageId: "assistant-1",
    });
    state = live(state, {
      type: "message_committed",
      text: "authoritative",
      eventId: "event-2",
      sequence: 2,
      messageId: "assistant-1",
    });
    state = reduceSessionProjection(state, {
      type: "turn_result",
      operationId: "op-1",
      turnId: "turn-1",
      result: {
        stopReason: "completed",
        exitCode: 0,
        finalMessage: "must not replace a commit",
      },
      receivedAt: NOW + 100,
    });

    const assistants = materializeTranscript(state).filter(
      (item) => item.kind === "assistant",
    );
    expect(assistants).toMatchObject([
      { text: "authoritative" },
      { text: "must not replace a commit" },
    ]);
    expect(state.needsResync).toMatchObject({ code: "event_conflict" });
  });

  it("keeps distinct assistant message segments within one daemon turn", () => {
    let state = submit(createSessionProjection());
    state = live(state, {
      type: "text_delta",
      delta: "segment A draft",
      eventId: "delta-a",
      sequence: 1,
      messageId: "assistant-a",
      turnId: "turn-1",
    });
    state = live(state, {
      type: "message_committed",
      text: "segment A",
      eventId: "commit-a",
      sequence: 2,
      messageId: "assistant-a",
      turnId: "turn-1",
    });
    state = live(state, {
      type: "tool_call",
      requestId: "tool-1",
      toolName: "lookup",
      eventId: "tool-event",
      sequence: 3,
      turnId: "turn-1",
    });
    state = live(state, {
      type: "text_delta",
      delta: "segment B draft",
      eventId: "delta-b",
      sequence: 4,
      messageId: "assistant-b",
      turnId: "turn-1",
    });
    state = live(state, {
      type: "message_committed",
      text: "segment B",
      eventId: "commit-b",
      sequence: 5,
      messageId: "assistant-b",
      turnId: "turn-1",
    });

    expect(
      materializeTranscript(state).map((item) =>
        item.kind === "assistant" ? `${item.kind}:${item.text}` : item.kind,
      ),
    ).toEqual(["user", "assistant:segment A", "tool", "assistant:segment B"]);
  });

  it("uses completed finalMessage for the provisional segment after a tool", () => {
    let state = submit(createSessionProjection());
    state = live(state, {
      type: "message_committed",
      text: "segment A",
      eventId: "commit-a",
      sequence: 1,
      messageId: "assistant-a",
      turnId: "turn-1",
    });
    state = live(state, {
      type: "tool_call",
      requestId: "tool-1",
      toolName: "lookup",
      eventId: "tool-event",
      sequence: 2,
      turnId: "turn-1",
    });
    state = live(state, {
      type: "text_delta",
      delta: "segment B dra",
      eventId: "delta-b",
      sequence: 3,
      messageId: "assistant-b",
      turnId: "turn-1",
    });
    state = reduceSessionProjection(state, {
      type: "turn_result",
      operationId: "op-1",
      turnId: "turn-1",
      result: { stopReason: "completed", exitCode: 0, finalMessage: "segment B" },
      receivedAt: NOW + 100,
    });

    expect(
      materializeTranscript(state)
        .filter((item) => item.kind === "assistant")
        .map((item) => item.text),
    ).toEqual(["segment A", "segment B"]);
  });

  it("does not duplicate a final assistant already covered by a v2 snapshot", () => {
    let state = submit(createSessionProjection());
    state = reduceSessionProjection(state, {
      type: "hydrate_started",
      requestId: "final-snapshot",
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "final-snapshot",
      snapshot: snapshot(
        [
          {
            id: "daemon-user",
            role: "user",
            text: "hello",
            clientMessageId: "client-1",
            sequence: 1,
            turnId: "turn-1",
          },
          {
            id: "assistant-final",
            role: "assistant",
            text: "final answer",
            commitEventId: "commit-final",
            sequence: 2,
            turnId: "turn-1",
          },
        ],
        { asOfSequence: 2 },
      ),
    });
    state = live(state, {
      type: "message_committed",
      text: "final answer",
      eventId: "commit-final",
      sequence: 2,
      messageId: "assistant-final",
      turnId: "turn-1",
    });
    state = reduceSessionProjection(state, {
      type: "turn_result",
      operationId: "op-1",
      turnId: "turn-1",
      result: { stopReason: "completed", exitCode: 0, finalMessage: "final answer" },
      receivedAt: NOW + 100,
    });

    expect(
      materializeTranscript(state)
        .filter((item) => item.kind === "assistant")
        .map((item) => item.text),
    ).toEqual(["final answer"]);
  });

  it("reconciles an identity-less terminal fallback into a later v2 snapshot", () => {
    let state = submit(createSessionProjection({ historyEpoch: "epoch-1" }));
    state = live(state, {
      type: "tool_call",
      requestId: "tool-1",
      toolName: "lookup",
      eventId: "tool-event",
      sequence: 1,
      historyEpoch: "epoch-1",
      turnId: "turn-1",
    });
    state = reduceSessionProjection(state, {
      type: "turn_result",
      operationId: "op-1",
      turnId: "turn-1",
      result: { stopReason: "completed", exitCode: 0, finalMessage: "final answer" },
      receivedAt: NOW + 100,
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_started",
      requestId: "post-terminal",
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "post-terminal",
      snapshot: snapshot(
        [
          {
            id: "assistant-final",
            role: "assistant",
            text: "final answer",
            sequence: 2,
            turnId: "turn-1",
          },
        ],
        { asOfSequence: 2 },
      ),
    });

    expect(
      materializeTranscript(state).map((item) => item.kind),
    ).toEqual(["user", "tool", "assistant", "turn-result"]);
    expect(
      materializeTranscript(state)
        .filter((item) => item.kind === "assistant")
        .map((item) => item.text),
    ).toEqual(["final answer"]);
  });

  it("does not re-anchor a terminal row to a same-text assistant from another turn", () => {
    let state = submit(createSessionProjection({ historyEpoch: "epoch-1" }));
    state = live(state, {
      type: "tool_call",
      requestId: "tool-1",
      toolName: "lookup",
      eventId: "tool-event",
      sequence: 1,
      historyEpoch: "epoch-1",
      turnId: "turn-1",
    });
    state = reduceSessionProjection(state, {
      type: "turn_result",
      operationId: "op-1",
      turnId: "turn-1",
      result: { stopReason: "completed", exitCode: 0, finalMessage: "same text" },
      receivedAt: NOW + 100,
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_started",
      requestId: "different-turn",
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "different-turn",
      snapshot: snapshot(
        [
          {
            id: "other-turn-assistant",
            role: "assistant",
            text: "same text",
            sequence: 2,
            turnId: "turn-2",
          },
        ],
        { asOfSequence: 2 },
      ),
    });

    expect(materializeTranscript(state).map((item) => item.kind)).toEqual([
      "user",
      "tool",
      "assistant",
      "turn-result",
      "assistant",
    ]);
    expect(
      materializeTranscript(state)
        .filter((item) => item.kind === "assistant")
        .map((item) => item.turnId),
    ).toEqual(["turn-1", "turn-2"]);
  });

  it("does not absorb a fallback through an older same-turn assistant segment", () => {
    let state = submit(createSessionProjection({ historyEpoch: "epoch-1" }));
    state = live(state, {
      type: "tool_call",
      requestId: "tool-1",
      toolName: "lookup",
      eventId: "tool-event",
      sequence: 1,
      historyEpoch: "epoch-1",
      turnId: "turn-1",
    });
    state = reduceSessionProjection(state, {
      type: "turn_result",
      operationId: "op-1",
      turnId: "turn-1",
      result: { stopReason: "completed", exitCode: 0, finalMessage: "repeated" },
      receivedAt: NOW + 100,
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_started",
      requestId: "older-segment",
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "older-segment",
      snapshot: snapshot(
        [
          {
            id: "assistant-a",
            role: "assistant",
            text: "repeated",
            sequence: 2,
            turnId: "turn-1",
          },
          {
            id: "assistant-b",
            role: "assistant",
            text: "newer segment",
            sequence: 3,
            turnId: "turn-1",
          },
        ],
        { asOfSequence: 3 },
      ),
    });

    expect(
      materializeTranscript(state)
        .filter((item) => item.kind === "assistant")
        .map((item) => item.text),
    ).toEqual(["repeated", "repeated", "newer segment"]);
  });

  it("uses finalMessage only to safely complete a legacy provisional tail", () => {
    let state = submit(createSessionProjection());
    state = live(state, { type: "text", delta: "ha" });
    state = live(state, { type: "text", delta: "ha" });
    expect(
      materializeTranscript(state).find((item) => item.kind === "assistant"),
    ).toMatchObject({ text: "haha" });

    state = reduceSessionProjection(state, {
      type: "turn_result",
      operationId: "op-1",
      turnId: "turn-1",
      result: { stopReason: "completed", exitCode: 0, finalMessage: "haha" },
      receivedAt: NOW + 100,
    });
    expect(
      materializeTranscript(state).find((item) => item.kind === "assistant"),
    ).toMatchObject({ text: "haha" });
  });

  it("starts a new legacy assistant row after the next user turn", () => {
    let state = submit(createSessionProjection());
    state = live(state, { type: "text", delta: "first answer" });
    state = reduceSessionProjection(state, {
      type: "turn_result",
      operationId: "op-1",
      result: { stopReason: "completed", exitCode: 0, finalMessage: "first answer" },
      receivedAt: NOW + 1,
    });
    state = submit(state, "op-2", "client-2", "second prompt");
    state = live(
      state,
      { type: "text", delta: "second answer" },
      { operationId: "op-2", clientMessageId: "client-2", turnId: "turn-2" },
    );
    expect(
      materializeTranscript(state)
        .filter((item) => item.kind === "assistant")
        .map((item) => item.text),
    ).toEqual(["first answer", "second answer"]);
  });

  it("deduplicates the same event ID and fails closed on conflicting reuse", () => {
    const event: UiTurnEvent = {
      type: "text_delta",
      delta: "one",
      eventId: "event-1",
      sequence: 1,
      messageId: "assistant-1",
    };
    let state = live(submit(createSessionProjection()), event);
    const duplicate = live(state, event);
    expect(duplicate).toBe(state);

    state = live(duplicate, { ...event, delta: "different" });
    expect(state.needsResync).toMatchObject({ code: "event_conflict" });
    expect(
      materializeTranscript(state).find((item) => item.kind === "assistant"),
    ).toMatchObject({ text: "one" });
  });

  it("deduplicates semantic event identity independent of object key order", () => {
    const firstEvent: UiTurnEvent = {
      type: "text_delta",
      delta: "one",
      eventId: "stable-event",
      sequence: 1,
      messageId: "assistant-1",
    };
    const reorderedEvent = {
      messageId: "assistant-1",
      sequence: 1,
      eventId: "stable-event",
      delta: "one",
      type: "text_delta",
    } as const satisfies UiTurnEvent;
    const first = live(submit(createSessionProjection()), firstEvent);
    const duplicate = live(first, reorderedEvent);

    expect(duplicate).toBe(first);
    expect(duplicate.needsResync).toBeUndefined();
  });

  it("tracks daemon plan mode independently from transcript and turn state", () => {
    let state = createSessionProjection();
    expect(state.planModeActive).toBe(false);

    state = live(state, {
      type: "plan_mode_changed",
      active: true,
      eventId: "plan-on",
      sequence: 1,
    });
    expect(state.planModeActive).toBe(true);
    expect(state.turn.phase).toBe("idle");
    expect(materializeTranscript(state)).toEqual([]);

    state = live(state, {
      type: "plan_mode_changed",
      active: false,
      eventId: "plan-off",
      sequence: 2,
    });
    expect(state.planModeActive).toBe(false);
    expect(state.turn.phase).toBe("idle");
    expect(materializeTranscript(state)).toEqual([]);
  });

  it("restores authoritative plan mode during cold transcript hydration", () => {
    const loading = reduceSessionProjection(createSessionProjection(), {
      type: "hydrate_started",
      requestId: "hydrate-plan",
    });
    const hydrated = reduceSessionProjection(loading, {
      type: "hydrate_succeeded",
      requestId: "hydrate-plan",
      snapshot: snapshot([], {
        runId: "run-a",
        asOfSequence: 6,
        planModeActive: true,
        planModeSequence: 4,
      }),
    });

    expect(hydrated.planModeActive).toBe(true);
    expect(hydrated.planModeSequence).toBe(4);
  });

  it("keeps a newer live plan exit over an older hydration snapshot", () => {
    let state = reduceSessionProjection(createSessionProjection(), {
      type: "hydrate_started",
      requestId: "hydrate-plan-race",
    });
    state = live(state, {
      type: "plan_mode_changed",
      active: false,
      eventId: "plan-off-live",
      sequence: 8,
      runId: "run-a",
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "hydrate-plan-race",
      snapshot: snapshot([], {
        runId: "run-a",
        asOfSequence: 4,
        planModeActive: true,
        planModeSequence: 3,
      }),
    });

    expect(state.planModeActive).toBe(false);
    expect(state.planModeSequence).toBe(8);
  });

  it("preserves live plan state when legacy hydration has no runtime replay", () => {
    let state = live(createSessionProjection(), {
      type: "plan_mode_changed",
      active: true,
      eventId: "legacy-plan-on",
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_started",
      requestId: "hydrate-legacy-plan",
    });
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "hydrate-legacy-plan",
      snapshot: {
        schemaVersion: 1,
        sessionId: "session-1",
        entries: [],
      },
    });

    expect(state.planModeActive).toBe(true);
    expect(state.planModeSequence).toBeUndefined();
  });

  it("deduplicates plan-mode notifications by durable identity", () => {
    const event = {
      type: "plan_mode_changed",
      active: true,
      eventId: "plan-on",
      sequence: 1,
    } as const satisfies UiTurnEvent;
    const first = live(createSessionProjection(), event);
    const duplicate = live(first, event);

    expect(duplicate).toBe(first);
    expect(duplicate.planModeActive).toBe(true);
  });

  it("fails closed when one sequence names different event IDs", () => {
    let state = live(submit(createSessionProjection()), {
      type: "text_delta",
      delta: "one",
      eventId: "event-1",
      sequence: 1,
      messageId: "assistant-1",
    });
    state = live(state, {
      type: "text_delta",
      delta: "two",
      eventId: "event-2",
      sequence: 1,
      messageId: "assistant-1",
    });
    expect(state.needsResync).toMatchObject({ code: "cursor_conflict" });
  });

  it("turns an explicit retention gap into resync without rendering it", () => {
    let state = submit(createSessionProjection());
    const before = materializeTranscript(state);
    state = live(state, {
      type: "gap",
      reason: "retention",
      eventId: "gap-1",
      afterSequence: 10,
      firstAvailableSequence: 20,
      retiredCount: 9,
    });
    expect(state.needsResync).toMatchObject({ code: "gap" });
    expect(materializeTranscript(state)).toEqual(before);
  });

  it("ignores a duplicate terminal result after entering completed", () => {
    const result = {
      type: "turn_result" as const,
      operationId: "op-1",
      turnId: "turn-1",
      result: { stopReason: "completed" as const, exitCode: 0, finalMessage: "done" },
      receivedAt: NOW + 100,
    };
    const completed = reduceSessionProjection(submit(createSessionProjection()), result);
    const duplicate = reduceSessionProjection(completed, result);
    expect(completed.turn.phase).toBe("completed");
    expect(duplicate).toBe(completed);
    expect(
      materializeTranscript(duplicate).filter((item) => item.kind === "turn-result"),
    ).toHaveLength(1);
  });

  it("counts duplicate IPC terminal delivery only once", () => {
    let state = rendererReducer(createRendererState(), {
      type: "promptSubmitted",
      sessionId: "session-1",
      operationId: "op-1",
      clientMessageId: "client-1",
      itemId: "user-1",
      content: "hello",
      submittedAt: NOW,
    });
    const event = {
      kind: "turn-result" as const,
      sessionId: "session-1",
      operationId: "op-1",
      turnId: "turn-1",
      result: {
        stopReason: "completed" as const,
        exitCode: 0,
        finalMessage: "done",
        usage: {
          inputTokens: 10,
          outputTokens: 2,
          totalTokens: 12,
          costUsd: 0.01,
        },
      },
    };
    state = rendererReducer(state, { type: "ipc", event, receivedAt: NOW + 1 });
    const duplicate = rendererReducer(state, {
      type: "ipc",
      event,
      receivedAt: NOW + 2,
    });
    expect(duplicate).toBe(state);
    expect(duplicate.sessionSpend["session-1"]).toMatchObject({ turns: 1 });
  });
});

describe("silent user interruption", () => {
  it.each(["interrupted", "  interrupted  "])(
    "does not project the lifecycle status %j",
    (text) => {
      const state = live(submit(createSessionProjection()), {
        type: "status",
        text,
        eventId: "interrupted-status",
        sequence: 1,
      });

      expect(
        materializeTranscript(state).filter((item) => item.kind === "status"),
      ).toEqual([]);
    },
  );

  it("stops quietly while making the session idle and finalizing its tools", () => {
    let state = submit(createSessionProjection());
    state = live(state, {
      type: "tool_call",
      requestId: "tool-1",
      toolName: "exec_command",
      eventId: "tool-call-1",
      sequence: 1,
    });
    state = live(state, {
      type: "status",
      text: "interrupted",
      eventId: "interrupted-status",
      sequence: 2,
    });
    state = reduceSessionProjection(state, {
      type: "turn_result",
      operationId: "op-1",
      turnId: "turn-1",
      result: { stopReason: "stopped", exitCode: 130, finalMessage: "" },
      receivedAt: NOW + 100,
    });

    expect(state.turn).toMatchObject({
      phase: "idle",
      lastOutcome: {
        operationId: "op-1",
        turnId: "turn-1",
        outcome: "stopped",
      },
    });
    expect(
      materializeTranscript(state).find((item) => item.kind === "tool"),
    ).toMatchObject({ requestId: "tool-1", state: "done" });
    const transcript = materializeTranscript(state);
    expect(transcript.filter((item) => item.kind === "status")).toEqual([]);
    expect(
      transcript.filter((item) => item.kind === "turn-result"),
    ).toMatchObject([
      { ok: false, stopReason: "stopped", text: "turn interrupted" },
    ]);
  });

  it("keeps real failure statuses and errored terminal outcomes", () => {
    let state = submit(createSessionProjection());
    state = live(state, {
      type: "status",
      text: "Provider connection failed",
      eventId: "failure-status",
      sequence: 1,
    });
    state = reduceSessionProjection(state, {
      type: "turn_result",
      operationId: "op-1",
      turnId: "turn-1",
      result: { stopReason: "errored", exitCode: 1, finalMessage: "" },
      receivedAt: NOW + 100,
    });

    expect(state.turn).toMatchObject({
      phase: "idle",
      lastOutcome: { outcome: "failed" },
    });
    expect(materializeTranscript(state)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "status",
          text: "Provider connection failed",
        }),
        expect.objectContaining({
          kind: "turn-result",
          ok: false,
          text: "turn errored",
        }),
      ]),
    );
  });

  it("preserves a legitimate assistant message whose text is interrupted", () => {
    let state = submit(createSessionProjection());
    state = live(state, {
      type: "message_committed",
      text: "interrupted",
      eventId: "assistant-commit",
      sequence: 1,
      messageId: "assistant-1",
    });
    state = reduceSessionProjection(state, {
      type: "turn_result",
      operationId: "op-1",
      turnId: "turn-1",
      result: { stopReason: "stopped", exitCode: 130, finalMessage: "" },
      receivedAt: NOW + 100,
    });

    expect(
      materializeTranscript(state).filter((item) => item.kind === "assistant"),
    ).toMatchObject([{ text: "interrupted" }]);
  });
});

describe("status that repeats the live answer", () => {
  it("is dropped while an older answer is already canonical", () => {
    // Core's agent_status can carry the turn's final answer as its message.
    // The live answer sits in the overlay until the next resync, so the echo
    // check must compare with it, not with the previous turn's canonical one.
    const older = "The lane tool failed, so I stopped.";
    const answer =
      "Hi! The lane tools are available again, but you didn't ask for anything in particular. What would you like me to do?";
    let state = {
      ...createSessionProjection(),
      canonical: [
        { item: { kind: "assistant", id: "a0", text: older }, sequence: 5, turnId: "turn-0" },
      ],
    } as unknown as Parameters<typeof materializeTranscript>[0];
    state = submit(state);
    state = live(state, { type: "text_delta", delta: answer });
    state = live(state, { type: "status", text: answer, eventId: "status-1", sequence: 12 });

    const items = materializeTranscript(state);
    expect(items.filter((item) => item.kind === "status")).toEqual([]);
    expect(
      items.flatMap((item) => (item.kind === "assistant" ? [item.text] : [])),
    ).toEqual([older, answer]);
  });

  it("still shows a status that repeats neither answer", () => {
    let state = {
      ...createSessionProjection(),
      canonical: [
        { item: { kind: "assistant", id: "a0", text: "Earlier answer" }, sequence: 5, turnId: "turn-0" },
      ],
    } as unknown as Parameters<typeof materializeTranscript>[0];
    state = submit(state);
    state = live(state, { type: "text_delta", delta: "Current answer" });
    state = live(state, { type: "status", text: "Waiting for the provider to recover", eventId: "status-2", sequence: 12 });

    expect(
      materializeTranscript(state).filter((item) => item.kind === "status"),
    ).toMatchObject([{ text: "Waiting for the provider to recover" }]);
  });
});

describe("a Goal's chat keeps its own order", () => {
  // The chat opens from an empty snapshot with no cursor, the app writes the
  // goal, and attaching the chat later brings durable events with no rows of
  // their own (Core 1.20 builds attached it through the effect review read).
  // The stage messages and the closing line are written after that.
  const goalChat = () => {
    let state = reduceSessionProjection(createSessionProjection(), { type: "hydrate_started", requestId: "created" });
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "created",
      snapshot: { schemaVersion: 2, sessionId: "session-1", entries: [] },
      marks: [],
    });
    state = reduceSessionProjection(state, {
      type: "append_local",
      items: [{ kind: "user", id: "goal-ask:1", text: "Add sub(a, b) to src/math.js" }],
    });
    for (const sequence of [1, 2, 3]) {
      state = reduceSessionProjection(state, {
        type: "live_event",
        envelope: { event: { type: "plan_mode_changed", active: false, sequence, eventId: `event:${sequence}`, runId: "run-1" } },
        receivedAt: NOW + sequence,
      });
    }
    return reduceSessionProjection(state, {
      type: "append_local",
      items: [
        { kind: "assistant", id: "goal-stage:run:plan#1", text: "Plan: add sub and a test." },
        { kind: "assistant", id: "goal-result:run", text: "The Goal stopped: its check did not pass. Your files are unchanged." },
      ],
    });
  };

  it("shows the goal message first, before the stages and the closing line", () => {
    const state = goalChat();
    expect(state.appliedCursor).toBe(3);
    expect(materializeTranscript(state).map((item) => item.id)).toEqual([
      "goal-ask:1",
      "goal-stage:run:plan#1",
      "goal-result:run",
    ]);
  });

  it("keeps a Goal written after a completed legacy turn below that turn", () => {
    // A legacy daemon's turn has no sequences, so the chat still has no cursor.
    let state = reduceSessionProjection(createSessionProjection(), { type: "hydrate_started", requestId: "created" });
    state = reduceSessionProjection(state, {
      type: "hydrate_succeeded",
      requestId: "created",
      snapshot: { schemaVersion: 2, sessionId: "session-1", entries: [] },
      marks: [],
    });
    state = submit(state, "op-1", "client-1", "hello");
    state = live(state, { type: "text_delta", delta: "Hi there." });
    state = reduceSessionProjection(state, {
      type: "turn_result",
      operationId: "op-1",
      turnId: "turn-1",
      result: { stopReason: "completed", exitCode: 0, finalMessage: "Hi there." },
      receivedAt: NOW + 50,
    });
    const before = materializeTranscript(state).filter((item) => item.kind === "user" || item.kind === "assistant");
    expect(state.appliedCursor).toBeUndefined();
    expect(before.map((item) => item.kind)).toEqual(["user", "assistant"]);
    state = reduceSessionProjection(state, {
      type: "append_local",
      items: [{ kind: "user", id: "goal-ask:2", text: "Add mul(a, b)" }],
    });
    const after = materializeTranscript(state).filter((item) => item.kind === "user" || item.kind === "assistant");
    expect(after.map((item) => item.id)).toEqual([...before.map((item) => item.id), "goal-ask:2"]);
  });

  it("offers no Retry for the goal message, which its run answers", () => {
    const items = materializeTranscript(goalChat());
    expect(unansweredUserItem(items)).toBeUndefined();
    // Even with the goal message last, it is not an unanswered chat prompt.
    expect(unansweredUserItem([...items.filter((item) => item.id !== "goal-ask:1"), items[0]!])).toBeUndefined();
  });
});
