import { createHash } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { inspectTurnNotification, toUiTurnEventFromNotification } from "../src/main/turn-notification.js";
import { promptEventFromNotification } from "../src/vendor/agenc-sdk/events.js";
import { normalizeTranscriptV2 } from "../src/main/transcript-snapshot.js";
import { createSessionProjection, materializeTranscript, reduceSessionProjection } from "../src/renderer/src/sessionProjection.js";
import { resolveTranscriptTextArtifacts } from "../src/main/displayArtifact.js";
import { activeToolName, Transcript } from "../src/renderer/src/components/Transcript.js";

const chart = { id: "a".repeat(64), digest: "a".repeat(64), kind: "chart", title: "Sales", mimeType: "application/vnd.agenc.chart+json", size: 120, data: { version: 1, kind: "category", title: "Sales", categories: ["Jan"], series: [{ name: "Revenue", values: [12] }] } };

it("maps live completion display attachments", () => {
  const message = { method: "event.session_event", params: { sessionId: "s", event: { type: "tool_call_completed", payload: { callId: "c", toolName: "report", displayAttachments: [chart] } } } } as never;
  const actual = toUiTurnEventFromNotification(inspectTurnNotification(message), promptEventFromNotification(message));
  expect(actual).toMatchObject({ type: "tool_result", requestId: "c", toolName: "report", displayAttachments: [chart] });
});

it("accepts older Core completions and transcripts with no attachment field", () => {
  const message = { method: "event.session_event", params: { event: { type: "tool_call_completed", payload: { callId: "c" } } } } as never;
  expect(toUiTurnEventFromNotification(inspectTurnNotification(message), promptEventFromNotification(message))).toMatchObject({ type: "tool_result", requestId: "c" });
  expect(normalizeTranscriptV2("s", { schemaVersion: 2, sessionId: "s", runId: "r", historyEpoch: "e", asOfSequence: 0, messages: [] })).not.toHaveProperty("displayCalls");
  expect(normalizeTranscriptV2("s", { schemaVersion: 2, sessionId: "s", runId: "r", historyEpoch: "e", asOfSequence: 0, messages: [] })).not.toHaveProperty("truncated");
});

it("shows no attachment or error when Core has no artifact method", async () => {
  const legacy = normalizeTranscriptV2("s", { schemaVersion: 2, sessionId: "s", runId: "r", historyEpoch: "e", asOfSequence: 1, messages: [{ messageId: "m", commitEventId: "e", role: "assistant", text: "Answer", committedSequence: 1 }] });
  const unavailable = vi.fn(async () => { throw new Error("Method not found"); });
  const resolved = await resolveTranscriptTextArtifacts(legacy, unavailable);
  expect(resolved).toBe(legacy);
  expect(unavailable).not.toHaveBeenCalled();
  expect(resolved.displayCalls).toBeUndefined();
  expect(resolved.entries[0]?.text).toBe("Answer");
});

it("resolves an oversized textArtifact and keeps the preview with a notice on failure", async () => {
  const full = "Full answer with every paragraph restored";
  const bytes = Buffer.from(full);
  const id = createHash("sha256").update(bytes).digest("hex");
  const snapshot = normalizeTranscriptV2("s", { schemaVersion: 2, sessionId: "s", runId: "r", historyEpoch: "e", asOfSequence: 1, truncated: true, messages: [{ messageId: "m", commitEventId: "e1", committedSequence: 1, role: "assistant", text: "Preview", textArtifact: { id, digest: id, size: bytes.length, mimeType: "text/plain" } }] });
  expect(snapshot.truncated).toBe(true);
  const started = reduceSessionProjection(createSessionProjection(), { type: "hydrate_started", requestId: "read" });
  expect(reduceSessionProjection(started, { type: "hydrate_succeeded", requestId: "read", snapshot }).snapshotTruncated).toBe(true);
  const resolved = await resolveTranscriptTextArtifacts(snapshot, async () => ({ sessionId: "s", id, encoding: "base64", data: bytes.toString("base64"), size: bytes.length, offset: 0, nextOffset: null } as never));
  expect(resolved.entries[0]?.text).toBe(full);
  expect(resolved.entries[0]?.textPreview).toBeUndefined();
  const failed = await resolveTranscriptTextArtifacts(snapshot, async () => { throw new Error("Method not found"); });
  expect(failed.entries[0]?.text).toContain("Preview");
  expect(failed.entries[0]?.text).toContain("Full answer could not be loaded");
  expect(failed.entries[0]?.textPreview).toBe(true);
  const failedAgain = await resolveTranscriptTextArtifacts(failed, async () => { throw new Error("Method not found"); });
  expect(failedAgain.entries[0]?.text).toBe(failed.entries[0]?.text);
  const retried = await resolveTranscriptTextArtifacts(failed, async () => ({ sessionId: "s", id, encoding: "base64", data: bytes.toString("base64"), size: bytes.length, offset: 0, nextOffset: null } as never));
  expect(retried.entries[0]?.text).toBe(full);
  expect(retried.entries[0]?.textPreview).toBeUndefined();
});

