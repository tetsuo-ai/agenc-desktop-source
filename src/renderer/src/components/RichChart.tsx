import { useEffect, useId, useMemo, useRef, useState, type JSX, type KeyboardEvent, type PointerEvent } from "react";
import { formatChartNumber, layoutRichChart, nearestMarksByPixel, parseRichChart, RICH_CHART_MAX_SOURCE, type ChartLayout, type ChartPoint, type RichChartSpec } from "../richChart";
import { chartColor, chartStaticLayers, drawsEveryPoint } from "./richChartLayers";
import "../chart-theme.css";
import "./rich-chart.css";

const color = chartColor;
const bound = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
function useChartWidth(ref: React.RefObject<HTMLDivElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const node = ref.current; if (!node) return;
    let frame = 0;
    const update = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => setWidth(Math.max(80, Math.round(node.getBoundingClientRect().width)))); };
    update();
    const observer = new ResizeObserver(update); observer.observe(node);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [ref]);
  return width;
}
export function RichChart({ source }: { source: string }): JSX.Element {
  const parsed = useMemo(() => parseRichChart(source), [source]);
  if (!parsed.ok) {
    return <div className="rich-chart rich-chart-error" role="note">
      <p>Chart preview unavailable</p><p className="rich-chart-hint">{parsed.error}</p>
      <details className="rich-chart-source"><summary>View chart source</summary><pre><code>{source.slice(0, RICH_CHART_MAX_SOURCE)}</code></pre>{source.length > RICH_CHART_MAX_SOURCE && <p>Source preview truncated.</p>}</details>
    </div>;
  }
  return <ChartPreview key={source} chart={parsed.chart} />;
}
/** A Core display attachment is validated in displaySpec.ts before reaching this view. */
export function RichChartData({ chart }: { chart: RichChartSpec }): JSX.Element {
  return <ChartPreview chart={chart} />;
}
function piePath(cx: number, cy: number, radius: number, start: number, end: number, inner: number): string {
  const x1 = cx + Math.cos(start) * radius, y1 = cy + Math.sin(start) * radius, x2 = cx + Math.cos(end) * radius, y2 = cy + Math.sin(end) * radius;
  const large = end - start > Math.PI ? 1 : 0;
  if (inner === 0) return `M${cx} ${cy} L${x1} ${y1} A${radius} ${radius} 0 ${large} 1 ${x2} ${y2} Z`;
  const ix1 = cx + Math.cos(start) * inner, iy1 = cy + Math.sin(start) * inner, ix2 = cx + Math.cos(end) * inner, iy2 = cy + Math.sin(end) * inner;
  return `M${x1} ${y1} A${radius} ${radius} 0 ${large} 1 ${x2} ${y2} L${ix2} ${iy2} A${inner} ${inner} 0 ${large} 0 ${ix1} ${iy1} Z`;
}
function csv(chart: RichChartSpec): string {
  const q = (value: string | number) => {
    const plain = String(value);
    const safe = typeof value === "string" && /^[=+@\-\t\r]/.test(plain) ? `'${plain}` : plain;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  if (chart.kind === "pie") return ["Label,Value", ...chart.slices.map(s => `${q(s.label)},${s.value}`)].join("\r\n");
  if (chart.kind === "category") return [ ["Category", ...chart.series.map(s => s.name)].map(q).join(","), ...chart.categories.map((c, i) => [q(c), ...chart.series.map(s => (s.data as number[])[i] === undefined ? "" : String((s.data as number[])[i]))].join(",")) ].join("\r\n");
  return ["Series,X,Y,Label", ...chart.series.flatMap(s => (s.data as ChartPoint[]).map(p => `${q(s.name)},${p.x},${p.y},${q(p.label)}`))].join("\r\n");
}
// Lists are keyed by position: Core requires neither unique series names nor
// unique slice labels, and a pie folds its smallest slices into "Other".
function ChartPreview({ chart }: { chart: RichChartSpec }): JSX.Element {
  const id = useId(), box = useRef<HTMLDivElement>(null), width = useChartWidth(box);
  const legend = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(() => chart.series.map(() => true));
  const [index, setIndex] = useState<number | null>(null);
  const [showData, setShowData] = useState(false);
  const [copied, setCopied] = useState(false);
  const layout = useMemo(() => layoutRichChart(chart, width, visible), [chart, width, visible]);
  // Built once per layout, so inspecting a point does not redraw every mark.
  const staticLayers = useMemo(() => chart.kind === "pie" ? null : chartStaticLayers(chart, layout, visible), [chart, layout, visible]);
  const noData = chart.kind === "pie" ? chart.slices.every(s => s.value === 0) : chart.series.every(s => s.data.length === 0);
  const xSlots = useMemo(() => chart.kind === "pie" ? layout.pieSlices.map((_, i) => i) : chart.kind === "category" ? chart.categories.map((_, i) => i) : [...new Set(layout.marks.map(m => (chart.series[m.seriesIndex]!.data as ChartPoint[])[m.pointIndex]!.x))].sort((a, b) => a - b), [chart, layout]);
  const xPixels = useMemo(() => {
    const pixels = new Map<number, number>();
    if (chart.kind === "xy") for (const mark of layout.marks) pixels.set((chart.series[mark.seriesIndex]!.data as ChartPoint[])[mark.pointIndex]!.x, mark.x);
    return pixels;
  }, [chart, layout]);
  const hovered = index === null || xSlots.length === 0 ? null : xSlots[bound(index, 0, xSlots.length - 1)]!;
  const hoverMarks = hovered === null ? [] : chart.kind === "category" ? layout.marks.filter(m => m.pointIndex === hovered) : chart.kind === "xy" ? nearestMarksByPixel(layout.marks, chart.series.length, xPixels.get(hovered) ?? layout.width / 2, { x: hovered, xOf: mark => (chart.series[mark.seriesIndex]!.data as ChartPoint[])[mark.pointIndex]!.x }) : [];
  const hoverX = hovered !== null && chart.kind === "xy" ? xPixels.get(hovered) ?? layout.width / 2 : hoverMarks[0]?.x ?? layout.width / 2;
  const hoverY = hoverMarks[0]?.y ?? layout.height / 2;
  const hasSideRoom = hoverX + 206 <= layout.width || hoverX - 206 >= 0;
  const tooltipLeft = hoverX + 206 <= layout.width ? hoverX + 14 : hoverX - 206 >= 0 ? hoverX - 206 : bound(hoverX - 96, 4, layout.width - 196);
  const tooltipTop = bound(hoverY > (hasSideRoom ? 130 : 160) ? hoverY - 120 : hoverY + 16, 4, layout.height - 112);
  const selectPoint = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect(); const x = event.clientX - rect.left, y = event.clientY - rect.top;
    if (chart.kind === "pie") { const angle = Math.atan2(y - 150, x - layout.width / 2); const normalized = angle < -Math.PI / 2 ? angle + Math.PI * 2 : angle; const found = layout.pieSlices.findIndex(s => normalized >= s.start && normalized <= s.end); setIndex(found < 0 ? null : found); return; }
    if (!xSlots.length) return;
    const nearest = chart.kind === "category" ? Math.round((layout.orientation === "horizontal" ? (y - layout.plot.top) / (layout.plot.bottom - layout.plot.top) : (x - layout.plot.left) / (layout.plot.right - layout.plot.left)) * xSlots.length - .5) : xSlots.reduce((best, slot, i) => Math.abs((xPixels.get(slot) ?? 0) - x) < Math.abs((xPixels.get(xSlots[best]!) ?? 0) - x) ? i : best, 0);
    setIndex(bound(nearest, 0, xSlots.length - 1));
  };
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => { if (e.key === "Escape") { setIndex(null); return; } if (!xSlots.length) return; let next = index ?? 0; if (e.key === "ArrowRight" || e.key === "ArrowDown") next++; else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next--; else if (e.key === "Home") next = 0; else if (e.key === "End") next = xSlots.length - 1; else return; e.preventDefault(); setIndex(bound(next, 0, xSlots.length - 1)); };
  const toggle = (i: number) => setVisible(previous => previous.filter(Boolean).length === 1 && previous[i] ? previous : previous.map((v, j) => j === i ? !v : v));
  const hasHidden = chart.kind !== "pie" && visible.includes(false);
  // The button ends the legend, so showing and hiding it moves neither the header's buttons nor the toggles.
  // It leaves with the last hidden series, so focus goes to the first series toggle.
  const showAll = () => { setVisible(chart.series.map(() => true)); setIndex(null); legend.current?.querySelector("button")?.focus(); };
  const copy = async () => { try { const text = csv(chart); if (window.agenc) await window.agenc.clipboardWrite(text); else await navigator.clipboard.writeText(text); setCopied(true); window.setTimeout(() => setCopied(false), 1500); } catch { setCopied(false); } };
  const xText = hovered === null ? "" : chart.kind === "category" ? chart.categories[hovered]! : chart.kind === "pie" ? layout.pieSlices[hovered]?.label ?? "" : formatChartNumber(hovered, chart.xFormat, true);
  return <figure className="rich-chart" aria-labelledby={`${id}-caption`}>
    <header className="rich-chart-header"><div><figcaption id={`${id}-caption`} className="rich-chart-caption">{chart.title}</figcaption>{chart.subtitle && <p className="rich-chart-subtitle">{chart.subtitle}</p>}</div><div className="rich-chart-actions"><button type="button" aria-pressed={showData} onClick={() => setShowData(v => !v)}>Data</button><button type="button" onClick={copy}>{copied ? "Copied" : "Copy CSV"}</button></div></header>
    <div className="rich-chart-legend" aria-label="Chart series" ref={legend}>{chart.kind === "pie" ? layout.pieSlices.map((s, i) => <span key={i}><i style={{ background: color(i) }} />{s.label} {formatChartNumber(s.percent, { style: "percent", decimals: 0 })}</span>) : chart.series.map((s, i) => <button type="button" key={i} aria-pressed={visible[i]} onClick={() => toggle(i)} className={visible[i] ? "" : "is-hidden"}><i style={{ background: color(i) }} />{s.name}</button>)}{hasHidden && <button type="button" className="rich-chart-show-all" onClick={showAll}>Show all series</button>}</div>
    <div className="rich-chart-plot" ref={box}>
      {width === 0 ? <div className="rich-chart-pending" role="status">Preparing chart…</div> : <>
      <svg className="rich-chart-svg" width={layout.width} height={layout.height} role="img" tabIndex={0} aria-labelledby={`${id}-title`} aria-describedby={`${id}-description`} onPointerMove={selectPoint} onPointerLeave={() => setIndex(null)} onKeyDown={onKey}>
        <title id={`${id}-title`}>{chart.title}</title><desc id={`${id}-description`}>{`${chart.kind} chart. Use arrow keys to inspect values; Home and End jump to the edges; Escape clears inspection. Use Data for the accessible table.`}</desc>
        {chart.kind !== "pie" && <>
          {staticLayers}
          {hoverMarks.map(m => { const s = chart.series[m.seriesIndex]!; return s.type === "bar" || drawsEveryPoint(s) ? null : <circle key={`${m.seriesIndex}-${m.pointIndex}`} className="rich-chart-point" cx={m.x} cy={m.y} r={3.5} fill={color(m.seriesIndex)} />; })}
          {hovered !== null && hoverMarks.length > 0 && <line className="rich-chart-crosshair" x1={hoverX} x2={hoverX} y1={layout.plot.top} y2={layout.plot.bottom} />}
        </>}
        {chart.kind === "pie" && layout.pieSlices.map((s, i) => { const radius = Math.min(118, layout.width * .27); const mid = (s.start + s.end) / 2; return <g key={i}><path d={piePath(layout.width / 2, 150, radius, s.start, s.end, chart.donut ? radius * .54 : 0)} fill={color(i)} /><title>{`${s.label}: ${s.valueLabel ?? formatChartNumber(s.value, chart.format, true)}`}</title>{s.percent >= .08 && <text className="rich-chart-pie-label" x={layout.width / 2 + Math.cos(mid) * radius * .76} y={150 + Math.sin(mid) * radius * .76} textAnchor="middle" dominantBaseline="middle">{formatChartNumber(s.percent, { style: "percent", decimals: 0 })}</text>}</g>; })}
      </svg>
      {width > 0 && noData && <div className="rich-chart-empty">No chart data</div>}
      {hovered !== null && !noData && <div className="rich-chart-tooltip" role="status" style={{ left: chart.kind === "pie" ? bound(layout.width / 2 + 12, 4, layout.width - 196) : tooltipLeft, top: chart.kind === "pie" ? 30 : tooltipTop }}><strong>{xText}</strong>{chart.kind === "pie" ? <div><i style={{ background: color(hovered) }} />{layout.pieSlices[hovered]?.valueLabel ?? formatChartNumber(layout.pieSlices[hovered]?.value ?? 0, chart.format, true)}</div> : hoverMarks.map(m => <div key={m.seriesIndex}><i style={{ background: color(m.seriesIndex) }} />{chart.series[m.seriesIndex]!.name}<b>{formatChartNumber(m.value, chart.series[m.seriesIndex]!.format ?? chart.format, true)}</b></div>)}</div>}
      </>}
    </div>
    {showData && <div className="rich-chart-table-scroll"><table><caption>{chart.title} data</caption><thead><tr>{(chart.kind === "pie" ? ["Slice", "Value"] : chart.kind === "category" ? [chart.xLabel || "Category", ...chart.series.map(s => s.name)] : ["Series", chart.xLabel || "X", chart.yLabel || "Value", "Label"]).map((h, i) => <th scope="col" key={i}>{h}</th>)}</tr></thead><tbody>{chart.kind === "pie" ? chart.slices.map((s, i) => <tr key={i}><th scope="row">{s.label}</th><td>{formatChartNumber(s.value, chart.format, true)}</td></tr>) : chart.kind === "category" ? chart.categories.map((c, i) => <tr key={i}><th scope="row">{c}</th>{chart.series.map((s, j) => <td key={j}>{(s.data as number[])[i] === undefined ? "" : formatChartNumber((s.data as number[])[i]!, s.format ?? chart.format, true)}</td>)}</tr>) : chart.series.flatMap((s, j) => (s.data as ChartPoint[]).map((p, i) => <tr key={`${j}-${i}`}><th scope="row">{s.name}</th><td>{formatChartNumber(p.x, chart.xFormat, true)}</td><td>{formatChartNumber(p.y, s.format ?? chart.format, true)}</td><td>{p.label}</td></tr>))}</tbody></table></div>}
  </figure>;
}
