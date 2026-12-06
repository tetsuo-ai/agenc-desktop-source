/**
 * An automatic compaction (the chat look): Core summarizes older messages by
 * itself when the conversation grows too long, and says so only with its
 * `context_compacted` event, after the model call that followed it. The chat
 * shows a line where it happened, in the manual line's style: just before the
 * reply Core wrote after compacting, or after the tool calls of that call. It
 * keeps every turn as it was: an automatic compaction does not reset the
 * transcript. The line stays across a refresh and for a chat opened again, and
 * goes with a clear. With the switch off nothing changes.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";
import { promptEventFromNotification } from "../src/vendor/agenc-sdk/events.js";
import { inspectTurnNotification, toUiTurnEventFromNotification } from "../src/main/turn-notification.js";
import type { IpcEvent, TranscriptSnapshot, UiTurnEvent } from "../src/shared/types.js";
import { createRendererState, rendererReducer, transcriptForSession, type RendererState, type TranscriptItem } from "../src/renderer/src/store.js";
import { Transcript } from "../src/renderer/src/components/Transcript.js";
import { compactCommandCanHelp } from "../src/renderer/src/compactChat.js";
import { reduceTurnExtras } from "../src/renderer/src/turnExtras.js";
import type { CompactSessionResult } from "../src/shared/types.js";

const SESSION = "session-1";
const AUTOMATIC = "Context compacted automatically. The conversation grew too long, so the daemon summarized older messages; the agent continues from that summary.";
const MANUAL = "Context compacted. The daemon summarized older messages to make room; the agent continues from that summary.";

afterEach(() => vi.unstubAllGlobals());

/** The renderer's window: the switch, and the localStorage the app keeps its marks in. */
function windowWith(on: boolean, storage = new Map<string, string>()): Map<string, string> {
  vi.stubGlobal("window", { agenc: { timeline: on }, localStorage: {
    getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  } });
  return storage;
}

/** A Core session notification, as the turn connection delivers it. */
function notification(event: JsonObject, params: JsonObject = {}): JsonObject {
  return { jsonrpc: "2.0", method: "event.session_event", params: { sessionId: SESSION, event, ...params } };
}

/** What the main process makes of it (daemon.ts #observeTurnNotification). */
function uiEvent(message: JsonObject, timeline = true): UiTurnEvent | null {
  return toUiTurnEventFromNotification(inspectTurnNotification(message), promptEventFromNotification(message), { timeline });
}

function ipc(state: RendererState, event: IpcEvent, at = 1): RendererState {
  return rendererReducer(state, { type: "ipc", event, receivedAt: at });
}

function hydrate(state: RendererState, snapshot: TranscriptSnapshot, requestId: string): RendererState {
  const started = rendererReducer(state, { type: "hydrateStarted", sessionId: SESSION, requestId });
  return rendererReducer(started, { type: "hydrateSucceeded", sessionId: SESSION, requestId, snapshot });
}

function visible(state: RendererState): string[] {
  return transcriptForSession(state, SESSION).map((item: TranscriptItem) => {
    if (item.kind === "user" || item.kind === "assistant" || item.kind === "status" || item.kind === "error") return `${item.kind}: ${item.text}`;
    return item.kind === "turn-result" ? `end ${item.turnId}` : item.kind;
  });
}

const epoch0 = { runId: "run-1", historyEpoch: "epoch-0" };

/** Core's own compaction during turn 2, as Core 0.19.38 (core-desktop) emits it from its commit phase. */
const automatic = notification(
  { type: "context_compacted", id: "compacted-1", payload: {
    summary: "auto-compact boundary (turnId=auto-threshold-pre_sampling-mi4k2x)", activeUserMessageIds: ["c2"],
    displayText: "Compacted 21,000 to 3,000 tokens in 4s",
  } },
  { eventId: "compacted-1", sequence: 11, turnId: "turn-2", ...epoch0 },
);

