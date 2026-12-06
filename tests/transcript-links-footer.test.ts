import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Transcript, assistantTextForTurn, linkTargetsFrom } from "../src/renderer/src/components/Transcript.js";
import { linkTargetKey } from "../src/renderer/src/components/LinkCard.js";
import { createSessionProjection, materializeTranscript, reduceSessionProjection, type TranscriptItem } from "../src/renderer/src/sessionProjection.js";

// Synthetic fixtures only. No owner transcripts are embedded here.
const url = "http://127.0.0.1:5174";
const render = (items: readonly TranscriptItem[]): string => renderToStaticMarkup(
  createElement(Transcript, { items, streaming: false, linkPreviews: false }),
);
const answer = (id: string, text: string, turnId?: string): TranscriptItem => ({ kind: "assistant", id, text, turnId });
const result = (id: string, durationMs: number, turnId?: string): Extract<TranscriptItem, { kind: "turn-result" }> => ({
  kind: "turn-result", id, turnId, ok: true, text: "turn complete", durationMs,
});

describe("transcript link cards", () => {
  it("collapses repeated markdown, bare and root-slash URLs within a message", () => {
    const text = `[Play](${url}/) then ${url} and ${url}/.`;
    expect(linkTargetsFrom(text)).toEqual([`${url}/`]);
    expect(render([answer("one", text)]).match(/class="link-card"/g)).toHaveLength(1);
  });

  it("does not repeat a visible card in a continuation without a user message", () => {
    const html = render([
      answer("one", `First answer: ${url}`, "turn-1"), result("r1", 917_000, "turn-1"),
      answer("two", `Follow-up: [Play again](${url}/)`, "turn-2"), result("r2", 49_000, "turn-2"),
    ]);
    expect(html.match(/class="link-card"/g)).toHaveLength(1);
    expect(html).toContain("Follow-up:");
    expect(html.indexOf('class="link-card"')).toBeLessThan(html.indexOf("15m 17s"));
  });

  it("normalizes host case and default ports, preserving distinct destinations", () => {
    expect(linkTargetKey("HTTP://EXAMPLE.COM:80")).toBe(linkTargetKey("http://example.com/"));
    for (const target of [`${url}/game`, `${url}/game/`, `${url}/?level=1`, `${url}/#help`, "https://127.0.0.1:5174/"]) {
      expect(linkTargetKey(target)).not.toBe(linkTargetKey(url));
    }
    expect(linkTargetKey(`${url}/game`)).not.toBe(linkTargetKey(`${url}/game/`));
    expect(linkTargetsFrom(`${url} ${url}/ https://example.com https://other.example`)).toEqual([
      url, "https://example.com", "https://other.example",
    ]);
    expect(linkTargetsFrom(`${url}/?level=1 ${url}/?level=2 ${url}/#help`)).toHaveLength(3);
  });

  it("does not let protected code consume a later visible card", () => {
    const html = render([
      answer("code", `\`\`\`text\n${url}\n\`\`\``),
      answer("visible", `Open ${url}/`),
    ]);
    expect(html.match(/class="link-card"/g)).toHaveLength(1);
    expect(html.indexOf('class="link-card"')).toBeGreaterThan(html.indexOf('data-item-id="visible"'));
  });
});