describe("a message whose full text Desktop cannot read", () => {
  const caption = "[Answer truncated; update to a protocol 1.18 client to read the full message.]";
  const id = "c".repeat(64);
  const artifact = { id, digest: id, size: 20_000, mimeType: "text/plain" };
  const transcript = (messages: object[]) => normalizeTranscriptV2("s", { schemaVersion: 2, sessionId: "s", runId: "r", historyEpoch: "e", asOfSequence: 2, truncated: true, messages: messages as never });

  it("replaces Core's upgrade caption with a notice that fits the message's author", async () => {
    const snapshot = transcript([
      { messageId: "u", commitEventId: "u1", committedSequence: 1, role: "user", text: `Question start\n\n${caption}`, textArtifact: artifact },
      { messageId: "a", commitEventId: "a1", committedSequence: 2, role: "assistant", text: `Answer start\n\n${caption}`, textArtifact: artifact },
    ]);
    const failed = await resolveTranscriptTextArtifacts(snapshot, async () => { throw new Error("Method not found"); });
    expect(failed.entries.map(entry => entry.text)).toEqual([
      "Question start\n\nFull message could not be loaded.",
      "Answer start\n\nFull answer could not be loaded.",
    ]);
    expect(failed.entries.every(entry => entry.textPreview === true)).toBe(true);
  });

  it.each([
    ["an unsupported MIME type", { ...artifact, mimeType: "text/html" }],
    ["no digest", { id, size: 20_000, mimeType: "text/plain" }],
    ["a digest that is not its id", { ...artifact, digest: "d".repeat(64) }],
    ["an id that is not a digest", { ...artifact, id: "../message.txt", digest: "../message.txt" }],
    ["a size past the file cap", { ...artifact, size: 33 * 1024 * 1024 }],
    ["no object", "message.txt"],
  ])("marks a message whose text artifact has %s as a preview, never as complete", async (_label, textArtifact) => {
    const snapshot = transcript([{ messageId: "a", commitEventId: "a1", committedSequence: 1, role: "assistant", text: `Answer start\n\n${caption}`, textArtifact }]);
    expect(snapshot.entries[0]).toMatchObject({ textPreview: true, text: "Answer start\n\nFull answer could not be loaded." });
    expect(snapshot.entries[0]).not.toHaveProperty("textArtifact");
    const read = vi.fn();
    expect((await resolveTranscriptTextArtifacts(snapshot, read)).entries[0]).toMatchObject({ textPreview: true, text: "Answer start\n\nFull answer could not be loaded." });
    expect(read).not.toHaveBeenCalled();
  });
});

it("restores attachments from transcript events and projects them as tool items", () => {
  const snapshot = normalizeTranscriptV2("s", { schemaVersion: 2, sessionId: "s", runId: "r", historyEpoch: "e", asOfSequence: 10, messages: [], events: [{ eventId: "done", committedSequence: 4, type: "tool_call_completed", payload: { callId: "c", toolName: "report", displayAttachments: [chart] } }] });
  const started = reduceSessionProjection(createSessionProjection(), { type: "hydrate_started", requestId: "read" });
  const state = reduceSessionProjection(started, { type: "hydrate_succeeded", requestId: "read", snapshot });
  expect(materializeTranscript(state)).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "tool", displayAttachments: [chart] })]));
});

