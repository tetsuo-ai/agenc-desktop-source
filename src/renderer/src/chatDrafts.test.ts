import { afterEach, beforeEach, expect, it, vi } from "vitest";

const key = "agenc-desktop:chat-drafts";
const memory = new Map<string, string>();
const storage = {
  setItem: vi.fn((k: string, value: string) => { memory.set(k, value); }),
  removeItem: vi.fn((k: string) => { memory.delete(k); }),
  getItem: (k: string) => memory.get(k) ?? null,
};
const restart = async () => {
  vi.resetModules();
  vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage: storage }));
  return import("./chatDrafts.js");
};
beforeEach(() => { vi.useFakeTimers(); memory.clear(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("bounds writes while typing across chats and recovers the last checkpoint after a crash", async () => {
  const d = await restart();
  for (let i = 0; i < 200; i++) {
    d.setChatDraft(i % 2 ? "chat" : d.WELCOME, String(i));
    vi.advanceTimersByTime(10);
    expect(storage.setItem.mock.calls.length).toBeLessThanOrEqual(Math.ceil((i + 1) / 50));
  }
  expect(storage.setItem).toHaveBeenCalledTimes(4);
  const reopened = await restart();
  expect(reopened.readChatDraft("chat")).toBe("199");
  expect(reopened.readChatDraft(d.WELCOME)).toBe("198");
});

it.each(["pagehide", "beforeunload", "agenc:save-drafts"])("keeps the final words on %s and cancels pending writes", async event => {
  const d = await restart();
  d.setChatDraft("a", "first");
  vi.advanceTimersByTime(500);
  d.setChatDraft("a", v => v + " last\n ");
  window.dispatchEvent(new Event(event));
  vi.advanceTimersByTime(500);
  expect(storage.setItem).toHaveBeenCalledTimes(2);
  expect((await restart()).readChatDraft("a")).toBe("first last\n ");
});

it("moves text in one write and removes sent or deleted text immediately", async () => {
  const d = await restart();
  d.setChatDraft("a", "hello");
  vi.advanceTimersByTime(500);
  d.moveChatDraft("a", "b");
  expect(storage.setItem).toHaveBeenCalledTimes(2);
  const next = await restart();
  expect(next.readChatDraft("a")).toBe("");
  expect(next.readChatDraft("b")).toBe("hello");
  next.setChatDraft("b", "");
  expect(memory.has(key)).toBe(false);
});

it("gives missing chats a grace period, keeps listed and welcome text, and forgets deleted chats", async () => {
  const d = await restart();
  for (const id of ["gone", "deleted", "here", d.WELCOME]) d.setChatDraft(id, id || "home");
  d.pruneChatDrafts(["here", "deleted"], { deleted: { deleted: true } });
  expect(d.readChatDraft("deleted")).toBe("");
  expect(d.readChatDraft("gone")).toBe("gone");
  vi.advanceTimersByTime(8 * 86400000);
  d.pruneChatDrafts(["here"], {});
  const next = await restart();
  expect(next.readChatDraft("gone")).toBe("");
  expect(next.readChatDraft("here")).toBe("here");
  expect(next.readChatDraft(d.WELCOME)).toBe("home");
});

it("ignores malformed, obsolete and oversized values, and keeps working with no storage", async () => {
  for (const raw of ["{", '[["a","old"]]', '{"version":0,"entries":[["a","old",1]]}',
    '{"version":1,"entries":[null,["a",[],5]]}', " ".repeat(1100000)]) {
    memory.set(key, raw);
    expect((await restart()).readChatDraft("a")).toBe("");
  }
  const d = await restart();
  Object.defineProperty(window, "localStorage", { get() { throw Error("blocked"); } });
  d.setChatDraft("a", "memory");
  vi.advanceTimersByTime(500);
  expect(d.readChatDraft("a")).toBe("memory");
});

it("limits disk use without truncating the live draft", async () => {
  const d = await restart();
  for (let i = 0; i < 120; i++) d.setChatDraft(String(i), "x".repeat(20000));
  d.setChatDraft("big", "a".repeat(70000));
  d.setChatDraft("last", "ok");
  vi.advanceTimersByTime(500);
  expect(d.readChatDraft("big")).toHaveLength(70000);
  expect(memory.get(key)!.length).toBeLessThanOrEqual(1048576);
  const next = await restart();
  expect(next.readChatDraft("big")).toBe("");
  expect(next.readChatDraft("0")).toBe("");
  expect(next.readChatDraft("last")).toBe("ok");
});

it("does not rewrite the other boxes when typing and backspacing repeatedly to empty", async () => {
  const d = await restart();
  d.setChatDraft("other", "kept");
  vi.advanceTimersByTime(500);
  storage.setItem.mockClear();
  for (let i = 0; i < 50; i++) {
    d.setChatDraft("box", i % 2 ? "" : "a", "typing");
    vi.advanceTimersByTime(20);
  }
  expect(storage.setItem.mock.calls.length).toBeLessThanOrEqual(2);
  expect((await restart()).readChatDraft("box")).toBe("");
});

it("flushes a pending backspace when its chat is deleted", async () => {
  const d = await restart();
  d.setChatDraft("chat", "private draft");
  vi.advanceTimersByTime(500);
  d.setChatDraft("chat", "", "typing");
  d.setChatDraft("chat", "");
  expect(memory.has(key)).toBe(false);
});
