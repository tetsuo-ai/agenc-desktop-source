import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { tableCsv } from "../../displaySpec.js";
import { useBrowserSuspension } from "../../useBrowserSuspension.js";

type Row = readonly string[];
interface TableText {
  header: Row | undefined;
  rows: Row[];
}

type Sort = { column: number; direction: "ascending" | "descending" } | null;

function nextTableSort(sort: Sort, column: number): Sort {
  if (sort?.column !== column) return { column, direction: "ascending" };
  return sort.direction === "ascending" ? { column, direction: "descending" } : null;
}

// numberColumns has already classified these cells. Normalize sizes, ratios and
// durations before comparing, so 900 ms precedes 2 s and 950 KB precedes 1 MB.
const durationScale: Record<string, number> = {
  ns: 1e-9, µs: 1e-6, μs: 1e-6, us: 1e-6, ms: .001, s: 1, m: 60, h: 3600, d: 86400, w: 604800,
};
const magnitude: Record<string, number> = {
  k: 1e3, K: 1e3, M: 1e6, B: 1e9, bn: 1e9, T: 1e12, "%": .01, "‰": .001,
};

function quantity(text: string, sizes: boolean): number | null {
  const value = text.replace(/[\s,~≈<>≤≥±$€£¥₹₩₽]/gu, "").replace("−", "-");
  if (value.includes(":")) return value.split(":").reduce((n, part) => n * 60 + Number(part), 0);
  const ratio = /^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/.exec(value);
  if (ratio) return Number(ratio[2]) ? Number(ratio[1]) / Number(ratio[2]) : null;
  if (/^\d+(?:\.\d+)?(?:ns|[µμu]s|ms|[smhdw])/u.test(value)) {
    let total = 0;
    for (const [, amount, unit] of value.matchAll(/(\d+(?:\.\d+)?)(ns|[µμu]s|ms|[smhdw][a-z]*)/gu)) {
      total += Number(amount) * (durationScale[unit] ?? durationScale[unit[0]]);
    }
    return total;
  }
  const match = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)(.*)$/.exec(value);
  if (!match) return null;
  const unit = match[2];
  if (sizes && unit === "B") return Number(match[1]);
  const bytes = /^([KMGTP])(i?)B$/.exec(unit);
  const factor = bytes ? (bytes[2] ? 1024 : 1000) ** ("KMGTP".indexOf(bytes[1]) + 1) : magnitude[unit] ?? 1;
  return Number(match[1]) * factor;
}

export function sortedTableRows(rows: Row[], numbers: readonly boolean[], sort: Sort): Row[] {
  if (!sort) return rows;
  const { column, direction } = sort;
  const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }).compare;
  // B can also mean billion. Treat it as bytes alongside KB, MiB, etc.
  const sizes = numbers[column] && rows.some(row => /[KMGTP]i?B$/.test(row[column]));
  const keys = numbers[column] ? rows.map(row => quantity(row[column], sizes)) : null;
  // Stable sort of a separate index keeps equal cells in source order and blanks last.
  return rows.map((_, index) => index).sort((a, b) => {
    let diff: number;
    if (keys) {
      const left = keys[a], right = keys[b];
      if (left === null || right === null) return Number(left === null) - Number(right === null);
      diff = left - right;
    } else diff = compare(rows[a][column], rows[b][column]);
    return direction === "ascending" ? diff : -diff;
  }).map(index => rows[index]);
}

// Retain literal code, recover abbreviated URLs and take only the TeX
// annotation from MathML, which otherwise repeats every equation twice.
function cellText(node: Node): string {
  const text = node.textContent ?? "";
  if (node.nodeType === 3) {
    return text.replace(/(^|\s)(__?)([^_\s](?:[^_]*[^_\s])?)\2(?=$|[\s.,!?])/gu, "$1$3");
  }
  if (node.nodeType !== 1) return "";
  const element = node as Element;
  if (element.localName === "code") return text;
  if (element.localName === "a" && element.hasAttribute("title")) return element.getAttribute("title")!;
  if (element.matches(".rich-math-inline")) return element.querySelector("annotation")?.textContent ?? text;
  return Array.from(node.childNodes, cellText).join("");
}

