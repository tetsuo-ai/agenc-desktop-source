/**
 * The composer's "/" compact (the chat look) follows the failed line's rule
 * (compactCanHelp): it is offered only after a turn since the last compaction
 * line finished with words or steps of the agent's. On a chat's first turn
 * Core can only answer "Nothing to compact yet", so there is no entry.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { TranscriptItem } from "../src/renderer/src/store.js";
import { compactCommandCanHelp } from "../src/renderer/src/compactChat.js";
import { buildChatTurns } from "../src/renderer/src/turnModel.js";

/** Counts the turn model's builds: the "/" check must not build every turn on each render of an idle chat. */
vi.mock("../src/renderer/src/turnModel.js", async (original) => {
  const real = await original<typeof import("../src/renderer/src/turnModel.js")>();
  return { ...real, buildChatTurns: vi.fn(real.buildChatTurns) };
});

/** What SessionView hands the composer: its "/" compact, or nothing. */
const composerProps = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock("../src/renderer/src/components/Composer.js", async (original) => ({
  ...await original<typeof import("../src/renderer/src/components/Composer.js")>(),
  Composer: (props: Record<string, unknown>) => { composerProps.push(props); return null; },
}));

afterEach(() => { vi.unstubAllGlobals(); composerProps.length = 0; });

const tooLarge = "The conversation is too large for the next reply.";
const answered: readonly TranscriptItem[] = [
  { kind: "user", id: "u0", text: "List the files in this repository.", delivery: "committed" },
  { kind: "assistant", id: "a0", text: "There are 412 files.", turnId: "turn-0" },
  { kind: "turn-result", id: "r0", ok: true, text: "turn complete", turnId: "turn-0", stopReason: "completed" },
];
const firstFailed: readonly TranscriptItem[] = [
  { kind: "user", id: "u1", text: "Summarize this log: ...", delivery: "committed" },
  { kind: "error", id: "e1", text: tooLarge, turnId: "turn-1" },
  { kind: "turn-result", id: "r1", ok: false, text: "turn errored", turnId: "turn-1", stopReason: "errored" },
];
const line: TranscriptItem = { kind: "status", id: "compaction-reset-1",
  text: "Context compacted. The daemon summarized older messages to make room; the agent continues from that summary." };
const later: readonly TranscriptItem[] = [
  { kind: "user", id: "u2", text: "Why do bridges sag?", delivery: "committed" },
  { kind: "assistant", id: "a2", text: "The cable takes the load.", turnId: "turn-2" },
  { kind: "turn-result", id: "r2", ok: true, text: "turn complete", turnId: "turn-2", stopReason: "completed" },
];

describe("the rule", () => {
  it("no entry on a new chat, or after a first turn that left nothing to shrink", () => {
    expect(compactCommandCanHelp([])).toBe(false);
    expect(compactCommandCanHelp(firstFailed)).toBe(false);
  });

  it("an entry once a turn finished with the agent's words, a stopped one included", () => {
    expect(compactCommandCanHelp(answered)).toBe(true);
    expect(compactCommandCanHelp([...answered, ...firstFailed])).toBe(true);
    expect(compactCommandCanHelp([
      { kind: "user", id: "u0", text: "List the files in this repository.", delivery: "committed" },
      { kind: "assistant", id: "a0", text: "There are", turnId: "turn-0" },
      { kind: "turn-result", id: "r0", ok: false, text: "turn interrupted", turnId: "turn-0", stopReason: "stopped" },
    ])).toBe(true);
  });

  it("builds the turns once per state of the chat, however often it is asked", () => {
    const items = [...answered, ...firstFailed];
    vi.mocked(buildChatTurns).mockClear();
    for (let render = 0; render < 5; render += 1) expect(compactCommandCanHelp(items)).toBe(true);
    expect(buildChatTurns).toHaveBeenCalledTimes(1);
    // A new state of the chat (the store hands out a new array) is asked about again.
    expect(compactCommandCanHelp([...items, line])).toBe(false);
    expect(buildChatTurns).toHaveBeenCalledTimes(2);
  });

  it("counts only turns since the last compaction line; a rollback line is not one", () => {
    expect(compactCommandCanHelp([...answered, line])).toBe(false);
    expect(compactCommandCanHelp([...answered, line, ...firstFailed])).toBe(false);
    expect(compactCommandCanHelp([...answered, line, ...later])).toBe(true);
    const rollback: TranscriptItem = { kind: "status", id: "compaction-reset-2", text: "Compaction rolled back. The full history is back." };
    expect(compactCommandCanHelp([...answered, rollback])).toBe(true);
  });
});

describe("the chat hands the composer its \"/\" compact", () => {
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
  const noop = () => {};
  async function compactEntry(items: readonly TranscriptItem[], running = false): Promise<boolean> {
    const { SessionView } = await import("../src/renderer/src/components/SessionView.js");
    composerProps.length = 0;
    renderToStaticMarkup(createElement(SessionView as never, {
      session: { sessionId: "s", cwd: "/w/project" }, items, running, model: "deepseek v4.1 flash", daemonOffline: false, queued: [],
      onQueueSteer: noop, onQueueEdit: noop, onQueueRemove: noop, onQueueSideChat: noop, onQueueDisable: noop, onQueueReorder: noop,
      onSend: () => true, onRetry: () => true, onStop: noop, onOpenModelPicker: noop,
      onCompact: async () => ({ ok: true }), onCompactCommand: noop,
    } as never));
    expect(composerProps.length).toBeGreaterThan(0);
    return composerProps.every((props) => typeof props.onCompact === "function");
  }

  it("not on a chat's first turn, where Core can only answer \"Nothing to compact yet\"", async () => {
    stubWindow(true);
    expect(await compactEntry(firstFailed)).toBe(false);
    expect(await compactEntry([...answered, line])).toBe(false);
  });

  it("after an earlier finished turn, and not while a turn runs", async () => {
    stubWindow(true);
    expect(await compactEntry(answered)).toBe(true);
    expect(await compactEntry([...answered, line, ...later])).toBe(true);
    expect(await compactEntry(answered, true)).toBe(false);
  });

  it("never with the switch off, as before", async () => {
    stubWindow(false);
    expect(await compactEntry(answered)).toBe(false);
  });
});
