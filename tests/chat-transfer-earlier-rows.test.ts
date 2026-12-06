/**
 * A compacted Core chat moved to another agent (the chat look): the moved
 * chat's earlier segment keeps the rows the chat showed above the compaction
 * line, as the chat itself does, instead of only what Core holds. End to end
 * in the main process (the app's own `agenc:keepEarlierTurns`,
 * `agenc:continueChat` and `agenc:chatHistory` handlers, the chat transfer
 * store and Desktop's store of earlier rows), then drawn by the segment view.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonBridge } from "../src/main/daemon.js";
import type { BrowserPane } from "../src/main/browserPane.js";
import type { ChatSegment } from "../src/shared/chatTransfer.js";
import type { IpcEvent, TranscriptSnapshot } from "../src/shared/types.js";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";
import { promptEventFromNotification } from "../src/vendor/agenc-sdk/events.js";
import { EarlierTurns } from "../src/main/earlierTurns.js";
import { OutsideChatHost } from "../src/main/outsideAgents/chat/chatHost.js";
import { inspectTurnNotification, toUiTurnEventFromNotification } from "../src/main/turn-notification.js";
import { createRendererState, rendererReducer, type RendererState } from "../src/renderer/src/store.js";
import { HistorySegment } from "../src/renderer/src/components/HistorySegment.js";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  userData: "",
}));
vi.mock("electron", () => ({
  app: { getPath: () => mocks.userData, getVersion: () => "test" },
  BrowserWindow: { getAllWindows: () => [] },
  Menu: {}, clipboard: {}, dialog: {}, nativeTheme: {}, shell: {},
  ipcMain: { handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) => mocks.handlers.set(name, handler) },
  ipcRenderer: { invoke: vi.fn() }, contextBridge: { exposeInMainWorld: () => {} }, webFrame: {}, webUtils: {},
}));
vi.mock("../src/main/daemon.js", () => ({ DaemonBridge: class {}, spawnPathEnv: () => ({}) }));
vi.mock("../src/main/keystore.js", () => ({ getProviderKey: vi.fn(), decryptProviderKeys: vi.fn(), listProviderKeys: () => [], setProviderKey: vi.fn(), deleteProviderKey: vi.fn() }));
// The trusted window's other services are not on this path.
vi.mock("../src/main/connectionsIpc.js", () => ({ registerConnectionsIpc: () => {} }));
vi.mock("../src/main/whisperIpc.js", () => ({ registerWhisperIpc: () => {} }));
vi.mock("../src/main/gitWorkflow.js", () => ({ createGitWorkflowService: () => ({}) }));
vi.mock("../src/main/gitWorkflowIpc.js", () => ({ registerGitWorkflowIpc: () => {} }));
vi.mock("../src/main/gitPanelIpc.js", () => ({ gitPanelEnabled: () => false, registerGitPanelIpc: () => {} }));
import { registerIpc } from "../src/main/ipc.js";

const SESSION = "session-1";
const tooLarge = "The conversation is too large for the next reply.";

/** Two turns in Core's first epoch: one answered, then one that no longer fit. */
const before: TranscriptSnapshot = {
  schemaVersion: 2, sessionId: SESSION, runId: "run-1", historyEpoch: "epoch-0", asOfSequence: 12,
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

/** Core's transcript_epoch for a compaction (Compact, "/" compact, a TUI /compact). */
const compacted: JsonObject = { jsonrpc: "2.0", method: "event.session_event", params: { sessionId: SESSION,
  event: { type: "transcript_epoch", id: "transcript-epoch:history-replaced-a1", payload: { reason: "partial_compact" } },
  eventId: "transcript-epoch:history-replaced-a1", sequence: 13, runId: "run-1", historyEpoch: "epoch-1" } };

/** Core's transcript after it, and after one more answered turn: what Core holds. */
const after: TranscriptSnapshot = {
  schemaVersion: 2, sessionId: SESSION, runId: "run-1", historyEpoch: "epoch-1", asOfSequence: 20,
  entries: [
    { id: "m4", role: "user", text: "And how does a pipe organ make so many sounds?", sequence: 15, turnId: "turn-3", clientMessageId: "c3" },
    { id: "m5", role: "assistant", text: "Each pipe sounds one note; stops pick which ranks speak.", sequence: 18, turnId: "turn-3" },
  ],
  turnResults: [{ turnId: "turn-3", committedSequence: 19, outcome: "completed" }],
};

function hydrate(state: RendererState, snapshot: TranscriptSnapshot, requestId: string): RendererState {
  const started = rendererReducer(state, { type: "hydrateStarted", sessionId: SESSION, requestId });
  return rendererReducer(started, { type: "hydrateSucceeded", sessionId: SESSION, requestId, snapshot });
}

/** What the chat keeps above its compaction line, as App sends it to the main process (agenc:keepEarlierTurns). */
function keptRows(): { epoch: string; items: readonly unknown[] } {
  vi.stubGlobal("window", { agenc: { timeline: true }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} } });
  let state = hydrate(createRendererState(), before, "open");
  const reset = toUiTurnEventFromNotification(inspectTurnNotification(compacted), promptEventFromNotification(compacted), { timeline: true })!;
  state = rendererReducer(state, { type: "ipc", event: { kind: "turn-event", sessionId: SESSION, event: reset } as IpcEvent, receivedAt: 1 });
  state = hydrate(state, after, "after-compact");
  const earlier = state.sessions[SESSION]!.earlier!;
  return JSON.parse(JSON.stringify({ epoch: earlier.epoch, items: earlier.items })) as { epoch: string; items: readonly unknown[] };
}

