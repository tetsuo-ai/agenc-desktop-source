/** A deliberately small, data-only diagram grammar. Never interprets Mermaid code. */
export type DiagramDirection = "TD" | "LR" | "BT" | "RL";
export type DiagramShape = "rectangle" | "rounded" | "diamond";
export interface DiagramNode {
  readonly id: string;
  readonly label: string;
  readonly shape: DiagramShape;
}
export interface DiagramEdge {
  readonly from: string;
  readonly to: string;
  readonly label: string;
  readonly arrow: boolean;
  readonly dashed: boolean;
}
export interface Diagram {
  readonly title: string;
  readonly direction: DiagramDirection;
  readonly nodes: readonly DiagramNode[];
  readonly edges: readonly DiagramEdge[];
}
export type DiagramResult = { readonly ok: true; readonly diagram: Diagram } |
  { readonly ok: false; readonly error: string };

export const DIAGRAM_LIMITS = Object.freeze({ source: 16_000, nodes: 32, edges: 64, label: 180 });
const ID = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const SHAPES: readonly DiagramShape[] = ["rectangle", "rounded", "diamond"];

function fail(message: string): never { throw new Error(message); }
function direction(value: unknown): DiagramDirection {
  if (value === "TB") return "TD";
  if (value === "TD" || value === "LR" || value === "BT" || value === "RL") return value;
  return fail("Use direction TD, TB, LR, BT or RL.");
}
function label(value: unknown, limit: number = DIAGRAM_LIMITS.label): string {
  if (typeof value !== "string" || value.length > limit) return fail(`Labels must be text of at most ${limit} characters.`);
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(value)) return fail("Labels cannot contain control characters.");
  return value.trim();
}
function identifier(value: unknown): string {
  if (typeof value !== "string" || !ID.test(value)) return fail("Node IDs must start with a letter or underscore and contain only letters, numbers, underscores or dashes (up to 64 characters).");
  return value;
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail("Expected a diagram object.");
  return value as Record<string, unknown>;
}
function fields(value: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) fail("This diagram uses unsupported fields. Only declarative nodes, edges and plain labels are supported.");
}
function validate(diagram: Diagram): Diagram {
  if (!diagram.nodes.length) fail("Add at least one node to the diagram.");
  if (diagram.nodes.length > DIAGRAM_LIMITS.nodes || diagram.edges.length > DIAGRAM_LIMITS.edges) {
    fail(`Diagrams support up to ${DIAGRAM_LIMITS.nodes} nodes and ${DIAGRAM_LIMITS.edges} connections.`);
  }
  const ids = new Set(diagram.nodes.map((node) => node.id));
  if (ids.size !== diagram.nodes.length) fail("Each node needs a unique ID.");
  if (diagram.edges.some((edge) => !ids.has(edge.from) || !ids.has(edge.to))) fail("Every connection must refer to an existing node ID.");
  return diagram;
}

function parseJson(source: string): Diagram {
  const data = record(JSON.parse(source) as unknown);
  fields(data, ["title", "direction", "nodes", "edges"]);
  if (!Array.isArray(data.nodes) || !Array.isArray(data.edges)) fail("A diagram needs nodes and edges arrays.");
  // Bound the arrays before mapping untrusted input.
  if (data.nodes.length > DIAGRAM_LIMITS.nodes || data.edges.length > DIAGRAM_LIMITS.edges) fail("This diagram has too many nodes or connections.");
  return validate({
    title: data.title === undefined ? "Diagram" : label(data.title, 120),
    direction: data.direction === undefined ? "TD" : direction(data.direction),
    nodes: data.nodes.map((entry: unknown) => {
      const node = record(entry);
      fields(node, ["id", "label", "shape"]);
      const id = identifier(node.id);
      const shape = node.shape ?? "rectangle";
      if (!SHAPES.includes(shape as DiagramShape)) fail("Node shapes can be rectangle, rounded or diamond.");
      return { id, label: node.label === undefined ? id : label(node.label), shape: shape as DiagramShape };
    }),
    edges: data.edges.map((entry: unknown) => {
      const edge = record(entry);
      fields(edge, ["from", "to", "label"]);
      return { from: identifier(edge.from), to: identifier(edge.to), label: edge.label === undefined ? "" : label(edge.label, 80), arrow: true, dashed: false };
    }),
  });
}

