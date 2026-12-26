// Timeline on Core's six opt-in capabilities (tl-core's timeline contract):
// negotiation, the main-process parsing, the turn extras and the turn model,
// both with a Core that has them and with one that does not (0.19.37).
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  NO_TIMELINE_SUPPORT,
  timelineClientCapabilities,
  timelinePromptFields,
  timelineSupport,
  timelineTranscriptParams,
} from "../src/main/timelineCaps.js";
import { normalizeTranscriptV2 } from "../src/main/transcript-snapshot.js";
import { CoreTurnHistory } from "../src/main/coreTurnHistory.js";
import {
  fileDiffOf,
  inspectTurnNotification,
  timelineSideEvent,
  toUiTurnEventFromNotification,
} from "../src/main/turn-notification.js";
import type { IpcEvent, TranscriptSnapshot, UiTurnEvent } from "../src/shared/types.js";
import {
  EMPTY_EXTRAS,
  isTimelineOnlyEvent,
  reduceTranscriptSnapshot,
  reduceTurnExtras,
  type ExtrasState,
} from "../src/renderer/src/turnExtras.js";
import { buildChatTurns, withSnapshotSteps, type ChangesPart, type PlanPart } from "../src/renderer/src/turnModel.js";
import { timelinePlan } from "../src/renderer/src/timeline.js";
import { materializeTranscript, type TranscriptItem } from "../src/renderer/src/sessionProjection.js";
import { createRendererState, rendererReducer } from "../src/renderer/src/store.js";
import { stepLabel } from "../src/renderer/src/components/ActivityGroup.js";
import { ChangesCard } from "../src/renderer/src/components/timeline/ChangesCard.js";
import { filePatch } from "../src/renderer/src/components/timeline/changesDiff.js";
import { TurnUsageRow } from "../src/renderer/src/components/timeline/TurnUsageRow.js";
import { TurnEndNotice } from "../src/renderer/src/components/timeline/TurnEndNotice.js";

const ON = { timeline: true } as const;
const OFF = { timeline: false } as const;

const TL_CORE_CAPS = {
  "turn.failure.v1": true,
  "turn.usage.v1": true,
  "transcript.tools.v3": true,
  "transcript.plans.v3": true,
  "tool.progress.shell.v1": true,
  "turn.changes.v1": true,
};
/** What release 0.19.37 advertises of these: nothing. */
const RELEASE_CAPS = { "approvals.pending.list.v1": true };

describe("negotiation", () => {
  it("asks for the live capabilities only with the switch on", () => {
    expect(timelineClientCapabilities(false)).toEqual({});
    expect(timelineClientCapabilities(true)).toEqual({
      "turn.failure.v1": true,
      "turn.usage.v1": true,
      "tool.progress.shell.v1": true,
      "turn.changes.v1": true,
      // The chat look offers Compact itself: Core leaves its own advice out.
      "turn.advice.compactAction.v1": true,
    });
  });

  it("adds request fields only for what Core advertised", () => {
    const full = timelineSupport(TL_CORE_CAPS, true);
    expect(timelinePromptFields(full)).toEqual({ includeToolProgress: true, turnChanges: { includeDiff: true } });
    expect(timelineTranscriptParams("s1", full)).toEqual({ sessionId: "s1", schemaVersion: 3 });

    const release = timelineSupport(RELEASE_CAPS, true);
    expect(release).toEqual(NO_TIMELINE_SUPPORT);
    expect(timelinePromptFields(release)).toEqual({});
    expect(timelineTranscriptParams("s1", release)).toEqual({ sessionId: "s1" });
  });

  it("sends nothing new with the switch off, even to a capable Core", () => {
    const off = timelineSupport(TL_CORE_CAPS, false);
    expect(off).toEqual(NO_TIMELINE_SUPPORT);
    expect(timelinePromptFields(off)).toEqual({});
    expect(timelineTranscriptParams("s1", off)).toEqual({ sessionId: "s1" });
    expect(timelineSupport(undefined, true)).toEqual(NO_TIMELINE_SUPPORT);
  });
});

const base = {
  sessionId: "s1",
  runId: "run-1",
  historyEpoch: "epoch-1",
  asOfSequence: 9,
  messages: [
    { messageId: "u1", commitEventId: "e1", role: "user", text: "fix it", committedSequence: 1, turnId: "t1" },
    { messageId: "a1", commitEventId: "e2", role: "assistant", text: "Fixed.", committedSequence: 8, turnId: "t1" },
  ],
};