/**
 * Core as the main process sees it: the session's transcript, and Desktop's
 * store of earlier rows behind the bridge's own two methods for it.
 */
function setup() {
  const earlier = new EarlierTurns(join(mocks.userData, "core-earlier-turns"));
  const methods: Record<string, unknown> = {
    snapshot: { status: "connected", sessions: [], agents: [] },
    transcript: async (sessionId: string) => sessionId === SESSION ? after : undefined,
    keepEarlierTurns: (sessionId: string, record: unknown) => earlier.keep(sessionId, record),
    withEarlierTurns: (snapshot: TranscriptSnapshot) => earlier.attach(snapshot),
  };
  const bridge = new Proxy(methods, {
    get: (object, key) => key in object ? object[key as string] : typeof key === "string" ? () => Promise.resolve(undefined) : undefined,
  }) as unknown as DaemonBridge;
  const host = new OutsideChatHost({ push: () => {}, storePath: null, timeline: true, flushMs: 5,
    engine: () => { throw new Error("No engine runs on this path."); } });
  registerIpc(bridge, {} as BrowserPane, undefined, () => true, host);
}

const invoke = (channel: string, ...args: unknown[]) => Promise.resolve(mocks.handlers.get(channel)!({ sender: {} }, ...args));

/** The moved chat's earlier segment as the chat draws it: its text, piece by piece, in order. */
function drawn(segment: ChatSegment): string[] {
  vi.stubGlobal("window", { agenc: { timeline: true }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} } });
  const html = renderToStaticMarkup(createElement(HistorySegment, { segment, linkPreviews: false }));
  return html.split(/<[^>]+>/).map((piece) => piece.trim()).filter((piece) => piece.length > 0);
}

/** What Core holds after the compaction, drawn below the line. */
const coreHolds = ["And how does a pipe organ make so many sounds?", "Each pipe sounds one note; stops pick which ranks speak."];

let previousTimeline: string | undefined;
beforeEach(() => {
  mocks.handlers.clear();
  mocks.userData = mkdtempSync(join(tmpdir(), "chat-switch-earlier-"));
  previousTimeline = process.env.AGENC_DESKTOP_TIMELINE;
  process.env.AGENC_DESKTOP_TIMELINE = "1";
});
afterEach(() => {
  vi.unstubAllGlobals();
  if (previousTimeline === undefined) delete process.env.AGENC_DESKTOP_TIMELINE;
  else process.env.AGENC_DESKTOP_TIMELINE = previousTimeline;
  rmSync(mocks.userData, { recursive: true, force: true });
});

describe("a compacted Core chat moved to another agent", () => {
  it("keeps its earlier turns above the compaction line, then what Core holds", async () => {
    setup();
    await invoke("agenc:keepEarlierTurns", SESSION, keptRows());
    await invoke("agenc:continueChat", SESSION, "claude-chat-1");
    const [segment] = await invoke("agenc:chatHistory", "claude-chat-1") as ChatSegment[];
    expect(segment!.snapshot.earlierTurns?.epoch).toBe("epoch-1");
    expect(drawn(segment!)).toEqual([
      "How does a mechanical watch keep time?",
      "A balance wheel swings back and forth.",
      "And how does a pipe organ make so many sounds?",
      // The failed turn says why once, on its line with the code Core recorded, as the chat does (a reopened
      // failure row that says what the line says is not drawn again).
      "Failed", tooLarge, "(compact_failed)", "You can retry now. You can keep using this chat.",
      "Context compacted. The daemon summarized older messages to make room; the agent continues from that summary.",
      ...coreHolds,
    ]);
  });

  it("shows what Core holds when its history moved on past the kept rows", async () => {
    setup();
    await invoke("agenc:keepEarlierTurns", SESSION, { ...keptRows(), epoch: "epoch-0" });
    await invoke("agenc:continueChat", SESSION, "claude-chat-1");
    const [segment] = await invoke("agenc:chatHistory", "claude-chat-1") as ChatSegment[];
    expect(segment!.snapshot.earlierTurns).toBeUndefined();
    expect(drawn(segment!)).toEqual(coreHolds);
  });

  it("the earlier messages the new agent gets are still what Core holds", async () => {
    setup();
    await invoke("agenc:keepEarlierTurns", SESSION, keptRows());
    await invoke("agenc:continueChat", SESSION, "claude-chat-1");
    const [segment] = await invoke("agenc:chatHistory", "claude-chat-1") as ChatSegment[];
    expect(segment!.snapshot.entries).toEqual(after.entries);
  });
});
