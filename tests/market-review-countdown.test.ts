import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DeliveryManifest } from "../src/renderer/src/components/market/DeliveryManifest.js";
import { installMiniDom } from "./helpers/mini-dom.js";

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
// Built from local parts, so the words are the same in every time zone.
const ENDS = new Date(2026, 5, 12, 15, 5).getTime();
const WARNING = "The job can pay automatically after that time.";
const manifest = () => createElement(DeliveryManifest, { text: null, files: [], repairs: [], verified: true, reviewEndsAt: ENDS, onRetry() {}, async onRead() {} });

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it.each([
  ["25 hours", 25 * HOUR, "1 day 1 hour remaining."],
  ["7 days", 7 * DAY, "7 days remaining."],
  ["2 days, 3 hours and 4 minutes", 2 * DAY + 3 * HOUR + 4 * MINUTE, "2 days 3 hours 4 minutes remaining."],
  ["a day and a minute", DAY + MINUTE, "1 day 1 minute remaining."],
  ["just under a day", DAY - 1, "1 day remaining."],
  ["90 minutes", 90 * MINUTE, "1 hour 30 minutes remaining."],
  ["45 minutes", 45 * MINUTE, "45 minutes remaining."],
  ["a minute and a second", MINUTE + 1000, "2 minutes remaining."],
  ["one minute", MINUTE, "1 minute remaining."],
  ["under a minute", 59_999, "Less than a minute remaining."],
  ["one millisecond", 1, "Less than a minute remaining."],
  ["the deadline itself", 0, "The review window has ended."],
  ["an hour ago", -HOUR, "The review window has ended."],
])("says what is left of a review: %s", (_name, left, words) => {
  vi.setSystemTime(ENDS - left);
  expect(renderToStaticMarkup(manifest())).toContain(`<p>Review by Jun 12, 3:05 PM. ${words} ${WARNING}</p>`);
});

it("changes the words at each minute and stops its timer at the deadline", async () => {
  const { document } = installMiniDom();
  vi.setSystemTime(ENDS - DAY - 2000);
  const { createRoot } = await import("react-dom/client");
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box as unknown as Element);
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  try {
    await act(async () => root.render(manifest()));
    expect(box.textContent).toContain("Jun 12, 3:05 PM. 1 day 1 minute remaining.");
    await pass(2000);
    expect(box.textContent).toContain("Jun 12, 3:05 PM. 1 day remaining.");
    await pass(DAY - 2 * MINUTE);
    expect(box.textContent).toContain("Jun 12, 3:05 PM. 2 minutes remaining.");
    await pass(MINUTE);
    expect(box.textContent).toContain("Jun 12, 3:05 PM. 1 minute remaining.");
    expect(vi.getTimerCount()).toBe(1);
    await pass(MINUTE);
    expect(box.textContent).toContain(`Jun 12, 3:05 PM. The review window has ended. ${WARNING}`);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    await act(async () => root.unmount());
  }
});
