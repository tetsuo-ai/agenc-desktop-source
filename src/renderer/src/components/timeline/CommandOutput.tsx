import { useMemo, useState } from "react";
import { ansiPlainText, ansiSpans } from "./ansi.js";
import type { StepPart } from "./types.js";

export const COMMAND_OUTPUT_CAP = 64 * 1024;
export interface CommandOutputProps {
  /** exitCode is an optional addition to section 3.1. Never infer it from state. */
  readonly part: StepPart & { readonly exitCode?: number };
}
export function CommandOutput({ part }: CommandOutputProps) {
  const output = part.output ?? "";
  const bounded = output.slice(-COMMAND_OUTPUT_CAP);
  const spans = useMemo(() => ansiSpans(bounded), [bounded]);
  const plain = useMemo(() => ansiPlainText(bounded), [bounded]);
  const dropped = part.outputDropped || output.length > COMMAND_OUTPUT_CAP;
  const exitKnown = part.exitCode !== undefined && Number.isInteger(part.exitCode);
  const [copied, setCopied] = useState(false);
  return <section className="tl-part tl-command" aria-label="Command output">
    {dropped ? <p className="tl-output-dropped">Earlier output was dropped.</p> : null}
    {plain ? <div className="tl-command-bar"><button type="button" onClick={() => void window.agenc.clipboardWrite(plain).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500); })}>{copied ? "Copied" : "Copy"}</button></div> : null}
    <pre className="tl-terminal" tabIndex={0} aria-label={`Output for ${part.title}`}><code>{spans.length ? spans.map((span, i) => <span key={i} style={span.style.color && !span.style.backgroundColor ? {
      ...span.style, color: `color-mix(in srgb, ${span.style.color}, var(--ui-text) var(--tl-ansi-ink, 0%))`,
    } : span.style}>{span.text}</span>) : part.state === "running" ? "Waiting for output…" : "No output reported."}</code></pre>
    {exitKnown && <footer className="tl-muted">Exit code {part.exitCode}</footer>}
  </section>;
}
