/**
 * Diff rendering for `apply_patch` tool calls. Parses the daemon's
 * codex-style patch format (`*** Begin Patch` / `*** Add|Update|Delete
 * File:` / `@@` hunks / +/- lines) into colored per-file sections.
 */

import { Fragment, memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useDiffReview } from "./DiffReview.js";

interface DiffLine {
  readonly kind: "add" | "del" | "ctx" | "meta";
  readonly text: string;
}

interface DiffSection {
  readonly op: "add" | "update" | "delete";
  readonly path: string;
  readonly movedTo?: string;
  lines: DiffLine[];
}

export function parseApplyPatch(patch: string): readonly DiffSection[] | null {
  const lines = patch.split(/\r?\n/);
  if (lines[0]?.trim() !== "*** Begin Patch") return null;
  const sections: DiffSection[] = [];
  let current: DiffSection | null = null;
  for (const line of lines) {
    if (
      line === "*** Begin Patch" ||
      line === "*** End Patch" ||
      line.length === 0
    ) {
      continue;
    }
    const add = "*** Add File: ".length;
    if (line.startsWith("*** Add File: ")) {
      current = {
        op: "add",
        path: line.slice(add),
        lines: [],
      };
      sections.push(current);
      continue;
    }
    if (line.startsWith("*** Delete File: ")) {
      current = {
        op: "delete",
        path: line.slice("*** Delete File: ".length),
        lines: [],
      };
      sections.push(current);
      continue;
    }
    if (line.startsWith("*** Update File: ")) {
      current = {
        op: "update",
        path: line.slice("*** Update File: ".length),
        lines: [],
      };
      sections.push(current);
      continue;
    }
    if (line.startsWith("*** Move to: ")) {
      if (current !== null) {
        current = { ...current, movedTo: line.slice("*** Move to: ".length) };
        sections[sections.length - 1] = current;
      }
      continue;
    }
    if (current === null) continue;
    if (line.startsWith("@@") || line === "*** End of File") {
      current.lines.push({ kind: "meta", text: line });
      continue;
    }
    if (line.startsWith("+")) {
      current.lines.push({ kind: "add", text: line.slice(1) });
      continue;
    }
    if (line.startsWith("-")) {
      current.lines.push({ kind: "del", text: line.slice(1) });
      continue;
    }
    if (line.startsWith(" ")) {
      current.lines.push({ kind: "ctx", text: line.slice(1) });
    }
  }
  return sections;
}

export function extractPatchInput(input: unknown): string | null {
  if (typeof input !== "object" || input === null) return null;
  const record = input as Record<string, unknown>;
  if (typeof record.input === "string") return record.input;
  if (typeof record.patch === "string") return record.patch;
  return null;
}

const OP_GLYPH: Record<DiffSection["op"], string> = {
  add: "+",
  update: "~",
  delete: "−",
};

function DiffLines({ lines }: { lines: readonly DiffLine[] }) {
  return lines.map((line, lineIndex) => (
    <div className={`diff-line diff-${line.kind}`} key={lineIndex}>
      <span className="diff-gutter">
        {line.kind === "add" ? "+" : line.kind === "del" ? "−" : ""}
      </span>
      <span className="diff-text">{line.text}</span>
    </div>
  ));
}

const PAGE_LINES = 48;

const DiffPage = memo(function DiffPage({ lines, start, visible }: {
  lines: readonly DiffLine[]; start: number; visible: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const height = useRef<number | undefined>(undefined);
  useEffect(() => {
    const element = ref.current;
    if (!visible || !element) return;
    const observer = new ResizeObserver(([entry]) => { height.current = entry.contentRect.height; });
    observer.observe(element);
    return () => observer.disconnect();
  }, [visible]);
  const count = Math.min(PAGE_LINES, lines.length - start);
  return <div ref={ref} data-page={start} style={visible ? undefined : { height: height.current ?? `${count}lh` }}>
    {visible && <DiffLines lines={lines.slice(start, start + count)} />}
  </div>;
});

// Variable-height pages preserve the person's font, zoom and wrapping choices.
function WindowedLines({ lines }: { lines: readonly DiffLine[] }) {
  const viewport = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState<ReadonlySet<number>>(() => new Set([0]));
  useEffect(() => {
    const root = viewport.current;
    if (!root) return;
    const observer = new IntersectionObserver(entries => {
      setVisible(previous => {
        const next = new Set(previous);
        for (const entry of entries) {
          const start = Number((entry.target as HTMLElement).dataset.page);
          if (entry.isIntersecting) next.add(start);
          else next.delete(start);
        }
        return next;
      });
    }, { root, rootMargin: "400px 0px" });
    for (const page of root.children) observer.observe(page);
    return () => observer.disconnect();
  }, [lines]);
  return <div ref={viewport} className="diff-scroll" data-diff-scroll="" tabIndex={0} role="region" aria-label="Diff lines">
    {Array.from({ length: Math.ceil(lines.length / PAGE_LINES) }, (_, i) =>
      <DiffPage key={i} start={i * PAGE_LINES} lines={lines} visible={visible.has(i * PAGE_LINES)} />)}
  </div>;
}

export const DiffView = memo(function DiffView({ patch, windowed = false, scope = "diff", displayPath }: {
  readonly patch: string; readonly windowed?: boolean; readonly scope?: string; readonly displayPath?: (path: string) => string;
}): ReactNode {
  const review = useDiffReview();
  const sections = useMemo(() => parseApplyPatch(patch), [patch]);
  if (sections === null || sections.length === 0) {
    return <div className="tool-body">{patch}</div>;
  }
  return (
    <div className="diff">
      {sections.map((section, index) => (
        <div className="diff-file" key={`${section.path}-${index}`}>
          <div className="diff-file-head">
            <span className={`diff-op diff-op-${section.op}`}>
              {OP_GLYPH[section.op]}
            </span>
            <span className="diff-path">{displayPath?.(section.path) ?? section.path}</span>
            {section.movedTo !== undefined && (
              <span className="diff-moved">→ {displayPath?.(section.movedTo) ?? section.movedTo}</span>
            )}
          </div>
          {review ? <ReviewLines key={scope + patch} section={section} scope={scope} />
            : windowed && section.lines.length > 300
              ? <WindowedLines lines={section.lines} />
              : <DiffLines lines={section.lines} />}
        </div>
      ))}
    </div>
  );
});

type LineRef = { side: "old" | "new" | "patch"; number: number; path: string };

export function diffLineRefs(section: DiffSection): (LineRef | null)[] {
  let before: number | undefined = section.op === "delete" ? 1 : undefined;
  let after: number | undefined = section.op === "add" ? 1 : undefined;
  return section.lines.map((line, index) => {
    if (line.kind === "meta") {
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line.text);
      before = hunk ? Number(hunk[1]) : undefined;
      after = hunk ? Number(hunk[2]) : undefined;
      return null;
    }
    const removed = line.kind === "del";
    const number = removed ? before : after;
    if (line.kind !== "add" && before !== undefined) before++;
    if (!removed && after !== undefined) after++;
    return { side: number === undefined ? "patch" : removed ? "old" : "new", number: number ?? index + 1,
      path: removed ? section.path : section.movedTo ?? section.path };
  });
}