describe("transcript schema 3", () => {
  it("keeps schema 2 exactly as before", () => {
    const snapshot = normalizeTranscriptV2("s1", { ...base, schemaVersion: 2, turns: [{ turnId: "t1", toolCalls: [] }] });
    expect(snapshot.schemaVersion).toBe(2);
    expect(snapshot.timelineTurns).toBeUndefined();
  });

  it("reads each turn's steps, plan and to-dos and drops bad rows one by one", () => {
    const snapshot = normalizeTranscriptV2("s1", {
      ...base,
      schemaVersion: 3,
      turnsTruncated: true,
      turns: [
        {
          turnId: "t1",
          toolCalls: [
            { callId: "c1", toolName: "Bash", inputDigest: { command: "sed -i s/-/+/ src/math.js" }, durationMs: 41 },
            { callId: "c2", toolName: "Read", inputDigest: { file_path: "README.md", content: 7 }, isError: true },
            { callId: "", toolName: "Bad" },
            "nonsense",
          ],
          plan: { planItemId: "p1", title: "Plan", text: "- [x] read\n- [ ] fix", state: "done" },
          todos: [{ text: "read", state: "done" }, { text: "fix", state: "running" }, { text: "bad", state: "maybe" }],
        },
        { turnId: "", toolCalls: [] },
      ],
    });
    // The normalized snapshot keeps its schema 2 identity for every reader.
    expect(snapshot.schemaVersion).toBe(2);
    expect(snapshot.timelineTurnsTruncated).toBe(true);
    expect(snapshot.timelineTurns).toEqual([
      {
        turnId: "t1",
        toolCalls: [
          { callId: "c1", toolName: "Bash", inputDigest: { command: "sed -i s/-/+/ src/math.js" }, durationMs: 41 },
          { callId: "c2", toolName: "Read", inputDigest: { file_path: "README.md" }, isError: true },
        ],
        plan: { planItemId: "p1", title: "Plan", text: "- [x] read\n- [ ] fix", state: "done" },
        todos: [{ text: "read", state: "done" }, { text: "fix", state: "running" }],
      },
    ]);
  });

  it("reads each turn's recorded usage and changes, and leaves out what says nothing", () => {
    const note = "Read-only workspace comparison.";
    const snapshot = normalizeTranscriptV2("s1", {
      ...base,
      schemaVersion: 3,
      turns: [
        // As Core 217f1d396 recorded a shell edit.
        { turnId: "t1", toolCalls: [],
          usage: { input: 49357, output: 584, cached: 42880, reasoning: 94, costUsd: 0.002901181, billedEstimateUsd: 0.0014505905, mark: "reported" },
          changes: { turnId: "t1", from: "checkpoint", files: [{ path: "src/math.js", op: "modified", added: 1, removed: 1 }, { path: "", op: "modified" }], note,
            diff: "--- a/src/math.js", hasDiff: true, diffTruncated: true } },
        // A resumed turn's empty record, a skipped comparison.
        { turnId: "t2", toolCalls: [], usage: { mark: "missing" }, changes: { turnId: "t2", from: "checkpoint", files: [], skipped: true, note } },
        { turnId: "t3", toolCalls: [], usage: { mark: "reported" }, changes: { from: "elsewhere", files: [] } },
        { turnId: "t4", toolCalls: [], usage: null, changes: "nonsense" },
      ],
    });
    expect(snapshot.timelineTurns).toEqual([
      { turnId: "t1", toolCalls: [],
        usage: { input: 49357, output: 584, cached: 42880, reasoning: 94, costUsd: 0.002901181, billedEstimateUsd: 0.0014505905 },
        changes: { from: "checkpoint", files: [{ path: "src/math.js", op: "modified", added: 1, removed: 1 }], note } },
      { turnId: "t2", toolCalls: [], changes: { from: "checkpoint", files: [], skipped: true, note } },
      { turnId: "t3", toolCalls: [] },
      { turnId: "t4", toolCalls: [] },
    ]);
  });

  it("still refuses other schema versions", () => {
    expect(() => normalizeTranscriptV2("s1", { ...base, schemaVersion: 4 })).toThrow(/malformed/);
  });
});

const DIFF = [
  '--- "a/src/math.js"',
  '+++ "b/src/math.js"',
  "@@ -1,3 +1,3 @@",
  " export function add(a, b) {",
  "-  return a - b;",
  "+  return a + b;",
  " }",
  "--- /dev/null",
  '+++ "b/notes.txt"',
  "@@ -0,0 +1,2 @@",
  "+--- not a header",
  "++++ still content",
  "\\ No newline at end of file",
  "",
].join("\n");

