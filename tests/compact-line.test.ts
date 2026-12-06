/**
 * Compact (the chat look): a Core turn that failed because the conversation no longer fits
 * (Core's turn_failed code compact_failed) offers Compact on its line where Core advertised
 * session.compact, and the composer's "/" lists compact there. Compact runs the method, then
 * Retry. With an older Core there is no button and no entry.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CompactSessionResult, IpcEvent, TranscriptSnapshot } from "../src/shared/types.js";
import type { TranscriptItem } from "../src/renderer/src/store.js";
import { TurnEndNotice } from "../src/renderer/src/components/timeline/TurnEndNotice.js";
import type { TurnEnd } from "../src/renderer/src/components/timeline/types.js";
import { Transcript } from "../src/renderer/src/components/Transcript.js";
import { reduceTurnExtras } from "../src/renderer/src/turnExtras.js";
import { turnEndOf } from "../src/renderer/src/turnModel.js";
import { composerDesktopCommands, runComposerAction, type ComposerAction } from "../src/renderer/src/composerMentions.js";
import { compactNotice, compactThenRetry } from "../src/renderer/src/compactChat.js";
import { normalizeTranscriptV2 } from "../src/main/transcript-snapshot.js";
import { inspectTurnNotification, toUiTurnEventFromNotification } from "../src/main/turn-notification.js";
import { COMPACT_ACTION_CAPABILITY, compactSupported, timelineClientCapabilities } from "../src/main/timelineCaps.js";

afterEach(() => vi.unstubAllEnvs());

const noop = () => {};
const tooLarge = "The conversation is too large for the next reply.";
const contextFull: TurnEnd = { state: "failed", message: tooLarge, retry: "now", chatUsable: true, contextFull: true };
const compact = async () => ({ ok: true as const });

describe("the failed line", () => {
  const render = (props: Parameters<typeof TurnEndNotice>[0]) => renderToStaticMarkup(createElement(TurnEndNotice, props));

  it("offers Compact before Retry when the conversation no longer fits and Core can compact", () => {
    const html = render({ end: contextFull, retry: noop, changeModel: noop, compact });
    expect(html).toContain(`<strong>Failed</strong><p class="tl-end-message">${tooLarge}</p>`);
    expect(html).toContain('<button type="button">Compact</button><button type="button">Retry</button><button type="button">Change model</button>');
    // A retry alone fails the same way until the chat is compacted.
    expect(html).toContain('<p class="tl-muted">You can keep using this chat.</p>');
  });

  it("offers no Compact with an older Core, or for another failure", () => {
    const older = render({ end: contextFull, retry: noop, changeModel: noop });
    expect(older).not.toContain(">Compact</button>");
    expect(older).toContain('<p class="tl-muted">You can retry now. You can keep using this chat.</p>');
    const other: TurnEnd = { state: "failed", message: "The provider stopped answering.", retry: "now", chatUsable: true };
    expect(render({ end: other, retry: noop, compact })).not.toContain(">Compact</button>");
  });
});

/** A turn that finished before the one that failed: something Compact can shrink. */
const answered: readonly TranscriptItem[] = [
  { kind: "user", id: "u0", text: "List the files in this repository.", delivery: "committed" },
  { kind: "assistant", id: "a0", text: "There are 412 files.", turnId: "turn-0" },
  { kind: "turn-result", id: "r0", ok: true, text: "turn complete", turnId: "turn-0", stopReason: "completed" },
];

