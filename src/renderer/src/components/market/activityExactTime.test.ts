import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Activity, activityPreview } from "./MarketHome.js";
import { UNKNOWN_ACTIVITY_TIME, activityTimeLabel, exactActivityTime } from "./activityExactTime.js";
import { timeAgo } from "../../market.js";
import type { ActivityView } from "../../../../vendor/agenc-wallet/types.js";

function entry(id: string, ts: number, text = "Entry " + id): ActivityView {
  return { id, ts, kind: "earned", text, amount: null, agentId: null, jobId: null, signature: null } as ActivityView;
}

describe("exact activity times", () => {
  it("formats the same timestamp as local date, local time with zone and UTC", () => {
    // 23:30 UTC on Dec 20 is already Dec 21 in Tokyo, and still Dec 20 in Los Angeles.
    const ts = Date.UTC(2026, 11, 20, 23, 30, 5);
    const tokyo = exactActivityTime(ts, { locale: "en-US", timeZone: "Asia/Tokyo" });
    expect(tokyo.valid).toBe(true);
    expect(tokyo.iso).toBe("2026-12-20T23:30:05.000Z");
    expect(tokyo.text).toContain("Dec 21, 2026");
    expect(tokyo.text).toMatch(/08:30:05/);
    expect(tokyo.text).toMatch(/GMT\+9|JST/);
    expect(tokyo.text).toContain("(UTC 2026-12-20T23:30:05.000Z)");

    const la = exactActivityTime(ts, { locale: "en-US", timeZone: "America/Los_Angeles" });
    expect(la.text).toContain("Dec 20, 2026");
    expect(la.text).toMatch(/03:30:05/);
    expect(la.text).toMatch(/PST|GMT-8/);
    expect(la.iso).toBe(tokyo.iso);
  });

  it("handles missing or invalid timestamps without throwing", () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, 8.64e15 + 1, undefined, null, "yesterday"]) {
      const exact = exactActivityTime(bad);
      expect(exact).toEqual({ valid: false, iso: null, text: UNKNOWN_ACTIVITY_TIME });
    }
    expect(activityTimeLabel("unknown time", exactActivityTime(Number.NaN))).toBe("unknown time. " + UNKNOWN_ACTIVITY_TIME);
  });

  it("keeps the relative time visible and exposes the exact time to pointer, keyboard and screen reader users", () => {
    const ts = Date.UTC(2026, 11, 20, 23, 30, 5);
    const html = renderToStaticMarkup(createElement(Activity, { activity: [entry("a", ts)] }));
    const relative = timeAgo(ts);
    const exact = exactActivityTime(ts);
    expect(html).toContain(">" + relative + "<span");
    const time = /<time [^>]*>/.exec(html)?.[0] ?? "";
    
    expect(time).toContain('tabindex="0"');
    expect(time).toContain('title="' + exact.text.replace(/"/g, "&quot;") + '"');
    expect(time).toContain('aria-label="' + relative + ". " + exact.text.replace(/"/g, "&quot;") + '"');
    expect(html).toContain('<span class="market-activity-exact" aria-hidden="true">' + exact.text + "</span>");
  });

  it("renders invalid timestamps gracefully", () => {
    const html = renderToStaticMarkup(createElement(Activity, { activity: [entry("bad", Number.NaN)] }));
    expect(html).toContain("unknown time");
    expect(html).toContain(UNKNOWN_ACTIVITY_TIME);
    expect(html).not.toMatch(/datetime=/i);
    expect(html).not.toContain("Invalid Date");
  });

  it("preserves order, the six-row preview and the Show all control", () => {
    const base = Date.UTC(2026, 11, 21, 0, 0, 0);
    const activity = Array.from({ length: 8 }, (_, i) => entry("e" + i, base - i * 3600_000, "Row number " + i));
    const html = renderToStaticMarkup(createElement(Activity, { activity }));
    expect(html).toContain("Show all 8");
    expect(html).not.toContain("Show less");
    const positions = Array.from({ length: 6 }, (_, i) => html.indexOf("Row number " + i));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(html).not.toContain("Row number 6");
    expect(html).not.toContain("Row number 7");
    expect((html.match(/<time /g) ?? []).length).toBe(6);
  });

  it("expands to every row on Show all and collapses back to six on Show less", () => {
    const rows = Array.from({ length: 8 }, (_, i) => i);
    expect(activityPreview(rows, false)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(activityPreview(rows, true)).toEqual(rows);
    expect(activityPreview(rows, false)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("renders nothing for an empty list and no Show all for six or fewer rows", () => {
    expect(renderToStaticMarkup(createElement(Activity, { activity: [] }))).toBe("");
    const html = renderToStaticMarkup(createElement(Activity, { activity: [entry("a", Date.now())] }));
    expect(html).not.toContain("Show all");
  });
});
