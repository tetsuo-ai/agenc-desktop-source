import { useEffect, useMemo, useRef, useState, type JSX } from "react";
import { chartRowsCsv, chartTimeLabel, chartValueLabel, parseChartSpec, type ChartSpec, type ChartTime } from "../chartSpec.js";
import { availableChartRanges, chartLegend, defaultChartRange, legendDropsToFit, shouldShowAsOf, type ChartRange } from "../chartPresentation.js";
import type { mountChart } from "../chartRuntime.js";
import "../chart-theme.css";
import "./financial-chart.css";

type MountedChart = ReturnType<typeof mountChart>;

export function FinancialChart({ source }: { source: string }): JSX.Element {
  const parsed = useMemo(() => parseChartSpec(source), [source]);
  if (!parsed.ok) return <div className="financial-chart financial-chart-error" role="note">
    <strong>Chart unavailable</strong><p>{parsed.error}</p>
    <details><summary>View chart JSON</summary><pre><code>{source}</code></pre></details>
  </div>;
  return <ChartView key={source} chart={parsed.chart} />;
}

function ChartView({ chart }: { chart: ChartSpec }): JSX.Element {
  const figure = useRef<HTMLElement>(null);
  const plot = useRef<HTMLDivElement>(null);
  const legendElement = useRef<HTMLDivElement>(null);
  const mounted = useRef<MountedChart | null>(null);
  const [visible, setVisible] = useState(false);
  const [ready, setReady] = useState(false);
  const [inspection, setInspection] = useState<ChartTime | undefined>();
  const [selectedRange, setSelectedRange] = useState<ChartRange | null>(null);
  const [tableOpen, setTableOpen] = useState(false);
  const [saveError, setSaveError] = useState("");
  const locale = typeof navigator === "undefined" ? "en-US" : navigator.language;
  const firstSeries = chart.series[0]!;
  const firstTime = chart.series.flatMap(series => series.data.map(point => point.time)).reduce((a, b) => a < b ? a : b);
  const lastTime = chart.series.flatMap(series => series.data.map(point => point.time)).reduce((a, b) => a > b ? a : b);
  const lastPoint = firstSeries.data.at(-1)!;
  const lastValue = "close" in lastPoint ? lastPoint.close : lastPoint.value;
  const latest = chartLegend(chart, undefined, locale);
  const legend = chartLegend(chart, inspection, locale);
  const ranges = availableChartRanges(chart);
  const summary = `${chart.title}. ${chartTimeLabel(firstTime, locale)} to ${chartTimeLabel(lastTime, locale)}. Last ${firstSeries.name} ${chartValueLabel(lastValue, firstSeries, chart.currency, locale)}.`;
  const hasVolume = chart.series.some(series => series.scale === "volume");

  const fitLegend = (): void => {
    const element = legendElement.current;
    const pane = [...(plot.current?.querySelectorAll("canvas") ?? [])].find(canvas => canvas.getBoundingClientRect().width > 100 && canvas.getBoundingClientRect().height > 100);
    if (!element || !pane) return;
    const available = Math.max(0, pane.getBoundingClientRect().right - element.getBoundingClientRect().left - 4);
    element.style.right = "auto";
    element.style.width = `${available}px`;
    const [first, second] = [...element.children] as HTMLElement[];
    if (!first || !second) return;
    const volume = second.querySelector<HTMLElement>("[data-legend-volume]");
    const change = first.querySelector<HTMLElement>("[data-legend-change]");
    const lines = [...second.querySelectorAll<HTMLElement>("[data-legend-line]")];
    for (const node of [volume, change, ...lines, ...lines.map(line => line.querySelector<HTMLElement>("[data-legend-line-detail]"))]) {
      if (node) node.style.display = "";
    }
    legendDropsToFit(lines.length, !!volume,
      () => ({ first: first.scrollWidth <= first.clientWidth + 1, second: second.scrollWidth <= second.clientWidth + 1 }),
      item => {
        if (item === "volume") { if (volume) volume.style.display = "none"; }
        else if (item === "change") { if (change) change.style.display = "none"; }
        else {
          const [kind, index] = item.split(":");
          const line = lines[Number(index)];
          const node = kind === "line-value" ? line?.querySelector<HTMLElement>("[data-legend-line-detail]") : line;
          if (node) node.style.display = "none";
        }
      });
  };

  useEffect(() => { if (ready) fitLegend(); }, [ready, inspection]);

  useEffect(() => {
    const target = figure.current;
    if (!target) return;
    if (typeof IntersectionObserver === "undefined") { setVisible(true); return; }
    const observer = new IntersectionObserver(entries => { if (entries[0]?.isIntersecting) { setVisible(true); observer.disconnect(); } }, { rootMargin: "200px" });
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || !plot.current || !figure.current) return;
    let cancelled = false;
    let resize: ResizeObserver | undefined;
    let theme: MutationObserver | undefined;
    // The only import of lightweight-charts is in this module, reached after intersection.
    void import("../chartRuntime.js").then(({ mountChart }) => {
      if (cancelled || !plot.current || !figure.current) return;
      try {
        const initialRange = defaultChartRange(chart, plot.current.clientWidth);
        const instance = mountChart(plot.current, chart, setInspection, initialRange, () => setSelectedRange(null));
        mounted.current = instance;
        setSelectedRange(initialRange);
        setReady(true);
        const measure = (): void => {
          if (!figure.current) return;
          const width = Math.max(240, Math.floor(figure.current.clientWidth - 32));
          instance.resize(width, Math.max(hasVolume ? 340 : 270, Math.min(hasVolume ? 500 : 420, Math.round(width * (hasVolume ? .69 : .56)))));
          requestAnimationFrame(fitLegend);
        };
        measure();
        resize = new ResizeObserver(measure);
        resize.observe(figure.current);
        theme = new MutationObserver(() => instance.recolor());
        theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-palette", "style"] });
      } catch (error) { setSaveError(`Could not display chart: ${error instanceof Error ? error.message : String(error)}`); }
    }).catch(error => { if (!cancelled) setSaveError(`Could not load chart: ${String(error)}`); });
    return () => { cancelled = true; resize?.disconnect(); theme?.disconnect(); mounted.current?.dispose(); mounted.current = null; setReady(false); };
  }, [visible, chart, hasVolume]);

  function copyData(): void {
    const csv = chartRowsCsv(chart);
    if (window.agenc?.clipboardWrite) void window.agenc.clipboardWrite(csv);
    else void navigator.clipboard.writeText(csv);
  }
  function saveImage(): void {
    try {
      const canvas = mounted.current?.image();
      if (!canvas) return;
      canvas.toBlob(blob => {
        if (!blob) { setSaveError("Could not save chart image."); return; }
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `${chart.title.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 80) || "chart"}.png`;
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }, "image/png");
    } catch (error) { setSaveError(`Could not save chart image: ${String(error)}`); }
  }

  return <figure ref={figure} className="financial-chart" role="group" aria-label={summary}>
    <figcaption>
      <div className="financial-chart-heading"><strong>{chart.title}</strong>
        <div className="financial-chart-actions">
          <button type="button" aria-label={tableOpen ? "Hide chart data" : "View chart data"} aria-expanded={tableOpen} onClick={() => setTableOpen(!tableOpen)}>{tableOpen ? "Hide data" : "View data"}</button>
          <button type="button" aria-label="Copy chart data" onClick={copyData}>Copy data</button>
          <button type="button" aria-label="Save chart image" onClick={saveImage} disabled={!ready}>Save image</button>
        </div>
      </div>
      <div className="financial-chart-last"><b>{latest.close}{chart.currency ? <small> {chart.currency}</small> : null}</b>
        {latest.change && <span className={`financial-chart-change ${latest.direction}`}>{latest.change} ({latest.percent})</span>}
        {shouldShowAsOf(chart.subtitle, String(lastPoint.time)) && <time dateTime={String(lastPoint.time)}>As of <span className="financial-chart-date">{String(lastPoint.time)}</span></time>}
      </div>
      {chart.subtitle && <span className="financial-chart-subtitle">{chart.subtitle.split(/(\d{4}-\d{2}-\d{2})/g).map((part, index) => /^\d{4}-\d{2}-\d{2}$/.test(part) ? <span className="financial-chart-date" key={index}>{part}</span> : part)}</span>}
    </figcaption>
    {saveError ? <p className="financial-chart-error-message" role="alert">{saveError}</p> : null}
    <div className="financial-chart-ranges" role="group" aria-label="Chart range">{ranges.map(range => <button type="button" key={range} aria-pressed={selectedRange === range} onClick={() => { mounted.current?.setRange(range); setSelectedRange(range); }}>{range}</button>)}</div>
    <div className="financial-chart-frame">
      <div ref={plot} className="financial-chart-plot" aria-hidden="true">{!visible && <span>Chart ready to display</span>}</div>
      <div ref={legendElement} className="financial-chart-legend" aria-live="off">
        <div className="financial-chart-legend-row"><strong>{legend.symbol} <span>{legend.interval}</span></strong>
          {legend.open && <span className="legend-optional">O <b>{legend.open}</b></span>}
          {legend.high && <span className="legend-optional">H <b>{legend.high}</b></span>}
          {legend.low && <span className="legend-optional">L <b>{legend.low}</b></span>}
          <span>C <b>{legend.close}</b></span>
          {legend.change && <span data-legend-change className={`financial-chart-change ${legend.direction}`}>{legend.change} ({legend.percent})</span>}
        </div>
        <div className="financial-chart-legend-row financial-chart-legend-secondary">{legend.lines.map(line => <span data-legend-line key={line.name}><i style={{ backgroundColor: `var(--chart-${line.colorIndex + 1})` }} /><span data-legend-line-detail>{line.name} <b>{line.value}</b></span></span>)}{legend.volume && <span data-legend-volume>Vol <b>{legend.volume}</b></span>}</div>
      </div>
    </div>
    {tableOpen && <div className="financial-chart-table-scroll"><table><caption>{chart.title} data</caption><thead><tr><th scope="col">Series</th><th scope="col">Time</th><th scope="col">Open</th><th scope="col">High</th><th scope="col">Low</th><th scope="col">Close</th><th scope="col">Value</th></tr></thead><tbody>{chart.series.flatMap((series, index) => series.data.map((point, pointIndex) => <tr key={`${index}-${pointIndex}`}><th scope="row">{series.name}</th><td>{chartTimeLabel(point.time, locale)}</td>{"close" in point ? <><td>{point.open}</td><td>{point.high}</td><td>{point.low}</td><td>{point.close}</td><td /></> : <><td /><td /><td /><td /><td>{point.value}</td></>}</tr>))}</tbody></table></div>}
  </figure>;
}