describe("side events from Core", () => {
  const status = (turnEvent: unknown) => ({ method: "event.agent_status", params: { turnEvent } });
  const session = (event: unknown) => ({ method: "event.session_event", params: { sessionId: "s1", event } });

  it("keeps the exit code Core reported separately from stdout", () => {
    const event = { type: "tool_call_completed", turnId: "t",
      payload: { callId: "c", toolName: "exec_command", result: "failed\n[exec exit_code=1 wall_time=0.2s tokens=1]",
        isError: true, metadata: { exitCode: 1 } } };
    const raw = inspectTurnNotification(session(event));
    const completion = { type: "session_event", event } as const;
    expect(toUiTurnEventFromNotification(raw, completion, ON)).toMatchObject({ type: "tool_result", output: "failed", exitCode: 1 });
    expect(toUiTurnEventFromNotification(raw, completion, OFF)).not.toHaveProperty("exitCode");
  });


  it("reads a turn's usage from the status turn event and the session event", () => {
    const usage = { input: 1200, output: 80, cached: 1000, reasoning: 12, costUsd: 0.0004, planCalls: 0, bogus: 3 };
    expect(timelineSideEvent(status({ type: "turn_complete", payload: { turnId: "t1", usage } }), ON)).toEqual({
      turnId: "t1",
      event: { type: "turn_usage", usage: { input: 1200, output: 80, cached: 1000, reasoning: 12, costUsd: 0.0004, planCalls: 0 } },
    });
    expect(timelineSideEvent(session({ type: "turn_complete", payload: { turnId: "t2", usage: { input: -1, output: 4 } } }), ON))
      .toEqual({ turnId: "t2", event: { type: "turn_usage", usage: { output: 4 } } });
    // An old Core's completion has no usage: nothing extra.
    expect(timelineSideEvent(status({ type: "turn_complete", payload: { turnId: "t1" } }), ON)).toBeNull();
  });

  it("reads the snapshot change list and keeps the diff out of the event", () => {
    const side = timelineSideEvent(session({
      type: "turn_changes",
      payload: {
        turnId: "t1", from: "checkpoint", diff: DIFF,
        files: [
          { path: "src/math.js", op: "modified", added: 1, removed: 1 },
          { path: "logo.png", op: "created", added: 0, removed: 0, binary: true },
          { path: "x", op: "renamed", added: 0, removed: 0 },
        ],
        note: "Excludes .git, node_modules and credential files.",
      },
    }), ON);
    expect(side?.turnId).toBe("t1");
    expect(side?.diff).toBe(DIFF);
    expect(side?.event).toEqual({
      type: "turn_changes",
      changes: {
        from: "checkpoint",
        files: [
          { path: "src/math.js", op: "modified", added: 1, removed: 1 },
          { path: "logo.png", op: "created", added: 0, removed: 0, binary: true },
        ],
        note: "Excludes .git, node_modules and credential files.",
        hasDiff: true,
      },
    });
    expect(JSON.stringify(side?.event)).not.toContain("return a");
  });

  it("reads a skipped snapshot as unavailable", () => {
    const side = timelineSideEvent(session({
      type: "turn_changes",
      payload: { turnId: "t1", from: "checkpoint", files: [], skipped: true, note: "The folder has too many files." },
    }), ON);
    expect(side?.event).toEqual({
      type: "turn_changes",
      changes: { from: "checkpoint", files: [], skipped: true, note: "The folder has too many files." },
    });
  });

  it("reads failure advice and leaves the chat's own failure event alone", () => {
    const message = session({
      type: "turn_failed",
      turnId: "t1",
      payload: { turnId: "t1", code: "provider_error", message: "The provider closed the stream.", retryable: true, sessionUsable: true },
    });
    expect(timelineSideEvent(message, ON)).toEqual({
      turnId: "t1",
      event: { type: "turn_advice", code: "provider_error", retryable: true, sessionUsable: true },
    });
    // An old Core sends no advice.
    expect(timelineSideEvent(session({ type: "turn_failed", payload: { turnId: "t1", code: "x", message: "m" } }), ON)).toBeNull();
    // The chat's stream_failed is produced the same way with or without advice.
    const raw = inspectTurnNotification(message);
    const withAdvice = toUiTurnEventFromNotification(raw, null, ON);
    const { retryable: _r, sessionUsable: _s, ...legacyPayload } = (message.params.event as { payload: Record<string, unknown> }).payload;
    const legacy = toUiTurnEventFromNotification(inspectTurnNotification(session({ type: "turn_failed", turnId: "t1", payload: legacyPayload })), null, ON);
    expect(withAdvice).toEqual(legacy);
    expect(withAdvice?.type).toBe("stream_failed");
  });

  it("sends nothing with the switch off", () => {
    expect(timelineSideEvent(status({ type: "turn_complete", payload: { turnId: "t1", usage: { input: 1 } } }), OFF)).toBeNull();
    expect(timelineSideEvent(session({ type: "turn_changes", payload: { turnId: "t1", from: "checkpoint", files: [] } }), OFF)).toBeNull();
  });

  it("marks live output Core stopped at its cap", () => {
    const raw = inspectTurnNotification(session({
      type: "tool_progress",
      payload: { callId: "c1", toolName: "Bash", chunk: "tick 9\n", outputDropped: true },
    }));
    expect(toUiTurnEventFromNotification(raw, null, ON)).toMatchObject({ type: "tool_output", requestId: "c1", chunk: "tick 9\n", dropped: true });
  });

  it("cuts one file out of the turn's diff, content that looks like a header included", () => {
    expect(fileDiffOf(DIFF, "src/math.js")).toBe([
      '--- "a/src/math.js"', '+++ "b/src/math.js"', "@@ -1,3 +1,3 @@",
      " export function add(a, b) {", "-  return a - b;", "+  return a + b;", " }", "",
    ].join("\n"));
    const notes = fileDiffOf(DIFF, "notes.txt")!;
    expect(notes).toContain("+--- not a header\n++++ still content");
    expect(notes).not.toContain("math.js");
    expect(fileDiffOf(DIFF, "absent")).toBeNull();
    // The card turns the section into its stacked view.
    const part = { id: "c", from: "checkpoint" as const, files: [], diff: notes };
    expect(filePatch(part, "notes.txt")).toContain("*** Add File: notes.txt");
  });
});

// ---------------------------------------------------------------------------
// Renderer

const at = 1_000;
function turnEvent(event: UiTurnEvent, turnId = "t1", operationId = "op1"): IpcEvent {
  return { kind: "turn-event", sessionId: "s1", turnId, operationId, event };
}

function liveTurnItems(): TranscriptItem[] {
  return [
    { kind: "user", id: "u1", text: "fix the bug", turnId: "t1", operationId: "op1" } as TranscriptItem,
    {
      kind: "tool", id: "tool-1", requestId: "c1", toolName: "Bash", turnId: "t1", operationId: "op1",
      input: { command: "sed -i 's/a - b/a + b/' src/math.js" }, state: "done", settled: true, output: "",
    } as TranscriptItem,
    {
      kind: "tool", id: "tool-2", requestId: "c2", toolName: "FileEdit", turnId: "t1", operationId: "op1",
      input: { file_path: "README.md", old_string: "a", new_string: "b" }, state: "done", settled: true, output: "ok",
    } as TranscriptItem,
    { kind: "assistant", id: "a1", text: "Fixed the sign.", turnId: "t1", operationId: "op1" } as TranscriptItem,
    { kind: "turn-result", id: "r1", ok: true, stopReason: "completed", text: "", turnId: "t1", operationId: "op1", durationMs: 9000 } as TranscriptItem,
  ];
}

const title = (item: { readonly toolName: string }) => item.toolName;