it("keeps valid snapshot messages when one display attachment has malformed kind metadata", () => {
  const malformed = { ...chart, kind: { toString: null } };
  const snapshot = normalizeTranscriptV2("s", { schemaVersion: 2, sessionId: "s", runId: "r", historyEpoch: "e", asOfSequence: 2,
    messages: [{ messageId: "m", commitEventId: "m1", role: "assistant", text: "Still here", committedSequence: 1 }],
    events: [{ eventId: "done", committedSequence: 2, type: "tool_call_completed", payload: { callId: "c", toolName: "report", displayAttachments: [malformed, chart] } }] });
  expect(snapshot.entries[0]?.text).toBe("Still here");
  expect(snapshot.displayCalls?.[0]?.displayAttachments).toEqual([chart]);
});

it("keeps a live attachment after hydration, a session switch and a fresh projection", () => {
  let active = createSessionProjection({ runId: "r", historyEpoch: "e" });
  const base = { operationId: "op", clientMessageId: "client", turnId: "t" };
  active = reduceSessionProjection(active, { type: "live_event", envelope: { ...base, event: { type: "tool_call", requestId: "c", toolName: "report", eventId: "start", runId: "r", historyEpoch: "e" } }, receivedAt: 1 });
  active = reduceSessionProjection(active, { type: "live_event", envelope: { ...base, event: { type: "tool_result", requestId: "c", displayAttachments: [chart], eventId: "done", sequence: 4, runId: "r", historyEpoch: "e" } }, receivedAt: 2 });
  expect(materializeTranscript(active)).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "tool", displayAttachments: [chart] })]));
  const snapshot = normalizeTranscriptV2("s", { schemaVersion: 2, sessionId: "s", runId: "r", historyEpoch: "e", asOfSequence: 10, messages: [], events: [{ eventId: "done", committedSequence: 4, type: "tool_call_completed", payload: { callId: "c", toolName: "report", displayAttachments: [chart] } }] });
  const hydrate = (state: ReturnType<typeof createSessionProjection>) => reduceSessionProjection(reduceSessionProjection(state, { type: "hydrate_started", requestId: "read" }), { type: "hydrate_succeeded", requestId: "read", snapshot });
  active = hydrate(active);
  expect(materializeTranscript(active).filter(item => item.kind === "tool" && item.displayAttachments)).toHaveLength(1);
  const other = createSessionProjection();
  expect(materializeTranscript(other)).toHaveLength(0);
  expect(materializeTranscript(active).filter(item => item.kind === "tool" && item.displayAttachments)).toHaveLength(1);
  const reopened = hydrate(createSessionProjection());
  expect(materializeTranscript(reopened)).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "tool", displayAttachments: [chart] })]));
});

