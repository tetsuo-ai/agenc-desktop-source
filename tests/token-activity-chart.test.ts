import { expect, it } from "vitest";
import { activityCanvasSize, activityAxisTicks } from "../src/renderer/src/components/TokenActivity";

it("sizes the backing bitmap in device pixels and keeps CSS geometry", () => {
  expect(activityCanvasSize(320, 144, 2)).toEqual({ pixelWidth: 640, pixelHeight: 288, cssWidth: 320, cssHeight: 144, scale: 2 });
});

it("labels activity and cumulative burn with nice, compact ticks including zero", () => {
  for (const max of [8100, 8000000]) {
    const ticks = activityAxisTicks(max, 144);
    expect(ticks.length).toBeGreaterThanOrEqual(3);
    expect(ticks.length).toBeLessThanOrEqual(7);
    expect(ticks[0]?.label).toBe("0");
    expect(ticks.at(-1)?.value).toBeGreaterThanOrEqual(max);
  }
  expect(activityAxisTicks(8000000, 144).some(t => t.label.includes("M"))).toBe(true);
  expect(activityAxisTicks(10000, 144).map(t => t.label)).toContain("5K");
  expect(activityAxisTicks(10000, 144).map(t => t.label)).not.toContain("5.0K");
});
