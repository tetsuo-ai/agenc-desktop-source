# Rich chat rendering

Desktop can display equations, small charts, and node-and-edge diagrams directly
in a chat. These are presentation formats, not executable artifacts. The stored
message remains ordinary Markdown or source text; loading an older transcript
through the updated renderer also renders its supported content.

## Availability and session rollout

Rendering is provider-agnostic. It is not restricted to Meta, xAI, Qwen, or any
other model family. A model needs to emit one of the formats below; the renderer
does not infer a chart from arbitrary JSON or turn every code block into an app.

Core's versioned renderer hints describe the available Desktop formats to the
model. To receive those hints, run the updated Core and Desktop builds and start
a new session, or cold-resume a session so its system context is reconstructed.
An already-running agent retains its existing prompt context; changing the
renderer does not inject new instructions into that live turn. Existing messages
can render on load without rerunning the model or altering their history.

The hint version is a capability contract, not a `version` field to add to chart
or diagram JSON. The schemas below reject unsupported fields.

## Equations

Use TeX for an equation, rather than an ASCII approximation of a fraction or
matrix. Supported forms are:

| Form | Syntax |
| --- | --- |
| Inline | `$x^2$` or `\(x^2\)` |
| Display | `$$x^2$$` or `\[x^2\]` |
| Display code fence | A fence labelled exactly `math`, `latex`, or `tex` |

Display equations can span multiple lines. Inline equations must be nonempty,
stay on one line, and have at most 8,192 characters. A single-dollar inline
equation cannot start or end with whitespace; its closing dollar cannot be
immediately followed by a digit. This keeps ordinary text such as
`Costs $5 and $10.` from becoming an equation. Prefer `\(...\)` where dollars
would be ambiguous. Put literal TeX examples inside inline code or a `text` fence.

Example:

```math
A = \begin{pmatrix} 1 & 2 \\ 2 & 1 \end{pmatrix},
\qquad \lambda \in \{3,-1\}
```

KaTeX supplies the supported TeX grammar. Desktop converts only its bounded
MathML result into React nodes. This is not a complete LaTeX document compiler:
external packages, embedded HTML, image loading, and executable commands are not
supported. Limits include 8,192 input characters, 64 nested braces, 500 macro
expansions, and a bounded output tree. Macros are isolated per equation.

Display equations have an inspectable TeX source and a copy control. Invalid or
unsupported TeX shows its source instead of breaking the message; invalid inline
TeX appears as code. Source is never inserted as executable markup.

## Charts

Use a fence labelled exactly `chart`, containing JSON. Supported chart types are
`line`, `bar`, and `scatter`. The renderer draws native SVG, a series legend,
axes, a point inspector, and an expandable accessible data table.

### Category line or grouped bar chart

```chart
{
  "type": "bar",
  "title": "Completed tasks",
  "xLabel": "Day",
  "yLabel": "Tasks",
  "labels": ["Mon", "Tue", "Wed"],
  "series": [
    {"name": "Team A", "data": [8, 12, 10]},
    {"name": "Team B", "data": [5, 9, 13]}
  ]
}
```

Change `type` to `line` for a categorical line chart. Required top-level fields
are `type` and `series`. Optional fields are `title`, `xLabel`, `yLabel`, and
`labels`; there are no other accepted top-level fields.

Each series has exactly `name` and `data`. Names must be unique after trimming.
For category charts, `data` is a nonempty array of numbers; all series have the
same length. If supplied, `labels` has that same length. Otherwise categories are
labelled `1`, `2`, and so on. Defaults are a title such as `Bar chart`, an x-axis
label of `Category`, and a y-axis label of `Value`.

Bars are grouped by category and use a zero baseline, including for negative
values. Stacked bars, pie charts, and arbitrary third-party chart options are not
supported.

### Scatter or numeric-x line chart

```chart
{
  "type": "scatter",
  "title": "Observed response",
  "xLabel": "Input",
  "yLabel": "Response",
  "series": [
    {"name": "Experiment", "data": [
      {"x": 0.5, "y": 1.4, "label": "A"},
      {"x": 2, "y": 3.1, "label": "B"},
      {"x": 5, "y": 4.8, "label": "C"}
    ]}
  ]
}
```

Numeric points have required `x` and `y` numbers and an optional `label`. Omitted
point labels are numbered within the series. A top-level `labels` array is not
allowed for numeric-x charts. Different numeric series may have different point
counts, but all series must use the same point-object format.

Use `line` with the same point objects for a numeric-x line chart. Points are
connected in the supplied order; the renderer does not sort them or evaluate a
function. To plot a function, provide a small explicit set of sampled points.

### Chart limits and controls

- At most 10,000 source characters, 8 series, and 200 total points across all
  series.
- All coordinates and values must be finite numbers between `-1e15` and `1e15`.
  Strings, nulls, `NaN`, and infinite values are not data points.
- Titles, axis labels, series names, category labels, and optional point labels
  must contain 1 to 80 characters; blank text is rejected.
- No URLs, expressions, script callbacks, styles, or extra options are accepted.
  Text labels remain plain text, even if they look like HTML.