describe("in a Core chat", () => {
  const user: TranscriptItem = { kind: "user", id: "u1", text: "Read every file and summarize the repository.", delivery: "committed" };
  const errored: TranscriptItem = { kind: "turn-result", id: "r1", ok: false, text: "turn errored", turnId: "turn-1", stopReason: "errored" };
  const failure: IpcEvent = {
    kind: "turn-event", sessionId: "s", turnId: "turn-1",
    event: { type: "stream_failed", reason: tooLarge, code: "compact_failed" },
  };
  const extras = reduceTurnExtras({}, failure, 2).s;
  const render = (extra: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(Transcript, {
    items: [...answered, user, errored], timelineExtras: extras, timeline: true, streaming: false, onRetry: () => true, onChangeModel: noop, ...extra,
  }));

  it("puts Compact on the newest turn's line only where Core advertised session.compact", () => {
    expect(render({ onCompact: async (): Promise<CompactSessionResult> => ({ ok: true }) }))
      .toMatch(/class="tl-part tl-end tl-end-failed"[^]*>Compact<\/button><button type="button">Retry<\/button>/);
    expect(render()).not.toContain(">Compact</button>");
    expect(render({ onCompact: async () => ({ ok: true }), streaming: true })).not.toContain(">Compact</button>");
  });

  it("offers no Compact for another failure of a chat that can compact", () => {
    const other = reduceTurnExtras({}, { ...failure, event: { type: "stream_failed", reason: "Rate limited.", code: "turn_execution_failed" } }, 2).s;
    expect(render({ timelineExtras: other, onCompact: async () => ({ ok: true }) })).not.toContain(">Compact</button>");
  });

  it("compacts, then retries the message, and retries nothing Core did not compact", async () => {
    const retry = vi.fn();
    const ok = vi.fn(async (): Promise<CompactSessionResult> => ({ ok: true, tokensBefore: 118_400, tokensAfter: 9_216 }));
    await expect(compactThenRetry(ok, retry)()).resolves.toEqual({ ok: true });
    expect(ok).toHaveBeenCalledOnce();
    expect(retry).toHaveBeenCalledOnce();
    expect(ok.mock.invocationCallOrder[0]!).toBeLessThan(retry.mock.invocationCallOrder[0]!);
    retry.mockClear();
    const refused = async (): Promise<CompactSessionResult> => ({ ok: false, code: "TURN_IN_PROGRESS", message: "Cannot compact right now: a turn is running. Wait for it to finish, then compact." });
    await expect(compactThenRetry(refused, retry)()).resolves.toEqual({ ok: false, message: "Cannot compact right now: a turn is running. Wait for it to finish, then compact." });
    expect(retry).not.toHaveBeenCalled();
    // A turn Core went on with by itself has no message to send again: Compact only compacts.
    await expect(compactThenRetry(ok)()).resolves.toEqual({ ok: true });
  });

  it("offers Compact without a message to retry, on a turn Core went on with by itself", () => {
    const html = renderToStaticMarkup(createElement(Transcript, {
      items: [...answered, errored], timelineExtras: extras, timeline: true, streaming: false, onRetry: () => true, onChangeModel: noop,
      onCompact: async (): Promise<CompactSessionResult> => ({ ok: true }),
    }));
    expect(html).toContain(">Compact</button>");
    expect(html).not.toContain(">Retry</button>");
  });
});