/** Split only outside node labels; semicolons/newlines in quoted labels are text. */
function statements(source: string): string[] {
  const result: string[] = [];
  let current = "";
  let quoted = false;
  let edgeLabel = false;
  const brackets: string[] = [];
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (char === "|" && brackets.length === 0) edgeLabel = !edgeLabel;
    if (edgeLabel || char === "|") { current += char; continue; }
    if (char === '"' && (brackets.length > 0 || quoted)) quoted = !quoted;
    if (!quoted) {
      if (char === "%" && source[i + 1] === "%" && brackets.length === 0) {
        if (source[i + 2] === "{") fail("Mermaid configuration directives are not supported.");
        while (i < source.length && source[i] !== "\n") i++;
        if (current.trim()) result.push(current.trim());
        current = "";
        continue;
      }
      if (char === "[" || char === "(" || char === "{") brackets.push(char);
      else if (char === "]" || char === ")" || char === "}") {
        const expected = char === "]" ? "[" : char === ")" ? "(" : "{";
        if (brackets.pop() !== expected) fail("A node label has unmatched brackets.");
      }
      if ((char === ";" || char === "\n") && brackets.length === 0) {
        if (current.trim()) result.push(current.trim());
        current = "";
        continue;
      }
    }
    current += char;
  }
  if (quoted || brackets.length || edgeLabel) fail("This diagram is incomplete: finish the node or connection label.");
  if (current.trim()) result.push(current.trim());
  return result;
}

function parseMermaid(source: string): Diagram {
  const lines = statements(source);
  const header = /^(?:flowchart|graph)\s+(TD|TB|LR|BT|RL)$/.exec(lines.shift() ?? "");
  if (!header) fail("Supported Mermaid diagrams start with flowchart TD or graph LR. Other diagram types are shown as source.");
  const nodes = new Map<string, DiagramNode>();
  const explicit = new Set<string>();
  const edges: DiagramEdge[] = [];
  for (const line of lines) {
    let cursor = 0;
    const skip = (): void => { while (/\s/.test(line[cursor] ?? "") && cursor < line.length) cursor++; };
    const node = (): string => {
      skip();
      const startId = cursor;
      if (!/[A-Za-z_]/.test(line[cursor] ?? "")) return fail("Expected a node ID. Supported syntax: A[Start] -->|label| B[Finish].");
      cursor++;
      while (cursor < line.length && /[A-Za-z0-9_-]/.test(line[cursor])) {
        if (/^(-->|---|-\.->|==>)/.test(line.slice(cursor))) break;
        cursor++;
      }
      const id = identifier(line.slice(startId, cursor));
      skip();
      let text = id;
      let shape: DiagramShape = "rectangle";
      let hasLabel = false;
      const opening = line[cursor];
      if (opening === "[" || opening === "(" || opening === "{") {
        hasLabel = true;
        shape = opening === "(" ? "rounded" : opening === "{" ? "diamond" : "rectangle";
        const closing = opening === "[" ? "]" : opening === "(" ? ")" : "}";
        const double = opening === "(" && line[cursor + 1] === "(";
        cursor += double ? 2 : 1;
        const start = cursor;
        let quoted = false;
        while (cursor < line.length) {
          const char = line[cursor];
          if (char === '"') quoted = !quoted;
          if (!quoted && char === closing) break;
          if (!quoted && /[\[\](){}]/.test(char)) fail("Quote labels containing brackets. Advanced Mermaid shapes are not supported.");
          cursor++;
        }
        if (cursor >= line.length || (double && line[cursor + 1] !== ")")) fail("This diagram is incomplete: finish the node label.");
        text = line.slice(start, cursor).trim();
        if (opening === "[" && /^[\\/]|[\\/]$/.test(text)) fail("Advanced Mermaid shapes are not supported. Use [rectangle], (rounded) or {diamond}.");
        if (text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1);
        else if (text.includes('"')) fail("Put quotes around the entire node label.");
        text = label(text);
        cursor += double ? 2 : 1;
      }
      if (!nodes.has(id) || hasLabel) {
        if (hasLabel && explicit.has(id)) {
          const previous = nodes.get(id)!;
          if (previous.label !== text || previous.shape !== shape) fail("A node ID has conflicting labels or shapes.");
        }
        nodes.set(id, { id, label: text, shape });
        if (hasLabel) explicit.add(id);
        if (nodes.size > DIAGRAM_LIMITS.nodes) fail(`Diagrams support up to ${DIAGRAM_LIMITS.nodes} nodes.`);
      }
      return id;
    };
    let from = node();
    skip();
    while (cursor < line.length) {
      const arrow = /^(-->|---|-\.->|==>)/.exec(line.slice(cursor));
      if (!arrow) fail("Unsupported Mermaid syntax. Use nodes, --> connections and optional |edge labels|; styles, links and directives are not rendered.");
      cursor += arrow[0].length;
      skip();
      let edgeLabel = "";
      if (line[cursor] === "|") {
        const end = line.indexOf("|", cursor + 1);
        if (end < 0) fail("This diagram is incomplete: finish the connection label.");
        edgeLabel = label(line.slice(cursor + 1, end), 80);
        cursor = end + 1;
      }
      const to = node();
      edges.push({ from, to, label: edgeLabel, arrow: arrow[0] !== "---", dashed: arrow[0] === "-.->" });
      if (edges.length > DIAGRAM_LIMITS.edges) fail(`Diagrams support up to ${DIAGRAM_LIMITS.edges} connections.`);
      from = to;
      skip();
    }
  }
  return validate({ title: "Flow diagram", direction: direction(header[1]), nodes: [...nodes.values()], edges });
}

