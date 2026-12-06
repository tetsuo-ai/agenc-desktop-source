/**
 * The chat after Compact (the chat look): a compaction resets Core's transcript
 * to a new epoch that holds only the summary's continuation. The chat keeps
 * drawing the earlier turns above the compaction line, as they were, for every
 * way a compaction arrives: Desktop's Compact, the "/" compact entry and a TUI
 * /compact (all Core's transcript_epoch), and for a chat opened again
 * afterwards. An automatic compaction never resets the transcript. A rewind or
 * a clear is the person's own cut and keeps nothing. With the switch off the
 * chat behaves as before.
 */
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";
import { promptEventFromNotification } from "../src/vendor/agenc-sdk/events.js";
import { inspectTurnNotification, toUiTurnEventFromNotification } from "../src/main/turn-notification.js";
import { EarlierTurns } from "../src/main/earlierTurns.js";
import type { IpcEvent, TranscriptSnapshot, UiTurnEvent } from "../src/shared/types.js";
import { createRendererState, rendererReducer, transcriptForSession, type TranscriptItem } from "../src/renderer/src/store.js";
import type { RendererState } from "../src/renderer/src/store.js";
import { Transcript } from "../src/renderer/src/components/Transcript.js";

const SESSION = "session-1";
const tooLarge = "The conversation is too large for the next reply.";

afterEach(() => vi.unstubAllGlobals());

/** The renderer's window: the switch, and a localStorage holding the turn marks this app recorded (turnMarks.ts). */
function timelineOn(on = true, stored: Record<string, string> = {}): void {
  const storage = new Map(Object.entries(stored));
  vi.stubGlobal("window", { agenc: { timeline: on }, localStorage: {
    getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  } });
}

/** The timing this app recorded for the two turns when they ended (recordTurnMark). */
const recordedMarks = { [`agenc-desktop:turn-marks:${SESSION}`]: JSON.stringify([
  { turnId: "turn-1", sequence: 6, ok: true, stopReason: "completed", durationMs: 4200 },
  { turnId: "turn-2", sequence: 11, ok: false, stopReason: "errored", durationMs: 900 },
]) };

/** A Core session notification, as the turn connection delivers it. */
function notification(event: JsonObject, params: JsonObject = {}): JsonObject {
  return { jsonrpc: "2.0", method: "event.session_event", params: { sessionId: SESSION, event, ...params } };
}

/** What the main process makes of it (daemon.ts #observeTurnNotification). */
function uiEvent(message: JsonObject): UiTurnEvent | null {
  return toUiTurnEventFromNotification(inspectTurnNotification(message), promptEventFromNotification(message), { timeline: true });
}

function ipc(state: RendererState, event: IpcEvent, at = 1): RendererState {
  return rendererReducer(state, { type: "ipc", event, receivedAt: at });
}

function hydrate(state: RendererState, snapshot: TranscriptSnapshot, requestId: string): RendererState {
  const started = rendererReducer(state, { type: "hydrateStarted", sessionId: SESSION, requestId });
  return rendererReducer(started, { type: "hydrateSucceeded", sessionId: SESSION, requestId, snapshot });
}

/** Two turns in Core's first epoch: one answered, then one that no longer fit. */
const before: TranscriptSnapshot = {
  schemaVersion: 2,
  sessionId: SESSION,
  runId: "run-1",
  historyEpoch: "epoch-0",
  asOfSequence: 12,
  entries: [
    { id: "m1", role: "user", text: "How does a mechanical watch keep time?", sequence: 2, turnId: "turn-1", clientMessageId: "c1" },
    { id: "m2", role: "assistant", text: "A balance wheel swings back and forth.", sequence: 5, turnId: "turn-1" },
    { id: "m3", role: "user", text: "And how does a pipe organ make so many sounds?", sequence: 8, turnId: "turn-2", clientMessageId: "c2" },
  ],
  turnResults: [
    { turnId: "turn-1", committedSequence: 6, outcome: "completed" },
    { turnId: "turn-2", committedSequence: 11, outcome: "errored" },
  ],
  turnFailures: [{ turnId: "turn-2", eventId: "fail-2", committedSequence: 10, reason: tooLarge, code: "compact_failed" }],
};

