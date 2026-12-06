import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DIAGRAM_LIMITS, diagramLabelUnits, layoutRichDiagram, parseRichDiagram, wrapDiagramLabel, type Diagram } from "../src/renderer/src/richDiagram.js";
import { RichDiagram } from "../src/renderer/src/components/RichDiagram.js";

function parse(source: string, language = "mermaid"): Diagram {
  const result = parseRichDiagram(source, language);
  if (!result.ok) throw new Error(result.error);
  return result.diagram;
}

describe("safe Mermaid subset", () => {
  it("parses familiar labeled flowchart shapes and chained arrows", () => {
    const diagram = parse('flowchart TD\nA[Input] --> B{Valid?}\nB -->|yes| C(Process) --> D((Done))\nB -.->|no| A');
    expect(diagram.nodes.map((node) => [node.id, node.label, node.shape])).toEqual([
      ["A", "Input", "rectangle"], ["B", "Valid?", "diamond"], ["C", "Process", "rounded"], ["D", "Done", "rounded"],
    ]);
    expect(diagram.edges).toHaveLength(4);
    expect(diagram.edges[3]).toMatchObject({ from: "B", to: "A", label: "no", dashed: true, arrow: true });
  });
  it.each(["TD", "TB", "LR", "BT", "RL"])("supports %s directions", (dir) => {
    expect(parse(`graph ${dir}; A-->B`).direction).toBe(dir === "TB" ? "TD" : dir);
  });
  it.each(["-->", "---", "-.->", "==>"])("allows %s without surrounding spaces", (arrow) => {
    expect(parse(`graph LR; first-node${arrow}second_node`).edges[0]).toMatchObject({ from: "first-node", to: "second_node", arrow: arrow !== "---" });
  });
  it("accepts declarations before or after references without losing labels", () => {
    expect(parse('graph TD; A-->B; B[Finish]; A[Start]; A-->B').nodes.map((node) => node.label)).toEqual(["Start", "Finish"]);
  });
  it("preserves quoted label punctuation and ignores comments outside labels", () => {
    const diagram = parse('%% comment\nflowchart TD; A["an [array]; with\ntext %%"] -->|use [item]; once| B\n%% tail');
    expect(diagram.nodes[0].label).toBe("an [array]; with\ntext %%");
    expect(diagram.edges[0].label).toBe("use [item]; once");
  });
  it("does not mistake an HTML label for executable markup", () => {
    expect(parse('graph LR; A["<script>alert(1)</script>"]').nodes[0].label).toContain("<script>");
  });
  it.each([
    "sequenceDiagram\nAlice->>Bob: hello",
    "flowchart TD; A-->B; click A javascript:alert(1)",
    "flowchart TD; A-->B; style A fill:red",
    "flowchart TD; subgraph cluster; A; end",
    "%%{init: {}}%%\nflowchart TD; A",
    "flowchart TD; A & B --> C",
    "flowchart TD; A[/unsupported shape/]",
    "flowchart TD; A:::important",
    "flowchart TD; A -- text --> B",
    "flowchart TD; A[One]; A[Two]",
    "flowchart TD; A[One] --> B[unfinished",
    "flowchart TD; A -->|unfinished B",
    "flowchart TD; A([unsupported])",
    "graph TD; 123node[No]",
    "graph TD; A[bad\u0000text]",
  ])("fails closed for unsupported or incomplete syntax: %s", (source) => {
    expect(parseRichDiagram(source).ok).toBe(false);
  });
  it("rejects empty graphs and overlong IDs", () => {
    expect(parseRichDiagram("graph TD").ok).toBe(false);
    expect(parseRichDiagram(`graph TD; ${"A".repeat(65)}`).ok).toBe(false);
  });
});

