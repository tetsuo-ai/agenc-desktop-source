import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserWindow } from "electron";
import type { MessageAccess, MessageCaller, MessageReview, MessageResult, MessageProposal } from "./agentTools.js";
import { messageReviewHost } from "./agentReview.js";
import { reviewable } from "./agentTools.js";

const box = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ dialog: { showMessageBox: box } }));
beforeEach(() => box.mockReset());

function fixture(turn?: () => string) {
  const view = { focused: true, active: true, bound: true, running: true };
  const page = { id: 8, isDestroyed: () => false, isFocused: () => view.focused, isVisible: () => true,
    isMinimized: () => false } as unknown as BrowserWindow;
  const controller = new AbortController();
  const lock = new AbortController();
  const caller: MessageCaller = { canShare: () => true, windowId: page.id, sessionId: "my chat", agent: "claude-code",
    valid: () => view.bound, signal: controller.signal };
  const ui = vi.fn(async (): Promise<unknown> => view.active);
  const collaborate = vi.fn(async (p: MessageProposal, review: MessageReview, _valid: unknown, _active: unknown, access: MessageAccess): Promise<MessageResult> => {
    access.identify({sender:"me", owner:"me", chat:1, peer:"a_ABCDEFGHIJKLMNOPQRSTUV", name:"friend", safety:"A", verified:false});
    const ok = await review({account: "a_ABCDEFGHIJKLMNOPQRSTUV", text: p.kind === "send" ? p.text : "private",
      verified: false}, lock.signal);
    if (!ok) return { status: "declined" };
    return p.kind === "receive" ? { status: "shared", untrustedText: "private" } : { status: "submitted" };
  });
  const invoke = messageReviewHost(() => page, { ui }, { collaborate }, () => view.running, turn ? {
    turn, restrictToAsk: async () => false, valid: () => false,
  } : undefined);
  return { caller, view, ui, invoke, collaborate, controller, lock };
}
const send = { kind: "send", text: "Hello", contact: "@friend" } as const;
const receive = { kind: "receive", contact: "@friend" } as const;
const declined = { status: "declined" };

