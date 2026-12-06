import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent, type MiniDom } from "./helpers/mini-dom.js";
import { parseCoreDisplayRichChart, parseRichChart } from "../src/renderer/src/richChart.js";

// Counts how often the chart builds the layers that do not depend on the
// inspected point.
const layers = vi.hoisted(() => ({ built: 0 }));
vi.mock("../src/renderer/src/components/richChartLayers", async importOriginal => {
  const actual = await importOriginal<typeof import("../src/renderer/src/components/richChartLayers")>();
  return {
    ...actual,
    chartStaticLayers: (...args: Parameters<typeof actual.chartStaticLayers>) => {
      layers.built += 1;
      return actual.chartStaticLayers(...args);
    },
  };
});

describe("Core chart caps", () => {
  const category = (count: number) => ({ version: 1, kind: "category", title: "Sectors",
    categories: Array.from({ length: count }, (_, i) => `c${i}`),
    series: [{ name: "Weight", values: Array.from({ length: count }, (_, i) => i) }] });
  const xy = (perSeries: number) => ({ version: 1, kind: "xy", title: "Risk",
    series: [0, 1].map(s => ({ name: `s${s}`, data: Array.from({ length: perSeries }, (_, i) => ({ x: i, y: s })) })) });

  it("accepts what Core accepts: 500 categories and 5,000 xy points in all series", () => {
    expect(parseCoreDisplayRichChart(category(500))?.categories).toHaveLength(500);
    expect(parseCoreDisplayRichChart(xy(2500))?.series).toHaveLength(2);
  });

  it("refuses what Core refuses: 501 categories or more than 5,000 xy points", () => {
    expect(parseCoreDisplayRichChart(category(501))).toBeNull();
    expect(parseCoreDisplayRichChart(xy(2501))).toBeNull();
  });
});

describe("inspecting a chart point", () => {
  let dom: MiniDom;
  beforeEach(() => {
    vi.resetModules();
    dom = installMiniDom();
    vi.stubGlobal("requestAnimationFrame", (callback: (time: number) => void) => setTimeout(() => callback(0), 0));
    vi.stubGlobal("cancelAnimationFrame", (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle));
    layers.built = 0;
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("redraws only the crosshair, the inspected point and the tooltip, never every mark", async () => {
    const { createRoot } = await import("react-dom/client");
    const { RichChartData } = await import("../src/renderer/src/components/RichChart.js");
    const labels = Array.from({ length: 20 }, (_, i) => `d${i}`);
    const parsed = parseRichChart(JSON.stringify({ version: 1, kind: "category", title: "Visitors", categories: labels,
      series: [{ type: "line", name: "Visits", data: labels.map((_, i) => i * 3) }] }));
    if (!parsed.ok) throw new Error(parsed.error);
    const container = dom.document.createElement("div");
    dom.document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    await act(async () => { root.render(createElement(RichChartData, { chart: parsed.chart })); });
    // The chart measures its width on the next frame, then lays out.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
    const svg = dom.document.querySelector("svg");
    if (svg === null) throw new Error("chart did not render");
    const builtForLayout = layers.built;
    expect(builtForLayout).toBeGreaterThan(0);
    // A 20-point line shows no points until one is inspected.
    expect(dom.document.querySelectorAll("circle.rich-chart-point")).toHaveLength(0);

    for (let step = 0; step < 3; step += 1) {
      await act(async () => { svg.dispatchEvent(new MiniEvent("keydown", { key: "ArrowRight" })); });
    }

    expect(dom.document.querySelector(".rich-chart-tooltip")?.textContent).toContain("d3");
    expect(dom.document.querySelectorAll("circle.rich-chart-point")).toHaveLength(1);
    expect(dom.document.querySelectorAll("line.rich-chart-crosshair")).toHaveLength(1);
    expect(layers.built).toBe(builtForLayout);
    await act(async () => { root.unmount(); });
  });
});