/** Core's transcript_epoch for a compaction: session.compact (Compact, "/" compact) and the TUI's /compact send the same one. */
const compacted = notification(
  { type: "transcript_epoch", id: "transcript-epoch:history-replaced-a1", payload: { reason: "partial_compact" } },
  { eventId: "transcript-epoch:history-replaced-a1", sequence: 13, runId: "run-1", historyEpoch: "epoch-1" },
);

/** Core's transcript after it: a new epoch, holding nothing the person wrote yet. */
const after: TranscriptSnapshot = { schemaVersion: 2, sessionId: SESSION, runId: "run-1", historyEpoch: "epoch-1", asOfSequence: 13, entries: [] };

function visible(state: RendererState): string[] {
  return transcriptForSession(state, SESSION).map((item: TranscriptItem) => {
    if (item.kind === "user" || item.kind === "assistant" || item.kind === "status" || item.kind === "error") return `${item.kind}: ${item.text}`;
    return item.kind === "turn-result" ? `end ${item.turnId}` : item.kind;
  });
}

function compactedChat(): RendererState {
  let state = hydrate(createRendererState(), before, "open");
  const reset = uiEvent(compacted);
  expect(reset).toMatchObject({ type: "history_reset", reason: "partial_compact", historyEpoch: "epoch-1", sequence: 13 });
  state = ipc(state, { kind: "turn-event", sessionId: SESSION, event: reset! });
  return hydrate(state, after, "after-compact");
}

const earlierTurns = [
  "user: How does a mechanical watch keep time?",
  "assistant: A balance wheel swings back and forth.",
  "end turn-1",
  "user: And how does a pipe organ make so many sounds?",
  `error: ${tooLarge}`,
  "end turn-2",
  expect.stringMatching(/^status: Context compacted\./),
];