describe("transcript turn footers", () => {
  it.each([undefined, 10])("closes a turn after late unsequenced text with initial sequence %s", (sequence) => {
    let state = reduceSessionProjection(createSessionProjection(), {
      type: "live_event", receivedAt: 1000,
      envelope: { operationId: "op-1", turnId: "turn-1", event: {
        type: "message_committed", messageId: "first", text: "First answer.",
        ...(sequence !== undefined ? { sequence, eventId: "first-commit" } : {}),
      } },
    });
    state = reduceSessionProjection(state, {
      type: "turn_result", operationId: "op-1", turnId: "turn-1", receivedAt: 6000,
      result: { stopReason: "completed", exitCode: 0, finalMessage: "First answer." },
    });
    state = reduceSessionProjection(state, {
      type: "live_event", receivedAt: 7000,
      envelope: { turnId: "turn-1", event: {
        type: "text_delta", messageId: "late", delta: "Late verification.",
      } },
    });
    state = reduceSessionProjection(state, {
      type: "live_event", receivedAt: 8000,
      envelope: { turnId: "turn-2", event: {
        type: "text_delta", messageId: "next", delta: "Follow-up fix.",
      } },
    });
    const items = materializeTranscript(state);
    expect(items.map(item => item.kind)).toEqual(["assistant", "assistant", "turn-result", "assistant"]);
    expect(assistantTextForTurn(items, 2)).toBe("First answer.\n\nLate verification.");
    const html = render(items);
    const order = ["First answer.", "Late verification.", "5s", "Follow-up fix."];
    for (let i = 0; i < order.length; i += 1) {
      expect(html).toContain(order[i]);
      if (i > 0) expect(html.indexOf(order[i]!)).toBeGreaterThan(html.indexOf(order[i - 1]!));
    }
    expect(html.match(/class="msg-done"/g)).toHaveLength(1);
    expect(html.match(/title="Copy the response"/g)).toHaveLength(1);
  });

  it("renders each projected footer after its own text, including late same-turn content", () => {
    const items = materializeTranscript(createSessionProjection({
      canonical: [
        { layer: "canonical", item: answer("a1", "First answer."), sequence: 10, turnId: "turn-1" },
        { layer: "canonical", item: answer("a1-late", "Late verification."), sequence: 20, turnId: "turn-1" },
        { layer: "canonical", item: answer("a2", "Follow-up fix."), sequence: 30, turnId: "turn-2" },
      ],
      overlay: [
        { layer: "ephemeral", item: { ...result("r1", 917_000), usage: { inputTokens: 100, outputTokens: 13_755, totalTokens: 13_855, costUsd: 0 } }, orderAfterSequence: 10, turnId: "turn-1" },
        { layer: "ephemeral", item: result("r2", 49_000), orderAfterSequence: 30, turnId: "turn-2" },
      ],
    }));
    expect(items.map(item => item.id)).toEqual(["a1", "a1-late", "r1", "a2", "r2"]);
    expect(items[0]).toMatchObject({ turnId: "turn-1" });
    expect(items[3]).toMatchObject({ turnId: "turn-2" });
    const html = render(items);
    const order = ["First answer.", "Late verification.", "15m 17s", "15 tok/s", "Follow-up fix.", "49s"];
    for (let i = 0; i < order.length; i += 1) {
      expect(html).toContain(order[i]);
      if (i > 0) expect(html.indexOf(order[i]!)).toBeGreaterThan(html.indexOf(order[i - 1]!));
    }
    expect(html.match(/class="msg-done"/g)).toHaveLength(2);
    expect(html.match(/title="Copy the response"/g)).toHaveLength(2);
    // These are the exact strings supplied to each footer's CopyButton.
    expect(assistantTextForTurn(items, 2)).toBe("First answer.\n\nLate verification.");
    expect(assistantTextForTurn(items, 4)).toBe("Follow-up fix.");
  });

  it("keeps legacy untagged turns separated and does not copy an older answer for an empty turn", () => {
    const items = [answer("a1", "First."), result("r1", 1000), answer("a2", "Second."), result("r2", 2000), result("empty", 3000)];
    expect(assistantTextForTurn(items, 1)).toBe("First.");
    expect(assistantTextForTurn(items, 3)).toBe("Second.");
    expect(assistantTextForTurn(items, 4)).toBe("");
    const html = render(items);
    expect(html.indexOf("1s")).toBeLessThan(html.indexOf("Second."));
    expect(html.match(/title="Copy the response"/g)).toHaveLength(2);
  });

  it("stops copy at user and known turn boundaries even without an older result", () => {
    expect(assistantTextForTurn([answer("old", "Older turn", "old"), result("new", 1000, "new")], 1)).toBe("");
    expect(assistantTextForTurn([
      answer("old", "Older turn"), { kind: "user", id: "u", text: "Next task" }, result("new", 1000),
    ], 2)).toBe("");
  });
});

it("copies a completed answer after stop, reconnect and resume under a new operation for the same turn", () => {
  let state = reduceSessionProjection(createSessionProjection(), {
    type: "live_event", receivedAt: 1000,
    envelope: { operationId: "op-stopped", turnId: "turn-resumed", event: {
      type: "message_committed", messageId: "answer", text: "Resumed answer.",
    } },
  });
  state = reduceSessionProjection(state, {
    type: "turn_result", operationId: "op-stopped", turnId: "turn-resumed", receivedAt: 2000,
    result: { stopReason: "stopped", exitCode: 130, finalMessage: "" },
  });
  state = reduceSessionProjection(state, { type: "connection_invalidated" });
  state = reduceSessionProjection(state, { type: "turn_state", activeTurn: {
    sessionId: "session-resumed", operationId: "daemon-turn:op-reconnected", turnId: "turn-resumed",
    phase: "streaming", startedAt: new Date(2500).toISOString(),
    permissionRequestIds: [], elicitationRequestIds: [],
  } });
  state = reduceSessionProjection(state, {
    type: "turn_result", operationId: "daemon-turn:op-reconnected", turnId: "turn-resumed", receivedAt: 3000,
    result: { stopReason: "completed", exitCode: 0, finalMessage: "Resumed answer." },
  });
  const items = materializeTranscript(state);
  const last = items.findLastIndex(item => item.kind === "turn-result");
  expect(assistantTextForTurn(items, last)).toContain("Resumed answer.");
  expect(render(items)).toContain('title="Copy the response"');
});