describe("Compact is offered only where it can help: after an earlier finished turn", () => {
  const huge: TranscriptItem = { kind: "user", id: "u1", text: "Summarize this log: ...", delivery: "committed" };
  const errored: TranscriptItem = { kind: "turn-result", id: "r1", ok: false, text: "turn errored", turnId: "turn-1", stopReason: "errored" };
  const extras = reduceTurnExtras({}, { kind: "turn-event", sessionId: "s", turnId: "turn-1",
    event: { type: "stream_failed", reason: tooLarge, code: "compact_failed" } }, 2).s;
  const render = (items: readonly TranscriptItem[]) => renderToStaticMarkup(createElement(Transcript, {
    items, timelineExtras: extras, timeline: true, streaming: false, onRetry: () => true, onChangeModel: noop,
    onCompact: async (): Promise<CompactSessionResult> => ({ ok: true }),
  }));
  /** The buttons of the newest failed turn's own line. */
  const buttons = (html: string) => {
    const line = [...html.matchAll(/<section class="tl-part tl-end tl-end-failed"[^>]*>([^]*?)<\/section>/g)].at(-1)?.[1] ?? "";
    return [...line.matchAll(/<button type="button">([^<]+)<\/button>/g)].map(match => match[1]);
  };

  it("hides Compact on a chat's first turn; Retry and Change model stay", () => {
    const html = render([huge, errored]);
    expect(html).toContain(`<strong>Failed</strong><p class="tl-end-message">${tooLarge}</p>`);
    expect(buttons(html)).toEqual(["Retry", "Change model"]);
  });

  it("offers it once an earlier turn finished", () => {
    expect(buttons(render([...answered, huge, errored]))).toEqual(["Compact", "Retry", "Change model"]);
  });

  it("an earlier turn that failed too leaves nothing to shrink", () => {
    const first: readonly TranscriptItem[] = [
      { kind: "user", id: "u0", text: "Summarize this log: ...", delivery: "committed" },
      { kind: "error", id: "e0", text: tooLarge, turnId: "turn-0" },
      { kind: "turn-result", id: "r0", ok: false, text: "turn errored", turnId: "turn-0", stopReason: "errored" },
    ];
    expect(buttons(render([...first, huge, errored]))).not.toContain("Compact");
  });

  it("an earlier turn the person stopped after an answer began counts; a rollback line is not a compaction", () => {
    const stopped: readonly TranscriptItem[] = [
      { kind: "user", id: "u0", text: "List the files in this repository.", delivery: "committed" },
      { kind: "assistant", id: "a0", text: "There are", turnId: "turn-0" },
      { kind: "turn-result", id: "r0", ok: false, text: "turn interrupted", turnId: "turn-0", stopReason: "stopped" },
    ];
    expect(buttons(render([...stopped, huge, errored]))).toEqual(["Compact", "Retry", "Change model"]);
    const rollback: TranscriptItem = { kind: "status", id: "compaction-reset-2", text: "Compaction rolled back. The full history is back." };
    expect(buttons(render([...answered, rollback, huge, errored]))).toEqual(["Compact", "Retry", "Change model"]);
  });

  it("counts only turns since the last compaction line: what came before is already compacted", () => {
    const line: TranscriptItem = { kind: "status", id: "compaction-reset-1", text: "Context compacted. The daemon summarized older messages to make room; the agent continues from that summary." };
    expect(buttons(render([...answered, line, huge, errored]))).toEqual(["Retry", "Change model"]);
    const later: readonly TranscriptItem[] = [
      { kind: "user", id: "u2", text: "Why do bridges sag?", delivery: "committed" },
      { kind: "assistant", id: "a2", text: "The cable takes the load.", turnId: "turn-2" },
      { kind: "turn-result", id: "r2", ok: true, text: "turn complete", turnId: "turn-2", stopReason: "completed" },
    ];
    const retried: TranscriptItem = { kind: "turn-result", id: "r3", ok: false, text: "turn errored", turnId: "turn-1", stopReason: "errored" };
    expect(buttons(render([...answered, line, ...later, huge, retried]))).toEqual(["Compact", "Retry", "Change model"]);
  });
});