export function parseRichDiagram(source: string, language = "mermaid"): DiagramResult {
  if (source.length > DIAGRAM_LIMITS.source) return { ok: false, error: `Diagram source is limited to ${DIAGRAM_LIMITS.source.toLocaleString("en-US")} characters.` };
  try {
    const format = language.toLowerCase();
    if (format !== "mermaid" && format !== "diagram" && format !== "model") fail("Unsupported diagram format.");
    return { ok: true, diagram: format === "mermaid" ? parseMermaid(source) : parseJson(source) };
  } catch (error) {
    return { ok: false, error: error instanceof SyntaxError ? "This diagram is incomplete or has invalid JSON. Source is available below." : error instanceof Error ? error.message : "This diagram could not be rendered." };
  }
}

/** Conservative glyph widths, in units of a typical lowercase Latin character. */
export function diagramLabelUnits(text: string): number {
  return Array.from(text).reduce((sum, char) => {
    if (/\p{Mark}/u.test(char) || char === "\u200d" || char === "\ufe0f") return sum;
    if (char.codePointAt(0)! > 0xff) return sum + 2;
    if (/[WM@%&#]/.test(char)) return sum + 1.7;
    if (/[A-Z]/.test(char)) return sum + 1.2;
    if (/[ilI.,:;!'|]/.test(char)) return sum + .55;
    return sum + 1;
  }, 0);
}

/** Bounded wrapping without canvas, HTML, or measuring untrusted markup. */
export function wrapDiagramLabel(text: string, width = 23): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const chunks = Array.from(word);
      while (diagramLabelUnits(chunks.join("")) > width) {
        if (line) { lines.push(line); line = ""; }
        let size = 1;
        while (size < chunks.length && diagramLabelUnits(chunks.slice(0, size + 1).join("")) <= width) size++;
        lines.push(chunks.splice(0, size).join(""));
      }
      const tail = chunks.join("");
      if (line && diagramLabelUnits(`${line} ${tail}`) > width) { lines.push(line); line = ""; }
      if (tail) line = line ? `${line} ${tail}` : tail;
    }
    lines.push(line);
  }
  return lines;
}

export interface PositionedDiagramNode extends DiagramNode {
  readonly x: number; readonly y: number; readonly width: number; readonly height: number;
  readonly lines: readonly string[];
}
export interface DiagramLayout {
  readonly width: number; readonly height: number;
  readonly nodes: readonly PositionedDiagramNode[];
}

/** Stable breadth-first ranks, with bounded handling for cycles and disconnected nodes. */
export function layoutRichDiagram(diagram: Diagram): DiagramLayout {
  const ranks = new Map<string, number>();
  const incoming = new Map(diagram.nodes.map((node) => [node.id, 0]));
  for (const edge of diagram.edges) incoming.set(edge.to, incoming.get(edge.to)! + 1);
  const queue = diagram.nodes.filter((node) => incoming.get(node.id) === 0).map((node) => node.id);
  for (const id of queue) ranks.set(id, 0);
  const placed = new Set<string>();
  while (queue.length) {
    const id = queue.shift()!;
    placed.add(id);
    for (const edge of diagram.edges.filter((entry) => entry.from === id)) {
      ranks.set(edge.to, Math.max(ranks.get(edge.to) ?? 0, ranks.get(id)! + 1));
      incoming.set(edge.to, incoming.get(edge.to)! - 1);
      if (incoming.get(edge.to) === 0) queue.push(edge.to);
    }
  }
  const visitCycle = (): void => {
    while (queue.length) {
      const id = queue.shift()!;
      for (const edge of diagram.edges.filter((entry) => entry.from === id)) {
        if (!placed.has(edge.to)) {
          ranks.set(edge.to, Math.max(ranks.get(edge.to) ?? 0, ranks.get(id)! + 1));
          placed.add(edge.to);
          queue.push(edge.to);
        }
      }
    }
  };
  for (const node of diagram.nodes) {
    if (!placed.has(node.id)) {
      ranks.set(node.id, ranks.get(node.id) ?? 0);
      placed.add(node.id);
      queue.push(node.id);
      visitCycle();
    }
  }
  const horizontal = diagram.direction === "LR" || diagram.direction === "RL";
  const measured = diagram.nodes.map((node) => {
    const lines = wrapDiagramLabel(node.label, node.shape === "diamond" ? 18 : 23);
    return { ...node, lines, width: node.shape === "diamond" ? 224 : 184, height: node.shape === "diamond" ? Math.max(100, lines.length * 32 + 36) : Math.max(54, lines.length * 17 + 28) };
  });
  const groups = Array.from({ length: Math.max(...ranks.values()) + 1 }, (_, rank) => measured.filter((node) => ranks.get(node.id) === rank));
  const primary = groups.map((group) => Math.max(...group.map((node) => horizontal ? node.width : node.height)));
  const secondary = groups.map((group) => group.reduce((sum, node) => sum + (horizontal ? node.height : node.width), 0) + Math.max(0, group.length - 1) * 36);
  const crossSize = Math.max(...secondary);
  const mainSize = primary.reduce((sum, value) => sum + value, 0) + Math.max(0, groups.length - 1) * 100;
  const width = (horizontal ? mainSize : crossSize) + 128;
  const height = (horizontal ? crossSize : mainSize) + 128;
  const positioned: PositionedDiagramNode[] = [];
  let mainOffset = 64;
  groups.forEach((group, index) => {
    let crossOffset = 64 + (crossSize - secondary[index]) / 2;
    for (const node of group) {
      let x = horizontal ? mainOffset + (primary[index] - node.width) / 2 : crossOffset;
      let y = horizontal ? crossOffset : mainOffset + (primary[index] - node.height) / 2;
      if (diagram.direction === "RL") x = width - x - node.width;
      if (diagram.direction === "BT") y = height - y - node.height;
      positioned.push({ ...node, x, y });
      crossOffset += (horizontal ? node.height : node.width) + 36;
    }
    mainOffset += primary[index] + 100;
  });
  const needsReturnLane = diagram.edges.some((edge) => ranks.get(edge.to)! <= ranks.get(edge.from)!);
  return { width: width + (needsReturnLane && !horizontal ? 64 : 0), height: height + (needsReturnLane && horizontal ? 64 : 0), nodes: positioned };
}