/** The chat before: one answered turn, and the person's next message. */
const before: TranscriptSnapshot = {
  schemaVersion: 2, sessionId: SESSION, ...epoch0, asOfSequence: 8,
  entries: [
    { id: "m1", role: "user", text: "How does a mechanical watch keep time?", sequence: 2, turnId: "turn-1", clientMessageId: "c1" },
    { id: "m2", role: "assistant", text: "A balance wheel swings back and forth.", sequence: 5, turnId: "turn-1" },
    { id: "m3", role: "user", text: "And how does a pipe organ make so many sounds?", sequence: 8, turnId: "turn-2", clientMessageId: "c2" },
  ],
  turnResults: [{ turnId: "turn-1", committedSequence: 6, outcome: "completed" }],
};

/** Core's transcript after turn 2: every turn kept, nothing about the compaction. */
const after: TranscriptSnapshot = {
  ...before, asOfSequence: 12,
  entries: [...before.entries, { id: "m4", role: "assistant", text: "Air through pipes of many lengths.", sequence: 10, turnId: "turn-2" }],
  turnResults: [...before.turnResults!, { turnId: "turn-2", committedSequence: 12, outcome: "completed" }],
};

const turns = [
  "user: How does a mechanical watch keep time?",
  "assistant: A balance wheel swings back and forth.",
  "end turn-1",
  "user: And how does a pipe organ make so many sounds?",
  "assistant: Air through pipes of many lengths.",
];
/** Core compacted before it wrote turn 2's reply: the line goes just above that reply. */
const shown = [...turns.slice(0, 4), `status: ${AUTOMATIC}`, turns[4]!, "end turn-2"];

/** Turn 2 live: its answer, then Core's compaction, then the refresh at its end. */
function compactedLive(): RendererState {
  let state = hydrate(createRendererState(), before, "open");
  const turn = { kind: "turn-event" as const, sessionId: SESSION, turnId: "turn-2" };
  state = ipc(state, { ...turn, event: { type: "message_committed", text: "Air through pipes of many lengths.", messageId: "m4",
    eventId: "m4", sequence: 10, ...epoch0 } });
  const event = uiEvent(automatic);
  expect(event).toMatchObject({ type: "context_compacted", eventId: "compacted-1", sequence: 11, ...epoch0 });
  return ipc(state, { ...turn, event: event! });
}

describe("Core's event reaches the chat", () => {
  it("the chat look gets a context_compacted event; without the switch nothing, as before", () => {
    expect(uiEvent(automatic)).toEqual({ type: "context_compacted", eventId: "compacted-1", sequence: 11, turnId: "turn-2", ...epoch0 });
    expect(uiEvent(automatic, false)).toBeNull();
  });
});