- Hover or click a mark to inspect its exact data. Tab enters the chart's point
  controls; arrow keys, Home, and End navigate the points. The data table retains
  full numeric precision even when axis ticks use compact labels.
- Invalid or excessive input shows a reason and a source preview, bounded to
  10,000 characters. Narrow layouts scroll within the chart area.

## JSON diagrams and models

The `diagram` and `model` fences accept the same node-and-edge JSON schema.
`model` means a conceptual or mathematical structure here, not a 3D mesh or an
executable simulation.

```model
{
  "title": "Prediction model",
  "direction": "LR",
  "nodes": [
    {"id": "input", "label": "Observed features", "shape": "rounded"},
    {"id": "predictor", "label": "Prediction model"},
    {"id": "output", "label": "Estimated outcome", "shape": "rounded"}
  ],
  "edges": [
    {"from": "input", "to": "predictor", "label": "features"},
    {"from": "predictor", "to": "output", "label": "prediction"}
  ]
}
```

Both `nodes` and `edges` arrays are required; `edges` may be empty. Optional
top-level fields are `title` and `direction`. Direction defaults to `TD` and can
be `TD`/`TB` (top to bottom), `LR`, `BT`, or `RL`.

Each node requires an `id`; optional fields are `label` and `shape`. IDs are
unique, contain at most 64 characters, start with a letter or underscore, and
then contain only letters, numbers, underscores, or dashes. The label defaults
to the ID. Shapes are `rectangle` (the default), `rounded`, and `diamond`.

Each edge requires `from` and `to` referring to existing IDs. Its only optional
field is `label`. JSON edges are solid directed arrows; additional style, URL,
position, or interaction fields are not supported.

Labels are plain text, not TeX. Put a rendered formula in a separate equation
block when it is needed alongside a diagram.

## Mermaid flowchart subset

A `mermaid` fence supports a small, locally parsed flowchart subset. It does not
load or execute the Mermaid runtime.

```mermaid
flowchart LR
  start[Incoming request] --> check{Valid?}
  check -->|yes| run(Run task)
  check -->|no| reject[Show validation error]
  run -.-> done[Report result]
```

Supported syntax:

- A first statement of `flowchart TD` or `graph LR`, with any of the JSON
  direction values above.
- Bare node IDs, `A[Rectangle]`, `A(Rounded)`, and `A{Diamond}`. `A((Label))` is
  accepted but displayed as rounded, not as a distinct circular shape.
- `-->` directed arrows, `---` undirected connections, `-.->` dashed arrows,
  and `==>` treated as an ordinary directed arrow.
- Optional connection labels such as `A -->|result| B`, and chains such as
  `A --> B --> C`.
- Newline- or semicolon-separated statements and `%%` line comments. Labels
  containing brackets should be fully double-quoted, such as `A["Input (x)"]`.

Subgraphs, sequence/class/entity diagrams, custom classes, styling, links,
click handlers, configuration directives, and advanced shapes are not supported.
Unsupported constructs show an explanation and source instead of being silently
executed or partially accepted. Use the JSON schema for an unambiguous structural
diagram.

Both diagram formats are limited to 16,000 source characters, 32 nodes, and 64
connections. JSON titles have at most 120 characters, node labels at most 180,
and connection labels at most 80. Conflicting IDs, missing referenced nodes, and
control characters in labels are rejected. Cycles, self-connections, and
disconnected nodes are supported. Diagrams initially fit completely within the
message, including narrow windows. Fit, 100%, and zoom buttons allow inspection
up to 300% with internal scrolling; they also work with the keyboard. An expandable
text description and source remain available. Oversized source previews are
limited to 16,000 characters without changing the stored message.

## Streaming, code fallback, and security

Fence labels are case-insensitive but otherwise exact. For example, `chart`
renders a chart; `json`, `chart.json`, and `chart example` remain code. Both
backtick and tilde fences work; use at least three identical markers and close
with the same marker repeated at least as many times. Up to three leading spaces
are accepted. A longer outer `text` fence can show shorter rich fences as code.

While a visual fence or display equation is still open during streaming, Desktop
shows a receiving indicator with inspectable source. It does not run the parser
on a half-received chart or diagram. Once the closing delimiter arrives, the
completed source is validated and rendered. If the turn ends without a closing
delimiter, the unfinished block falls back to ordinary code. Unsupported rich
syntax also has a source/error fallback; ordinary code keeps its existing
highlighting and copy control.

None of these formats executes HTML, SVG source, JavaScript, WebGL, downloaded
models, or 3D scenes. A `html`, `svg`, or `javascript` fence is code, not a live
preview. Chart and diagram SVG elements are constructed from validated data;
equations use an allowlisted MathML tree. Rendering does not fetch remote assets,
call providers, run tools, or change permissions. This is deliberately separate
from creating an app, opening the in-app browser, or generating image media.

Implementation contracts live in `src/renderer/src/richText.ts`,
`richChart.ts`, `richDiagram.ts`, and the corresponding renderer components.
Regression coverage includes `tests/rich-text.test.ts`, `rich-chart.test.ts`,
`rich-chart-behavior.test.ts`, and `rich-diagram.test.ts`.