describe("a completion the snapshot already holds", () => {
  const snapshotWithCompletion = () => normalizeTranscriptV2("s", {
    schemaVersion: 2, sessionId: "s", runId: "r", historyEpoch: "e", asOfSequence: 3,
    messages: [], events: [{ eventId: "done", committedSequence: 2, type: "tool_call_completed",
      payload: { callId: "c", toolName: "report", displayAttachments: [chart] } }],
  });
  const liveCompletion = { type: "live_event" as const, receivedAt: 4,
    envelope: { operationId: "op", clientMessageId: "client", turnId: "t", event: {
      type: "tool_result" as const, requestId: "c", toolName: "report", eventId: "done", sequence: 2,
      runId: "r", historyEpoch: "e", displayAttachments: [chart],
    } } };
  const cards = (state: ReturnType<typeof createSessionProjection>) =>
    materializeTranscript(state).flatMap(item => item.kind === "tool" ? item.displayAttachments ?? [] : []);

  it("is not shown twice when the live notification arrives after hydration", () => {
    let state = reduceSessionProjection(createSessionProjection(), { type: "hydrate_started", requestId: "h" });
    state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "h", snapshot: snapshotWithCompletion() });
    state = reduceSessionProjection(state, liveCompletion);
    expect(cards(state)).toHaveLength(1);
  });

  it("is not shown twice when a start row survives hydration", () => {
    let state = reduceSessionProjection(createSessionProjection(), { type: "turn_state", activeTurn: {
      sessionId: "s", operationId: "op", clientMessageId: "client", turnId: "t",
      phase: "streaming", startedAt: new Date(1).toISOString(),
      permissionRequestIds: [], elicitationRequestIds: [],
    } });
    state = reduceSessionProjection(state, { type: "live_event", receivedAt: 1,
      envelope: { operationId: "op", clientMessageId: "client", turnId: "t", event: {
        type: "tool_call", requestId: "c", toolName: "report" } } });
    state = reduceSessionProjection(state, { type: "hydrate_started", requestId: "h" });
    state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "h", snapshot: snapshotWithCompletion() });
    state = reduceSessionProjection(state, liveCompletion);
    expect(cards(state)).toHaveLength(1);
  });

  it("settles the start row when the snapshot already holds its completion", () => {
    let state = reduceSessionProjection(createSessionProjection(), { type: "turn_state", activeTurn: {
      sessionId: "s", operationId: "op", clientMessageId: "client", turnId: "t",
      phase: "streaming", startedAt: new Date(1).toISOString(),
      permissionRequestIds: [], elicitationRequestIds: [],
    } });
    state = reduceSessionProjection(state, { type: "live_event", receivedAt: 1,
      envelope: { operationId: "op", clientMessageId: "client", turnId: "t", event: {
        type: "tool_call", requestId: "c", toolName: "report" } } });
    state = reduceSessionProjection(state, { type: "hydrate_started", requestId: "h" });
    state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "h", snapshot: snapshotWithCompletion() });
    expect(activeToolName(materializeTranscript(state), true)).toBe("report");
    state = reduceSessionProjection(state, liveCompletion);
    const tools = materializeTranscript(state).filter(item => item.kind === "tool");
    expect(tools).toHaveLength(2);
    const start = tools.find(item => item.kind === "tool" && item.displayAttachments === undefined);
    expect(start).toMatchObject({ state: "done", settled: true, acceptedAnswer: true, isError: false });
    expect(activeToolName(materializeTranscript(state), true)).toBeNull();
    expect(cards(state)).toHaveLength(1);
    expect(state.needsResync).toBeUndefined();
  });

  it("keeps a new completion whose attachment repeats one from an earlier call", () => {
    const file = { id: "b".repeat(64), digest: "b".repeat(64), kind: "file" as const, title: "report.csv", mimeType: "text/csv", size: 15 };
    const earlier = normalizeTranscriptV2("s", {
      schemaVersion: 2, sessionId: "s", runId: "r", historyEpoch: "e", asOfSequence: 1,
      messages: [], events: [{ eventId: "earlier", committedSequence: 1, type: "tool_call_completed",
        payload: { callId: "a0", toolName: "report", displayAttachments: [chart] } }],
    });
    let state = reduceSessionProjection(createSessionProjection(), { type: "hydrate_started", requestId: "h" });
    state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "h", snapshot: earlier });
    state = reduceSessionProjection(state, { type: "live_event", receivedAt: 5,
      envelope: { operationId: "op", clientMessageId: "client", turnId: "t", event: {
        type: "tool_result", requestId: "c", toolName: "report", eventId: "new", sequence: 2,
        runId: "r", historyEpoch: "e", displayAttachments: [chart, file] } } });
    expect(cards(state).map(item => item.id)).toEqual([chart.id, chart.id, file.id]);
  });

  it("is not shown twice when the notification was buffered during hydration", () => {
    let state = reduceSessionProjection(createSessionProjection(), { type: "hydrate_started", requestId: "h" });
    state = reduceSessionProjection(state, liveCompletion);
    state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "h", snapshot: snapshotWithCompletion() });
    expect(cards(state)).toHaveLength(1);
  });

  it("keeps a new invocation with a reused call id after hydration", () => {
    const second = { ...chart, id: "b".repeat(64), digest: "b".repeat(64), title: "Second" };
    let state = reduceSessionProjection(createSessionProjection(), { type: "hydrate_started", requestId: "h" });
    state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "h", snapshot: snapshotWithCompletion() });
    const base = { operationId: "op-2", turnId: "t-2" };
    state = reduceSessionProjection(state, { type: "live_event", receivedAt: 5,
      envelope: { ...base, event: { type: "tool_call", requestId: "c", toolName: "report", eventId: "start-2", sequence: 4, runId: "r", historyEpoch: "e" } } });
    state = reduceSessionProjection(state, { type: "live_event", receivedAt: 6,
      envelope: { ...base, event: { type: "tool_result", requestId: "c", toolName: "report", eventId: "done-2", sequence: 5, runId: "r", historyEpoch: "e", displayAttachments: [second] } } });
    expect(cards(state).map(item => item.id)).toEqual([chart.id, second.id]);
    expect(materializeTranscript(state).filter(item => item.kind === "tool" && item.displayAttachments?.length))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ completionEventId: "done", displayAttachments: [chart] }),
        expect.objectContaining({ completionEventId: "done-2", displayAttachments: [second] }),
      ]));
    expect(state.needsResync).toBeUndefined();
  });

  it("keeps attachments on their own invocation when both reused call ids are live", () => {
    const second = { ...chart, id: "b".repeat(64), digest: "b".repeat(64), title: "Second" };
    let state = createSessionProjection({ runId: "r", historyEpoch: "e" });
    const live = (turnId: string, operationId: string, event: {
      type: "tool_call" | "tool_result"; eventId: string; sequence: number; displayAttachments?: typeof chart[];
    }) => {
      state = reduceSessionProjection(state, { type: "live_event", receivedAt: event.sequence,
        envelope: { turnId, operationId, event: {
          ...event, requestId: "c", toolName: "report", runId: "r", historyEpoch: "e",
        } as never } });
    };
    live("t-1", "op-1", { type: "tool_call", eventId: "start-1", sequence: 1 });
    live("t-1", "op-1", { type: "tool_result", eventId: "done-1", sequence: 2, displayAttachments: [chart] });
    live("t-2", "op-2", { type: "tool_call", eventId: "start-2", sequence: 3 });
    live("t-2", "op-2", { type: "tool_result", eventId: "done-2", sequence: 4, displayAttachments: [second] });
    expect(cards(state).map(item => item.id)).toEqual([chart.id, second.id]);
    expect(materializeTranscript(state).filter(item => item.kind === "tool"))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ turnId: "t-1", completionEventId: "done-1", displayAttachments: [chart] }),
        expect.objectContaining({ turnId: "t-2", completionEventId: "done-2", displayAttachments: [second] }),
      ]));
  });

  it("settles the latest open invocation when a call id repeats within one turn", () => {
    const second = { ...chart, id: "b".repeat(64), digest: "b".repeat(64), title: "Second" };
    let state = createSessionProjection({ runId: "r", historyEpoch: "e" });
    const deliver = (event: { type: "tool_call" | "tool_result"; sequence: number;
      eventId?: string; displayAttachments?: typeof chart[] }) => {
      state = reduceSessionProjection(state, { type: "live_event", receivedAt: event.sequence,
        envelope: { turnId: "t", operationId: "op", event: {
          ...event, requestId: "c", toolName: "report", runId: "r", historyEpoch: "e",
        } as never } });
    };
    deliver({ type: "tool_call", sequence: 1 });
    deliver({ type: "tool_call", sequence: 2 });
    expect(materializeTranscript(state).filter(item => item.kind === "tool")).toHaveLength(2);
    deliver({ type: "tool_result", eventId: "done-2", sequence: 3, displayAttachments: [second] });
    deliver({ type: "tool_result", eventId: "done-1", sequence: 4, displayAttachments: [chart] });
    const rows = materializeTranscript(state).filter(item => item.kind === "tool");
    expect(rows).toEqual([
      expect.objectContaining({ completionEventId: "done-1", displayAttachments: [chart] }),
      expect.objectContaining({ completionEventId: "done-2", displayAttachments: [second] }),
    ]);
  });

  it("uses the operation when starts have no turn id yet", () => {
    let state = createSessionProjection({ runId: "r", historyEpoch: "e" });
    for (const [operationId, eventId, sequence] of [["op-1", "start-1", 1], ["op-2", "start-2", 2]] as const) {
      state = reduceSessionProjection(state, { type: "live_event", receivedAt: sequence,
        envelope: { operationId, event: { type: "tool_call", requestId: "c", toolName: "report",
          eventId, sequence, runId: "r", historyEpoch: "e" } } });
    }
    state = reduceSessionProjection(state, { type: "live_event", receivedAt: 3,
      envelope: { operationId: "op-1", turnId: "t-1", event: { type: "tool_result", requestId: "c",
        eventId: "done-1", sequence: 3, runId: "r", historyEpoch: "e", displayAttachments: [chart] } } });
    const rows = materializeTranscript(state).filter(item => item.kind === "tool");
    expect(rows).toEqual([
      expect.objectContaining({ id: "display-done-1", operationId: "op-1", completionEventId: "done-1", displayAttachments: [chart] }),
      expect.objectContaining({ id: "start-2", operationId: "op-2", state: "running" }),
    ]);
  });
});