describe("declarative diagram/model JSON", () => {
  const data = { title: "System model", direction: "LR", nodes: [{ id: "in", label: "Input" }, { id: "out", label: "Output", shape: "rounded" }], edges: [{ from: "in", to: "out", label: "process" }] };
  it.each(["diagram", "model"])("supports %s fences", (language) => {
    expect(parse(JSON.stringify(data), language)).toMatchObject(data);
  });
  it("uses labels and defaults without losing plain text", () => {
    const diagram = parse('{"nodes":[{"id":"a"}],"edges":[]}', "diagram");
    expect(diagram.title).toBe("Diagram");
    expect(diagram.direction).toBe("TD");
    expect(diagram.nodes[0]).toEqual({ id: "a", label: "a", shape: "rectangle" });
  });
  it.each([
    null,
    [],
    { ...data, nodes: "not an array" },
    { ...data, nodes: [data.nodes[0], data.nodes[0]] },
    { ...data, edges: [{ from: "missing", to: "out" }] },
    { ...data, nodes: [{ id: "a", label: { html: "bad" } }] },
    { ...data, nodes: [{ id: "a", shape: "image", url: "https://example.com/image.png" }] },
    { ...data, nodes: [{ id: "a", onclick: "alert(1)" }] },
    { ...data, nodes: [{ id: "a", label: "A", shape: "script" }] },
    { ...data, direction: "up" },
    { ...data, edges: [{ from: "in", to: "out", href: "https://example.com" }] },
    { ...data, html: "<script>bad</script>" },
  ])("rejects invalid schema or unsupported fields (%j)", (value) => {
    expect(parseRichDiagram(JSON.stringify(value), "diagram").ok).toBe(false);
  });
  it("does not mutate objects through prototype-shaped JSON properties", () => {
    expect(parseRichDiagram('{"__proto__":{"polluted":true},"nodes":[{"id":"a"}],"edges":[]}', "model").ok).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
  it("returns a nonfatal error for incomplete streaming JSON", () => {
    expect(parseRichDiagram('{"nodes":[', "model")).toEqual({ ok: false, error: expect.stringContaining("incomplete") });
  });
});

describe("bounded diagram work and deterministic layout", () => {
  it("bounds source, nodes, edges and labels", () => {
    expect(parseRichDiagram("a".repeat(DIAGRAM_LIMITS.source + 1)).ok).toBe(false);
    expect(parseRichDiagram(`graph TD; ${Array.from({ length: 33 }, (_, i) => `A${i}`).join(";")}`).ok).toBe(false);
    expect(parseRichDiagram(`graph TD; ${Array.from({ length: 65 }, () => "A-->B").join(";")}`).ok).toBe(false);
    expect(parseRichDiagram(`graph TD; A[${"x".repeat(181)}]`).ok).toBe(false);
    expect(parseRichDiagram(`graph TD; A-->|${"x".repeat(81)}|B`).ok).toBe(false);
    expect(parseRichDiagram(JSON.stringify({ nodes: Array.from({ length: 33 }, (_, i) => ({ id: `A${i}` })), edges: [] }), "model").ok).toBe(false);
  });
  it.each([
    "graph TD; A-->B-->C; A-->C",
    "graph LR; A-->B-->C; C-->A; A-->A; D",
    "graph RL; A-->B; A-->C; A-->D; B-->D; D-->B",
    "graph BT; A-->B; C-->B; C-->D",
    `graph TD; ${Array.from({ length: 32 }, (_, i) => `A${i}[Node ${i}]`).join(";")}`,
  ])("keeps all geometry finite and nodes in bounds: %s", (source) => {
    const diagram = parse(source);
    const layout = layoutRichDiagram(diagram);
    expect(layout).toEqual(layoutRichDiagram(diagram));
    expect(Number.isFinite(layout.width) && Number.isFinite(layout.height)).toBe(true);
    expect(layout.nodes).toHaveLength(diagram.nodes.length);
    for (const node of layout.nodes) {
      expect(node.x).toBeGreaterThanOrEqual(0);
      expect(node.y).toBeGreaterThanOrEqual(0);
      expect(node.x + node.width).toBeLessThanOrEqual(layout.width);
      expect(node.y + node.height).toBeLessThanOrEqual(layout.height);
    }
  });
  it("ranks DAG merges after every parent, not at the shortest depth", () => {
    const layout = layoutRichDiagram(parse("graph TD; A-->B-->C; A-->C"));
    const [a, b, c] = ["A", "B", "C"].map((id) => layout.nodes.find((node) => node.id === id)!);
    expect(a.y + a.height).toBeLessThan(b.y);
    expect(b.y + b.height).toBeLessThan(c.y);
  });
  it("wraps long Unicode and hard breaks without dropping characters", () => {
    const text = "🦊".repeat(60);
    expect(wrapDiagramLabel(text).join("")).toBe(text);
    expect(wrapDiagramLabel(text).every((line) => Array.from(line).length <= 23)).toBe(true);
    expect(wrapDiagramLabel("line one\nline two")).toEqual(["line one", "line two"]);
  });
  it.each(["漢".repeat(23), "W".repeat(23), "🦊".repeat(23)])("wraps wide glyphs conservatively: %s", (text) => {
    const lines = wrapDiagramLabel(text);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join("")).toBe(text);
    expect(lines.every((line) => diagramLabelUnits(line) <= 23)).toBe(true);
  });
  it("reserves a return lane for cycle and self-loop labels", () => {
    const simple = layoutRichDiagram(parse("graph TD; A"));
    const loop = layoutRichDiagram(parse("graph TD; A-->|long label|A"));
    expect(loop.width - simple.width).toBeGreaterThanOrEqual(64);
    const horizontal = layoutRichDiagram(parse("graph LR; A-->|long label|A"));
    expect(horizontal.height - simple.height).toBeGreaterThanOrEqual(64);
  });
});

describe("React SVG presentation", () => {
  it("renders accessible SVG and text descriptions with source disclosure", () => {
    const markup = renderToStaticMarkup(createElement(RichDiagram, { source: "graph TD; A[Start]-->B[Finish]" }));
    expect(markup).toContain('<svg');
    expect(markup).toContain('role="img"');
    expect(markup).toContain('<desc');
    expect(markup).toContain("Text description and source");
    expect(markup).toContain("A: Start; B: Finish");
    expect(markup).toContain('preserveAspectRatio="xMidYMid meet"');
    expect(markup).toContain('style="width:100%;height:auto;max-width:');
    expect(markup).toContain('aria-label="Fit diagram to view" aria-pressed="true"');
    expect(markup).toContain('aria-label="Show diagram at 100 percent"');
    expect(markup).toContain('aria-label="Zoom in diagram"');
  });
  it("escapes all labels as text and never emits active markup, links or external resources", () => {
    const label = '<script>alert(1)</script><img src="https://evil.test/a" onerror="x">';
    const source = JSON.stringify({ title: label, nodes: [{ id: "a", label }, { id: "b" }], edges: [{ from: "a", to: "b", label: "<iframe src=https://evil.test>" }] });
    const markup = renderToStaticMarkup(createElement(RichDiagram, { source, language: "diagram" }));
    expect(markup).not.toMatch(/<(script|img|image|foreignObject|iframe|a)(\s|>)/);
    expect(markup.match(/<[^>]+>/g)?.join(" ")).not.toMatch(/\s(?:src|href|onerror)=/);
    expect(markup).toContain("&lt;script&gt;");
    expect(markup).toContain("&lt;iframe");
  });
  it("keeps unsupported diagrams as inert source with a visible explanation", () => {
    const markup = renderToStaticMarkup(createElement(RichDiagram, { source: "sequenceDiagram\nAlice->>Bob: hello" }));
    expect(markup).not.toContain("<svg");
    expect(markup).toContain("Diagram preview unavailable");
    expect(markup).toContain("sequenceDiagram");
  });
  it("bounds oversized fallback previews and clearly labels truncation", () => {
    const source = "A".repeat(DIAGRAM_LIMITS.source) + "OMITTED_TAIL";
    const markup = renderToStaticMarkup(createElement(RichDiagram, { source }));
    expect(markup).not.toContain("<svg");
    expect(markup).toContain("View source (truncated)");
    expect(markup).toContain("Preview limited to 16,000 characters");
    expect(markup).toContain(`<code>${"A".repeat(DIAGRAM_LIMITS.source)}</code>`);
    expect(markup).not.toContain("OMITTED_TAIL");
  });
});
