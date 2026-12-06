/**
 * The chat look has no note over the composer for a turn that ended with no answer (product decision, 2026-11-18:
 * "fix the card never use this generic design"). Its actions sit on the turn's own end line: Retry, and
 * Change model on the newest turn of a Core chat. Without the switch the note stays as it was.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { WireChatTurn } from "../src/shared/chatTurn.js";
import { createRendererState, rendererReducer, type TranscriptItem } from "../src/renderer/src/store.js";
import { FAILED_TEXT_MAX, failedText, TurnEndNotice } from "../src/renderer/src/components/timeline/TurnEndNotice.js";
import type { TurnEnd } from "../src/renderer/src/components/timeline/types.js";
import { Transcript } from "../src/renderer/src/components/Transcript.js";
import { timelineStepTitle } from "../src/renderer/src/components/TimelineWork.js";
import { outsideTurnView, outsideUnansweredUser } from "../src/renderer/src/outsideTurns.js";
import { createSessionProjection, materializeTranscript, reduceSessionProjection } from "../src/renderer/src/sessionProjection.js";
import { normalizeTranscriptV2 } from "../src/main/transcript-snapshot.js";
import type { TranscriptSnapshot } from "../src/shared/types.js";
import { reduceTurnExtras } from "../src/renderer/src/turnExtras.js";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const noop = () => {};
const failed: TurnEnd = { state: "failed", message: "The provider stopped answering.", code: "provider_unavailable", retry: "now", chatUsable: true };

describe("the end line's actions", () => {
  const render = (props: Parameters<typeof TurnEndNotice>[0]) => renderToStaticMarkup(createElement(TurnEndNotice, props));

  it("puts Retry and Change model on a failed turn's line", () => {
    const html = render({ end: failed, retry: noop, changeModel: noop });
    expect(html).toMatch(/^<section class="tl-part tl-end tl-end-failed"/);
    expect(html).toContain(">Retry</button>");
    expect(html).toContain(">Change model</button>");
  });

  it("offers no Retry where Core says retrying will not help", () => {
    const html = render({ end: { ...failed, retry: "never" }, retry: noop, changeModel: noop });
    expect(html).not.toContain(">Retry</button>");
    expect(html).toContain(">Change model</button>");
  });

  it("offers Retry on an interrupted turn only when it left nothing to read", () => {
    const end: TurnEnd = { state: "interrupted", cause: "process_exit", resumable: true };
    expect(render({ end, retry: noop })).not.toContain(">Retry</button>");
    expect(render({ end, retry: noop, unanswered: true })).toContain(">Retry</button>");
  });

  it("reads a CLI's message as one run of sentences, and cuts a long one with its whole text on hover", () => {
    // Gemini CLI's own words for a signed-out start, line break included.
    const consent = "Interactive consent could not be obtained.\nPlease run Gemini CLI in an interactive terminal to authenticate.";
    expect(failedText(consent)).toEqual({ shown: consent.replace("\n", " "), full: consent.replace("\n", " "), cut: false });
    const html = render({ end: { state: "failed", message: consent, retry: "now", chatUsable: true }, retry: noop });
    expect(html).toContain(`<p class="tl-end-message">${consent.replace("\n", " ")}</p>`);
    const long = `${"The provider stopped answering this request. ".repeat(8)}Last line.`;
    const cut = failedText(long);
    expect(cut.cut).toBe(true);
    expect(cut.shown).toHaveLength(FAILED_TEXT_MAX);
    expect(cut.shown.endsWith("…")).toBe(true);
    expect(long.startsWith(cut.shown.slice(0, -1))).toBe(true);
    const shown = render({ end: { ...failed, message: long }, retry: noop });
    expect(shown).toContain(`<p class="tl-end-message" title="${long.trim()}">${cut.shown}`);
    expect(shown).not.toContain("Last line.<");
  });

  it("says No answer for a turn that ended with nothing to read, and nothing for an answered one", () => {
    expect(render({ end: { state: "done" }, retry: noop })).toBe("");
    const html = render({ end: { state: "done" }, retry: noop, changeModel: noop, unanswered: true });
    expect(html).toContain(">No answer</strong>");
    expect(html).toContain(">Retry</button>");
    expect(html).toContain(">Change model</button>");
  });
});

describe("in the chat", () => {
  const user: TranscriptItem = { kind: "user", id: "u1", text: "Deploy it.", delivery: "committed" };
  const errored: TranscriptItem = { kind: "turn-result", id: "r1", ok: false, text: "turn errored", turnId: "turn-1", stopReason: "errored" };
  const empty: TranscriptItem = { kind: "turn-result", id: "r1", ok: true, text: "", turnId: "turn-1", stopReason: "completed" };

  it("puts Continue on the interrupted Core turn's single end line", () => {
    const interruption: TranscriptItem = { kind: "error", id: "abort", text: "The daemon stopped during this turn.", transportInterrupted: true };
    const render = (items: TranscriptItem[], timeline = true, streaming = false) => renderToStaticMarkup(createElement(Transcript, {
      items, streaming, timeline, onContinue: () => true, onRetry: () => true,
    }));
    for (const items of [[user, interruption], [user, interruption, errored]]) {
      const html = render(items);
      expect(html).not.toContain(interruption.text);
      expect(html.match(/aria-label="Turn interrupted"/g)).toHaveLength(1);
      expect(html).toMatch(/aria-label="Turn interrupted">[^]*?>Continue<\/button><\/section>/);
      expect(html.match(/>Continue<\/button>/g)).toHaveLength(1);
      expect(render([...items, { ...user, id: "u2" }])).not.toContain(">Continue</button>");
      expect(render(items, true, true)).not.toContain(">Continue</button>");
      const classic = render(items, false);
      expect(classic).toContain(`<span>${interruption.text}</span><button type="button">Continue</button>`);
      expect(classic).not.toContain("tl-end-interrupted");
    }
    // A restart the turn already recovered from stays in its history. Only its latest interruption can continue.
    const previous = { ...interruption, id: "first-abort", continued: true };
    expect(render([user, previous, errored])).not.toContain(">Continue</button>");
    const twice = render([user, previous, interruption, errored]);
    expect(twice.split(interruption.text)).toHaveLength(2);
    expect(twice).toMatch(/aria-label="Turn interrupted">[^]*?>Continue<\/button><\/section>/);
    const recovered = render([user, previous, empty]);
    expect(recovered).toContain(interruption.text);
    expect(recovered).not.toContain("tl-end-interrupted");
    expect(recovered).not.toContain(">Continue</button>");
  });

  it("offers Continue once when Core stops before the prompt's commit arrives", () => {
    const ids = { sessionId: "s", operationId: "send-1", clientMessageId: "m-1" };
    const submitted = rendererReducer(createRendererState(), {
      type: "promptSubmitted", ...ids, itemId: "u1", content: "Deploy it.", submittedAt: 1,
    });
    const event = { kind: "turn-error" as const, ...ids, turnId: "t1", code: "DAEMON_DISCONNECTED", message: "The daemon stopped during this turn." };
    const stopped = rendererReducer(submitted, { type: "ipc", event, receivedAt: 2 });
    const items = materializeTranscript(stopped.sessions.s!);
    expect(items[0]).toMatchObject({ kind: "user", delivery: "failed", failure: event.message });
    const render = (items: readonly TranscriptItem[]) => renderToStaticMarkup(createElement(Transcript, {
      items, timeline: true, streaming: false, onContinue: () => true, onRetry: () => true,
    }));
    const latest = render(items);
    expect(latest).not.toContain(event.message);
    expect(latest).toContain(">Continue</button></section>");
    expect(latest).not.toContain(">Retry</button>");
    const history = render([...items, { ...user, id: "u2" }]);
    expect(history.split(event.message).length - 1).toBe(1);
    expect(history).not.toContain(">Continue</button>");
  });

  it("retries a failed Core turn from its line, and changes the model on the newest one", () => {
    const html = renderToStaticMarkup(createElement(Transcript, {
      items: [user, errored], streaming: false, timeline: true, unanswered: "u1", onRetry: () => true, onChangeModel: noop,
    }));
    expect(html).toMatch(/class="tl-part tl-end tl-end-failed"[^]*>Retry<\/button><button type="button">Change model<\/button><\/section>/);
    // Not while a turn runs.
    const running = renderToStaticMarkup(createElement(Transcript, {
      items: [user, errored], streaming: true, timeline: true, onRetry: () => true, onChangeModel: noop,
    }));
    expect(running).not.toContain(">Retry</button>");
  });

  it("shows a reopened failed Core turn on one line, with the code Core recorded", () => {
    // Core's transcript of the failed turn: the failure event and the turn's end.
    const words = "deepseek error: proof fixture: this request is refused on purpose [openai_category=unknown]";
    const core = { schemaVersion: 2, sessionId: "s", runId: "run-a", historyEpoch: "epoch-a", asOfSequence: 9,
      messages: [{ messageId: "u1", commitEventId: "e1", role: "user", text: "Reply with ok.", committedSequence: 1, turnId: "turn-1" }],
      turnResults: [{ turnId: "turn-1", committedSequence: 9, outcome: "errored" }],
      events: [{ type: "turn_failed", eventId: "failure-a", committedSequence: 8,
        payload: { turnId: "turn-1", code: "turn_execution_failed", message: words, retryable: true, sessionUsable: true } }] };
    vi.stubEnv("AGENC_DESKTOP_TIMELINE", "1");
    const reopen = (snapshot: TranscriptSnapshot) => materializeTranscript(reduceSessionProjection(
      reduceSessionProjection(createSessionProjection(), { type: "hydrate_started", requestId: "open" }),
      { type: "hydrate_succeeded", requestId: "open", snapshot }));
    const items = reopen(normalizeTranscriptV2("s", core));
    vi.unstubAllEnvs();
    const render = (rows: readonly TranscriptItem[], timeline = true) => renderToStaticMarkup(createElement(Transcript, {
      items: rows, streaming: false, timeline, unanswered: "u1", onRetry: () => true, onChangeModel: noop,
    }));
    const html = render(items);
    expect(html.split(words).length - 1).toBe(1);
    expect(html).toContain(`<p class="tl-end-message">${words}<span class="tl-muted"> (turn_execution_failed)</span></p>`);
    expect(html).not.toContain('class="notice-line err"');
    expect(html).toMatch(/class="tl-part tl-end tl-end-failed"[^]*>Retry<\/button><button type="button">Change model<\/button><\/section>/);
    // Without the switch the reopened turn reads as before: Core's words on their own line, no code.
    const classic = render(reopen(normalizeTranscriptV2("s", core)), false);
    expect(classic).toContain(`class="notice-line err">⨯ ${words}</div>`);
    expect(classic).not.toContain("turn_execution_failed");
  });

  it("says a refused send once and keeps its reason after the next prompt", () => {
    const ids = { sessionId: "s", operationId: "send-1", clientMessageId: "m-1" };
    const event = { kind: "turn-error" as const, ...ids, code: "PROMPT_FAILED", retryable: true, message: "Daily quota exceeded." };
    const submitted = rendererReducer(createRendererState(), {
      type: "promptSubmitted", ...ids, itemId: "u1", content: "Deploy it.", submittedAt: 1,
    });
    const refused = rendererReducer(submitted, { type: "ipc", event, receivedAt: 2 });
    const items = materializeTranscript(refused.sessions.s!);
    const extras = reduceTurnExtras({}, event, 2).s;
    const render = (items: readonly TranscriptItem[], timeline = true) => renderToStaticMarkup(createElement(Transcript, {
      items, timelineExtras: extras, timeline, streaming: false, onRetry: () => true,
    }));
    // The live projection marks the optimistic prompt failed and appends its error. A committed prompt has only the error.
    for (const rows of [items, items.map(item => item.kind === "user" ? { ...item, delivery: "committed" as const } : item)]) {
      const html = render(rows);
      expect(html.split(event.message).length - 1).toBe(1);
      expect(html).toContain(`<strong>Failed</strong><p class="tl-end-message">${event.message}`);
      expect(html.match(/>Retry<\/button>/g)).toHaveLength(1);
      expect(html).not.toContain('class="notice-line err"');
      const history = render([...rows, { ...user, id: "u2", operationId: "send-2" }]);
      expect(history.split(event.message).length - 1).toBe(1);
      expect(history).not.toContain(">Failed</strong>");
      expect(history).toContain(rows[0]?.kind === "user" && rows[0].delivery === "failed" ? 'class="msg-send-failed"' : 'class="notice-line err"');
    }
    const unrelated: TranscriptItem = { kind: "error", id: "other", operationId: "another-send", text: event.message };
    expect(render([...items, unrelated]).split(event.message).length - 1).toBe(2);
    const classic = render(items, false);
    expect(classic).toContain('class="msg-send-failed"');
    expect(classic).toContain('class="notice-line err"');
  });

  it("says No answer with Retry on a Core turn that ended with nothing to read", () => {
    const html = renderToStaticMarkup(createElement(Transcript, {
      items: [user, empty], streaming: false, timeline: true, unanswered: "u1", onRetry: () => true, onChangeModel: noop,
    }));
    expect(html).toContain('aria-label="Turn ended with no answer"><strong>No answer</strong><button type="button">Retry</button><button type="button">Change model</button>');
    // Only the turn SessionView named.
    const answered = renderToStaticMarkup(createElement(Transcript, {
      items: [user, empty], streaming: false, timeline: true, onRetry: () => true, onChangeModel: noop,
    }));
    expect(answered).not.toContain("No answer");
  });

  it("retries an outside agent's failed turn from its line, and offers no Change model there", () => {
    const turn: WireChatTurn = {
      id: "ot1", source: "outside", agent: { kind: "claude-code" }, startedAt: 1, endedAt: 2, usage: { mark: "missing" },
      end: { state: "failed", message: "Claude Code exited before it answered.", code: "process_exit", retry: "now", chatUsable: true },
      parts: [{ type: "message", id: "user-o1", role: "user", text: "Deploy it.", final: true }],
    };
    const view = outsideTurnView([turn], false, timelineStepTitle);
    const unanswered = outsideUnansweredUser(view);
    expect(unanswered?.id).toBe("user-o1");
    const html = renderToStaticMarkup(createElement(Transcript, {
      items: view.items, timelineTurns: view.turns, streaming: false, timeline: true, unanswered: unanswered!.id, onRetry: () => true,
      onChangeModel: noop,
    }));
    expect(html).toContain("Claude Code exited before it answered.");
    expect(html).toMatch(/class="tl-part tl-end tl-end-failed"[^]*>Retry<\/button><\/section>/);
    expect(html).not.toContain("Change model");
  });
});

describe("the note over the composer", () => {
  function stubWindow(timeline: boolean): void {
    const store = { getItem: () => null, setItem() {}, removeItem() {} };
    vi.stubGlobal("window", {
      agenc: { timeline, platform: "darwin", onEvent: () => () => {} },
      location: { search: "", href: "http://localhost/" },
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      localStorage: store, addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout,
    });
    vi.stubGlobal("localStorage", store);
  }
  const items: TranscriptItem[] = [
    { kind: "user", id: "u1", text: "Deploy it.", delivery: "committed" },
    { kind: "turn-result", id: "r1", ok: false, text: "turn errored", turnId: "turn-1", stopReason: "errored" },
  ];
  async function view(): Promise<string> {
    const { SessionView } = await import("../src/renderer/src/components/SessionView.js");
    return renderToStaticMarkup(createElement(SessionView as never, {
      session: { sessionId: "s", cwd: "/w/project" }, items, running: false, model: "claude sonnet 5", daemonOffline: false, queued: [],
      onQueueSteer: noop, onQueueEdit: noop, onQueueRemove: noop, onQueueSideChat: noop, onQueueDisable: noop, onQueueReorder: noop,
      onSend: () => true, onRetry: () => true, onStop: noop, onOpenModelPicker: noop,
    } as never));
  }

  it("is gone with the look: the failed line holds Retry and Change model", async () => {
    stubWindow(true);
    const html = await view();
    expect(html).not.toContain("empty-turn-note");
    expect(html).not.toContain("ended with no answer");
    expect(html).toMatch(/class="tl-part tl-end tl-end-failed"[^]*>Retry<\/button><button type="button">Change model<\/button><\/section>/);
  });

  it("stays as it was without the switch", async () => {
    stubWindow(false);
    const html = await view();
    expect(html).toContain('<div class="empty-turn-note"><span>The turn ended with no answer, and the daemon gave no reason.</span>');
    expect(html).toContain(">Switch model</button>");
    expect(html).not.toContain("tl-end");
  });
});