describe("native agent review", () => {
  it.each([send, receive])("identifies the active chat separately from the $kind text", async proposal => {
    const f = fixture();
    f.ui.mockResolvedValueOnce(true).mockResolvedValueOnce({ active: true, sessionId: f.caller.sessionId, title: "Build notes" });
    if (proposal.kind === "receive") f.ui.mockResolvedValueOnce(true)
      .mockResolvedValueOnce({ active: true, sessionId: f.caller.sessionId, title: "Build notes" });
    box.mockResolvedValue({ response: 1 });
    const result = await f.invoke(f.caller, proposal);
    const first = box.mock.calls[0]?.[1];
    expect(first?.message).toContain("Chat “Build notes”");
    if (proposal.kind === "receive") {
      expect(first.message).toContain("Requested by Claude Code");
      expect(first.detail).toBe("");
    }
    const card = box.mock.calls.at(-1)![1];
    expect(card.message).toContain("Chat “Build notes”");
    expect(card.message).toContain("@friend");
    expect(card.message).toContain("Account a_ABCDEFGHIJKLMNOPQRSTUV. Not checked yet.");
    expect(card.detail).toBe(proposal.kind === "receive" ? "private" : "Hello");
    expect(JSON.stringify(result)).not.toContain("Build notes");
  });
  it.each([["claude-code", "Claude Code", "Claude Code"], ["my-own-tool", "An agent", "the agent in this chat"]])(
    "signs a line of %s so that both sides understand the name", async (agent, sent, asked) => {
      const f = fixture();
      box.mockResolvedValue({ response: 1 });
      expect(await f.invoke({ ...f.caller, agent }, send)).toEqual({ status: "submitted" });
      expect(f.collaborate.mock.calls[0]![4].agent).toBe(sent);
      expect(box.mock.calls[0]![1].message).toContain("Send this as " + asked + " to ");
    });
  it("limits the header without splitting a character or altering the proposed text", async () => {
    const f = fixture();
    const prefix = "A".repeat(62) + "🌲";
    f.ui.mockResolvedValue({ active: true, sessionId: f.caller.sessionId, title: prefix + " long title" });
    box.mockResolvedValue({ response: 1 });
    expect(await f.invoke(f.caller, send)).toEqual({ status: "submitted" });
    expect(box.mock.calls[0]![1].message).toContain("Chat “" + prefix + "…”");
    expect(box.mock.calls[0]![1].detail).toBe(send.text);
  });
  it("rechecks the requesting session when the person answers", async () => {
    const f = fixture();
    f.ui.mockResolvedValueOnce(true)
      .mockResolvedValueOnce({ active: true, sessionId: f.caller.sessionId, title: "Build notes" })
      .mockResolvedValueOnce({ active: true, sessionId: "other", title: "Build notes" });
    box.mockResolvedValue({ response: 1 });
    expect(await f.invoke(f.caller, send)).toEqual(declined);
    expect(box).toHaveBeenCalledTimes(1);
  });
  it("does not accept an active reply for another session", async () => {
    const f = fixture();
    f.ui.mockResolvedValueOnce(true).mockResolvedValueOnce({ active: true, sessionId: "other", title: "Elsewhere" });
    expect(await f.invoke(f.caller, send)).toEqual(declined);
    expect(box).not.toHaveBeenCalled();
  });
  it.each(["Draft\nOther line", "A\u202eB", "Text\0title", "user@example.test"])("omits a sensitive or unreadable title", async title => {
    const f = fixture();
    f.ui.mockResolvedValueOnce(true).mockResolvedValueOnce({ active: true, sessionId: f.caller.sessionId, title });
    box.mockResolvedValue({ response: 1 });
    expect(await f.invoke(f.caller, send)).toEqual({ status: "submitted" });
    expect(box.mock.calls[0]![1].message).not.toContain(title);
    expect(box.mock.calls[0]![1].detail).toBe("Hello");
  });
  it("only discloses a private preview after a separate choice, never to the shell", async () => {
    const f = fixture();
    box.mockResolvedValueOnce({ response: 0 });
    expect(await f.invoke(f.caller, receive)).toEqual(declined);
    expect(f.collaborate).not.toHaveBeenCalled();
    expect(box.mock.calls[0]![1].detail).not.toContain("private");
    box.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
    expect(await f.invoke(f.caller, receive)).toEqual(declined);
    expect(box.mock.calls[2]![1]).toMatchObject({ defaultId: 0, cancelId: 0, message: expect.stringContaining("Claude Code"),
      detail: expect.stringContaining("private"), buttons: ["Cancel", "Share this message"] });
    expect(JSON.stringify(f.ui.mock.calls)).not.toContain("private");
  });
  it("leaves the other chat alone when the person switches away while a preview is loading", async () => {
    const f = fixture();
    box.mockResolvedValue({ response: 1 });
    f.collaborate.mockImplementation(async () => { f.view.active = false; return { status: "declined" } as const; });
    expect(await f.invoke(f.caller, receive)).toEqual(declined);
    expect(box).toHaveBeenCalledTimes(1);
  });
  it("says why after Preview when there is nothing to share", async () => {
    const f = fixture();
    f.collaborate.mockResolvedValue({ status: "declined" });
    box.mockResolvedValue({ response: 1 });
    expect(await f.invoke(f.caller, receive)).toEqual(declined);
    expect(box).toHaveBeenCalledTimes(2);
    expect(box.mock.calls[1]![1]).toMatchObject({ type: "info", buttons: ["OK"],
      message: "No message can be shared right now." });
    // A proposal of the agent that cannot go out opens nothing. The agent hears it.
    expect(await f.invoke(f.caller, send)).toEqual(declined);
    expect(box).toHaveBeenCalledTimes(2);
  });
  it("binds the review to the window and displayed session", async () => {
    const f = fixture();
    expect(await f.invoke({ ...f.caller, windowId: 99 }, send)).toEqual(declined);
    f.view.active = false;
    const pending = f.invoke(f.caller, send);
    await vi.waitFor(() => expect(f.ui).toHaveBeenCalled());
    f.controller.abort();
    expect(await pending).toEqual(declined);
    expect(f.collaborate).not.toHaveBeenCalled();
    expect(box).not.toHaveBeenCalled();
  });
  it("waits for the original session before opening a question", async () => {
    const f = fixture();
    f.view.active = false;
    box.mockResolvedValueOnce({ response: 1 });
    const waiting = f.invoke(f.caller, send);
    await vi.waitFor(() => expect(f.ui).toHaveBeenCalled());
    expect(f.collaborate).not.toHaveBeenCalled();
    f.view.active = true;
    expect(await waiting).toEqual({ status: "submitted" });
    expect(box).toHaveBeenCalledTimes(1);
  });
  it("releases a waiting request when the owner session closes", async () => {
    const f = fixture();
    f.view.focused = false;
    const waiting = f.invoke(f.caller, send);
    f.view.bound = false;
    expect(await waiting).toEqual(declined);
    expect(f.collaborate).not.toHaveBeenCalled();
  });
  it.each(["active","bound","running","cancel","lock"])("refuses if %s changes during approval", async why => {
    const f = fixture();
    box.mockImplementationOnce(async () => {
      if (why === "cancel") f.controller.abort();
      else if (why === "lock") f.lock.abort();
      else f.view[why as keyof typeof f.view] = false;
      return { response: 1 };
    });
    expect(await f.invoke(f.caller, send)).toEqual(declined);
    expect(box).toHaveBeenCalledTimes(1);
  });
  it("shows one exact outgoing proposal and rejects a second request during review", async () => {
    const f = fixture();
    box.mockImplementationOnce(async () => {
      expect(await f.invoke(f.caller, receive)).toEqual(declined);
      return { response: 1 };
    });
    expect(await f.invoke(f.caller, send)).toEqual({ status: "submitted" });
    expect(box).toHaveBeenCalledTimes(1);
    expect(box.mock.calls[0]![1]).toMatchObject({ buttons: ["Cancel","Send once"], defaultId: 0,
      message: expect.stringContaining("@friend?\nAccount a_ABCDEFGHIJKLMNOPQRSTUV. Not checked yet."), detail: "Hello" });
    expect(f.ui).toHaveBeenCalledWith(8, "my chat", { action: "messages.active" }, expect.any(AbortSignal), 2000, false);
  });
});