describe("turn extras", () => {
  it("keeps the new events out of the projection", () => {
    for (const type of ["turn_usage", "turn_changes", "turn_advice"] as const) {
      expect(isTimelineOnlyEvent({ type } as UiTurnEvent)).toBe(true);
    }
  });

  it("records usage, changes and advice on the turn", () => {
    let state: ExtrasState = {};
    state = reduceTurnExtras(state, turnEvent({ type: "turn_usage", usage: { input: 10, output: 2 } }), at);
    state = reduceTurnExtras(state, turnEvent({ type: "turn_changes", changes: { from: "checkpoint", files: [] } }), at);
    state = reduceTurnExtras(state, turnEvent({ type: "turn_advice", retryable: false, sessionUsable: false, code: "session_closed" }), at);
    const record = state.s1!.turns[state.s1!.alias.t1!]!;
    expect(record.coreUsage).toEqual({ input: 10, output: 2 });
    expect(record.changes).toEqual({ from: "checkpoint", files: [] });
    expect(record.advice).toEqual({ retryable: false, sessionUsable: false, code: "session_closed" });
  });

  it("keeps a dropped flag on live output", () => {
    const state = reduceTurnExtras({}, turnEvent({ type: "tool_output", requestId: "c1", chunk: "x", dropped: true }), at);
    expect(state.s1!.tools.c1).toMatchObject({ output: "x", outputDropped: true });
  });

  it("takes a schema 3 snapshot's turns and keeps their items across the same snapshot", () => {
    const snapshot = {
      schemaVersion: 2, sessionId: "s1", entries: [],
      timelineTurns: [{ turnId: "t1", toolCalls: [{ callId: "c1", toolName: "Bash", inputDigest: { command: "ls" }, durationMs: 30 }] }],
    } as TranscriptSnapshot;
    const once = reduceTranscriptSnapshot({}, snapshot);
    expect(once.s1!.snapshot!.t1!.steps).toEqual([
      { kind: "tool", id: "snapshot-step-c1", requestId: "c1", toolName: "Bash", input: { command: "ls" }, state: "done", settled: true, turnId: "t1" },
    ]);
    expect(once.s1!.tools.c1).toEqual({ durationMs: 30 });
    const twice = reduceTranscriptSnapshot(once, { ...snapshot, timelineTurns: [...snapshot.timelineTurns!] });
    expect(twice.s1!.snapshot!.t1).toBe(once.s1!.snapshot!.t1);
    // A Core without schema 3 changes nothing.
    expect(reduceTranscriptSnapshot(once, { ...snapshot, timelineTurns: undefined })).toBe(once);
    expect(reduceTurnExtras(once, { kind: "transcript-updated", snapshot }, at).s1!.snapshot!.t1).toBe(once.s1!.snapshot!.t1);
  });
});

