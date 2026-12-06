import { describe, expect, it } from "vitest";

import type { TranscriptSnapshot, UiTurnEvent } from "../src/shared/types.js";
import { planNarration } from "../src/renderer/src/components/Transcript.js";
import {
  createSessionProjection,
  materializeTranscript,
  reduceSessionProjection,
  type SessionProjection,
} from "../src/renderer/src/sessionProjection.js";

const OPENING = "I will inspect the project and run the local checks.";
const COMMIT: UiTurnEvent = {
  type: "message_committed",
  text: OPENING,
  eventId: "opening-commit",
  messageId: "assistant-opening",
  sequence: 83,
};

function live(state: SessionProjection, event: UiTurnEvent): SessionProjection {
  return reduceSessionProjection(state, {
    type: "live_event",
    envelope: {
      event,
      operationId: "op-1",
      clientMessageId: "client-1",
      turnId: "turn-1",
    },
    receivedAt: 100,
  });
}

function start(committedUser = true): SessionProjection {
  const state = reduceSessionProjection(
    createSessionProjection({ runId: "run-1", historyEpoch: "epoch-1" }),
    {
      type: "submit_requested",
      operationId: "op-1",
      clientMessageId: "client-1",
      itemId: "user-client-1",
      content: "hello",
      submittedAt: 1,
    },
  );
  return committedUser ? live(state, {
    type: "user_message_committed",
    text: "hello",
    messageId: "user-1",
    eventId: "user-commit",
    clientMessageId: "client-1",
    sequence: 3,
  }) : state;
}

function opening(state = start(), text = OPENING): SessionProjection {
  return live(state, {
    type: "text_delta",
    delta: text,
    eventId: "opening-delta",
    messageId: "assistant-opening",
    sequence: 74,
  });
}

function tool(state: SessionProjection, sequence = 79): SessionProjection {
  return live(state, {
    type: "tool_call",
    toolName: "Bash",
    requestId: `tool-${sequence}`,
    eventId: `tool-event-${sequence}`,
    input: { command: "git status --short" },
    sequence,
  });
}

function hydrate(
  state: SessionProjection,
  options: Partial<TranscriptSnapshot> = {},
): SessionProjection {
  const loading = reduceSessionProjection(state, {
    type: "hydrate_started", requestId: "refresh",
  });
  return reduceSessionProjection(loading, {
    type: "hydrate_succeeded",
    requestId: "refresh",
    snapshot: {
      schemaVersion: 2,
      sessionId: "session-1",
      runId: "run-1",
      historyEpoch: "epoch-1",
      asOfSequence: 83,
      entries: [
        {
          id: "user-1", role: "user", text: "hello", sequence: 3,
          clientMessageId: "client-1",
        },
        {
          id: "assistant-opening", role: "assistant", text: OPENING,
          sequence: 83, commitEventId: "opening-commit", turnId: "turn-1",
        },
      ],
      ...options,
    },
  });
}

function kinds(state: SessionProjection): string[] {
  return materializeTranscript(state).map((item) => item.kind);
}

function expectVisibleOpening(state: SessionProjection): void {
  const items = materializeTranscript(state);
  const assistants = items.filter((item) => item.kind === "assistant");
  expect(assistants).toHaveLength(1);
  expect(assistants[0]?.text).toBe(OPENING);
  expect(planNarration(items, true).absorbedNoteIds.has(assistants[0]!.id)).toBe(false);
}

