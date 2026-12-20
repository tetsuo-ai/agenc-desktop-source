import { useEffect, useMemo, useRef, useState } from "react";
import { ansiPlainText, ansiSpans } from "./ansi.js";
import type { StepPart } from "./types.js";

export const COMMAND_OUTPUT_CAP = 64 * 1024;
export interface CommandOutputProps {
  /** exitCode is an optional addition to section 3.1. Never infer it from state. */
  readonly part: StepPart & { readonly exitCode?: number };
}

/** Copies the shown output as plain text; the label reads Copied for a moment. */
function CopyOutputButton({ text }: { readonly text: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return <button type="button" className="tl-command-copy" aria-label="Copy output" onClick={() => {
    // The sandboxed renderer refuses navigator.clipboard; use the preload clipboard.
    const done = () => {
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1500);
    };
    try {
      if (window.agenc?.clipboardWrite) void window.agenc.clipboardWrite(text).then(done, () => {});
      else void navigator.clipboard?.writeText(text).then(done, () => {});
    } catch { /* No clipboard here: leave the label as Copy. */ }
  }}>{copied ? "Copied" : "Copy"}</button>;
}

export function CommandOutput({ part }: CommandOutputProps) {
  const output = part.output ?? "";
  const bounded = output.slice(-COMMAND_OUTPUT_CAP);
  const spans = useMemo(() => ansiSpans(bounded), [bounded]);
  const plain = useMemo(() => ansiPlainText(bounded), [bounded]);
  const dropped = part.outputDropped || output.length > COMMAND_OUTPUT_CAP;
  const exitKnown = part.exitCode !== undefined && Number.isInteger(part.exitCode);
  return <section className="tl-part tl-command" aria-label="Command output">
    {dropped ? <p className="tl-output-dropped">Earlier output was dropped.</p> : null}
    <div className="tl-command-body">
    {spans.length > 0 && plain.length > 0 ? <CopyOutputButton text={plain} /> : null}
    <pre className="tl-terminal" tabIndex={0} aria-label={`Output for ${part.title}`}><code>{spans.length ? spans.map((span, i) => <span key={i} style={span.style.color && !span.style.backgroundColor ? {
      ...span.style, color: `color-mix(in srgb, ${span.style.color}, var(--ui-text) var(--tl-ansi-ink, 0%))`,
    } : span.style}>{span.text}</span>) : part.state === "running" ? "Waiting for output…" : "No output reported."}</code></pre>
    </div>
    {exitKnown && <footer className="tl-muted">Exit code {part.exitCode}</footer>}
  </section>;
}