it("shows a completion received after attaching mid-tool and keeps it after the turn and reload", () => {
  const beforeCompletion = normalizeTranscriptV2("s", {
    schemaVersion: 2, sessionId: "s", runId: "r", historyEpoch: "e", asOfSequence: 1,
    messages: [], events: [],
  });
  let state = reduceSessionProjection(createSessionProjection(), { type: "hydrate_started", requestId: "mid-tool" });
  state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "mid-tool", snapshot: beforeCompletion });
  expect(materializeTranscript(state).filter(item => item.kind === "tool")).toHaveLength(0);
  state = reduceSessionProjection(state, { type: "turn_state", activeTurn: {
    sessionId: "s", operationId: "op", clientMessageId: "client", turnId: "t",
    phase: "streaming", startedAt: new Date(1).toISOString(),
    permissionRequestIds: [], elicitationRequestIds: [],
  } });

  state = reduceSessionProjection(state, {
    type: "live_event", receivedAt: 2,
    envelope: { operationId: "op", clientMessageId: "client", turnId: "t", event: {
      type: "tool_result", requestId: "c", toolName: "report", eventId: "done", sequence: 2,
      runId: "r", historyEpoch: "e", displayAttachments: [chart],
    } },
  });
  expect(materializeTranscript(state)).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "tool", requestId: "c", toolName: "report", settled: true, displayAttachments: [chart] }),
  ]));
  const rendered = (projection: typeof state) => renderToStaticMarkup(createElement(Transcript, {
    items: materializeTranscript(projection), streaming: false, sessionKey: "s",
  }));
  expect(rendered(state)).toContain('aria-label="chart attachment"');

  state = reduceSessionProjection(state, {
    type: "turn_result", operationId: "op", turnId: "t",
    result: { stopReason: "completed", exitCode: 0, finalMessage: "" }, receivedAt: 3,
  });
  expect(state.turn.lastOutcome?.outcome).toBe("completed");
  expect(materializeTranscript(state).filter(item => item.kind === "tool" && item.displayAttachments?.length)).toHaveLength(1);
  expect(rendered(state)).toContain('aria-label="chart attachment"');

  const afterCompletion = normalizeTranscriptV2("s", {
    schemaVersion: 2, sessionId: "s", runId: "r", historyEpoch: "e", asOfSequence: 3,
    messages: [], events: [{ eventId: "done", committedSequence: 2, type: "tool_call_completed",
      payload: { callId: "c", toolName: "report", displayAttachments: [chart] } }],
  });
  state = reduceSessionProjection(state, { type: "hydrate_started", requestId: "reload" });
  state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "reload", snapshot: afterCompletion });
  expect(materializeTranscript(state).filter(item => item.kind === "tool" && item.displayAttachments?.length)).toHaveLength(1);
  expect(rendered(state)).toContain('aria-label="chart attachment"');
});

