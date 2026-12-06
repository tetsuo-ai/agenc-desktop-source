import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACTIVITY_WINDOW_DAYS,
  activityBarLayout,
  activityCostLabel,
  activityDayKey,
  activityDimension,
  activityIndexAt,
  activityStats,
  buildActivityRows,
  TokenActivityDashboard,
  type DayRow,
} from "../src/renderer/src/components/TokenActivity.js";
import { listDays, recordTurnUsage, type DayBucket } from "../src/renderer/src/usageLocal.js";

const bucket: DayBucket = {
  date: "2026-09-01", turns: 1, inputTokens: 10, outputTokens: 2, totalTokens: 12,
  costUsd: 0, costKnown: false,
  byProvider: { openai: { totalTokens: 12, costUsd: 0, costKnown: false } },
  byModel: { model: { totalTokens: 12, costUsd: 0, costKnown: false } },
  byPair: { "openai:model": { totalTokens: 12, costUsd: 0, costKnown: false } },
};

const unfiltered = { provider: null, model: null };

function stubStorage(): void {
  const entries = new Map<string, string>();
  vi.stubGlobal("window", { localStorage: {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
    key: (index: number) => [...entries.keys()][index] ?? null,
    get length() { return entries.size; },
  } });
}

/**
 * A tester's ledger: nine turns on 17 Sep (8.1M) and one on 18 Sep
 * (314.6k), 10 turns and 8.3M in / 99.8k out in total. Timestamps are local
 * and sit on both sides of a UTC day boundary (00:30 and 23:59) so a UTC
 * keyed reader or writer would land a day off in any non-UTC zone.
 */
function recordOwnerLedger(): void {
  vi.setSystemTime(new Date("2026-09-17T15:00:00"));
  for (let turn = 0; turn < 9; turn += 1) {
    recordTurnUsage({ inputTokens: 890_000, outputTokens: 10_000, totalTokens: 900_000, costUsd: 0 }, "openai", "model", `a:${turn}`);
  }
  vi.setSystemTime(new Date("2026-09-18T00:30:00"));
  recordTurnUsage({ inputTokens: 304_800, outputTokens: 9_800, totalTokens: 314_600, costUsd: 0 }, "openai", "model", "b:0");
  vi.setSystemTime(new Date("2026-09-18T23:59:00"));
}

function ownerRows(): readonly DayRow[] {
  stubStorage();
  vi.useFakeTimers();
  recordOwnerLedger();
  return buildActivityRows(listDays(), unfiltered);
}

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("activity cost availability", () => {
  it.each([
    { provider: null, model: null },
    { provider: "openai", model: null },
    { provider: null, model: "model" },
    { provider: "openai", model: "model" },
  ])("preserves unknown cost for filter %j", (filter) => {
    const dimension = activityDimension(bucket, filter);
    expect(dimension).toMatchObject({ tokens: 12, costKnown: false });
    expect(activityCostLabel(dimension.cost, dimension.costKnown)).toBe("Not available");
  });

  it("distinguishes known zero cost from missing cost evidence", () => {
    expect(activityCostLabel(0, true)).toBe("$0.00");
    expect(activityDimension({ ...bucket, costKnown: undefined }, unfiltered).costKnown).toBe(false);
  });

  it.each([false, true])("preserves sub-cent precision in detailed costs (estimated: %s)", estimated => {
    vi.stubGlobal("navigator", { language: "en-US" });
    expect(activityCostLabel(0.0049, true, estimated, true)).toBe(
      estimated ? "$0.0049 estimated" : "$0.0049",
    );
    expect(activityCostLabel(0.0049, false, estimated, true)).toBe("Not available");
    // Summary totals retain their existing two-decimal formatting.
    expect(activityCostLabel(0.0049, true, estimated)).toBe(
      estimated ? "$0.00 estimated" : "$0.00",
    );
  });

  it("renders missing monthly and annual costs as Not available", () => {
    stubStorage();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-01T12:00:00Z"));
    recordTurnUsage({ inputTokens: 10, outputTokens: 2, totalTokens: 12, costUsd: 0, costKnown: false }, "openai", "model", "t");
    const markup = renderToStaticMarkup(createElement(TokenActivityDashboard));
    expect(markup).toContain('class="tka-cost">Not available');
    expect(markup).toContain('<strong>Not available</strong><span>cost</span>');
    expect(markup).not.toContain("$0.00");
  });
});

