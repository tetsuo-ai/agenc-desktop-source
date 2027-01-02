import { useEffect, useMemo, useState } from "react";
import { ansiSpans, type AnsiSpan } from "./ansi.js";
import type { StepPart } from "./types.js";

export const COMMAND_OUTPUT_CAP = 64 * 1024;
export interface CommandOutputProps {
  /** exitCode is an optional addition to section 3.1. Never infer it from state. */
  readonly part: StepPart & { readonly exitCode?: number };
}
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
    const text = spans.map(span => span.text).join("");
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
  const [wrap, setWrap] = useState(true);
  const output = part.output ?? "";
  const bounded = output.slice(-COMMAND_OUTPUT_CAP);
  const spans = useMemo(() => ansiSpans(bounded), [bounded]);
  const dropped = part.outputDropped || output.length > COMMAND_OUTPUT_CAP;
  const exitKnown = part.exitCode !== undefined && Number.isInteger(part.exitCode);
  return <section className="tl-part tl-command" aria-label="Command output">
    {spans.length > 0 && <div className="tl-command-bar"><button type="button" aria-pressed={wrap}
      // A mouse press would otherwise clear a selection made in the output.
      onMouseDown={(event) => event.preventDefault()} onClick={() => setWrap((value) => !value)}>Wrap lines</button></div>}
    {dropped ? <p className="tl-output-dropped">Earlier output was dropped.</p> : null}
    <pre className="tl-terminal" data-wrap={wrap} tabIndex={0} aria-label={`Output for ${part.title}`}><code>{spans.length ? spans.map((span, i) => <span key={i} style={span.style.color && !span.style.backgroundColor ? {
      ...span.style, color: `color-mix(in srgb, ${span.style.color}, var(--ui-text) var(--tl-ansi-ink, 0%))`,
    } : span.style}>{span.text}</span>) : part.state === "running" ? "Waiting for output…" : "No output reported."}</code></pre>
    {(exitKnown || spans.length > 0) && <footer className="tl-muted">
      {exitKnown && <span>Exit code {part.exitCode}</span>}
      {spans.length > 0 && <CopyOutput key={part.id} spans={spans} />}
    </footer>}
  </section>;
}
