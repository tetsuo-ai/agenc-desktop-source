import { describe, expect, it, vi } from "vitest";

import type {
  JsonObject,
  RunJournalEvent,
  RunReplayResult,
} from "../vendor/agenc-sdk/index.js";

import {
  normalizeLegacyTranscript,
  normalizeTranscriptV2,
  pendingReviewCallsAfterShutdown,
  replayPlanModeAtSequence,
} from "./transcript-snapshot.js";

function runtimeSettingsEvent(
  sequence: number,
  permissionMode: string,
): RunJournalEvent {
  return {
    sequence,
    eventId: `settings-${String(sequence)}`,
    runId: "run-a",
    category: "run",
    kind: "run_runtime_settings_changed",
    event: "run_runtime_settings_changed",
    payload: { permissionMode },
  };
}

function replayPage(options: {
  readonly afterSequence: number;
  readonly events: readonly RunJournalEvent[];
  readonly hasMore: boolean;
  readonly nextAfterSequence: number;
  readonly gap?: RunReplayResult["gap"];
}): RunReplayResult {
  return {
    runId: "run-a",
    afterSequence: options.afterSequence,
    limit: 200,
    events: options.events,
    hasMore: options.hasMore,
    nextAfterSequence: options.nextAfterSequence,
    gap: options.gap ?? null,
    source: {
      kind: "run_journal",
      available: true,
      sequenceScope: "run",
      canonical: "rollout_jsonl",
      projection: "thread_rollout_items",
      projectDir: "/tmp/project",
    },
  };
}