// Read only on demand. Markdown has already resolved emphasis, link labels,
// escaped pipes, inline code and padding in ragged rows.
function readAnswerTable(table: HTMLTableElement): TableText {
  const read = (row: Element): Row => Array.from(row.querySelectorAll("th, td"), cellText);
  const header = table.querySelector("thead");
  return {
    header: header ? read(header) : undefined,
    rows: Array.from(table.querySelector("tbody")!.querySelectorAll("tr"), read),
  };
}

function CopyCsv({ read }: { read: () => TableText }) {
  const [status, setStatus] = useState("");
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(""), 1600);
    return () => clearTimeout(timer);
  }, [status]);
  const copy = async () => {
    try {
      const { header, rows } = read();
      const text = tableCsv(header ? [header, ...rows] : rows);
      if (window.agenc?.clipboardWrite) await window.agenc.clipboardWrite(text);
      else await navigator.clipboard.writeText(text);
      setStatus("Copied");
    } catch { setStatus("Could not copy"); }
  };
  return <button type="button" aria-live="polite" onClick={() => void copy()}>{status || "Copy CSV"}</button>;
}

function TableViewer({ data, numbers, opener, close }: {
  data: TableText; numbers: readonly boolean[]; opener: HTMLButtonElement; close: () => void;
}) {
  useBrowserSuspension(true);
  const dialog = useRef<HTMLDialogElement>(null);
  const [sort, setSort] = useState<Sort>(null);
  const rows = useMemo(() => sortedTableRows(data.rows, numbers, sort), [data, numbers, sort]);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => {
      element.close();
      opener.focus({ preventScroll: true });
    };
  }, [opener]);

  return createPortal(
    <dialog ref={dialog} className="tl-viewer md-table-viewer" aria-label="Table"
      onKeyDown={event => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
      onCancel={event => { event.preventDefault(); close(); }}>
      <header className="tl-viewer-bar">
        <strong className="tl-viewer-title">Table</strong>
        <CopyCsv read={() => ({ header: data.header, rows })} />
        <button type="button" onClick={close} title="Close (Esc)">Close</button>
      </header>
      <div className="md-table-viewport">
        <table>
          <thead><tr>{numbers.map((numeric, column) => {
            const direction = sort?.column === column ? sort.direction : undefined;
            return <th key={column} scope="col" aria-sort={direction} className={numeric ? "md-num" : undefined}>
              <button type="button" onClick={() => setSort(previous => nextTableSort(previous, column))}>
                {data.header?.[column] || "Column " + (column + 1)}
                <span aria-hidden="true">{direction === "ascending" ? " ↑" : direction === "descending" ? " ↓" : " ↕"}</span>
              </button>
            </th>;
          })}</tr></thead>
          <tbody>{rows.map((row, i) => <tr key={i}>{row.map((value, column) =>
            <td key={column} className={numbers[column] ? "md-num" : undefined}>{value}</td>
          )}</tr>)}</tbody>
        </table>
      </div>
    </dialog>, document.body,
  );
}

export function AnswerTableActions({ table, numbers }: {
  table: RefObject<HTMLTableElement | null>; numbers: readonly boolean[];
}) {
  // Keep the opened grid and its number classification together if the answer is still streaming.
  const [view, setView] = useState<{
    data: TableText; numbers: readonly boolean[]; opener: HTMLButtonElement;
  } | null>(null);
  const read = () => readAnswerTable(table.current!);
  return (
    <div className="md-table-actions">
      <CopyCsv read={read} />
      <button type="button" aria-haspopup="dialog" onClick={event => setView({ data: read(), numbers, opener: event.currentTarget })}>Open</button>
      {view && <TableViewer {...view} close={() => setView(null)} />}
    </div>
  );
}