describe("a live attachment row", () => {
  const base = { operationId: "op", clientMessageId: "client", turnId: "t" };
  const deliver = (state: ReturnType<typeof createSessionProjection>, event: Record<string, unknown>) =>
    reduceSessionProjection(state, { type: "live_event", receivedAt: 1,
      envelope: { ...base, event: { requestId: "c", toolName: "report", runId: "r", historyEpoch: "e", ...event } as never } });
  const hydrate = (state: ReturnType<typeof createSessionProjection>) => reduceSessionProjection(
    reduceSessionProjection(state, { type: "hydrate_started", requestId: "read" }),
    { type: "hydrate_succeeded", requestId: "read", snapshot: normalizeTranscriptV2("s", {
      schemaVersion: 2, sessionId: "s", runId: "r", historyEpoch: "e", asOfSequence: 3, messages: [],
      events: [{ eventId: "done", committedSequence: 2, type: "tool_call_completed",
        payload: { callId: "c", toolName: "report", displayAttachments: [chart] } }],
    }) },
  );
  const attachmentRows = (state: ReturnType<typeof createSessionProjection>) =>
    materializeTranscript(state).filter(item => item.kind === "tool" && item.displayAttachments?.length);

  it("keeps its id when hydration replaces it with the snapshot's row", () => {
    let state = createSessionProjection({ runId: "r", historyEpoch: "e" });
    state = deliver(state, { type: "tool_call", eventId: "start", sequence: 1 });
    state = deliver(state, { type: "tool_result", eventId: "done", sequence: 2, displayAttachments: [chart] });
    const live = attachmentRows(state);
    expect(live).toHaveLength(1);
    const hydrated = attachmentRows(hydrate(state));
    expect(hydrated).toHaveLength(1);
    expect(hydrated[0]?.id).toBe(live[0]?.id);
    expect(hydrated[0]?.id).toBe("display-done");
  });

  it("is replaced by the snapshot's row when its completion had a sequence but no event id", () => {
    let state = createSessionProjection({ runId: "r", historyEpoch: "e" });
    state = deliver(state, { type: "tool_call", eventId: "start", sequence: 1 });
    state = deliver(state, { type: "tool_result", sequence: 2, displayAttachments: [chart] });
    expect(attachmentRows(state)).toHaveLength(1);
    const hydrated = hydrate(state);
    expect(attachmentRows(hydrated)).toHaveLength(1);
    expect(attachmentRows(hydrated)[0]).toMatchObject({ completionEventId: "done" });
  });

  it("is fingerprinted by attachment metadata, never by inline data", () => {
    const values = Array.from({ length: 4_000 }, (_, index) => index);
    const large = { ...chart, size: 60_000, data: { version: 1, kind: "category", title: "Sales",
      categories: values.map(value => `Category ${value}`), series: [{ name: "Revenue", values }] } };
    let state = createSessionProjection({ runId: "r", historyEpoch: "e" });
    const completion = { type: "tool_result", eventId: "done", sequence: 2, displayAttachments: [large] };
    state = deliver(state, completion);
    expect(attachmentRows(state)).toHaveLength(1);
    const fingerprint = state.eventFingerprints.done!;
    expect(fingerprint).toContain(large.id);
    expect(fingerprint).not.toContain("Category 3999");
    expect(fingerprint.length).toBeLessThan(1_000);
    expect(deliver(state, completion)).toBe(state);
    const second = { ...large, id: "b".repeat(64), digest: "b".repeat(64) };
    expect(deliver(state, { ...completion, displayAttachments: [second] }).needsResync?.code).toBe("event_conflict");
  });
});
