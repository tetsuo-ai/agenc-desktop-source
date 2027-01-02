import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { InboxDetails, inboxLine, JobInbox } from "../src/renderer/src/components/market/JobInbox.js";
import type { JobAction } from "../src/vendor/agenc-wallet/business.js";

const reminder = (dueAt: number | null): JobAction => ({
  id: "notice", agentId: "helper", jobId: "example", role: "buying",
  event: "review", title: "Example", stage: "soon", dueAt,
});
const refresh = () => {};
const inbox = (row: JobAction) => renderToStaticMarkup(createElement(JobInbox, { actions: [row], open: () => {}, refresh }));
const details = (row: JobAction) => renderToStaticMarkup(createElement(InboxDetails, { row, refresh }));

afterEach(() => vi.unstubAllEnvs());

it("keeps a local reminder and the same exact UTC time across a date boundary", () => {
  const iso = "2027-01-02T03:04:05.678Z";
  const date = new Date(iso);
  const row = reminder(date.getTime());
  for (const [zone, day] of [["Asia/Tokyo", 2], ["America/Los_Angeles", 1]] as const) {
    vi.stubEnv("TZ", zone);
    expect(date.getDate()).toBe(day);
    const html = inbox(row);
    expect(html).toContain(date.toLocaleString());
    expect(html).toContain("Due within an hour");
    expect(html).toContain("<summary>Exact due time</summary>");
    for (const view of [html, details(row)]) {
      expect(view).toContain(`<time dateTime="${iso}">Due (UTC) ${iso}</time>`);
      expect(view).toContain("Dismiss reminder");
    }
    expect(inboxLine(row).at(-1)).toBe("Due within an hour");
  }
});

it.each([null, NaN, Infinity, 9e15])("omits an unavailable due time (%s) but keeps the actions", dueAt => {
  const row = reminder(dueAt);
  expect(inbox(row)).not.toMatch(/<time|<summary|Invalid Date/);
  expect(details(row)).not.toContain("<time");
  expect(inboxLine(row)).toEqual(["Review delivery", "Due within an hour"]);
  expect(inbox(row)).toContain("Open job");
  expect(details(row)).toContain("Dismiss reminder");
});