function ReviewLines({ section, scope }: { section: DiffSection; scope: string }) {
  const review = useDiffReview();
  const [range, setRange] = useState<{ anchor: number; end: number } | null>(null);
  const [text, setText] = useState("");
  const refs = useMemo(() => diffLineRefs(section), [section]);
  const anchors = useMemo(() => refs.map((ref, index) => ref &&
    JSON.stringify([ref.path, ref.side, ref.number, section.lines[index]!.text])), [refs, section]);
  const marked = useMemo(() => new Set(review?.comments
    .filter(comment => comment.scope === scope).flatMap(comment => comment.lines ?? [])), [review?.comments, scope]);
  const low = range ? Math.min(range.anchor, range.end) : -1;
  const high = range ? Math.max(range.anchor, range.end) : -1;
  const first = refs[low], last = refs[high];
  const reference = first && last ? `${first.path}:${first.number}` +
    (low !== high && first.path === last.path && first.side === last.side ? `-${last.number}` : "") +
    ` [${first.side}]` +
    (first.side !== last.side || first.path !== last.path ? ` to ${last.path}:${last.number} [${last.side}]` : "") : "";
  const fileName = (path: string) => path.split("/").at(-1) ?? path;
  const label = first && last ? first.path === last.path && first.side === last.side
    ? `${fileName(first.path)} ${low === high ? "line " + first.number : "lines " + first.number + " to " + last.number}`
    : `${fileName(first.path)} line ${first.number} to ${fileName(last.path)} line ${last.number}` : "";
  const editor = reference && <form className="review-form" onSubmit={event => {
      event.preventDefault();
      if (!text.trim()) return;
      const excerpt = section.lines.slice(low, high + 1).map(line => ({ add: "+", del: "-", ctx: " ", meta: "" }[line.kind]) + line.text).join("\n");
      review?.add({ reference, label, lines: anchors.slice(low, high + 1).filter((key): key is string => key !== null), scope, excerpt: excerpt.length > 1000 ? excerpt.slice(0, 997) + "..." : excerpt, text: text.trim() });
      setText(""); setRange(null);
    }}>
      <code title={reference}>{label}</code>
      <textarea className="gitp-message" autoFocus aria-label="Line comment" placeholder="Line comment" value={text} onChange={event => setText(event.target.value)} />
      <div className="gitp-actions"><button className="gitp-btn" disabled={!text.trim()}>Add to draft</button>
        <button type="button" className="gitp-btn" onClick={() => { setText(""); setRange(null); }}>Cancel</button></div>
    </form>;
  return <>
    {section.lines.map((line, index) => {
      const ref = refs[index];
      const glyph = line.kind === "add" ? "+" : line.kind === "del" ? "−" : " ";
      if (!ref) {
        const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@\s*(.*)$/.exec(line.text);
        const heading = hunk ? [hunk[2] !== "0" && `Old line ${hunk[1]}`, hunk[4] !== "0" && `New line ${hunk[3]}`, hunk[5]].filter(Boolean).join(" · ")
          : line.text === "*** End of File" ? "End of file" : line.text.replace(/^@@\s*/, "") || "Changed lines";
        return <div key={index} className="diff-line diff-meta"><span className="diff-text">{heading}</span></div>;
      }
      const commented = marked.has(anchors[index]!);
      return <Fragment key={index}><button type="button" className={`diff-line review-line diff-${line.kind}${commented ? " commented" : ""}`}
        aria-label={`${ref.side} line ${ref.number}: ${line.text}${commented ? " (draft comment)" : ""}`} aria-pressed={index >= low && index <= high}
        title="Click to comment. Shift-click to select a range."
        onClick={event => setRange({ anchor: event.shiftKey && range ? range.anchor : index, end: index })}>
        {/* A patch without line numbers (apply_patch's bare "@@") numbers its rows only to anchor
            comments: that row is not a file line, so the gutter shows none. */}
        <span className="review-number">{commented && <span className="review-marker" aria-hidden="true">●</span>}{ref.side === "patch" ? null : ref.number}</span><span className="diff-gutter">{glyph}</span><span className="diff-text">{line.text}</span>
      </button>{index === high && editor}</Fragment>;
    })}

  </>;
}