describe("words that can be reviewed", () => {
  const selectors = [..."pay now"].map(c => String.fromCodePoint(0xe0100 + c.charCodeAt(0) - 16)).join("");
  const tags = [..."pay now"].map(c => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join("");
  it.each([
    ["variation selectors behind a sign", "Hello \u{1f600}" + selectors],
    ["selectors behind a letter", "a\ufe01\ufe02\ufe03 b"],
    ["tags", "Hello" + tags],
    ["zero width spaces", "He\u200bllo"],
    ["a turned direction", "Hello \u202eolleH"],
    ["a filler that looks empty", "Hello\u3164"],
    ["an empty braille sign", "Hello\u2800"],
    ["a tab", "a\tb"],
    ["half a sign", "a\ud83d"],
    ["nothing", " \n "],
    ["more than twelve lines", "a\n".repeat(12) + "a"],
    ["more than 4,000 bytes", "\u00e9".repeat(2001)],
  ])("refuses %s", (_, words) => { expect(reviewable(words)).toBe(false); });
  it.each([
    ["4,000 bytes", "é".repeat(2000)],
    ["plain words over lines", "Can you check this?\n  if (a < b) return;\n\nThanks"],
    ["emoji", "Done \u2764\ufe0f \u{1f44d}\u{1f3fd} \u{1f468}\u200d\u{1f469}\u200d\u{1f467}"],
    ["Spanish", "\u00bfQu\u00e9 tal? Ma\u00f1ana s\u00ed"],
    ["Persian with its joiner", "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645"],
    ["Hindi", "\u0928\u092e\u0938\u094d\u0924\u0947"],
    ["Japanese", "\u4e86\u89e3\u3067\u3059\u3002"],
  ])("lets %s through", (_, words) => { expect(reviewable(words)).toBe(true); });
});

it("keeps receive within the budget and refuses routine and child callers before accessing Messages", async () => {
  const f = fixture();
  for (const waitSeconds of [-1, 0.5, 46, Number.NaN]) {
    expect(await f.invoke(f.caller, { ...receive, waitSeconds })).toEqual(declined);
  }
  expect(await f.invoke({ ...f.caller, routineRun: {} }, send)).toEqual(declined);
  expect(await f.invoke({ ...f.caller, subagent: true }, send)).toEqual(declined);
  expect(f.collaborate).not.toHaveBeenCalled();
  expect(box).not.toHaveBeenCalled();
});

it.each(["My API key is abc", "The verification code is 123456", "My recovery phrase is sensitive",
  "-----BEGIN PRIVATE KEY-----", "The private key is " + "a".repeat(43), "Here is \u202ea hidden word"])("never proposes restricted text", async text => {
  const f = fixture();
  expect(await f.invoke(f.caller, { ...send, text })).toEqual(declined);
  expect(box).not.toHaveBeenCalled();
  expect(f.collaborate).not.toHaveBeenCalled();
});

it("includes time waiting for the original chat in the 50 second review budget", async () => {
  const f = fixture();
  vi.useFakeTimers();
  try {
    f.view.active = false;
    const result = f.invoke(f.caller, { ...receive, waitSeconds: 45 });
    await vi.advanceTimersByTimeAsync(50_000);
    expect(await result).toEqual(declined);
    expect(box).not.toHaveBeenCalled();
    expect(f.collaborate).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("keeps the native preview to 1200 UTF-8 bytes and never truncates the text", async () => {
  const f = fixture();
  const text = "猫 ".repeat(300);
  expect(await f.invoke(f.caller, { ...send, text: text + "x" })).toMatchObject(declined);
  expect(box).not.toHaveBeenCalled();
  box.mockResolvedValueOnce({ response: 1 });
  expect(await f.invoke(f.caller, { ...send, text })).toEqual({ status: "submitted" });
  expect(box.mock.calls[0]![1].detail).toBe(text);
});

it("waits for the next local user turn after three declined contacts", async () => {
  let turn = "one";
  const f = fixture(() => turn);
  box.mockResolvedValue({ response: 0 });
  for (const contact of ["@alex", "@blake", "@claire", "@dorian"])
    expect(await f.invoke(f.caller, { ...send, contact })).toEqual(declined);
  expect(box).toHaveBeenCalledTimes(3);
  turn = "two";
  box.mockResolvedValueOnce({ response: 1 });
  expect(await f.invoke(f.caller, send)).toEqual({ status: "submitted" });
  expect(box).toHaveBeenCalledTimes(4);
});

it.each(["pay attention", "30 tokens per second", "A 5 USDC price", "a file transfer",
  "Check the wallet screen", "See https://github.com/tetsuo-ai/agenc-desktop-source/issues/63",
  "Can you review 8227754900c499a1235b0592eabe753b10fcfaf8?"])("allows literal review of %s", async text => {
  const f = fixture();
  box.mockResolvedValueOnce({ response: 1 });
  expect(await f.invoke(f.caller, { ...send, text })).toEqual({ status: "submitted" });
  expect(box.mock.calls[0]![1].detail).toEqual(text);
});

it("allows a complete subdivision flag in a preview and refuses its detached tag letters", () => {
  const flag = "🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}";
  expect(reviewable("สวัสดี " + flag)).toBe(true);
  expect(reviewable("สวัสดี " + flag.slice(2))).toBe(false);
});