describe("turn model on Core's capabilities", () => {
  function extrasWith(events: readonly IpcEvent[]) {
    let state: ExtrasState = {};
    for (const event of events) state = reduceTurnExtras(state, event, at);
    return state.s1 ?? EMPTY_EXTRAS;
  }
  const resultEvent: IpcEvent = { kind: "turn-result", sessionId: "s1", turnId: "t1", operationId: "op1", result: { ok: true } as never };

  it("marks Core's own usage reported, cost included", () => {
    const extras = extrasWith([
      turnEvent({ type: "context_usage", promptTokens: 999, totalTokens: 1000 } as UiTurnEvent),
      turnEvent({ type: "turn_usage", usage: { input: 1200, output: 80, cached: 1000, costUsd: 0.0012, billedEstimateUsd: 0.002 } }),
      resultEvent,
    ]);
    const [turn] = buildChatTurns(liveTurnItems(), false, extras, { title });
    expect(turn!.usage).toEqual({ input: 1200, output: 80, cached: 1000, costUsd: 0.0012, costMark: "reported", mark: "reported" });
    const html = renderToStaticMarkup(createElement(TurnUsageRow, { usage: turn!.usage }));
    expect(html).toContain("1,200 input · 80 output · 1,000 cached");
    expect(html).toContain("$0.0012");
    expect(html).not.toContain(">reported<");
  });

  it("reads a plan sign-in as no dollars", () => {
    const extras = extrasWith([turnEvent({ type: "turn_usage", usage: { input: 5, output: 1, costUsd: 0, planCalls: 1 } }), resultEvent]);
    const [turn] = buildChatTurns(liveTurnItems(), false, extras, { title });
    expect(turn!.usage).toEqual({ input: 5, output: 1, planCall: true, mark: "reported" });
  });

  it("falls back to today's ways when Core's report is empty (a resumed turn) or absent (0.19.37)", () => {
    const calls = turnEvent({ type: "context_usage", promptTokens: 300, totalTokens: 320, completionTokens: 20 } as UiTurnEvent);
    for (const events of [[calls, turnEvent({ type: "turn_usage", usage: {} }), resultEvent], [calls, resultEvent]]) {
      const [turn] = buildChatTurns(liveTurnItems(), false, extrasWith(events), { title });
      expect(turn!.usage).toMatchObject({ input: 300, output: 20, mark: "reported" });
      expect(turn!.usage.costUsd).toBeUndefined();
    }
    const [none] = buildChatTurns(liveTurnItems(), false, extrasWith([turnEvent({ type: "turn_usage", usage: {} }), resultEvent]), { title });
    expect(none!.usage).toEqual({ mark: "missing" });
  });

  it("prefers the workspace snapshot's list (shell edits included) over the list from tool calls", () => {
    const fromTools = buildChatTurns(liveTurnItems(), false, extrasWith([resultEvent]), { title })[0]!
      .parts.find((part): part is ChangesPart => part.type === "changes")!;
    expect(fromTools.from).toBe("tools");
    expect(fromTools.files.map((file) => file.path)).toEqual(["README.md"]);

    const extras = extrasWith([
      turnEvent({
        type: "turn_changes",
        changes: {
          from: "checkpoint", hasDiff: true, note: "Excludes credential files.",
          files: [
            { path: "src/math.js", op: "modified", added: 1, removed: 1 },
            { path: "README.md", op: "modified", added: 1, removed: 1 },
            { path: "logo.png", op: "created", added: 0, removed: 0, binary: true },
            { path: "package-lock.json", op: "modified", added: 0, removed: 0 },
          ],
        },
      }),
      resultEvent,
    ]);
    const turn = buildChatTurns(liveTurnItems(), false, extras, { title })[0]!;
    const changes = turn.parts.filter((part): part is ChangesPart => part.type === "changes");
    expect(changes).toHaveLength(1);
    expect(changes[0]).toEqual({
      type: "changes", id: "changes-t1", from: "checkpoint", turnId: "t1",
      files: [
        { path: "src/math.js", op: "update", added: 1, removed: 1 },
        { path: "README.md", op: "update", added: 1, removed: 1 },
        { path: "logo.png", op: "add", added: 0, removed: 0, binary: true },
        { path: "package-lock.json", op: "update", added: 0, removed: 0, linesUnknown: true },
      ],
      note: "Excludes credential files.",
      diffAvailable: true,
    });
    const html = renderToStaticMarkup(createElement(ChangesCard, { part: changes[0]!, loadDiff: async () => null }));
    expect(html).toContain("from a workspace snapshot");
    expect(html).toContain("src/math.js");
    expect(html).toContain(">binary<");
    expect(html).toContain("package-lock.json");
    expect(html).not.toContain("+0");
    expect(html).toContain("Excludes credential files.");
    // No diff text is in the card until a file is opened.
    expect(html).not.toContain("tl-diff");
  });

  describe("when Core could not compare the folder", () => {
    const skipped = [
      turnEvent({ type: "turn_changes", changes: { from: "checkpoint", files: [], skipped: true, note: "workspace size limit" } }),
      resultEvent,
    ];
    const listed = (items: TranscriptItem[]) => buildChatTurns(items, false, extrasWith(skipped), { title })[0]!
      .parts.find((entry): entry is ChangesPart => entry.type === "changes");
    const command = (items: TranscriptItem[]) => items.filter((item) => item.kind === "tool" && /exec|bash/i.test(item.toolName));

    it("lists the edits this app saw, and says that a command's changes may be missing", () => {
      const items = liveTurnItems();
      expect(command(items)).not.toHaveLength(0);
      const part = listed(items)!;
      expect(part.from).toBe("tools");
      expect(part.files.map((file) => file.path)).toEqual(["README.md"]);
      const html = renderToStaticMarkup(createElement(ChangesCard, { part }));
      expect(html).toContain("Files that commands changed may be missing here.");
      expect(html).not.toContain("workspace size limit");
    });

    it("says nothing is missing where no command ran", () => {
      const items = liveTurnItems();
      const commands = new Set(command(items));
      const part = listed(items.filter((item) => !commands.has(item)))!;
      expect(part.files.map((file) => file.path)).toEqual(["README.md"]);
      expect(part.note).toBeUndefined();
    });

    it("shows no list where it knows of none", () => {
      expect(listed(liveTurnItems().filter((item) => item.kind !== "tool" || /exec|bash/i.test(item.toolName)))).toBeUndefined();
    });
  });

  it("shows Core's failure advice on the turn end notice", () => {
    const failed: TranscriptItem[] = [
      ...liveTurnItems().slice(0, 4),
      { kind: "turn-result", id: "r1", ok: false, stopReason: "errored", text: "", turnId: "t1", operationId: "op1" } as TranscriptItem,
    ];
    const error: IpcEvent = { kind: "turn-error", sessionId: "s1", turnId: "t1", operationId: "op1", code: "TURN_FAILED", message: "The session is closed." };
    const unusable = buildChatTurns(failed, false, extrasWith([
      turnEvent({ type: "turn_advice", retryable: false, sessionUsable: false, code: "session_closed" }), error,
    ]), { title })[0]!;
    expect(unusable.end).toMatchObject({ state: "failed", retry: "never", chatUsable: false });
    const html = renderToStaticMarkup(createElement(TurnEndNotice, { end: unusable.end! }));
    expect(html).toContain("Retrying this turn will not help.");
    expect(html).toContain("Start a new chat to continue.");

    const retry = buildChatTurns(failed, false, extrasWith([
      turnEvent({ type: "turn_advice", retryable: true, sessionUsable: true, code: "provider_error" }), error,
    ]), { title })[0]!;
    expect(retry.end).toMatchObject({ retry: "now", chatUsable: true });
    const limit = buildChatTurns(failed, false, extrasWith([
      turnEvent({ type: "turn_advice", retryable: false, sessionUsable: true, code: "budget_exceeded" }), error,
    ]), { title })[0]!;
    expect(limit.end).toMatchObject({ retry: "later", chatUsable: true });
    // Without advice (0.19.37): as before.
    const old = buildChatTurns(failed, false, extrasWith([error]), { title })[0]!;
    expect(old.end).toMatchObject({ retry: "now", chatUsable: true });
  });
});

