import {
  AreaSeries, BarSeries, CandlestickSeries, ColorType, CrosshairMode, HistogramSeries, LineSeries, TickMarkType,
  createChart, createSeriesMarkers, type IChartApi, type ISeriesApi, type SeriesType, type Time,
} from "lightweight-charts";
import { chartNumberLabel, chartPrecision, chartTimeLabel, type ChartSeries, type ChartSpec, type ChartTime } from "./chartSpec.js";
import { chartMode, chartRangeIndices, chartTickLabel, type ChartRange } from "./chartPresentation.js";

export interface ChartColors { background: string; axisText: string; grid: string; crosshair: string; up: string; down: string; volumeUp: string; volumeDown: string; marker: string; labelText: string; lines: string[] }
export function readChartColors(element: Element): ChartColors {
  const style = getComputedStyle(element);
  const get = (name: string) => style.getPropertyValue(name).trim();
  return { background: get("--chart-background"), axisText: get("--chart-axis-text"), grid: get("--chart-grid"), crosshair: get("--chart-crosshair"), up: get("--chart-up"), down: get("--chart-down"), volumeUp: get("--chart-volume-up"), volumeDown: get("--chart-volume-down"), marker: get("--chart-marker"), labelText: get("--chart-label-text"), lines: Array.from({ length: 8 }, (_, i) => get(`--chart-${i + 1}`)) };
}

