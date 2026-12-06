import type { JSX } from "react";
import type { ChartLayout, RichChartSpec } from "../richChart";

export const chartColor = (i: number) => `var(--chart-${i % 8 + 1})`;
const color = chartColor;
function pathFor(points: readonly { x: number; y: number }[]): string { return points.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(" "); }

/** A line or area series shows its points only when it has 12 or fewer, or at the inspected point. */
export function drawsEveryPoint(series: RichChartSpec["series"][number]): boolean {
  return series.type === "scatter" || series.data.length <= 12;
}

/**
 * Everything a category or xy chart draws that does not depend on the
 * inspected point: grid, ticks, axis titles, baseline, lines, areas, bars and
 * points always shown. ChartPreview builds this once per layout, so moving the
 * pointer redraws only the crosshair, the inspected points and the tooltip.
 */
export function chartStaticLayers(chart: RichChartSpec, layout: ChartLayout, visible: readonly boolean[]): JSX.Element {
  return <>
    <g className="rich-chart-grid" aria-hidden="true">{layout.yTicks.map((t, i) => <line key={i} x1={layout.plot.left} x2={layout.plot.right} y1={Math.round(t.position) + .5} y2={Math.round(t.position) + .5} />)}</g>
    <g className="rich-chart-tick" aria-hidden="true">
      {layout.yTicks.map((t, i) => <text key={`y${i}`} x={layout.plot.left - 9} y={t.position} textAnchor="end" dominantBaseline="middle"><title>{layout.categoryTicks.find(c => c.position === t.position)?.fullLabel ?? t.label}</title>{t.label}</text>)}
      {layout.xTicks.map((t, i) => <text key={`x${i}`} x={t.position} y={layout.plot.bottom + 17} textAnchor="middle"><title>{layout.categoryTicks.find(c => c.position === t.position)?.fullLabel ?? t.label}</title>{t.label}</text>)}
      {layout.rightTicks.map((t, i) => <text key={`r${i}`} x={layout.plot.right + 8} y={t.position} dominantBaseline="middle">{t.label}</text>)}
    </g>
    {chart.yLabel && <text className="rich-chart-axis-title" x={4} y={13} textAnchor="start">{chart.yLabel}</text>}
    {chart.xLabel && <text className="rich-chart-axis-title" x={(layout.plot.left + layout.plot.right) / 2} y={layout.height - 7} textAnchor="middle">{chart.xLabel}</text>}
    {chart.series.some(s => s.type === "bar") && <line className="rich-chart-baseline" x1={layout.orientation === "horizontal" ? layout.zero : layout.plot.left} x2={layout.orientation === "horizontal" ? layout.zero : layout.plot.right} y1={layout.orientation === "horizontal" ? layout.plot.top : layout.zero} y2={layout.orientation === "horizontal" ? layout.plot.bottom : layout.zero} />}
    {chart.series.map((s, i) => visible[i] && (s.type === "line" || s.type === "area") && (() => { const points = layout.marks.filter(m => m.seriesIndex === i); if (!points.length) return null; const line = pathFor(points); const area = `${line} ${[...points].reverse().map(p => `L${p.x.toFixed(2)} ${p.baseY.toFixed(2)}`).join(" ")} Z`; return <g key={i}>{s.type === "area" && <path d={area} fill={color(i)} opacity=".13" />}<path className="rich-chart-line" d={line} stroke={color(i)} /></g>; })())}
    {layout.marks.map((m, i) => { const s = chart.series[m.seriesIndex]!; return s.type === "bar" ? <rect key={i} className="rich-chart-bar" x={m.barX} y={m.barY} width={m.barWidth} height={m.barHeight} fill={color(m.seriesIndex)} /> : drawsEveryPoint(s) ? <circle key={i} className="rich-chart-point" cx={m.x} cy={m.y} r={s.type === "scatter" ? 4 : 3.5} fill={color(m.seriesIndex)} /> : null; })}
  </>;
}
