import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { DIAGRAM_LIMITS, diagramLabelUnits, layoutRichDiagram, parseRichDiagram, wrapDiagramLabel, type DiagramDirection, type PositionedDiagramNode } from "../richDiagram.js";
import "../rich-diagram.css";

interface EdgeGeometry { path: string; x: number; y: number; arrow: string }
function geometry(a: PositionedDiagramNode, b: PositionedDiagramNode, direction: DiagramDirection): EdgeGeometry {
  const horizontal = direction === "LR" || direction === "RL";
  const sign = direction === "RL" || direction === "BT" ? -1 : 1;
  if (a.id === b.id) {
    if (horizontal) {
      const x = a.x + a.width / 2;
      const y = a.y + a.height;
      return { path: `M ${x + 12} ${y} C ${x + 48} ${y + 56}, ${x - 48} ${y + 56}, ${x - 12} ${y}`, x, y: y + 42, arrow: `${x - 12},${y} ${x - 16},${y + 8} ${x - 8},${y + 8}` };
    }
    const x = a.x + a.width;
    const y = a.y + a.height / 2;
    return { path: `M ${x} ${y + 12} C ${x + 56} ${y + 48}, ${x + 56} ${y - 48}, ${x} ${y - 12}`, x: x + 42, y, arrow: `${x},${y - 12} ${x + 8},${y - 16} ${x + 8},${y - 8}` };
  }
  const ax = horizontal ? a.x + (sign > 0 ? a.width : 0) : a.x + a.width / 2;
  const ay = horizontal ? a.y + a.height / 2 : a.y + (sign > 0 ? a.height : 0);
  const bx = horizontal ? b.x + (sign > 0 ? 0 : b.width) : b.x + b.width / 2;
  const by = horizontal ? b.y + b.height / 2 : b.y + (sign > 0 ? 0 : b.height);
  const distance = (horizontal ? bx - ax : by - ay) * sign;
  if (distance <= 0) {
    // Route return/cycle edges on a side lane instead of overshooting the viewBox.
    if (horizontal) {
      const startX = a.x + a.width / 2;
      const endX = b.x + b.width / 2;
      const lane = Math.max(a.y + a.height, b.y + b.height) + 42;
      return { path: `M ${startX} ${a.y + a.height} C ${startX} ${lane}, ${endX} ${lane}, ${endX} ${b.y + b.height}`, x: (startX + endX) / 2, y: lane, arrow: `${endX},${b.y + b.height} ${endX - 4},${b.y + b.height + 8} ${endX + 4},${b.y + b.height + 8}` };
    }
    const startY = a.y + a.height / 2;
    const endY = b.y + b.height / 2;
    const lane = Math.max(a.x + a.width, b.x + b.width) + 42;
    return { path: `M ${a.x + a.width} ${startY} C ${lane} ${startY}, ${lane} ${endY}, ${b.x + b.width} ${endY}`, x: lane, y: (startY + endY) / 2, arrow: `${b.x + b.width},${endY} ${b.x + b.width + 8},${endY - 4} ${b.x + b.width + 8},${endY + 4}` };
  }
  const offset = Math.max(36, Math.abs(distance) / 2);
  return {
    path: horizontal ? `M ${ax} ${ay} C ${ax + sign * offset} ${ay}, ${bx - sign * offset} ${by}, ${bx} ${by}` : `M ${ax} ${ay} C ${ax} ${ay + sign * offset}, ${bx} ${by - sign * offset}, ${bx} ${by}`,
    x: (ax + bx) / 2,
    y: (ay + by) / 2,
    arrow: horizontal ? `${bx},${by} ${bx - sign * 8},${by - 4} ${bx - sign * 8},${by + 4}` : `${bx},${by} ${bx - 4},${by - sign * 8} ${bx + 4},${by - sign * 8}`,
  };
}

export const DIAGRAM_ZOOM_STEPS: readonly number[] = [.1, .25, .5, .75, 1, 1.25, 1.5, 2, 3];

export const DIAGRAM_KEYBOARD_HELP = "Keyboard: plus or equals zooms in, minus zooms out, zero fits the diagram.";

export interface DiagramZoomKeyEvent {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}