describe("assistant message-start placement", () => {
  it("keeps the first narration above tools emitted before its durable commit", () => {
    let state = tool(tool(opening()), 80);
    expect(kinds(state)).toEqual(["user", "assistant", "tool", "tool"]);
    expectVisibleOpening(state);

    state = live(state, COMMIT);
    expect(kinds(state)).toEqual(["user", "assistant", "tool", "tool"]);
    expectVisibleOpening(state);
    expect(state.overlay.find((entry) => entry.item.kind === "assistant")).toMatchObject({
      layer: "live-committed", messageStartSequence: 74,
      eventId: "opening-commit", sequence: 83, messageId: "assistant-opening",
    });
    expect(state.appliedCursor).toBe(83);
    expect(state.sequenceEventIds[74]).toBe("opening-delta");
    expect(state.sequenceEventIds[83]).toBe("opening-commit");
    expect(state.snapshotCursor).toBeUndefined();
  });

  it("keeps an unsequenced optimistic first user before the same opening", () => {
    const state = live(tool(opening(start(false))), COMMIT);
    expect(kinds(state)).toEqual(["user", "assistant", "tool"]);
    expectVisibleOpening(state);
  });

  it("does not move the beginning when later deltas arrive after a tool", () => {
    let state = live(start(), {
      type: "text_delta", delta: "I will inspect",
      eventId: "first-delta", messageId: "assistant-opening", sequence: 28,
    });
    state = tool(state);
    state = live(state, {
      type: "text_delta", delta: " the project and run the local checks.",
      eventId: "last-delta", messageId: "assistant-opening", sequence: 81,
    });
    expect(kinds(state)).toEqual(["user", "assistant", "tool"]);
    expectVisibleOpening(state);
    expect(state.overlay.find((entry) => entry.item.kind === "assistant")).toMatchObject({
      messageStartSequence: 28, sequence: 81, eventId: "last-delta",
    });
    state = live(state, COMMIT);
    expect(kinds(state)).toEqual(["user", "assistant", "tool"]);
    expect(state.appliedCursor).toBe(83);
  });

  it.each([false, true])("retains placement across hydration with live commit=%s and later refreshes", (committed) => {
    let state = tool(opening(start(), committed ? OPENING : "I will inspect"));
    if (committed) state = live(state, COMMIT);
    state = hydrate(state);
    expect(kinds(state)).toEqual(["user", "assistant", "tool"]);
    expectVisibleOpening(state);
    expect(state.overlay.filter((entry) => entry.item.kind === "assistant")).toHaveLength(0);
    expect(state.canonical.find((entry) => entry.item.kind === "assistant")).toMatchObject({
      messageStartSequence: 74, sequence: 83, eventId: "opening-commit",
    });

    state = hydrate(state, { asOfSequence: 90 });
    expect(kinds(state)).toEqual(["user", "assistant", "tool"]);
    expectVisibleOpening(state);
    expect(state.snapshotCursor).toBe(90);
    expect(state.appliedCursor).toBe(90);
    expect(state.canonical.find((entry) => entry.item.kind === "assistant")?.sequence).toBe(83);

    const replayed = live(opening(state, committed ? OPENING : "I will inspect"), COMMIT);
    expect(replayed).toBe(state);
    expect(replayed.needsResync).toBeUndefined();
  });

  it("keeps the opening above its tools through a preview snapshot and the full text after it", () => {
    const preview = `${OPENING.slice(0, 14)}\n\nFull answer could not be loaded.`;
    let state = hydrate(tool(opening()), {
      entries: [
        { id: "user-1", role: "user", text: "hello", sequence: 3, clientMessageId: "client-1" },
        {
          id: "assistant-opening", role: "assistant", text: preview, textPreview: true,
          sequence: 83, commitEventId: "opening-commit", turnId: "turn-1",
        },
      ],
    });
    expect(kinds(state)).toEqual(["user", "assistant", "tool"]);
    expect(state.canonical.find((entry) => entry.item.kind === "assistant")).toMatchObject({
      messageStartSequence: 74, sequence: 83, textPreview: true,
    });

    state = hydrate(state);
    expect(kinds(state)).toEqual(["user", "assistant", "tool"]);
    expectVisibleOpening(state);
    const assistant = state.canonical.find((entry) => entry.item.kind === "assistant");
    expect(assistant).toMatchObject({ messageStartSequence: 74, sequence: 83 });
    expect(assistant?.textPreview).toBeUndefined();
  });

  it("keeps duplicate commit and delta identities idempotent without accepting changed text", () => {
    const state = live(tool(opening()), COMMIT);
    expect(live(state, COMMIT)).toBe(state);
    expect(opening(state)).toBe(state);
    const conflicting = live(state, {
      ...COMMIT, eventId: "other-commit", sequence: 84, text: "Changed answer",
    });
    expect(conflicting.needsResync?.code).toBe("event_conflict");
    expectVisibleOpening(conflicting);
    expect(kinds(conflicting)).toEqual(["user", "assistant", "tool"]);
  });

  it.each(["runId", "historyEpoch"] as const)("does not reuse placement across a %s reset", (identity) => {
    const state = hydrate(hydrate(live(tool(opening()), COMMIT)), {
      [identity]: "new-identity",
    });
    expect(kinds(state)).toEqual(["user", "assistant"]);
    expect(state.canonical.find((entry) => entry.item.kind === "assistant")?.messageStartSequence).toBeUndefined();
    expect(state.canonical.find((entry) => entry.item.kind === "assistant")?.sequence).toBe(83);
  });

  it("does not lend an opening position to conflicting snapshot text", () => {
    const state = hydrate(live(tool(opening()), COMMIT), {
      entries: [{
        id: "assistant-opening", role: "assistant", text: "Different answer",
        sequence: 85, commitEventId: "other-commit", turnId: "turn-1",
      }],
      asOfSequence: 85,
    });
    expect(state.needsResync?.code).toBe("snapshot_conflict");
    expect(state.canonical[0]?.messageStartSequence).toBeUndefined();
    expect(state.overlay.find((entry) => entry.item.kind === "assistant")?.messageStartSequence).toBe(74);
  });

  it("keeps distinct same-turn segments on their own side of tools", () => {
    let state = live(tool(opening()), COMMIT);
    state = live(state, {
      type: "text_delta", delta: "Checks passed.", sequence: 90,
      eventId: "second-delta", messageId: "assistant-second",
    });
    state = tool(state, 95);
    state = live(state, {
      type: "message_committed", text: "Checks passed.", sequence: 99,
      eventId: "second-commit", messageId: "assistant-second",
    });
    expect(kinds(state)).toEqual(["user", "assistant", "tool", "assistant", "tool"]);
    expect(state.overlay.filter((entry) => entry.item.kind === "assistant")).toMatchObject([
      { messageId: "assistant-opening", messageStartSequence: 74, sequence: 83 },
      { messageId: "assistant-second", messageStartSequence: 90, sequence: 99 },
    ]);
  });

  it("does not invent an earlier start for a commit that was never streamed", () => {
    const state = hydrate(live(tool(start()), COMMIT));
    expect(kinds(state)).toEqual(["user", "tool", "assistant"]);
    expect(state.canonical.find((entry) => entry.item.kind === "assistant")?.messageStartSequence).toBeUndefined();
  });

  it("preserves a sequenced legacy stream when its modern commit supplies identity", () => {
    let state = live(start(), {
      type: "text", delta: OPENING, eventId: "legacy-delta", sequence: 74,
    });
    state = hydrate(live(tool(state), COMMIT));
    expect(kinds(state)).toEqual(["user", "assistant", "tool"]);
    expectVisibleOpening(state);
  });
});