describe("the chat says where Core compacted by itself", () => {
  it("a line just before the reply Core wrote after compacting, and every turn stays as it was", () => {
    windowWith(true);
    const state = compactedLive();
    expect(visible(state)).toEqual(shown.slice(0, -1));
    // The refresh at the turn's end: Core keeps every turn and says nothing of the compaction.
    expect(visible(hydrate(state, after, "refresh"))).toEqual(shown);
    expect(visible(hydrate(hydrate(state, after, "refresh"), after, "again"))).toEqual(shown);
  });

  it("a chat opened again shows the line in the same place, from the app's own record", () => {
    const storage = windowWith(true);
    compactedLive();
    expect(JSON.parse(storage.get(`agenc-desktop:compaction-marks:${SESSION}`)!))
      .toEqual([{ sequence: 11, eventId: "compacted-1", historyEpoch: "epoch-0", after: 9 }]);
    expect(visible(hydrate(createRendererState(), after, "reopen"))).toEqual(shown);
    // A snapshot of another history does not draw it, nor one from before the compaction.
    expect(visible(hydrate(createRendererState(), { ...after, historyEpoch: "epoch-9" }, "reopen"))).toEqual([...turns, "end turn-2"]);
    expect(visible(hydrate(createRendererState(), before, "reopen"))).toEqual(turns.slice(0, 4));
  });

  it("when the model call after the compaction ran tools, the line goes after them, where Core reported it", () => {
    const storage = windowWith(true);
    let state = hydrate(createRendererState(), before, "open");
    const turn = { kind: "turn-event" as const, sessionId: SESSION, turnId: "turn-2" };
    state = ipc(state, { ...turn, event: { type: "tool_call", requestId: "call-9", toolName: "exec_command", input: { cmd: "ls" },
      eventId: "t9", sequence: 9, ...epoch0 } });
    state = ipc(state, { ...turn, event: { type: "tool_result", requestId: "call-9", toolName: "exec_command", output: "README.md",
      eventId: "t10", sequence: 10, ...epoch0 } });
    state = ipc(state, { ...turn, event: uiEvent(automatic)! });
    state = ipc(state, { ...turn, event: { type: "message_committed", text: "Air through pipes of many lengths.", messageId: "m4",
      eventId: "m4", sequence: 13, ...epoch0 } });
    expect(visible(state)).toEqual([...turns.slice(0, 4), "tool", `status: ${AUTOMATIC}`, turns[4]!]);
    expect(JSON.parse(storage.get(`agenc-desktop:compaction-marks:${SESSION}`)!))
      .toEqual([{ sequence: 11, eventId: "compacted-1", historyEpoch: "epoch-0" }]);
  });

  it("a compaction held back until the next history's snapshot keeps its place like a live one", () => {
    const storage = windowWith(true);
    let state = hydrate(createRendererState(), after, "open");
    // Compact: Core starts epoch-1. Before its snapshot arrives, the next turn runs and Core compacts by itself in it.
    state = ipc(state, { kind: "turn-event", sessionId: SESSION, event: uiEvent(notification(
      { type: "transcript_epoch", id: "transcript-epoch:history-replaced-a1", payload: { reason: "partial_compact" } },
      { eventId: "transcript-epoch:history-replaced-a1", sequence: 13, runId: "run-1", historyEpoch: "epoch-1" },
    ))! });
    const epoch1 = { runId: "run-1", historyEpoch: "epoch-1" };
    const turn = { kind: "turn-event" as const, sessionId: SESSION, turnId: "turn-3" };
    state = ipc(state, { ...turn, event: { type: "user_message_committed", text: "Why do bridges sag?", eventId: "u3", sequence: 14, ...epoch1 } });
    state = ipc(state, { ...turn, event: { type: "message_committed", text: "The cable takes the load.", messageId: "m6", eventId: "m6", sequence: 16, ...epoch1 } });
    state = ipc(state, { ...turn, event: uiEvent(notification({ type: "context_compacted", id: "compacted-2", payload: { summary: "auto" } },
      { eventId: "compacted-2", sequence: 17, turnId: "turn-3", ...epoch1 }))! });
    const epoch1Snapshot: TranscriptSnapshot = { schemaVersion: 2, sessionId: SESSION, ...epoch1, asOfSequence: 18, entries: [
      { id: "m5", role: "user", text: "Why do bridges sag?", sequence: 14, turnId: "turn-3" },
      { id: "m6", role: "assistant", text: "The cable takes the load.", sequence: 16, turnId: "turn-3" },
    ], turnResults: [{ turnId: "turn-3", committedSequence: 18, outcome: "completed" }] };
    state = hydrate(state, epoch1Snapshot, "after-compact");
    const turn3 = ["user: Why do bridges sag?", `status: ${AUTOMATIC}`, "assistant: The cable takes the load.", "end turn-3"];
    expect(visible(state).slice(-4)).toEqual(turn3);
    expect(JSON.parse(storage.get(`agenc-desktop:compaction-marks:${SESSION}`)!))
      .toEqual([{ sequence: 17, eventId: "compacted-2", historyEpoch: "epoch-1", after: 15 }]);
    expect(visible(hydrate(createRendererState(), epoch1Snapshot, "reopen"))).toEqual(turn3);
  });

  it("a truncated transcript draws a kept line only beside the rows it still holds", () => {
    windowWith(true);
    compactedLive();
    const truncated = (entries: TranscriptSnapshot["entries"]): TranscriptSnapshot =>
      ({ ...after, truncated: true, entries, turnResults: after.turnResults!.slice(1) });
    // The oldest rows are gone, down to the reply the line stood before: it would sit at the top of the chat.
    expect(visible(hydrate(createRendererState(), truncated(after.entries.slice(3)), "reopen")))
      .toEqual([turns[4]!, "end turn-2"]);
    // The person's message before it is still there: the line is drawn between the two, as before.
    expect(visible(hydrate(createRendererState(), truncated(after.entries.slice(2)), "reopen")))
      .toEqual([turns[3]!, `status: ${AUTOMATIC}`, turns[4]!, "end turn-2"]);
  });

  it("a clear takes the line with the turns", () => {
    windowWith(true);
    let state = hydrate(compactedLive(), after, "refresh");
    state = ipc(state, { kind: "turn-event", sessionId: SESSION, event: { type: "history_reset", reason: "cleared",
      eventId: "cleared-1", sequence: 13, runId: "run-1", historyEpoch: "epoch-c" } });
    expect(visible(hydrate(state, { schemaVersion: 2, sessionId: SESSION, runId: "run-1", historyEpoch: "epoch-c", asOfSequence: 13, entries: [] },
      "after-clear"))).toEqual([]);
  });

  it("a later Compact keeps the line among the earlier turns, above its own line", () => {
    windowWith(true);
    let state = hydrate(compactedLive(), after, "refresh");
    state = ipc(state, { kind: "turn-event", sessionId: SESSION, event: uiEvent(notification(
      { type: "transcript_epoch", id: "transcript-epoch:history-replaced-a1", payload: { reason: "partial_compact" } },
      { eventId: "transcript-epoch:history-replaced-a1", sequence: 13, runId: "run-1", historyEpoch: "epoch-1" },
    ))! });
    state = hydrate(state, { schemaVersion: 2, sessionId: SESSION, runId: "run-1", historyEpoch: "epoch-1", asOfSequence: 13, entries: [] }, "after-compact");
    expect(visible(state)).toEqual([...shown, `status: ${MANUAL}`]);
  });

  it("with the switch off nothing changes, even with a record kept", () => {
    const storage = windowWith(true);
    compactedLive();
    windowWith(false, storage);
    expect(visible(hydrate(createRendererState(), after, "reopen"))).toEqual([...turns, "end turn-2"]);
  });
});

