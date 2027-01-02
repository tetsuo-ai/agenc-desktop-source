import { useEffect, useMemo, useState } from "react";
import { ansiSpans, type AnsiSpan } from "./ansi.js";
import type { StepPart } from "./types.js";

export const COMMAND_OUTPUT_CAP = 64 * 1024;
export interface CommandOutputProps {
  /** exitCode is an optional addition to section 3.1. Never infer it from state. */
  readonly part: StepPart & { readonly exitCode?: number };
}
const plainText = (spans: readonly AnsiSpan[]) => spans.map(span => span.text).join("");
/** Lines of the plain text: a trailing newline ends the last line and does not start another. */
const lineCount = (text: string) => text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
function CopyOutput({ spans }: { readonly spans: readonly AnsiSpan[] }) {
  const [label, setLabel] = useState<"Copy" | "Copying…" | "Copied" | "Copy failed">("Copy");
  const pending = label === "Copying…";
  useEffect(() => {
    if (label !== "Copied" && label !== "Copy failed") return;
    const timer = window.setTimeout(() => setLabel("Copy"), 1500);
    return () => window.clearTimeout(timer);
  }, [label]);

  const copy = async () => {
    if (pending) return;
    // Use exactly the visible, bounded text, without the notice or exit code.
    const text = plainText(spans);
    setLabel("Copying…");
    try {
      if (window.agenc?.clipboardWrite) await window.agenc.clipboardWrite(text);
      else await navigator.clipboard.writeText(text);
      setLabel("Copied");
    } catch {
      setLabel("Copy failed");
    }
  };

  return <button type="button" className="tl-output-copy" title="Copy command output"
    aria-live="polite" aria-disabled={pending} onClick={() => void copy()}>{label}</button>;
}

export function CommandOutput({ part }: CommandOutputProps) {
  const output = part.output ?? "";
  const bounded = output.slice(-COMMAND_OUTPUT_CAP);
  const spans = useMemo(() => ansiSpans(bounded), [bounded]);
  const lines = useMemo(() => lineCount(plainText(spans)), [spans]);
  const dropped = part.outputDropped || output.length > COMMAND_OUTPUT_CAP;
  const exitKnown = part.exitCode !== undefined && Number.isInteger(part.exitCode);
  return <section className="tl-part tl-command" aria-label="Command output">
    {dropped ? <p className="tl-output-dropped">Earlier output was dropped.</p> : null}
    <pre className="tl-terminal" tabIndex={0} aria-label={`Output for ${part.title}`}><code>{spans.length ? spans.map((span, i) => <span key={i} style={span.style.color && !span.style.backgroundColor ? {
      ...span.style, color: `color-mix(in srgb, ${span.style.color}, var(--ui-text) var(--tl-ansi-ink, 0%))`,
    } : span.style}>{span.text}</span>) : part.state === "running" ? "Waiting for output…" : "No output reported."}</code></pre>
    {(exitKnown || spans.length > 0) && <footer className="tl-muted">
      {exitKnown && <span>Exit code {part.exitCode}</span>}
      {spans.length > 0 && <CopyOutput key={part.id} spans={spans} />}
      {lines > 0 && <span className="tl-output-lines">{lines === 1 ? "1 line" : `${lines.toLocaleString("en-US")} lines`}</span>}
    </footer>}
  </section>;
}
