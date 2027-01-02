import { describe, expect, it } from "vitest";
import { chartRangeIndices } from "./chartPresentation.js";
import type { ChartSpec } from "./chartSpec.js";

function chartWithDates(dates: string[]): ChartSpec {
  return {
    version: 1,
    kind: "timeseries",
    title: "TEST, Daily",
    series: [{
      name: "TEST",
      scale: "price",
      type: "line",
      data: dates.map((time, index) => ({ time, value: 100 + index })),
    }],
  };
}

// Daily points on both sides of the UTC year boundary 2026 -> 2027.
const boundaryDates = ["2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"];
// Trading stops before New Year and resumes after it: no points on
// 2027-01-01..03, so the first in-year point is later than Jan 1 itself.
const gapDates = ["2026-12-15", "2026-12-16", "2026-12-31", "2027-01-04", "2027-01-05"];

describe("chartRangeIndices across the UTC year boundary", () => {
  it("YTD starts at the first point on or after Jan 1 UTC", () => {
    const chart = chartWithDates(boundaryDates);
    const { from, to } = chartRangeIndices(chart, "YTD");
    expect(from).toBe(3);
    expect(to).toBe(boundaryDates.length - 1);
    expect(boundaryDates[from]).toBe("2027-01-01");
    expect(boundaryDates[to]).toBe("2027-01-03");
  });

  it("All covers the whole series", () => {
    const chart = chartWithDates(boundaryDates);
    expect(chartRangeIndices(chart, "All")).toEqual({ from: 0, to: boundaryDates.length - 1 });
  });

  it("leaves the input chart unchanged", () => {
    const chart = chartWithDates(boundaryDates);
    const before = structuredClone(chart);
    chartRangeIndices(chart, "YTD");
    chartRangeIndices(chart, "All");
    expect(chart).toEqual(before);
    expect(chart.series[0]!.data.map(point => point.time)).toEqual(boundaryDates);
  });
});

describe("chartRangeIndices with a trading gap over New Year", () => {
  it("YTD starts at the first traded point of the new year, not at Jan 1", () => {
    const chart = chartWithDates(gapDates);
    const { from, to } = chartRangeIndices(chart, "YTD");
    expect(from).toBe(3);
    expect(to).toBe(gapDates.length - 1);
    expect(gapDates[from]).toBe("2027-01-04");
  });

  it("All still covers the whole gapped series", () => {
    const chart = chartWithDates(gapDates);
    expect(chartRangeIndices(chart, "All")).toEqual({ from: 0, to: gapDates.length - 1 });
  });

  it("leaves the gapped input chart unchanged", () => {
    const chart = chartWithDates(gapDates);
    const before = structuredClone(chart);
    chartRangeIndices(chart, "YTD");
    chartRangeIndices(chart, "All");
    expect(chart).toEqual(before);
    expect(chart.series[0]!.data.map(point => point.time)).toEqual(gapDates);
  });
});