export function mountChart(element: HTMLElement, chart: ChartSpec, onInspect: (time?: ChartTime) => void, initialRange: ChartRange, onCustomRange?: () => void): { resize: (width: number, height: number) => void; recolor: () => void; setRange: (range: ChartRange) => void; image: () => HTMLCanvasElement; dispose: () => void } {
  const locale = navigator.language || "en-US";
  let colors = readChartColors(element.closest(".financial-chart") ?? element);
  const daily = typeof chart.series[0]!.data[0]!.time === "string";
  const timeFormatter = (time: Time) => chartTimeLabel(time as ChartTime, locale);
  let leadingTime: ChartTime = chart.series[0]!.data[0]!.time;
  const tickFormatter = (time: Time, type: TickMarkType) => {
    if (daily && type === TickMarkType.DayOfMonth && typeof time === "string" && typeof leadingTime === "string") {
      const daysFromStart = (Date.parse(`${time}T00:00:00Z`) - Date.parse(`${leadingTime}T00:00:00Z`)) / 86_400_000;
      if (daysFromStart >= 0 && daysFromStart <= 14) return `${chartTickLabel(time, "month", locale)} ${chartTickLabel(time, "day", locale)}`;
    }
    return chartTickLabel(time as ChartTime, type === TickMarkType.Year ? "year" : type === TickMarkType.Month ? "month" : type === TickMarkType.DayOfMonth ? "day" : "time", locale);
  };
  const hasVolume = chart.series.some(s => s.scale === "volume");
  const options = (color: ChartColors) => ({
    layout: { attributionLogo: false, background: { type: ColorType.Solid, color: color.background }, textColor: color.axisText, fontFamily: "-apple-system, BlinkMacSystemFont, Inter, system-ui, sans-serif", fontSize: 11 },
    grid: { vertLines: { color: color.grid }, horzLines: { color: color.grid } },
    crosshair: { mode: CrosshairMode.Normal, vertLine: { color: color.crosshair, labelBackgroundColor: color.crosshair }, horzLine: { color: color.crosshair, labelBackgroundColor: color.crosshair } },
    leftPriceScale: { visible: chart.series.some(s => s.scale === "percent"), borderColor: color.grid, scaleMargins: { top: .16, bottom: .04 }, entireTextOnly: true },
    rightPriceScale: { visible: chart.series.some(s => s.scale === "price"), borderColor: color.grid, scaleMargins: { top: .16, bottom: .04 }, entireTextOnly: true },
    timeScale: { borderColor: color.grid, timeVisible: !daily, secondsVisible: false, tickMarkFormatter: tickFormatter, tickMarkMaxCharacterLength: 8, fixLeftEdge: false, fixRightEdge: false },
    localization: { locale, timeFormatter },
    handleScroll: true, handleScale: true,
  });
  const api = createChart(element, options(colors));
  const bound: Array<{ spec: ChartSeries; api: ISeriesApi<SeriesType>; index: number }> = [];
  const primary = chart.series.find(series => series.scale === "price") ?? chart.series[0]!;
  const primaryIndex = chart.series.indexOf(primary);
  const direction = new Map(primary.data.map(point => [String(point.time), "close" in point ? point.close >= point.open : true]));
  const volumeData = (series: ChartSeries, color: ChartColors) => series.data.map(point => ({ ...point, color: direction.get(String(point.time)) === false ? color.volumeDown : color.volumeUp }));
  const seriesColor = (index: number, color: ChartColors) => color.lines[index % color.lines.length] || color.axisText;
  const plainFormat = (series: ChartSeries) => ({ type: "custom" as const, minMove: 10 ** -chartPrecision(series), formatter: (value: number) => chartNumberLabel(value, series, locale) });
  let candleApi: ISeriesApi<SeriesType> | undefined;
  let closeLine: ISeriesApi<SeriesType> | undefined;
  let volumeApi: ISeriesApi<SeriesType> | undefined;
  chart.series.forEach((series, index) => {
    const color = seriesColor(index, colors);
    const scale = series.scale === "price" ? "right" : series.scale === "percent" ? "left" : "right";
    const common = { priceScaleId: scale, priceFormat: plainFormat(series), lastValueVisible: false, priceLineVisible: false, baseLineVisible: false, title: "" };
    let item: ISeriesApi<SeriesType>;
    if (series.type === "candlestick") item = api.addSeries(CandlestickSeries, { ...common, upColor: colors.up, downColor: colors.down, wickUpColor: colors.up, wickDownColor: colors.down, borderUpColor: colors.up, borderDownColor: colors.down });
    else if (series.type === "bar") item = api.addSeries(BarSeries, { ...common, upColor: colors.up, downColor: colors.down });
    else if (series.type === "area") item = api.addSeries(AreaSeries, { ...common, lineColor: color, topColor: color, bottomColor: `${color}18`, lineWidth: 2 });
    else if (series.type === "histogram") item = api.addSeries(HistogramSeries, { ...common, color: series.scale === "volume" ? colors.volumeUp : color, base: 0, lastValueVisible: false, priceScaleId: series.scale === "volume" ? "volume" : scale }, series.scale === "volume" ? 1 : 0);
    else item = api.addSeries(LineSeries, { ...common, color, lineWidth: 2 });
    item.setData((series.scale === "volume" ? volumeData(series, colors) : series.data) as Parameters<typeof item.setData>[0]);
    bound.push({ spec: series, api: item, index });
    if (series.scale === "volume") volumeApi = item;
    if (series === primary && (series.type === "candlestick" || series.type === "bar")) {
      candleApi = item;
      closeLine = api.addSeries(LineSeries, { ...common, color: seriesColor(primaryIndex, colors), lineWidth: 2, visible: false, lastValueVisible: false });
      closeLine.setData(series.data.map(point => ({ time: point.time as Time, value: point.close })));
    }
  });
  const final = primary.data.at(-1)!;
  const finalValue = "close" in final ? final.close : final.value;
  const prior = primary.data.at(-2);
  const priorValue = prior ? "close" in prior ? prior.close : prior.value : undefined;
  const finalUp = "close" in final ? final.close >= final.open : priorValue === undefined || finalValue >= priorValue;
  const priceLabelColor = (color: ChartColors) => finalUp ? color.up : color.down;
  const priceLabels = [bound[primaryIndex]!.api, closeLine].filter((value): value is ISeriesApi<SeriesType> => !!value).map(series => series.createPriceLine({ price: finalValue, color: priceLabelColor(colors), lineVisible: false, axisLabelVisible: true, axisLabelColor: priceLabelColor(colors), axisLabelTextColor: colors.labelText, title: "" }));
  let disposed = false;
  volumeApi?.priceScale().applyOptions({ visible: false, scaleMargins: { top: .08, bottom: 0 } });
  const markersFor = (color: ChartColors) => (chart.markers ?? []).map(marker => ({ time: marker.time as Time, text: marker.text.slice(0, 14), position: "aboveBar" as const, shape: "arrowDown" as const, size: .65, color: color.marker }));
  const markerPlugins = [candleApi, closeLine].filter((value): value is ISeriesApi<SeriesType> => !!value).map(series => createSeriesMarkers(series, markersFor(colors)));
  if (!markerPlugins.length && chart.markers?.length) markerPlugins.push(createSeriesMarkers(bound[primaryIndex]!.api, markersFor(colors)));
  let range: ChartRange | null = initialRange;
  let viewportWidth = 1;
  let expected: { from: number; to: number } | null = null;
  let suppressRangeChange = false;
  let releaseRangeTimer: ReturnType<typeof setTimeout> | undefined;
  const holdRange = () => {
    suppressRangeChange = true;
    if (releaseRangeTimer) clearTimeout(releaseRangeTimer);
    releaseRangeTimer = setTimeout(() => { suppressRangeChange = false; }, 80);
  };
  const modeFor = (bars: number) => {
    if (!candleApi || !closeLine) return;
    const line = chartMode(bars) === "line";
    candleApi.applyOptions({ visible: !line });
    closeLine.applyOptions({ visible: line });
  };
  const setRange = (value: ChartRange) => {
    holdRange();
    range = value;
    const indices = chartRangeIndices(chart, value);
    leadingTime = primary.data[indices.from]!.time;
    const bars = indices.to - indices.from + 1;
    const padding = Math.max(1, Math.ceil(20 * bars / viewportWidth));
    expected = { from: indices.from - padding, to: indices.to + padding };
    api.timeScale().setVisibleLogicalRange(expected);
    modeFor(indices.to - indices.from + 1);
  };
  const visibleRangeChanged = (visible: { from: number; to: number } | null) => {
    if (!visible) return;
    modeFor(visible.to - visible.from);
    if (suppressRangeChange) return;
    if (expected && Math.abs(visible.from - expected.from) < 1 && Math.abs(visible.to - expected.to) < 1) return;
    leadingTime = primary.data[Math.max(0, Math.min(primary.data.length - 1, Math.ceil(visible.from)))]!.time;
    if (range !== null) { range = null; onCustomRange?.(); }
  };
  api.timeScale().subscribeVisibleLogicalRangeChange(visibleRangeChanged);
  const inspect = (param: Parameters<Parameters<IChartApi["subscribeCrosshairMove"]>[0]>[0]): void => {
    onInspect(param.time as ChartTime | undefined);
  };
  api.subscribeCrosshairMove(inspect);
  return {
    resize: (width, height) => {
      holdRange();
      api.resize(width, height);
      viewportWidth = [...(element.querySelectorAll?.("canvas") ?? [])].find(canvas => canvas.getBoundingClientRect().width > 100 && canvas.getBoundingClientRect().height > 100)?.getBoundingClientRect().width ?? width - 60;
      if (hasVolume) api.panes()[1]?.setHeight(Math.round(height * .19));
      if (range) setRange(range);
    },
    setRange,
    recolor: () => {
      colors = readChartColors(element.closest(".financial-chart") ?? element);
      api.applyOptions(options(colors));
      bound.forEach(({ spec, api: series, index }) => {
        const color = seriesColor(index, colors);
        if (spec.type === "candlestick") series.applyOptions({ upColor: colors.up, downColor: colors.down, wickUpColor: colors.up, wickDownColor: colors.down, borderUpColor: colors.up, borderDownColor: colors.down });
        else if (spec.type === "bar") series.applyOptions({ upColor: colors.up, downColor: colors.down });
        else if (spec.type === "area") series.applyOptions({ lineColor: color, topColor: color, bottomColor: `${color}18` });
        else if (spec.scale === "volume") series.setData(volumeData(spec, colors) as Parameters<typeof series.setData>[0]);
        else series.applyOptions({ color });
      });
      closeLine?.applyOptions({ color: seriesColor(primaryIndex, colors) });
      priceLabels.forEach(label => label.applyOptions({ color: priceLabelColor(colors), axisLabelColor: priceLabelColor(colors), axisLabelTextColor: colors.labelText }));
      markerPlugins.forEach(plugin => plugin.setMarkers(markersFor(colors)));
    },
    image: () => api.takeScreenshot(),
    dispose: () => { disposed = true; if (releaseRangeTimer) clearTimeout(releaseRangeTimer); api.unsubscribeCrosshairMove(inspect); api.timeScale().unsubscribeVisibleLogicalRangeChange(visibleRangeChanged); api.remove(); },
  };
}
