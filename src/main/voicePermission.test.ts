import type { WebContents, Session } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { installVoicePermission } from "./voicePermission.js";

afterEach(() => vi.useRealTimers());

it.each(["file:///app/index.html", "http://localhost:5173/"])("limits recording to one shell audio request at %s", url => {
  vi.useFakeTimers();
  type Check = NonNullable<Parameters<Session["setPermissionCheckHandler"]>[0]>;
  type Request = NonNullable<Parameters<Session["setPermissionRequestHandler"]>[0]>;
  let check!: Check;
  let request!: Request;
  let arm!: (event: { senderFrame: { url: string } }) => void;
  const mainFrame = { url };
  const shell = { mainFrame, isDestroyed: () => false, on: vi.fn(),
    ipc: { handle: (_channel: string, handler: typeof arm) => { arm = handler; } },
    session: {
      setPermissionCheckHandler: (handler: Check) => { check = handler; },
      setPermissionRequestHandler: (handler: Request) => { request = handler; },
    },
  } as unknown as WebContents;
  installVoicePermission(shell, url);
  const origin = url.startsWith("file:") ? "file://" : new URL(url).origin;
  const frame = { isMainFrame: true, requestingUrl: url };
  const audio = { ...frame, mediaType: "audio" as const };
  const ask = (mediaTypes: ("audio" | "video")[], securityOrigin = origin) => {
    const answer = vi.fn();
    request(shell, "media", answer, { ...frame, mediaTypes, securityOrigin });
    return answer.mock.calls[0]![0];
  };
  expect(ask(["audio"])).toBe(false);
  arm({ senderFrame: { url } });
  expect(ask(["audio"])).toBe(false);
  arm({ senderFrame: mainFrame });
  expect(check(shell, "media", origin, audio)).toBe(true);
  expect(check(shell, "media", url, { ...audio, securityOrigin: origin })).toBe(true);
  expect(check(null, "media", origin, audio)).toBe(false);
  expect(check(shell, "media", origin, { ...audio, isMainFrame: false })).toBe(false);
  expect(check(shell, "media", origin, { ...audio, requestingUrl: url + "else" })).toBe(false);
  expect(check(shell, "media", "https://example.test", audio)).toBe(false);
  expect(check(shell, "media", origin, { ...audio, mediaType: "video" })).toBe(false);
  expect(ask(["audio"], "https://example.test")).toBe(false);
  expect(ask(["video", "audio"])).toBe(false);
  expect(ask(["audio"])).toBe(true);
  expect(ask(["audio"])).toBe(false);
  arm({ senderFrame: mainFrame });
  vi.advanceTimersByTime(30_001);
  expect(check(shell, "media", origin, audio)).toBe(false);
  expect(ask(["audio"])).toBe(false);
});
