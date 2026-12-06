import { useId, useState } from "react";
import { Chevron } from "../ActivityGroup.js";
import type { ReasoningPart } from "./types.js";

export function ReasoningPreview({ part, defaultOpen = false }: { readonly part: ReasoningPart; readonly defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const contentId = useId();
  return <section className="tl-reasoning" aria-label="Reasoning">
    <button type="button" className="tl-reasoning-toggle" aria-expanded={open} aria-controls={contentId} onClick={() => setOpen(value => !value)}>
      <span>Thinking</span><Chevron open={open} />
    </button>
    {open ? <p id={contentId} className="tl-reasoning-text">{part.text || part.preview || "Full reasoning was not reported."}</p> : null}
  </section>;
}