describe("transcript snapshot normalization", () => {
  const failure = {
    type: "turn_failed", eventId: "failure-a", committedSequence: 7,
    payload: { turnId: "turn-a", code: "compact_failed", message: "Invalid compaction summary" },
  };
  const withEvents = (events: readonly JsonObject[]) => normalizeTranscriptV2("session-a", {
    schemaVersion: 2, sessionId: "session-a", runId: "run-a", historyEpoch: "epoch-a",
    asOfSequence: 7, messages: [], events,
  });

  it("retains only public canonical failure details when reopening a transcript", () => {
    expect(withEvents([{ ...failure, payload: {
      ...failure.payload, message: "x".repeat(2_100), debug: { authorization: "private token" },
    } }]).turnFailures).toEqual([{
      turnId: "turn-a", eventId: "failure-a", committedSequence: 7, reason: "x".repeat(2_000),
    }]);
    expect(withEvents([{ ...failure, payload: { ...failure.payload, message: " " } }]).turnFailures?.[0]?.reason)
      .toBe("compact_failed");
  });

  it("leaves Core's compaction attempt ID out of a reopened turn's line", () => {
    const sentence = "Nothing to compact yet. A summary would not reduce this conversation enough; history was not changed.";
    expect(withEvents([{ ...failure, payload: {
      ...failure.payload, message: `${sentence}\nCompaction attempt ID: compact-feecce1e-2f3c-4a8e-9a43-6b9a3f7d2e10`,
    } }]).turnFailures).toEqual([{ turnId: "turn-a", eventId: "failure-a", committedSequence: 7, reason: sentence }]);
  });

  it("ignores non-failures, malformed details, and failures beyond the snapshot's authority", () => {
    for (const event of [
      { ...failure, type: "turn_aborted" },
      { ...failure, type: "warning" },
      { ...failure, eventId: "" },
      { ...failure, committedSequence: 8 },
      { ...failure, committedSequence: -1 },
      { ...failure, committedSequence: 1.5 },
      { ...failure, payload: { ...failure.payload, turnId: "" } },
      { ...failure, payload: { ...failure.payload, code: "invalid code" } },
      { ...failure, payload: { ...failure.payload, message: { debug: "private" } } },
      { ...failure, payload: { ...failure.payload, runId: "other-run" } },
    ]) expect(withEvents([event]).turnFailures).toBeUndefined();
    expect(withEvents([]).turnFailures).toBeUndefined();
  });

  it("marks a turn the daemon's death interrupted by its abort event, never by text", () => {
    const killed = {
      type: "turn_aborted", eventId: "aborted-a", committedSequence: 6,
      payload: { turnId: "turn-a", reason: "process_killed" },
    };
    expect(withEvents([killed]).turnFailures).toEqual([{
      turnId: "turn-a", eventId: "aborted-a", committedSequence: 6, reason: "process_killed",
      abortReason: "process_killed",
    }]);
    // A failure whose public message merely reads process_killed stays a failure.
    const failed = withEvents([{ ...failure, payload: { ...failure.payload, message: "process_killed" } }]);
    expect(failed.turnFailures).toEqual([{
      turnId: "turn-a", eventId: "failure-a", committedSequence: 7, reason: "process_killed",
    }]);
    // A stop the user asked for is shown by the controls, not as a notice.
    for (const event of [
      { ...killed, payload: { ...killed.payload, reason: "user_interrupt" } },
      { ...killed, payload: { turnId: "turn-a" } },
      { ...killed, committedSequence: 8 },
      { ...killed, eventId: " " },
      { ...killed, payload: { ...killed.payload, turnId: "" } },
    ]) expect(withEvents([event]).turnFailures).toBeUndefined();
  });

  it("keeps only pending unknown outcomes after the shutdown abort", async () => {
    const snapshot = normalizeTranscriptV2("session-a", {
      schemaVersion: 2, sessionId: "session-a", runId: "run-a", historyEpoch: "epoch-a",
      asOfSequence: 3, messages: [{ messageId: "user-a", commitEventId: "user-event-a",
        committedSequence: 1, turnId: "turn-a", role: "user", text: "Do the work" }], events: [{ type: "turn_aborted", eventId: "abort-a",
        committedSequence: 3, payload: { turnId: "turn-a", reason: "daemon_shutdown" } }],
    });
    const replay = vi.fn().mockResolvedValue(replayPage({ afterSequence: 0, hasMore: false,
      nextAfterSequence: 6, events: [
        { sequence: 2, eventId: "unknown-1", runId: "run-a", category: "run", kind: "effect_unknown_outcome",
          event: "effect_unknown_outcome", payload: { callId: "call-1", requiresReview: true } },
        { sequence: 5, eventId: "unknown-2", runId: "run-a", category: "run", kind: "effect_unknown_outcome",
          event: "effect_unknown_outcome", payload: { callId: "call-2", requiresReview: true } },
        { sequence: 6, eventId: "resolved-1", runId: "run-a", category: "run", kind: "effect_review_resolved",
          event: "effect_review_resolved", payload: { runId: "run-a", stepId: "step-1", callId: "call-1", resolution: {
            version: 1, kind: "effect_review_resolution", disposition: "confirmed_committed", actorKind: "operator",
            actorId: "user", evidenceKind: "operator_evidence", evidenceRef: "note:1", evidenceSha256: "b".repeat(64),
            reviewedAt: new Date(3).toISOString(), workflowStatus: "resolved" } } },
      ],
    }));
    expect(await pendingReviewCallsAfterShutdown(snapshot, replay)).toEqual(["call-2"]);
    expect(replay).toHaveBeenCalledWith({ runId: "run-a", afterSequence: 0, limit: 200 });
  });

  describe("review lookup bounds", () => {
    const unknown = (sequence: number, callId: string): RunJournalEvent => ({ sequence, eventId: `unknown-${sequence}`,
      runId: "run-a", category: "run", kind: "effect_unknown_outcome", event: "effect_unknown_outcome",
      payload: { callId, requiresReview: true } });
    const row = (sequence: number, turnId: string, role: "user" | "assistant") => ({ messageId: `m-${sequence}`,
      commitEventId: `m-${sequence}-event`, committedSequence: sequence, turnId, role, text: "Work" });
    const interrupted = (extra: JsonObject) => normalizeTranscriptV2("session-a", {
      schemaVersion: 2, sessionId: "session-a", runId: "run-a", historyEpoch: "epoch-a", asOfSequence: 40,
      events: [{ type: "turn_aborted", eventId: "abort-a", committedSequence: 5,
        payload: { turnId: "turn-a", reason: "process_killed" } }],
      messages: [row(1, "turn-a", "user")], ...extra,
    });

    it.each([
      ["a later user message", { messages: [row(1, "turn-a", "user"), row(20, "turn-b", "user")] }],
      ["a later result of another turn", { turnResults: [{ turnId: "turn-a", committedSequence: 5, outcome: "aborted" },
        { turnId: "turn-b", committedSequence: 30, outcome: "completed" }] }],
    ])("does not replay the journal when %s shows Core ran past the interruption", async (_label, extra) => {
      const replay = vi.fn().mockResolvedValue(replayPage({ afterSequence: 0, hasMore: false, nextAfterSequence: 40,
        events: [unknown(3, "call-old")] }));
      expect(await pendingReviewCallsAfterShutdown(interrupted(extra as JsonObject), replay)).toEqual([]);
      expect(replay).not.toHaveBeenCalled();
    });

    it("still looks when the interrupted turn is the latest one", async () => {
      const replay = vi.fn().mockResolvedValue(replayPage({ afterSequence: 0, hasMore: false, nextAfterSequence: 40,
        events: [unknown(3, "call-a")] }));
      expect(await pendingReviewCallsAfterShutdown(interrupted({ turnResults: [
        { turnId: "turn-z", committedSequence: 0, outcome: "completed" },
        { turnId: "turn-a", committedSequence: 5, outcome: "aborted" }] }), replay)).toEqual(["call-a"]);
    });

    it("reads from the turn's earliest remaining row when Core's bounded snapshot dropped its user message", async () => {
      const replay = vi.fn().mockResolvedValue(replayPage({ afterSequence: 11, hasMore: false, nextAfterSequence: 40,
        events: [unknown(14, "call-a")] }));
      const snapshot = interrupted({ truncated: true, asOfSequence: 40,
        events: [{ type: "turn_aborted", eventId: "abort-a", committedSequence: 30,
          payload: { turnId: "turn-a", reason: "process_killed" } }],
        messages: [row(12, "turn-a", "assistant"), row(25, "turn-a", "assistant")] });
      expect(await pendingReviewCallsAfterShutdown(snapshot, replay)).toEqual(["call-a"]);
      expect(replay).toHaveBeenCalledTimes(1);
      expect(replay).toHaveBeenCalledWith({ runId: "run-a", afterSequence: 11, limit: 200 });
    });

    it("stops paging at its deadline and reports nothing it could not finish", async () => {
      let now = 1_000;
      vi.spyOn(Date, "now").mockImplementation(() => now);
      const replay = vi.fn(async ({ afterSequence }: { readonly afterSequence?: number }) => {
        now += 400;
        const next = (afterSequence ?? 0) + 200;
        return replayPage({ afterSequence: afterSequence ?? 0, hasMore: next < 2_000, nextAfterSequence: next,
          events: [unknown(next, `call-${next}`)] });
      });
      expect(await pendingReviewCallsAfterShutdown(interrupted({}), replay, 2_000)).toEqual([]);
      expect(replay).toHaveBeenCalledTimes(3);
    });
  });

  it("paginates runtime settings and stops at the transcript watermark", async () => {
    const replay = vi
      .fn<(params: { readonly afterSequence?: number }) => Promise<RunReplayResult>>()
      .mockResolvedValueOnce(
        replayPage({
          afterSequence: 0,
          events: [runtimeSettingsEvent(1, "default")],
          hasMore: true,
          nextAfterSequence: 2,
        }),
      )
      .mockResolvedValueOnce(
        replayPage({
          afterSequence: 2,
          events: [
            runtimeSettingsEvent(3, "plan"),
            runtimeSettingsEvent(5, "bypassPermissions"),
          ],
          hasMore: false,
          nextAfterSequence: 5,
        }),
      );

    await expect(
      replayPlanModeAtSequence("run-a", 4, replay),
    ).resolves.toEqual({ planModeActive: true, planModeSequence: 3 });
    expect(replay.mock.calls.map(([params]) => params.afterSequence)).toEqual([
      0, 2,
    ]);
  });

  it("returns unknown when replay has a retention gap", async () => {
    const replay = vi.fn().mockResolvedValue(
      replayPage({
        afterSequence: 0,
        events: [runtimeSettingsEvent(5, "plan")],
        hasMore: false,
        nextAfterSequence: 5,
        gap: {
          kind: "event_gap",
          runId: "run-a",
          afterSequence: 0,
          firstAvailableSequence: 5,
          reason: "retention",
        },
      }),
    );

    await expect(
      replayPlanModeAtSequence("run-a", 5, replay),
    ).resolves.toBeUndefined();
  });

  it.each(["auto", "dontAsk", "futurePermissionMode"])(
    "treats a runtime transition from plan to %s as plan off",
    async (permissionMode) => {
      const replay = vi.fn().mockResolvedValue(
        replayPage({
          afterSequence: 0,
          events: [
            runtimeSettingsEvent(1, "plan"),
            runtimeSettingsEvent(2, permissionMode),
          ],
          hasMore: false,
          nextAfterSequence: 2,
        }),
      );

      await expect(
        replayPlanModeAtSequence("run-a", 2, replay),
      ).resolves.toEqual({ planModeActive: false, planModeSequence: 2 });
    },
  );

  it("retains distinct legacy rows with deterministic ordinal identities", () => {
    const snapshot = normalizeLegacyTranscript("session-a", [
      { role: "assistant", text: "same" },
      { role: "assistant", text: "same" },
    ]);

    expect(snapshot.entries.map((entry) => entry.id)).toEqual([
      "legacy:session-a:0",
      "legacy:session-a:1",
    ]);
  });

  it("accepts Core's sequence-zero legacy materialization", () => {
    const snapshot = normalizeTranscriptV2("session-a", {
      schemaVersion: 2,
      sessionId: "session-a",
      runId: "run-a",
      historyEpoch: "epoch-a",
      asOfSequence: 12,
      messages: [
        {
          messageId: "legacy:run-a:0",
          commitEventId: "legacy:run-a:0",
          role: "assistant",
          text: "restored",
          committedSequence: 0,
        },
      ],
    });

    expect(snapshot.entries[0]).toMatchObject({
      id: "legacy:run-a:0",
      eventId: "legacy:run-a:0",
      sequence: 0,
      text: "restored",
    });
  });

  it("retains the snapshot watermark and active turn correlation", () => {
    const snapshot = normalizeTranscriptV2("session-a", {
      schemaVersion: 2,
      sessionId: "session-a",
      runId: "run-a",
      historyEpoch: "epoch-a",
      asOfSequence: 7,
      messages: [],
      activeTurn: {
        turnId: "turn-a",
        clientMessageId: "client-a",
      },
    });

    expect(snapshot).toMatchObject({
      runId: "run-a",
      historyEpoch: "epoch-a",
      asOfSequence: 7,
      activeTurn: {
        turnId: "turn-a",
        clientMessageId: "client-a",
      },
    });
  });

  it("fails closed on malformed message identities", () => {
    expect(() =>
      normalizeTranscriptV2("session-a", {
        schemaVersion: 2,
        sessionId: "session-a",
        runId: "run-a",
        historyEpoch: "epoch-a",
        asOfSequence: 2,
        messages: [
          {
            messageId: "",
            commitEventId: "event-a",
            role: "assistant",
            text: "bad",
            committedSequence: 2,
          },
        ],
      }),
    ).toThrow("malformed transcript message identity");
  });

  it("fails closed on malformed active turn identity", () => {
    expect(() =>
      normalizeTranscriptV2("session-a", {
        schemaVersion: 2,
        sessionId: "session-a",
        runId: "run-a",
        historyEpoch: "epoch-a",
        asOfSequence: 2,
        messages: [],
        activeTurn: { turnId: "" },
      }),
    ).toThrow("malformed active transcript turn");
  });
});
