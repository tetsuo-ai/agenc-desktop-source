import type { WebContents, Session } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { installVoicePermission, voicePermissionGate } from "./voicePermission.js";

afterEach(() => vi.useRealTimers());

const pages = ["file:///app/index.html", "http://localhost:5173/"];
function permissions(url: string, messages = false) {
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
  if (messages) voicePermissionGate(shell, url, () => true).arm();
  else installVoicePermission(shell, url);
  const origin = url.startsWith("file:") ? "file://" : new URL(url).origin;
  const frame = { isMainFrame: true, requestingUrl: url };
  return { shell, mainFrame, check, request, arm, frame, origin };
}

it.each(pages)("allows notices only from the main shell document at %s", url => {
  const { shell, mainFrame, check, request, arm, frame, origin } = permissions(url);
  const notices = (sender: WebContents, details = frame) => {
    const answer = vi.fn();
    request(sender, "notifications", answer, details);
    return [check(sender, "notifications", origin, details), answer.mock.calls[0]![0]];
  };
  expect(notices(shell)).toEqual([true, true]);
  expect(notices({ ...shell } as WebContents)).toEqual([false, false]);
  expect(notices(shell, { ...frame, isMainFrame: false })).toEqual([false, false]);
  expect(notices(shell, { ...frame, requestingUrl: url + "other" })).toEqual([false, false]);
  expect(check(null, "notifications", origin, frame)).toBe(false);
  expect(check(shell, "notifications", "https://example.test", frame)).toBe(false);
  expect(check(shell, "notifications", origin, { isMainFrame: true })).toBe(false);
  expect(check(shell, "geolocation", origin, frame)).toBe(false);
  arm({ senderFrame: mainFrame });
  expect(notices(shell)).toEqual([true, true]);
  expect(check(shell, "media", origin, { ...frame, mediaType: "audio" })).toBe(true);
  mainFrame.url = url + "other";
  expect(notices(shell)).toEqual([false, false]);

  const messages = permissions(url + "messages", true);
  const answer = vi.fn();
  messages.request(messages.shell, "notifications", answer, messages.frame);
  expect(answer).toHaveBeenCalledWith(false);
  expect(messages.check(messages.shell, "notifications", origin, messages.frame)).toBe(false);
});

it.each(pages)("limits recording to one shell audio request at %s", url => {
  vi.useFakeTimers();
  const { shell, mainFrame, check, request, arm, frame, origin } = permissions(url);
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