/** Maps an unmodified +, =, - or 0 key press to a zoom action. Modifier combinations (browser zoom) and every other key return null. */
export function diagramZoomKeyAction(event: DiagramZoomKeyEvent): "in" | "out" | "fit" | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if (event.key === "+" || event.key === "=") return "in";
  if (event.key === "-") return "out";
  if (event.key === "0") return "fit";
  return null;
}

/** Same stepping rules as the zoom buttons: bounded by the steps, zooming out to or below the fitted scale returns to Fit. */
export function nextDiagramZoom(zoom: "fit" | number, fitScale: number, increase: boolean): "fit" | number {
  const current = zoom === "fit" ? fitScale : zoom;
  const steps = DIAGRAM_ZOOM_STEPS;
  const next = increase ? steps.find((step) => step > current + .001) : [...steps].reverse().find((step) => step < current - .001);
  if (!increase && (next === undefined || next <= fitScale)) return "fit";
  return next ?? 3;
}

/** Renders only parsed data as React SVG. No HTML, script, external resources or Mermaid execution. */
export function RichDiagram({ source, language = "mermaid" }: { source: string; language?: string }) {
  const result = useMemo(() => parseRichDiagram(source, language), [source, language]);
  const titleId = useId();
  const descriptionId = useId();
  const layout = useMemo(() => result.ok ? layoutRichDiagram(result.diagram) : null, [result]);
  const viewportRef = useRef<HTMLDivElement>(null);
  const helpId = useId();
  const [zoom, setZoom] = useState<"fit" | number>("fit");
  useEffect(() => {
    setZoom("fit");
    if (viewportRef.current) {
      viewportRef.current.scrollLeft = 0;
      viewportRef.current.scrollTop = 0;
    }
  }, [source, language]);
  if (!result.ok || !layout) return <section className="rich-diagram rich-diagram-fallback" aria-label="Diagram source">
    <div className="rich-diagram-header">Diagram preview unavailable</div>
    <p className="rich-diagram-notice">{result.ok ? "This diagram could not be laid out." : result.error}</p>
    <details className="rich-diagram-details"><summary>View source{source.length > DIAGRAM_LIMITS.source ? " (truncated)" : ""}</summary>
      {source.length > DIAGRAM_LIMITS.source && <p>Preview limited to {DIAGRAM_LIMITS.source.toLocaleString("en-US")} characters. The full source remains in the message.</p>}
      <pre><code>{source.slice(0, DIAGRAM_LIMITS.source)}</code></pre>
    </details>
  </section>;
  const { diagram } = result;
  const byId = new Map(layout.nodes.map((node) => [node.id, node]));
  const fitScale = (): number => Math.min(1, (viewportRef.current?.clientWidth ?? layout.width) / layout.width, 500 / layout.height);
  const fit = (): void => {
    setZoom("fit");
    if (viewportRef.current) {
      viewportRef.current.scrollLeft = 0;
      viewportRef.current.scrollTop = 0;
    }
  };
  const stepZoom = (increase: boolean): void => {
    const next = nextDiagramZoom(zoom, fitScale(), increase);
    if (next === "fit") fit();
    else setZoom(next);
  };
  const onViewportKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    // Only keys pressed while the viewport itself has focus; never browser zoom or modified shortcuts.
    if (event.target !== event.currentTarget || event.defaultPrevented) return;
    const action = diagramZoomKeyAction(event);
    if (!action) return;
    event.preventDefault();
    if (action === "fit") fit();
    else stepZoom(action === "in");
  };
  return <figure className="rich-diagram">
    <figcaption className="rich-diagram-header">{diagram.title || "Diagram"}<span>{diagram.nodes.length} nodes · {diagram.edges.length} connections</span>
      <div className="rich-diagram-zoom" role="group" aria-label="Diagram zoom">
        <button type="button" onClick={fit} aria-label="Fit diagram to view" aria-pressed={zoom === "fit"} title="Fit the entire diagram">Fit</button>
        <button type="button" onClick={() => setZoom(1)} aria-label="Show diagram at 100 percent" aria-pressed={zoom === 1} title="Actual size (100%)">100%</button>
        <button type="button" onClick={() => stepZoom(false)} aria-label="Zoom out diagram" disabled={zoom === "fit"} title="Zoom out">−</button>
        <button type="button" onClick={() => stepZoom(true)} aria-label="Zoom in diagram" disabled={zoom === 3} title="Zoom in">+</button>
        <output className="rich-diagram-zoom-status" aria-live="polite">{zoom === "fit" ? "Fitted" : `${Math.round(zoom * 100)}%`}</output>
      </div>
    </figcaption>
    <span id={helpId} className="visually-hidden">{DIAGRAM_KEYBOARD_HELP}</span>
    <div className="rich-diagram-viewport" ref={viewportRef} tabIndex={0} role="region" aria-label="Diagram. Use zoom controls or scroll to explore." aria-describedby={helpId} aria-keyshortcuts="+ = - 0" onKeyDown={onViewportKeyDown}>
      <svg viewBox={`0 0 ${layout.width} ${layout.height}`} width={layout.width} height={layout.height} preserveAspectRatio="xMidYMid meet" style={zoom === "fit" ? { width: "100%", height: "auto", maxWidth: layout.width, maxHeight: 500 } : { width: layout.width * zoom, height: layout.height * zoom }} role="img" aria-labelledby={`${titleId} ${descriptionId}`}>
        <title id={titleId}>{diagram.title || "Diagram"}</title>
        <desc id={descriptionId}>{diagram.nodes.map((node) => `${node.id}: ${node.label}`).join("; ")}. {diagram.edges.map((edge) => `${edge.from} ${edge.arrow ? "connects to" : "connects with"} ${edge.to}${edge.label ? `: ${edge.label}` : ""}`).join("; ")}</desc>
        <g className="rich-diagram-edges" aria-hidden="true">{diagram.edges.map((edge, index) => {
          const position = geometry(byId.get(edge.from)!, byId.get(edge.to)!, diagram.direction);
          return <g key={index}><path d={position.path} strokeDasharray={edge.dashed ? "5 4" : undefined} />{edge.arrow && <polygon points={position.arrow} />}</g>;
        })}</g>
        <g className="rich-diagram-nodes" aria-hidden="true">{layout.nodes.map((node) => <g key={node.id}>
          <title>{node.label}</title>
          {node.shape === "diamond" ? <polygon className="rich-diagram-node" points={`${node.x + node.width / 2},${node.y} ${node.x + node.width},${node.y + node.height / 2} ${node.x + node.width / 2},${node.y + node.height} ${node.x},${node.y + node.height / 2}`} /> : <rect className="rich-diagram-node" x={node.x} y={node.y} width={node.width} height={node.height} rx={node.shape === "rounded" ? Math.min(22, node.height / 2) : 7} />}
          <text className="rich-diagram-node-label" x={node.x + node.width / 2} y={node.y + node.height / 2 - (node.lines.length - 1) * 8.5 + 4}>{node.lines.map((line, index) => <tspan key={index} x={node.x + node.width / 2} dy={index ? 17 : 0}>{line}</tspan>)}</text>
        </g>)}</g>
        <g className="rich-diagram-edge-labels" aria-hidden="true">{diagram.edges.map((edge, index) => {
          if (!edge.label) return null;
          const position = geometry(byId.get(edge.from)!, byId.get(edge.to)!, diagram.direction);
          const lines = wrapDiagramLabel(edge.label, 18);
          const width = Math.max(...lines.map(diagramLabelUnits)) * 6.5 + 14;
          const height = lines.length * 15 + 8;
          return <g key={index}><title>{edge.label}</title><rect x={position.x - width / 2} y={position.y - height / 2} width={width} height={height} rx={4} /><text x={position.x} y={position.y - (lines.length - 1) * 7.5 + 3.5}>{lines.map((line, lineIndex) => <tspan key={lineIndex} x={position.x} dy={lineIndex ? 15 : 0}>{line}</tspan>)}</text></g>;
        })}</g>
      </svg>
    </div>
    <details className="rich-diagram-details"><summary>Text description and source</summary>
      <ul>{diagram.nodes.map((node) => <li key={node.id}><strong>{node.id}</strong>: {node.label}</li>)}</ul>
      {diagram.edges.length > 0 && <ul>{diagram.edges.map((edge, index) => <li key={index}>{byId.get(edge.from)!.label} {edge.arrow ? "→" : "↔"} {byId.get(edge.to)!.label}{edge.label && ` (${edge.label})`}</li>)}</ul>}
      <pre><code>{source}</code></pre>
    </details>
  </figure>;
}