describe("the line in the chat look", () => {
  const line: TranscriptItem = { kind: "status", id: "compaction-auto-compacted-1", text: AUTOMATIC };
  const work: readonly TranscriptItem[] = [
    { kind: "user", id: "u1", text: "Count the files, then summarize the README.", delivery: "committed" },
    { kind: "tool", id: "t1", requestId: "call-1", toolName: "exec_command", input: { cmd: "ls | wc -l" }, state: "done", settled: true, turnId: "turn-1" },
    line,
    { kind: "tool", id: "t2", requestId: "call-2", toolName: "read_file", input: { path: "README.md" }, state: "done", settled: true, turnId: "turn-1" },
    { kind: "assistant", id: "a1", text: "There are 12 files. The README describes a notes folder.", turnId: "turn-1" },
    { kind: "turn-result", id: "r1", ok: true, text: "turn complete", turnId: "turn-1", stopReason: "completed" },
  ];

  it("is never folded away with the turn's work: it says the agent's memory changed", () => {
    windowWith(true);
    const html = renderToStaticMarkup(createElement(Transcript, { items: work, timeline: true, streaming: false, onRetry: () => true }));
    expect(html).toContain(`<div class="status-line">${AUTOMATIC}</div>`);
    expect(html).toMatch(/Worked for|Ran 1 command/);
    expect(html.indexOf(AUTOMATIC)).toBeLessThan(html.indexOf("There are 12 files."));
  });

  it("is not a compaction line for Compact's rule: the turn it happened in can still be compacted", () => {
    windowWith(true);
    expect(compactCommandCanHelp(work)).toBe(true);
    const huge: TranscriptItem = { kind: "user", id: "u2", text: "Summarize this log: ...", delivery: "committed" };
    const errored: TranscriptItem = { kind: "turn-result", id: "r2", ok: false, text: "turn errored", turnId: "turn-2", stopReason: "errored" };
    const extras = reduceTurnExtras({}, { kind: "turn-event", sessionId: "s", turnId: "turn-2",
      event: { type: "stream_failed", reason: "The conversation is too large for the next reply.", code: "compact_failed" } }, 2).s;
    const html = renderToStaticMarkup(createElement(Transcript, { items: [...work, huge, errored], timelineExtras: extras, timeline: true,
      streaming: false, onRetry: () => true, onChangeModel: () => {}, onCompact: async (): Promise<CompactSessionResult> => ({ ok: true }) }));
    expect(html).toMatch(/class="tl-part tl-end tl-end-failed"[^]*>Compact<\/button><button type="button">Retry<\/button>/);
  });
});
