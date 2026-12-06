import { beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => {
  const series: Array<{ type: string; options: any; pane: number; setData: ReturnType<typeof vi.fn>; applyOptions: ReturnType<typeof vi.fn>; priceScale: ReturnType<typeof vi.fn>; createPriceLine: ReturnType<typeof vi.fn> }> = [];
  const scaleOptions = vi.fn();
  const timeScale = { setVisibleLogicalRange: vi.fn(), subscribeVisibleLogicalRangeChange: vi.fn(), unsubscribeVisibleLogicalRangeChange: vi.fn() };
  const paneHeight = vi.fn();
  const api = { addSeries: vi.fn((type: string, options: unknown, pane = 0) => { const item = { type, options, pane, setData: vi.fn(), applyOptions: vi.fn(), priceScale: vi.fn(() => ({ applyOptions: scaleOptions })), createPriceLine: vi.fn(() => ({ applyOptions: vi.fn() })) }; series.push(item); return item; }),
    priceScale: vi.fn(() => ({ applyOptions: scaleOptions })), timeScale: vi.fn(() => timeScale), panes: vi.fn(() => [{ setHeight: vi.fn() }, { setHeight: paneHeight }]),
    subscribeCrosshairMove: vi.fn(), unsubscribeCrosshairMove: vi.fn(), applyOptions: vi.fn(), resize: vi.fn(), takeScreenshot: vi.fn(), remove: vi.fn() };
  return { api, series, scaleOptions, timeScale, paneHeight, markers: vi.fn(() => ({ setMarkers: vi.fn() })), createChart: vi.fn(() => api) };
});
vi.mock("lightweight-charts", () => ({
  AreaSeries: "area", BarSeries: "bar", CandlestickSeries: "candle", ColorType: { Solid: "solid" },
  CrosshairMode: { Normal: 0 }, TickMarkType: { Year: 0, Month: 1, DayOfMonth: 2 }, HistogramSeries: "histogram", LineSeries: "line",
  createChart: mock.createChart, createSeriesMarkers: mock.markers,
}));
import { mountChart } from "../src/renderer/src/chartRuntime.js";
import { parseChartSpec } from "../src/renderer/src/chartSpec.js";

const input = { version: 1, kind: "timeseries", title: "ACME, daily", currency: "USD", series: [
  { type: "candlestick", name: "ACME", scale: "price", data: [
    { time: "2026-09-21", open: 1.12, high: 2, low: 1, close: 1.23 },
    { time: "2026-09-22", open: 1.23, high: 2, low: 1, close: 1.13 },
  ] },
  { type: "line", name: "SMA 50", scale: "price", data: [{ time: "2026-09-21", value: 1.123456 }, { time: "2026-09-22", value: 1.223456 }] },
  { type: "histogram", name: "Volume", scale: "volume", data: [{ time: "2026-09-21", value: 1000 }, { time: "2026-09-22", value: 1200 }] },
], markers: [{ time: "2026-09-22", text: "Event" }] };
const chart = () => { const result = parseChartSpec(JSON.stringify(input)); if (!result.ok) throw new Error(result.error); return result.chart; };

beforeEach(() => {
  mock.series.length = 0;
  vi.clearAllMocks();
  vi.stubGlobal("navigator", { language: "en-US" });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: (key: string) => ({ "--chart-up": "green", "--chart-down": "red", "--chart-volume-up": "rgba(0,128,0,.4)", "--chart-volume-down": "rgba(255,0,0,.4)", "--chart-background": "white", "--chart-axis-text": "black", "--chart-grid": "gray", "--chart-crosshair": "silver", "--chart-marker": "slategray", "--chart-label-text": "white", "--chart-1": "blue", "--chart-2": "orange" })[key as "--chart-up"] ?? "purple" }));
});

describe("lightweight chart mapping", () => {
  it("separates volume, uses directional opacity, plain precision and no logo or secondary labels", () => {
    const handle = mountChart({ closest: () => null } as unknown as HTMLElement, chart(), vi.fn(), "All");
    handle.resize(500, 400);
    expect(mock.createChart.mock.calls[0]![1]).toMatchObject({ layout: { attributionLogo: false, textColor: "black" }, rightPriceScale: { scaleMargins: { top: .16, bottom: .04 } } });
    expect(mock.series.map(item => item.type)).toEqual(["candle", "line", "line", "histogram"]);
    expect(mock.series[3]!.pane).toBe(1);
    expect(mock.series[3]!.options).toMatchObject({ priceScaleId: "volume", lastValueVisible: false, priceLineVisible: false, title: "" });
    expect(mock.series[3]!.setData).toHaveBeenCalledWith([{ ...input.series[2]!.data[0], color: "rgba(0,128,0,.4)" }, { ...input.series[2]!.data[1], color: "rgba(255,0,0,.4)" }]);
    expect(mock.paneHeight).toHaveBeenCalledWith(76);
    expect(mock.scaleOptions).toHaveBeenCalledWith({ visible: false, scaleMargins: { top: .08, bottom: 0 } });
    expect(mock.series[0]!.options.priceFormat.formatter(104.59)).toBe("104.59");
    expect(mock.series[0]!.createPriceLine).toHaveBeenCalledWith(expect.objectContaining({ price: 1.13, axisLabelColor: "red", axisLabelVisible: true, lineVisible: false, title: "" }));
    expect(mock.series[1]!.createPriceLine).toHaveBeenCalledWith(expect.objectContaining({ axisLabelColor: "red" }));
    expect(mock.series[2]!.options).toMatchObject({ color: "orange", lineWidth: 2, lastValueVisible: false });
    expect(mock.series[2]!.options.priceFormat.formatter(103.8902)).toBe("103.89");
    expect(mock.markers.mock.calls[0]![1][0]).toMatchObject({ shape: "arrowDown", color: "slategray" });
    handle.dispose();
    expect(mock.api.remove).toHaveBeenCalled();
  });
  it("keeps range on resize, switches modes for dense ranges, and follows crosshair time", () => {
    const inspect = vi.fn();
    const handle = mountChart({ closest: () => null } as unknown as HTMLElement, chart(), inspect, "All");
    handle.resize(500, 400);
    expect(mock.timeScale.setVisibleLogicalRange).toHaveBeenCalledWith({ from: -1, to: 2 });
    const count = mock.timeScale.setVisibleLogicalRange.mock.calls.length;
    handle.resize(420, 400);
    expect(mock.timeScale.setVisibleLogicalRange.mock.calls.length).toBe(count + 1);
    const callback = mock.api.subscribeCrosshairMove.mock.calls[0]![0] as (value: unknown) => void;
    callback({ time: "2026-09-22" });
    callback({});
    expect(inspect.mock.calls).toEqual([["2026-09-22"], [undefined]]);
    const rangeChanged = mock.timeScale.subscribeVisibleLogicalRangeChange.mock.calls[0]![0] as (value: unknown) => void;
    rangeChanged({ from: 0, to: 251 });
    expect(mock.series[0]!.applyOptions).toHaveBeenCalledWith({ visible: false });
    expect(mock.series[1]!.applyOptions).toHaveBeenCalledWith({ visible: true });
    rangeChanged({ from: 0, to: 60 });
    expect(mock.series[0]!.applyOptions).toHaveBeenCalledWith({ visible: true });
    handle.recolor();
    expect(mock.api.applyOptions).toHaveBeenCalled();
  });
});