describe("a reopened chat on schema 3", () => {
  const reopened: TranscriptItem[] = [
    { kind: "user", id: "u1", text: "fix the bug", turnId: "t1" } as TranscriptItem,
    { kind: "assistant", id: "a0", text: "Let me look.", turnId: "t1" } as TranscriptItem,
    { kind: "assistant", id: "a1", text: "Fixed the sign.", turnId: "t1" } as TranscriptItem,
    { kind: "turn-result", id: "r1", ok: true, stopReason: "completed", text: "", turnId: "t1", durationMs: 12000 } as TranscriptItem,
  ];
  const snapshot = {
    schemaVersion: 2, sessionId: "s1", entries: [],
    timelineTurns: [{
      turnId: "t1",
      toolCalls: [
        { callId: "c1", toolName: "Bash", inputDigest: { command: "cat src/math.js" }, durationMs: 40 },
        { callId: "c2", toolName: "TodoWrite", inputDigest: {} },
        { callId: "c3", toolName: "Bash", inputDigest: { command: "sed -i s/-/+/ src/math.js" }, isError: true, durationMs: 15 },
      ],
      todos: [{ text: "read", state: "done" as const }, { text: "fix", state: "done" as const }],
      plan: { planItemId: "p1", title: "", text: "1. Read the file\n2. Fix add", state: "done" as const },
    }],
  } as TranscriptSnapshot;
  const extras = reduceTranscriptSnapshot({}, snapshot).s1!;

  it("folds again, with its steps, times, to-do list and plan", () => {
    const items = withSnapshotSteps(reopened, extras);
    expect(items.map((item) => item.id)).toEqual(["u1", "snapshot-step-c1", "snapshot-step-c2", "snapshot-step-c3", "a0", "a1", "r1"]);
    const plan = timelinePlan(items, false, { keep: () => false, absorbed: new Set(), extras, title });
    const fold = plan.blockAt.get("snapshot-step-c1");
    expect(fold?.kind).toBe("fold");
    expect(fold?.steps.map((step) => step.id)).toEqual(["snapshot-step-c1", "snapshot-step-c2", "snapshot-step-c3", "a0"]);
    expect(plan.hidden.has("a1")).toBe(false);
    const turn = plan.turns[0]!;
    const steps = turn.parts.filter((part) => part.type === "step");
    expect(steps.map((step) => step.type === "step" ? [step.target, step.state, step.durationMs] : null)).toEqual([
      ["cat src/math.js", "done", 40], [undefined, "done", undefined], ["sed -i s/-/+/ src/math.js", "failed", 15],
    ]);
    const plans = turn.parts.filter((part): part is PlanPart => part.type === "plan");
    expect(plans.map((part) => [part.origin, part.steps.map((step) => step.text)])).toEqual([
      ["todo", ["read", "fix"]],
      ["plan", ["Read the file", "Fix add"]],
    ]);
  });

  it("shows the to-do list once when Core mirrors it as a plan item", () => {
    const mirrored = reduceTranscriptSnapshot({}, {
      ...snapshot,
      timelineTurns: [{
        ...snapshot.timelineTurns![0]!,
        plan: { planItemId: "TodoWrite-t1", title: "Updated Plan", text: "(no todo items)", state: "done" as const },
      }],
    }).s1!;
    const turn = timelinePlan(withSnapshotSteps(reopened, mirrored), false, { keep: () => false, absorbed: new Set(), extras: mirrored, title }).turns[0]!;
    const plans = turn.parts.filter((part): part is PlanPart => part.type === "plan");
    expect(plans.map((part) => part.origin)).toEqual(["todo"]);
  });

  it("draws a turn this app never saw with the usage and changes Core recorded", () => {
    const recorded = reduceTranscriptSnapshot({}, {
      ...snapshot,
      timelineTurns: [{
        ...snapshot.timelineTurns![0]!,
        usage: { input: 49357, output: 584, cached: 42880, reasoning: 94, costUsd: 0.0029, billedEstimateUsd: 0.00145 },
        changes: { from: "checkpoint", files: [{ path: "src/math.js", op: "modified", added: 1, removed: 1 }], note: "Read-only workspace comparison." },
      }],
    }).s1!;
    // The turn's end row as the projection rebuilds it from Core's turnResults: Desktop's own sum, an estimate.
    const rows = reopened.map((item) => item.kind === "turn-result"
      ? { ...item, usage: { inputTokens: 49357, outputTokens: 584, totalTokens: 49941, costUsd: 0 } } as TranscriptItem : item);
    const turn = timelinePlan(withSnapshotSteps(rows, recorded), false, { keep: () => false, absorbed: new Set(), extras: recorded, title }).turns[0]!;
    expect(turn.usage).toEqual({ input: 49357, output: 584, cached: 42880, reasoning: 94, costUsd: 0.0029, costMark: "reported", mark: "reported" });
    const changes = turn.parts.filter((part): part is ChangesPart => part.type === "changes");
    expect(changes).toEqual([{ type: "changes", id: "changes-t1", from: "checkpoint", turnId: "t1", note: "Read-only workspace comparison.",
      files: [{ path: "src/math.js", op: "update", added: 1, removed: 1 }] }]);
    // Core keeps no diff in schema 3 and this app holds none for the turn: the card opens no file.
    const html = renderToStaticMarkup(createElement(ChangesCard, { part: changes[0]!, turn }));
    expect(html).toContain("math.js");
    // Without them the turn shows what it showed before: Desktop's estimate and no card.
    const before = timelinePlan(withSnapshotSteps(rows, extras), false, { keep: () => false, absorbed: new Set(), extras, title }).turns[0]!;
    expect(before.usage).toMatchObject({ input: 49357, output: 584, mark: "estimated" });
    expect(before.parts.some((part) => part.type === "changes")).toBe(false);
  });

  it("names a reopened patch by the files Core lists, and gives its step the turn's change for them", () => {
    // Core with agenc-core #3615 names an apply_patch call's files in its digest: `paths`, one per line, and
    // `path` alone for one file. Desktop said "Edited files" for a multi-file patch, and the step opened to
    // "$ notes.txt" as if it were a command.
    const patched = reduceTranscriptSnapshot({}, {
      ...snapshot,
      timelineTurns: [{
        turnId: "t1",
        toolCalls: [
          // Answered calls, as Core records them: each with whether it failed.
          { callId: "c1", toolName: "apply_patch", inputDigest: { paths: "notes.txt\nsrc/todo.txt" }, isError: false },
          { callId: "c2", toolName: "apply_patch", inputDigest: { path: "README.md", paths: "README.md" }, isError: false },
          { callId: "c3", toolName: "apply_patch", inputDigest: { path: "gone.txt", paths: "gone.txt" }, isError: false },
          { callId: "c4", toolName: "apply_patch", inputDigest: {}, isError: false },
        ],
        changes: { from: "checkpoint", note: "Read-only workspace comparison.", files: [
          { path: "notes.txt", op: "modified", added: 1, removed: 0 },
          { path: "src/todo.txt", op: "created", added: 2, removed: 0 },
          { path: "README.md", op: "modified", added: 1, removed: 1 },
        ] },
      }],
    }).s1!;
    const plan = timelinePlan(withSnapshotSteps(reopened, patched), false,
      { keep: () => false, absorbed: new Set(), extras: patched, title: (item) => stepLabel(item, true) });
    const steps = plan.turns[0]!.parts.filter((part) => part.type === "step");
    expect(steps.map((step) => step.type === "step" ? step.title : null)).toEqual(
      ["Edited 2 files", "Edited README.md", "Edited gone.txt", "Edited files"]);
    // Each step that only names its files carries the turn's change for those files; one Core's comparison
    // does not list has none, so it opens to nothing.
    expect(steps.map((step) => step.type === "step" ? step.change?.files.map((file) => `${file.path} ${file.op} +${file.added} -${file.removed}`) ?? null : null))
      .toEqual([["notes.txt update +1 -0", "src/todo.txt add +2 -0"], ["README.md update +1 -1"], null, null]);
    // Core's note is about the whole comparison: the turn's own Changes card keeps it, the step's change does not.
    expect(steps.map((step) => step.type === "step" ? step.change?.note : undefined)).toEqual([undefined, undefined, undefined, undefined]);
    expect(plan.turns[0]!.parts.find((part) => part.type === "changes")).toMatchObject({ note: "Read-only workspace comparison." });
    // The change opens as the changes card's own file list, without a header of its own.
    const step = steps[0]!;
    const html = renderToStaticMarkup(createElement(ChangesCard, { part: step.type === "step" ? step.change! : (null as never), embedded: true }));
    expect(html).toContain("notes.txt");
    expect(html).toContain("src/todo.txt");
    expect(html).not.toContain("<strong>Changes</strong>");
    // Outside the chat look the label is as before.
    expect(stepLabel(step.type === "step" ? step.item : (null as never), false)).toBe("Ran apply_patch");
  });

  it("leaves a turn this app saw live alone, and returns the same items with nothing to add", () => {
    const live = liveTurnItems();
    expect(withSnapshotSteps(live, extras)).toBe(live);
    expect(withSnapshotSteps(reopened, EMPTY_EXTRAS)).toBe(reopened);
  });

  it("with release 0.19.37 (no schema 3) the reopened turn does not fold, as before", () => {
    const plan = timelinePlan(withSnapshotSteps(reopened, EMPTY_EXTRAS), false, { keep: () => false, absorbed: new Set(), title });
    expect([...plan.blockAt.values()].some((block) => block.kind === "fold")).toBe(false);
  });
});