describe("Core's code reaches the line", () => {
  const notification = { jsonrpc: "2.0", method: "event.session_event", params: { sessionId: "s", event: {
    type: "turn_failed", id: "e1", payload: { turnId: "turn-1", code: "compact_failed", message: tooLarge },
  } } };

  it("live: the chat look keeps turn_failed's code beside its words; without the switch nothing changes", () => {
    const raw = inspectTurnNotification(notification);
    expect(toUiTurnEventFromNotification(raw, null, { timeline: true })).toMatchObject({ type: "stream_failed", reason: tooLarge, code: "compact_failed" });
    expect(toUiTurnEventFromNotification(raw, null, { timeline: false })).not.toHaveProperty("code");
  });

  it("reopened: the transcript's failure keeps the code with the switch on, and the turn reads context-full", () => {
    const result = { schemaVersion: 2, sessionId: "s", runId: "run-a", historyEpoch: "epoch-a", asOfSequence: 7, messages: [], events: [
      { type: "turn_failed", eventId: "failure-a", committedSequence: 7, payload: { turnId: "turn-1", code: "compact_failed", message: tooLarge } },
    ] };
    vi.stubEnv("AGENC_DESKTOP_TIMELINE", "1");
    const on: TranscriptSnapshot = normalizeTranscriptV2("s", result);
    expect(on.turnFailures).toEqual([{ turnId: "turn-1", eventId: "failure-a", committedSequence: 7, reason: tooLarge, code: "compact_failed" }]);
    vi.stubEnv("AGENC_DESKTOP_TIMELINE", "");
    expect(normalizeTranscriptV2("s", result).turnFailures).toEqual([{ turnId: "turn-1", eventId: "failure-a", committedSequence: 7, reason: tooLarge }]);
    const reopened: TranscriptItem = { kind: "error", id: "turn-failure-failure-a", text: tooLarge, failureCode: "compact_failed" };
    const errored: TranscriptItem = { kind: "turn-result", id: "r1", ok: false, text: "turn errored", turnId: "turn-1", stopReason: "errored" };
    expect(turnEndOf([reopened], errored as Extract<TranscriptItem, { kind: "turn-result" }>, undefined)).toMatchObject({ state: "failed", contextFull: true });
    expect(turnEndOf([{ ...reopened, failureCode: "turn_execution_failed" }], errored as Extract<TranscriptItem, { kind: "turn-result" }>, undefined))
      .not.toHaveProperty("contextFull");
  });
});

describe("the composer's \"/\"", () => {
  it("lists compact only for a Core chat whose Core advertised it, and not while a turn runs", () => {
    const slugs = (options: Parameters<typeof composerDesktopCommands>[0]) => composerDesktopCommands(options).map(item => item.slug);
    expect(slugs({ model: true, stop: false, compact: true })).toEqual(["model", "compact", "attach"]);
    expect(composerDesktopCommands({ model: true, stop: false, compact: true })[1]).toMatchObject({ kind: "command", action: "compact" });
    expect(slugs({ model: true, stop: false })).toEqual(["model", "attach"]);
    expect(slugs({ model: true, stop: false, compact: false })).toEqual(["model", "attach"]);
  });

  it("runs compact, picked or typed whole, and never Stop in its place", () => {
    for (const action of ["model", "attach", "stop", "compact"] as const) {
      const ran: ComposerAction[] = [];
      runComposerAction(action, { model: () => ran.push("model"), attach: () => ran.push("attach"),
        stop: () => ran.push("stop"), compact: () => ran.push("compact") });
      expect(ran).toEqual([action]);
    }
    // What the composer finds for "/compact" typed whole and sent.
    expect(composerDesktopCommands({ model: true, stop: false, compact: true }).find(item => item.action && "/compact" === `/${item.slug}`)?.action)
      .toBe("compact");
  });

  it("says what Compact did in the chat's notice", () => {
    expect(compactNotice("s", { ok: true, tokensBefore: 118_400, tokensAfter: 9_216 }))
      .toEqual({ tone: "info", text: "Compacted from 118.4k to 9.2k tokens.", sessionId: "s" });
    expect(compactNotice("s", { ok: false, code: "MESSAGE_NOT_FOUND", message: "Nothing to compact yet." }))
      .toEqual({ tone: "error", text: "Nothing to compact yet.", sessionId: "s" });
  });
});

describe("negotiation", () => {
  it("tells Core the chat look offers Compact, and reads session.compact from daemon.methods", () => {
    expect(timelineClientCapabilities(true)).toMatchObject({ [COMPACT_ACTION_CAPABILITY]: true });
    expect(timelineClientCapabilities(false)).toEqual({});
    expect(compactSupported({ "daemon.methods": { "session.compact": true } }, true)).toBe(true);
    expect(compactSupported({ "daemon.methods": { "session.compact": true } }, false)).toBe(false);
    expect(compactSupported({ "daemon.methods": {} }, true)).toBe(false);
    expect(compactSupported(undefined, true)).toBe(false);
  });
});
