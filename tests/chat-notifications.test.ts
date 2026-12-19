import { afterEach, expect, it, vi } from "vitest";
import { chatNotice, createChatNoticeReader } from "../src/renderer/src/chatNotifications.js";
import { loadSettings, saveSettings } from "../src/renderer/src/settings.js";

afterEach(() => vi.unstubAllGlobals());

it("previews one line without splitting a Unicode character", () => {
  const line = "a".repeat(99) + "🎉";
  const result = { stopReason: "completed", exitCode: 0, finalMessage: line + "more\nprivate" } as const;
  const event = { kind: "turn-result", sessionId: "alpha", result } as const;
  expect(chatNotice(event)).toEqual({ sessionId: "alpha", body: line });
  expect(chatNotice({ ...event, result: { ...result, finalMessage: "Done\r\nDetails" } })?.body).toBe("Done");
  expect(chatNotice({ ...event, result: { ...result, stopReason: "stopped" } })?.body).toBe("Stopped: stopped");
  expect(chatNotice({ kind: "turn-error", sessionId: "alpha", message: "Disconnected\ntrace" })?.body).toBe("Stopped: Disconnected");
});

it("addresses the specific approval and leaves routine events alone", () => {
  const permission = { sessionId: "beta", pendingId: "ask1", requestId: "req", toolName: "read_file", permissions: [] };
  expect(chatNotice({ kind: "permission-request", permission })).toEqual({
    sessionId: "beta", pendingId: "ask1", body: "Needs your approval: Read a file",
  });
  expect(chatNotice({ kind: "routine-updated", reason: "run", id: "daily" })).toBeUndefined();
});

it("defaults the badge on and persists it independently from alerts", () => {
  const entries = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
    removeItem: (key: string) => entries.delete(key),
  };
  vi.stubGlobal("window", { localStorage, agenc: { platform: "darwin" } });
  expect(loadSettings().appIconCount).toBe(true);
  expect(saveSettings({ ...loadSettings(), appIconCount: false })).toBe(true);
  expect(loadSettings()).toMatchObject({ appIconCount: false, notifications: true });
});

it("does not alert twice for a daemon result followed by its error", () => {
  const read = createChatNoticeReader();
  const ids = { sessionId: "alpha", operationId: "one" };
  const result = { stopReason: "errored", exitCode: 1, finalMessage: "" } as const;
  expect(read({ ...ids, kind: "turn-result", result })?.body).toBe("Stopped: errored");
  expect(read({ ...ids, kind: "turn-error", message: "Failed" })).toBeUndefined();
  expect(read({ ...ids, operationId: "two", kind: "turn-error", message: "Failed" })?.body).toBe("Stopped: Failed");
});

it("deduplicates an outside-provider error before its result, across interleaved chats", () => {
  const read = createChatNoticeReader();
  const ids = { sessionId: "alpha", operationId: "one" };
  const result = { stopReason: "errored", exitCode: 1, finalMessage: "" } as const;
  expect(read({ ...ids, kind: "turn-error", message: "Failed" })?.body).toBe("Stopped: Failed");
  expect(read({ ...ids, sessionId: "beta", kind: "turn-result", result })?.body).toBe("Stopped: errored");
  expect(read({ ...ids, kind: "turn-result", result })).toBeUndefined();
});