describe("activity rows, stats and chart geometry", () => {
  it("buckets the ledger into 365 local days with the peak day beside today", () => {
    const rows = ownerRows();
    expect(rows).toHaveLength(ACTIVITY_WINDOW_DAYS);
    expect(rows[364]).toMatchObject({ key: "2026-09-18", tokens: 314_600, turns: 1, input: 304_800, output: 9_800 });
    expect(rows[363]).toMatchObject({ key: "2026-09-17", tokens: 8_100_000, turns: 9, input: 8_010_000, output: 90_000 });
    expect(rows.filter((row) => row.tokens > 0).map((row) => row.key)).toEqual(["2026-09-17", "2026-09-18"]);
    expect(rows.reduce((sum, row) => sum + row.tokens, 0)).toBe(8_414_600);
    expect(rows[0]?.key).toBe("2025-09-19");
    for (const row of rows) {
      // Every slot is a local midnight keyed the way the ledger writes days.
      expect(row.date.getHours()).toBe(0);
      expect(activityDayKey(row.date)).toBe(row.key);
    }
  });

  it("averages the 12 month total over calendar days, not over the days with data", () => {
    const stats = activityStats(ownerRows());
    expect(stats).toMatchObject({ total: 8_414_600, peak: 8_100_000, today: 314_600, monthPrefix: "2026-09", costKnown: false });
    expect(stats.dailyAvg).toBeCloseTo(8_414_600 / ACTIVITY_WINDOW_DAYS, 6);
    expect(stats.dailyAvg).not.toBeCloseTo(8_414_600 / 2, 0);
    expect(stats.month).toMatchObject({ tokens: 8_414_600, turns: 10, input: 8_314_800, output: 99_800, costKnown: false });
    expect(activityStats([]).dailyAvg).toBe(0);
  });

  it("renders a tester's ledger with a daily average that squares with the 12 month total", () => {
    ownerRows();
    const markup = renderToStaticMarkup(createElement(TokenActivityDashboard)).replace(/<!--.*?-->/g, "");
    expect(markup).toContain("<strong>8.4M</strong><span>12 mo</span>");
    expect(markup).toContain("<strong>23.1k</strong><span>daily avg</span>");
    expect(markup).toContain("<strong>8.1M</strong><span>peak</span>");
    expect(markup).toContain("<strong>314.6k</strong><span>today</span>");
    expect(markup).toContain("<strong>Not available</strong><span>cost</span>");
    expect(markup).not.toContain("<strong>4.2M</strong>");
    expect(markup).toContain("<span>10 turns</span>");
    expect(markup).toContain("8.3M in / 99.8k out");
    expect(markup).toContain('class="tka-total">8.4M tok');
    expect(markup).toContain("Sep 18 · 314.6k");
    expect(markup).toContain("Average per calendar day over the last 365 days");
  });

  it.each([
    { width: 600, dpr: 2 },
    { width: 600, dpr: 1 },
    { width: 320, dpr: 1 },
    { width: 1200, dpr: 2 },
    { width: 640, dpr: 1.5 },
  ])("draws the peak day as a full height bar at least two CSS px wide for %j", ({ width, dpr }) => {
    const rows = ownerRows();
    const layout = activityBarLayout(rows, width, 128, dpr);
    expect(layout.bars).toHaveLength(ACTIVITY_WINDOW_DAYS);
    const drawn = layout.bars.filter((bar) => bar.height > 0);
    expect(drawn.map((bar) => bar.index)).toEqual([363, 364]);
    const [peak, today] = drawn as [typeof drawn[0], typeof drawn[0]];
    expect(peak.height).toBe(layout.chartHeight);
    expect(peak.normalized).toBe(1);
    expect(peak.width).toBeGreaterThanOrEqual(2);
    expect(today.height).toBeGreaterThan(1.2);
    expect(today.height).toBeLessThan(layout.chartHeight / 4);
    expect(today.width).toBeGreaterThanOrEqual(1 / dpr - 1e-9);
    expect(peak.x).toBeLessThan(today.x);
    for (const bar of layout.bars) {
      // Edges sit on the device pixel grid and inside the canvas.
      expect(Math.abs(bar.x * dpr - Math.round(bar.x * dpr))).toBeLessThan(1e-6);
      expect(Math.abs((bar.x + bar.width) * dpr - Math.round((bar.x + bar.width) * dpr))).toBeLessThan(1e-6);
      expect(bar.width).toBeGreaterThanOrEqual(1 / dpr - 1e-9);
      expect(bar.x).toBeGreaterThanOrEqual(0);
      expect(bar.x + bar.width).toBeLessThanOrEqual(width + 1e-9);
    }
  });

  it("keeps a wide chart's bars at slot width minus the gap", () => {
    const layout = activityBarLayout(ownerRows(), 1460, 128, 1);
    const slot = 1460 / ACTIVITY_WINDOW_DAYS;
    for (const bar of layout.bars.filter((entry) => entry.height > 0)) {
      expect(bar.width).toBeGreaterThanOrEqual(Math.floor(slot - 0.55));
      expect(bar.width).toBeLessThanOrEqual(Math.ceil(slot - 0.55));
    }
  });

  it("maps a pointer over the peak bar to the peak day rather than the empty day before it", () => {
    const rows = ownerRows();
    const layout = activityBarLayout(rows, 600, 128, 2);
    const peak = layout.bars[363] as (typeof layout.bars)[number];
    for (const x of [peak.x + peak.width / 2, peak.x + peak.width - 0.3]) {
      expect(activityIndexAt(x, 600, rows.length, "activity")).toBe(363);
    }
    expect(activityIndexAt(600, 600, rows.length, "activity")).toBe(364);
    expect(activityIndexAt(599, 600, rows.length, "activity")).toBe(364);
    expect(activityIndexAt(0, 600, rows.length, "activity")).toBe(0);
    expect(activityIndexAt(-5, 600, rows.length, "activity")).toBe(0);
    expect(activityIndexAt(600, 600, rows.length, "burn")).toBe(364);
    expect(activityIndexAt(300, 600, rows.length, "burn")).toBe(182);
    expect(activityIndexAt(10, 0, rows.length, "burn")).toBe(0);
  });

  it("scales a provider filter's rows and month header by its share of each day", () => {
    stubStorage();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-18T12:00:00"));
    recordTurnUsage({ inputTokens: 700, outputTokens: 100, totalTokens: 800, costUsd: 1, costKnown: true }, "openai", "a", "x:1");
    recordTurnUsage({ inputTokens: 150, outputTokens: 50, totalTokens: 200, costUsd: 0, costKnown: false }, "meta", "b", "x:2");
    const rows = buildActivityRows(listDays(), { provider: "openai", model: null });
    expect(rows[364]).toMatchObject({ tokens: 800, input: 680, output: 120, turns: 2, cost: 1, costKnown: true });
    const stats = activityStats(rows);
    expect(stats.month).toMatchObject({ tokens: 800, cost: 1, costKnown: true });
    expect(stats.dailyAvg).toBeCloseTo(800 / ACTIVITY_WINDOW_DAYS, 9);
  });
});


it("keeps estimated cost through storage, filters, monthly totals and rendering", () => {
  stubStorage();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-01T12:00:00"));
  recordTurnUsage({inputTokens: 10, outputTokens: 2, totalTokens: 12, costUsd: 0.5,
    costKnown: true, costEstimated: true}, "meta", "future-model", "estimate:1");
  const days = listDays();
  for (const filter of [unfiltered, {provider: "meta", model: null},
    {provider: null, model: "future-model"}, {provider: "meta", model: "future-model"}]) {
    const dim = activityDimension(days[0]!, filter);
    expect(dim).toMatchObject({cost: 0.5, costKnown: true, costEstimated: true});
    expect(activityCostLabel(dim.cost, dim.costKnown, dim.costEstimated)).toBe("$0.50 estimated");
    const stats = activityStats(buildActivityRows(days, filter));
    expect(stats.costEstimated).toBe(true);
    expect(stats.month.costEstimated).toBe(true);
  }
  expect(renderToStaticMarkup(createElement(TokenActivityDashboard))).toContain("$0.50 estimated");
});