// A real turn pair on tl-core b0c121f3b through the app (drive3.mjs, run 3): a shell edit with a to-do list, then a
// ten second loop. Main-process records (ipc) plus the raw Core notifications the timeline reads (wire).
describe("recorded tl-core stream", () => {
  type Line = { at: number; ipc?: IpcEvent; wire?: { method: string; params: Record<string, unknown> }; transcriptTurns?: { sessionId: string; turns: unknown } };
  const lines = readFileSync("tests/fixtures/tl-caps/tlcore-turns.jsonl", "utf8").trim().split("\n").map((line) => JSON.parse(line) as Line);
  let state = createRendererState({});
  let extras: ExtrasState = {};
  for (const line of lines) {
    if (line.ipc === undefined) continue;
    // The reopen's hydrate is not in the record: stop at the first run's end.
    state = rendererReducer(state, { type: "ipc", event: line.ipc, receivedAt: line.at });
    extras = reduceTurnExtras(extras, line.ipc, line.at);
  }
  const sessionId = Object.keys(state.sessions)[0]!;
  const items = materializeTranscript(state.sessions[sessionId]!);
  const turns = buildChatTurns(items, false, extras[sessionId] ?? EMPTY_EXTRAS, { title: stepLabel });

  it("maps every capability event Core sent", () => {
    const side = lines.flatMap((line) => line.wire === undefined ? [] : [timelineSideEvent(line.wire as never, ON)])
      .filter((event) => event !== null);
    expect(side.map((event) => event!.event.type).sort()).toEqual(["turn_changes", "turn_changes", "turn_usage", "turn_usage"]);
    const progress = lines.filter((line) => (line.wire?.params.event as { type?: string } | undefined)?.type === "tool_progress");
    expect(progress.length).toBeGreaterThanOrEqual(10);
  });

  it("shows the shell edit, reported DeepSeek tokens and estimated charges for both turns", () => {
    expect(turns).toHaveLength(2);
    const [edit, loop] = turns;
    const changes = edit!.parts.find((part): part is ChangesPart => part.type === "changes")!;
    expect(changes).toMatchObject({ from: "checkpoint", diffAvailable: true, files: [{ path: "src/math.js", op: "update", added: 1, removed: 1 }] });
    // The recorded calls used off-peak pricing. Only token counts are reported.
    expect(edit!.usage).toMatchObject({
      input: 42271, output: 907, cached: 39680, mark: "reported",
      costUsd: 0.00105189, costMark: "estimated",
    });
    expect(loop!.usage).toMatchObject({
      input: 15922, output: 106, cached: 15488, mark: "reported",
      costUsd: 0.000175164, costMark: "estimated",
    });
    // The loop changed nothing in the folder: no card, not an empty one.
    expect(loop!.parts.some((part) => part.type === "changes")).toBe(false);
    const output = loop!.parts.find((part) => part.type === "step" && part.kind === "command");
    expect(output?.type === "step" ? output.output : "").toContain("tick 10");
  });

  it("reopens from the recorded schema 3 turns and folds both turns again", () => {
    const record = lines.find((line) => line.transcriptTurns !== undefined)!.transcriptTurns!;
    const snapshot = { schemaVersion: 2, sessionId: "s1", entries: [], timelineTurns: record.turns } as TranscriptSnapshot;
    const reopenedExtras = reduceTranscriptSnapshot({}, snapshot).s1!;
    // The reopened items: the live run's messages and end rows only, as Core's transcript has them.
    const reopened = items.filter((item) => item.kind === "user" || item.kind === "assistant" || item.kind === "turn-result")
      .map((item) => ({ ...item, operationId: undefined }) as TranscriptItem);
    const plan = timelinePlan(withSnapshotSteps(reopened, reopenedExtras), false, { keep: () => false, absorbed: new Set(), extras: reopenedExtras, title: stepLabel });
    expect([...plan.blockAt.values()].filter((block) => block.kind === "fold")).toHaveLength(2);
    const plans = plan.turns[0]!.parts.filter((part): part is PlanPart => part.type === "plan");
    expect(plans.map((part) => [part.origin, part.steps.length])).toEqual([["todo", 2]]);
  });

  it("reopens the chat this app watched with everything it showed live, each step once", async () => {
    // What the main process kept of the two turns, fed as it was live: each side event with its diff.
    const root = await mkdtemp(join(tmpdir(), "tl-caps-kept-"));
    try {
      const history = new CoreTurnHistory(join(root, "history"));
      let diff: string | undefined;
      for (const line of lines) {
        if (line.wire !== undefined) diff = timelineSideEvent(line.wire as never, ON)?.diff ?? diff;
        if (line.ipc === undefined) continue;
        const changes = line.ipc.kind === "turn-event" && line.ipc.event.type === "turn_changes";
        history.observe(line.ipc, changes ? diff : undefined);
        if (changes) diff = undefined;
      }
      await history.drain();
      const record = lines.find((line) => line.transcriptTurns !== undefined)!.transcriptTurns!;
      const ends = items.filter((item): item is Extract<TranscriptItem, { kind: "turn-result" }> => item.kind === "turn-result");
      const core = { schemaVersion: 2, sessionId, entries: [], timelineTurns: record.turns,
        turnResults: ends.map((end, index) => ({ turnId: end.turnId!, committedSequence: 700 + index, outcome: "completed" as const })) } as TranscriptSnapshot;
      const restored = await history.restore(core);
      const reopenedExtras = reduceTranscriptSnapshot({}, restored)[sessionId]!;
      const reopened = items.filter((item) => item.kind === "user" || item.kind === "assistant" || item.kind === "turn-result")
        .map((item) => ({ ...item, operationId: undefined }) as TranscriptItem);
      const shown = withSnapshotSteps(reopened, reopenedExtras);
      const again = timelinePlan(shown, false, { keep: () => false, absorbed: new Set(), extras: reopenedExtras, title: stepLabel }).turns;
      // Core's calls, once each.
      const calls = shown.filter((item) => item.kind === "tool").map((item) => item.kind === "tool" ? item.requestId : "");
      expect(calls).toEqual((record.turns as { toolCalls: { callId: string }[] }[]).flatMap((turn) => turn.toolCalls.map((call) => call.callId)));
      expect(new Set(calls).size).toBe(calls.length);
      expect(again).toHaveLength(turns.length);
      for (const [index, live] of turns.entries()) {
        const back = again[index]!;
        // The thinking, in its place among the steps, and what each command printed, as the turn showed them live.
        expect(work(back)).toEqual(work(live));
        expect(back.usage).toEqual(live.usage);
        expect(back.parts.find((part) => part.type === "changes")).toEqual(live.parts.find((part) => part.type === "changes"));
      }
      expect(again[0]!.parts.filter((part) => part.type === "reasoning").length).toBeGreaterThan(0);
      expect(printed(again[1]!).join("")).toContain("tick 10");
      expect(again[0]!.parts.find((part) => part.type === "changes")).toMatchObject({ diffAvailable: true });
      expect(await history.fileDiff(sessionId, again[0]!.id, "src/math.js")).toContain("a + b");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
    function printed(turn: (typeof turns)[number]): (string | undefined)[] {
      return turn.parts.flatMap((part) => part.type === "step" && part.kind === "command" ? [part.output] : []);
    }
    function work(turn: (typeof turns)[number]): readonly unknown[] {
      return turn.parts.flatMap((part) => part.type === "reasoning" ? [["thinking", part.text]]
        : part.type === "step" ? [[part.tool, part.output ?? null]] : []);
    }
  });
});
