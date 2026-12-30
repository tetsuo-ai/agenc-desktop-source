import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { markComposerRequest, MessageChat, takeComposerRequest } from "../src/main/messageChat.js";
import { createRendererState, rendererReducer, transcriptForSession } from "../src/renderer/src/store.js";
import { SessionView } from "../src/renderer/src/components/SessionView.js";
import type { IpcEvent, StateSnapshot } from "../src/shared/types.js";

const request = { sessionId: "chat", operationId: "op", clientMessageId: "cm", content: "Arrange a meeting" };
afterEach(() => vi.unstubAllGlobals());
it("ties authorship to one actual submission, independent of copied IDs or fields", () => {
  const chat = new MessageChat();
  const original = { ...request, composerText: request.content };
  markComposerRequest(original, vi.fn());
  expect(chat.goal(takeComposerRequest({ ...original }))).toBeUndefined();
  expect(chat.goal(takeComposerRequest(original))).toBe(request.content);
  expect(chat.goal(takeComposerRequest(original))).toBeUndefined();
  const unrelated = { ...original, composerText: "Earlier instruction" };
  markComposerRequest(unrelated, vi.fn());
  expect(chat.goal(takeComposerRequest(unrelated))).toBeUndefined();
});

it.each(["", "  ", "user@example.test", "x".repeat(4001), "line\u200bhidden"])(
  "ignores empty, sensitive or unreviewable text (case %#)", text => {
    const chat = new MessageChat();
    const display = vi.fn();
    const first = { ...request, composerText: request.content };
    markComposerRequest(first, display);
    expect(chat.goal(takeComposerRequest(first))).toBe(request.content);
    const second = { ...request, content: text, composerText: text };
    markComposerRequest(second, display);
    expect(chat.goal(takeComposerRequest(second))).toBeUndefined();
    chat.show("chat", text);
    expect(display).not.toHaveBeenCalled();
  },
);

it.each([true, false])("keeps replies literal and separate from turn data (timeline %s)", timeline => {
  let state = createRendererState({ activeSessionId: "other" });
  const push = (event: IpcEvent) => { state = rendererReducer(state, { type: "ipc", receivedAt: 1, event }); };
  const text = "<b>Friday</b>\n![image](https://example.test/fixture)";
  push({ kind: "message-reply", sessionId: "chat", text });
  const pause = "I paused with @friend at the 100,000-byte reading limit, so please write here to resume.";
  push({ kind: "message-reply", sessionId: "chat", text: pause, idlePaused: true });
  push({ kind: "message-reply", sessionId: "other", text: "Other chat" });
  push({ kind: "message-reply", sessionId: "chat", text: "One message had already left.", blockNotice: true });
  expect(state.sessions).toEqual({});
  expect(state.activeSessionId).toBe("other");
  expect(transcriptForSession(state, "chat")).toEqual([]);
  vi.stubGlobal("window", { agenc: { timeline, platform: "linux", onEvent: () => () => {}, blockMessagesContact: vi.fn() },
    location: { search: "" }, matchMedia: () => ({ matches: false }), localStorage: { getItem: () => null } });
  const onSend = vi.fn();
  const html = renderToStaticMarkup(createElement(SessionView, {
    session: { sessionId: "chat", ...(timeline ? { outsideAgent: "codex" } : {}) },
    queued: [], items: [], running: false, onSend, messageReplies: state.messageReplies,
  } as never));
  expect(onSend).not.toHaveBeenCalled();
  expect(html).toContain("Sent in Messages");
  expect(html).toContain(pause);
  expect(html).toContain('role="status">One message had already left.</p>');
  expect(html.match(/>Block<\/button>/g)).toHaveLength(2);
  expect(html.match(/Sent in Messages/g)).toHaveLength(1);
  expect(html).not.toContain("50 turns");
  expect(html).toContain(">Block</button>");
  expect(html).toContain("&lt;b&gt;Friday&lt;/b&gt;");
  expect(html).toContain("![image]");
  expect(html).not.toMatch(/(?:src|href)="https:\/\/example\.test|Other chat/);
  push({ kind: "turn-state", turn: { sessionId: "chat", clientMessageId: "new", operationId: "next",
    phase: "submitting", startedAt: "2026-01-02T03:04:05Z", permissionRequestIds: [], elicitationRequestIds: [] } });
  expect(state.messageReplies?.map(r => r.text)).toEqual([pause, "Other chat"]);
  push({ kind: "message-reply", sessionId: "chat", text: "", idlePaused: true });
  expect(state.messageReplies?.map(r => r.text)).toEqual(["Other chat"]);
});

it("bounds the window's transient replies and drops them when the chat closes", () => {
  const sessionId = "chat";
  const snapshot = { sessions: [{ sessionId, status: "active" }] } as StateSnapshot;
  let state = createRendererState({ snapshot });
  for (let i = 0; i < 41; ++i) {
    state = rendererReducer(state, { type: "ipc", receivedAt: i, event: { kind: "message-reply", sessionId, text: String(i) } });
  }
  expect(state.messageReplies).toHaveLength(40);
  expect(state.messageReplies?.[0]?.text).toBe("1");
  state = rendererReducer(state, { type: "ipc", receivedAt: 42, event: { kind: "sessions-updated", sessions: [{ sessionId, status: "closed" }] } });
  expect(state.messageReplies).toEqual([]);
});

it("recognizes even a long typed turn without altering it or using it as a new goal", () => {
  const content = "🌲".repeat(10000) + "\nDone";
  const typed = { ...request, content, composerText: content };
  markComposerRequest(typed, vi.fn());
  const source = takeComposerRequest(typed);
  expect(source).toBeDefined();
  expect(new MessageChat().goal(source)).toBeUndefined();
  expect(typed.content).toBe(content);
  expect(takeComposerRequest({ ...typed })).toBeUndefined();
});