describe("after a compaction, the chat keeps its earlier turns above the compaction line", () => {
  it("Compact, the \"/\" compact entry and a TUI /compact: the turns stay as they were", () => {
    timelineOn();
    expect(visible(compactedChat())).toEqual(earlierTurns);
  });

  it("the message sent again after Compact goes below the line, and so does its answer", () => {
    timelineOn();
    let state = hydrate(createRendererState(), before, "open");
    state = ipc(state, { kind: "turn-event", sessionId: SESSION, event: uiEvent(compacted)! });
    // Retry goes out as soon as Core answers session.compact, before the new snapshot is read.
    state = rendererReducer(state, { type: "promptSubmitted", sessionId: SESSION, operationId: "op-3", clientMessageId: "c3",
      itemId: "user-c3", content: "And how does a pipe organ make so many sounds?", submittedAt: 2 });
    state = hydrate(state, after, "after-compact");
    const epoch = { runId: "run-1", historyEpoch: "epoch-1" };
    const turn = { kind: "turn-event" as const, sessionId: SESSION, operationId: "op-3", clientMessageId: "c3", turnId: "turn-3" };
    state = ipc(state, { ...turn, event: { type: "user_message_committed", text: "And how does a pipe organ make so many sounds?",
      clientMessageId: "c3", eventId: "u3", sequence: 15, ...epoch } });
    state = ipc(state, { ...turn, event: { type: "message_committed", text: "Air through pipes of many lengths.", messageId: "a3",
      eventId: "a3", sequence: 17, ...epoch } });
    expect(visible(state)).toEqual([
      ...earlierTurns,
      "user: And how does a pipe organ make so many sounds?",
      "assistant: Air through pipes of many lengths.",
    ]);
    // Every row keeps its own React key.
    const ids = transcriptForSession(state, SESSION).map(item => item.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("the earlier person's message offers no restore: Core no longer holds it", () => {
    timelineOn();
    const users = transcriptForSession(compactedChat(), SESSION).filter(item => item.kind === "user");
    expect(users.map(item => item.kind === "user" ? item.clientMessageId : "")).toEqual([undefined, undefined]);
  });

  it("a later refresh of the same epoch keeps them; a second compaction keeps both, each with its line", () => {
    timelineOn();
    let state = hydrate(compactedChat(), { ...after, asOfSequence: 13 }, "refresh");
    expect(visible(state)).toEqual(earlierTurns);
    const epoch = { runId: "run-1", historyEpoch: "epoch-1" };
    const turn = { kind: "turn-event" as const, sessionId: SESSION, turnId: "turn-3" };
    state = ipc(state, { ...turn, event: { type: "user_message_committed", text: "Why do suspension bridges sag?", eventId: "u3", sequence: 15, ...epoch } });
    state = ipc(state, { ...turn, event: { type: "message_committed", text: "The cable takes the load.", messageId: "a3", eventId: "a3", sequence: 17, ...epoch } });
    state = ipc(state, { kind: "turn-event", sessionId: SESSION, event: uiEvent(notification(
      { type: "transcript_epoch", id: "transcript-epoch:history-replaced-a2", payload: { reason: "partial_compact" } },
      { eventId: "transcript-epoch:history-replaced-a2", sequence: 19, runId: "run-1", historyEpoch: "epoch-2" },
    ))! });
    state = hydrate(state, { ...after, historyEpoch: "epoch-2", asOfSequence: 19 }, "second");
    expect(visible(state)).toEqual([
      ...earlierTurns,
      "user: Why do suspension bridges sag?",
      "assistant: The cable takes the load.",
      expect.stringMatching(/^status: Context compacted\./),
    ]);
  });

  it("Core's restatement of the messages a compaction kept is not drawn a second time", () => {
    timelineOn();
    let state = hydrate(createRendererState(), before, "open");
    state = ipc(state, { kind: "turn-event", sessionId: SESSION, event: uiEvent(compacted)! });
    state = hydrate(state, { ...after, entries: [
      { id: "replacement:transcript-epoch:history-replaced-a1:0", role: "user", text: "How does a mechanical watch keep time?", sequence: 13 },
    ] }, "after-compact");
    expect(visible(state)).toEqual(earlierTurns);
  });

  it("an automatic compaction does not reset the transcript: the turns are never taken away", () => {
    timelineOn();
    const automatic = notification(
      { type: "context_compacted", id: "compacted-1", payload: { displayText: "Compacted 21,000 to 3,000 tokens in 4s" } },
      { eventId: "compacted-1", sequence: 13, runId: "run-1", historyEpoch: "epoch-0" },
    );
    expect(uiEvent(automatic)?.type).not.toBe("history_reset");
    let state = hydrate(createRendererState(), before, "open");
    const event = uiEvent(automatic);
    if (event !== null) state = ipc(state, { kind: "turn-event", sessionId: SESSION, event });
    // Core keeps every turn in the transcript across its own compaction (journal-reconstruction.ts).
    // Its own line says it happened (automatic-compaction-line.test.ts).
    state = hydrate(state, { ...before, asOfSequence: 13 }, "refresh");
    expect(visible(state)).toEqual([...earlierTurns.slice(0, -1), expect.stringMatching(/^status: Context compacted automatically\./)]);
  });

  it("a rewind after a compaction cuts below the line only; a clear keeps nothing", () => {
    timelineOn();
    const reset = (state: RendererState, reason: "rewind" | "cleared", epoch: string, sequence: number) => ipc(state, { kind: "turn-event",
      sessionId: SESSION, event: { type: "history_reset", reason, eventId: `${reason}-${epoch}`, sequence, runId: "run-1", historyEpoch: epoch } });
    // With nothing kept, a rewind shows what Core holds, as before.
    let state = reset(hydrate(createRendererState(), before, "open"), "rewind", "epoch-r", 13);
    expect(visible(hydrate(state, { ...after, historyEpoch: "epoch-r" }, "after-rewind"))).toEqual([]);
    // Desktop's rollback rewinds Core's current history, which begins after the compaction line.
    state = reset(compactedChat(), "rewind", "epoch-r2", 15);
    state = hydrate(state, { ...after, historyEpoch: "epoch-r2", asOfSequence: 15, entries: [
      { id: "replacement:rewind-epoch-r2:0", role: "user", text: "Why do suspension bridges sag?", sequence: 15 },
      { id: "replacement:rewind-epoch-r2:1", role: "assistant", text: "The cable takes the load.", sequence: 15 },
    ] }, "after-rewind");
    expect(visible(state)).toEqual([...earlierTurns, "user: Why do suspension bridges sag?", "assistant: The cable takes the load."]);
    // A clear starts the chat afresh: the earlier turns and their line go too.
    state = reset(state, "cleared", "epoch-c", 17);
    expect(visible(hydrate(state, { ...after, historyEpoch: "epoch-c", asOfSequence: 17 }, "after-clear"))).toEqual([]);
  });

  it("the timing this app kept for the earlier turns does not end them a second time below the line", () => {
    timelineOn(true, recordedMarks);
    let state = compactedChat();
    expect(visible(state)).toEqual(earlierTurns);
    // Nor after a later refresh, a second compaction, or a reopen.
    state = hydrate(state, after, "refresh");
    expect(visible(state)).toEqual(earlierTurns);
    const { epoch, items } = state.sessions[SESSION]!.earlier!;
    expect(visible(hydrate(createRendererState(), { ...after, earlierTurns: JSON.parse(JSON.stringify({ epoch, items })) }, "reopen")))
      .toEqual(earlierTurns);
    const ids = transcriptForSession(state, SESSION).map(item => item.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("a second compaction keeps Core's restatement of a kept message once", () => {
    timelineOn();
    let state = hydrate(createRendererState(), before, "open");
    state = ipc(state, { kind: "turn-event", sessionId: SESSION, event: uiEvent(compacted)! });
    state = hydrate(state, { ...after, entries: [
      { id: "replacement:transcript-epoch:history-replaced-a1:0", role: "user", text: "How does a mechanical watch keep time?", sequence: 13 },
    ] }, "after-compact");
    state = ipc(state, { kind: "turn-event", sessionId: SESSION, event: uiEvent(notification(
      { type: "transcript_epoch", id: "transcript-epoch:history-replaced-a2", payload: { reason: "partial_compact" } },
      { eventId: "transcript-epoch:history-replaced-a2", sequence: 19, runId: "run-1", historyEpoch: "epoch-2" },
    ))! });
    state = hydrate(state, { ...after, historyEpoch: "epoch-2", asOfSequence: 19 }, "second");
    expect(visible(state)).toEqual([...earlierTurns, expect.stringMatching(/^status: Context compacted\./)]);
  });

  it("two compactions before one refresh keep every earlier row and both lines", () => {
    timelineOn();
    let state = hydrate(createRendererState(), before, "open");
    state = ipc(state, { kind: "turn-event", sessionId: SESSION, event: uiEvent(compacted)! });
    state = rendererReducer(state, { type: "hydrateStarted", sessionId: SESSION, requestId: "h1" });
    // A second compaction lands while the first refresh is on its way.
    state = ipc(state, { kind: "turn-event", sessionId: SESSION, event: uiEvent(notification(
      { type: "transcript_epoch", id: "transcript-epoch:history-replaced-a2", payload: { reason: "partial_compact" } },
      { eventId: "transcript-epoch:history-replaced-a2", sequence: 14, runId: "run-1", historyEpoch: "epoch-2" },
    ))! });
    state = rendererReducer(state, { type: "hydrateSucceeded", sessionId: SESSION, requestId: "h1", snapshot: after });
    state = hydrate(state, { ...after, historyEpoch: "epoch-2", asOfSequence: 14 }, "h2");
    expect(visible(state)).toEqual([...earlierTurns, expect.stringMatching(/^status: Context compacted\./)]);
    expect(state.sessions[SESSION]!.earlier?.epoch).toBe("epoch-2");
  });

  it("a message sent while Core compacts goes below the line, once", () => {
    timelineOn();
    let state = hydrate(createRendererState(), before, "open");
    // "/" compact leaves the composer usable; the message waits behind session.compact in Core.
    state = rendererReducer(state, { type: "promptSubmitted", sessionId: SESSION, operationId: "op-9", clientMessageId: "c9",
      itemId: "user-c9", content: "Also, what makes a bell ring?", submittedAt: 2 });
    state = ipc(state, { kind: "turn-event", sessionId: SESSION, event: uiEvent(compacted)! });
    state = hydrate(state, after, "after-compact");
    expect(visible(state)).toEqual([...earlierTurns, "user: Also, what makes a bell ring?"]);
    expect(state.sessions[SESSION]!.earlier!.items.some(item => item.kind === "user" && item.delivery === "submitting")).toBe(false);
  });

  it("with the switch off the chat behaves as before: only the compaction line is left", () => {
    timelineOn(false);
    expect(visible(compactedChat())).toEqual([expect.stringMatching(/^status: Context compacted\./)]);
  });

  it("the earlier failed turn offers Retry only: Compact and Change model belong to the newest turn", () => {
    timelineOn();
    const html = renderToStaticMarkup(createElement(Transcript, {
      items: transcriptForSession(compactedChat(), SESSION), timeline: true, streaming: false,
      onRetry: () => true, onChangeModel: () => {}, onCompact: async () => ({ ok: true as const }),
    }));
    const line = html.indexOf("Context compacted");
    for (const text of ["How does a mechanical watch keep time?", "A balance wheel swings back and forth.", "And how does a pipe organ make so many sounds?", tooLarge]) {
      expect(html.indexOf(text)).toBeGreaterThan(-1);
      expect(html.indexOf(text)).toBeLessThan(line);
    }
    expect(html).toMatch(/<strong>Failed<\/strong>[^]*>Retry<\/button>/);
    expect(html).not.toContain(">Compact</button>");
    expect(html).not.toContain(">Change model</button>");
  });
});

describe("a chat opened again after the compaction", () => {
  const kept = (state: RendererState) => state.sessions[SESSION]!.earlier!;

  it("shows the earlier turns from Desktop's own store, for the epoch they lead into", () => {
    timelineOn();
    const { epoch, items } = kept(compactedChat());
    const reopened = hydrate(createRendererState(), { ...after, earlierTurns: JSON.parse(JSON.stringify({ epoch, items })) }, "reopen");
    expect(visible(reopened)).toEqual(earlierTurns);
    expect(kept(reopened)).toMatchObject({ stored: true, hideRestated: true });
    // After a rewind the epoch's restated rows are its own conversation, and they show.
    const restated = { ...after, entries: [{ id: "replacement:rewind:0", role: "user", text: "Why do suspension bridges sag?", sequence: 13 }] };
    expect(visible(hydrate(createRendererState(), { ...restated, earlierTurns: { epoch, items } }, "reopen")))
      .toEqual(earlierTurns);
    expect(visible(hydrate(createRendererState(), { ...restated, earlierTurns: { epoch, items, hideRestated: false } }, "reopen")))
      .toEqual([...earlierTurns, "user: Why do suspension bridges sag?"]);
  });

  it("a turn that failed live keeps Core's reason on its line, without the timeline's memory of it", () => {
    timelineOn();
    // Seen live: Core's turn_failed reached the chat as stream_failed (the projection's streamFailure);
    // no snapshot held the failure yet when Compact ran.
    let state = hydrate(createRendererState(), { ...before, turnFailures: [] }, "open");
    state = { ...state, sessions: { ...state.sessions, [SESSION]: { ...state.sessions[SESSION]!, streamFailure: tooLarge } } };
    state = ipc(state, { kind: "turn-event", sessionId: SESSION, event: uiEvent(compacted)! });
    state = hydrate(state, after, "after-compact");
    const { epoch, items } = state.sessions[SESSION]!.earlier!;
    const reopened = hydrate(createRendererState(), { ...after, earlierTurns: JSON.parse(JSON.stringify({ epoch, items })) }, "reopen");
    const html = renderToStaticMarkup(createElement(Transcript, {
      items: transcriptForSession(reopened, SESSION), timeline: true, streaming: false, onRetry: () => true,
    }));
    expect(html).toContain(`<strong>Failed</strong><p class="tl-end-message">${tooLarge}</p>`);
    expect(html).not.toContain("The turn failed.");
  });

  it("shows what Core holds when Core's history moved on, or when the kept rows are damaged", () => {
    timelineOn();
    const { items } = kept(compactedChat());
    const moved = hydrate(createRendererState(), { ...after, historyEpoch: "epoch-9", earlierTurns: { epoch: "epoch-1", items } }, "reopen");
    expect(visible(moved)).toEqual([]);
    const damaged = [...items.slice(0, 2), { kind: "user", id: "x", text: 42 }];
    expect(visible(hydrate(createRendererState(), { ...after, earlierTurns: { epoch: "epoch-1", items: damaged } }, "reopen"))).toEqual([]);
    expect(visible(hydrate(createRendererState(), { ...after, earlierTurns: { epoch: "epoch-1", items: [{ kind: "script", id: "x" }] } }, "reopen"))).toEqual([]);
  });
});

describe("the main process keeps the rows for a chat opened again", () => {
  const record = { epoch: "epoch-1", items: [
    { kind: "user", id: "u1", text: "first" }, { kind: "assistant", id: "a1", text: "one" },
    { kind: "user", id: "u2", text: "second" }, { kind: "assistant", id: "a2", text: "two" },
  ] };

  async function store(bounds?: ConstructorParameters<typeof EarlierTurns>[1]) {
    const directory = await mkdtemp(join(tmpdir(), "earlier-turns-"));
    return { directory, turns: new EarlierTurns(directory, bounds), cleanup: () => rm(directory, { recursive: true, force: true }) };
  }

  it("keeps a chat's rows and hands them back with a snapshot of the same epoch only", async () => {
    const { directory, turns, cleanup } = await store();
    try {
      await turns.keep(SESSION, record);
      const files = await readdir(directory);
      expect(files).toHaveLength(1);
      expect(JSON.parse(await readFile(join(directory, files[0]!), "utf8"))).toEqual({ version: 1, ...record });
      expect((await turns.attach(after)).earlierTurns).toEqual(record);
      // Core's history moved on without them: not handed back, and forgotten.
      expect((await turns.attach({ ...after, historyEpoch: "epoch-2" })).earlierTurns).toBeUndefined();
      await turns.drain();
      expect(await readdir(directory)).toEqual([]);
    } finally { await cleanup(); }
  });

  it("forgets them on null and when the chat is deleted, and refuses what is not a record", async () => {
    const { directory, turns, cleanup } = await store();
    try {
      await turns.keep(SESSION, record);
      await turns.keep(SESSION, null);
      expect(await readdir(directory)).toEqual([]);
      await turns.keep(SESSION, { epoch: "", items: [] });
      await turns.keep(SESSION, { epoch: "epoch-1", items: "rows" });
      await turns.keep(SESSION, { epoch: "epoch-1", items: [1, 2] });
      expect(await readdir(directory)).toEqual([]);
      await turns.keep(SESSION, record);
      await turns.remove(SESSION);
      expect(await readdir(directory)).toEqual([]);
      // A deleted chat is not written again by a late keep.
      await turns.keep(SESSION, record);
      expect(await readdir(directory)).toEqual([]);
    } finally { await cleanup(); }
  });

  it("keeps the newest whole turns within its bound, and reads nothing it should not", async () => {
    const { directory, turns, cleanup } = await store({ sessionBytes: 160, totalBytes: 1024 * 1024, ageMs: 86_400_000 });
    try {
      await turns.keep(SESSION, record);
      expect((await turns.attach(after)).earlierTurns?.items).toEqual(record.items.slice(2));
      const [file] = await readdir(directory);
      await writeFile(join(directory, file!), "{not json");
      expect((await turns.attach(after)).earlierTurns).toBeUndefined();
      await rm(join(directory, file!));
      const elsewhere = join(directory, "elsewhere.json");
      await writeFile(elsewhere, JSON.stringify({ version: 1, ...record }));
      await symlink(elsewhere, join(directory, file!));
      expect((await turns.attach(after)).earlierTurns).toBeUndefined();
    } finally { await cleanup(); }
  });
});
