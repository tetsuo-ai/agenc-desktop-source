import { Children, useState, type ReactNode } from "react";
import type { MediaPart } from "./types.js";
import { MediaImage } from "../MediaImage.js";
import { PictureViewer, pictureName, pictureSrc } from "./PictureViewer.js";
export { pictureSrc };

export interface PictureStripProps {
  readonly onOpen?: (path: string, source?: HTMLElement) => void;
  readonly children?: ReactNode;
  readonly mixed?: boolean;
  readonly compact?: boolean;
  readonly part: MediaPart;
  /** Preview/host seam. The host owns trust and access checks for returned URLs. */
  readonly resolveSrc?: (path: string) => string;
}
export function PictureStrip({ part, resolveSrc = pictureSrc, compact, onOpen, children, mixed }: PictureStripProps) {
  const [selected, setSelected] = useState<string | null>(null);
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
  const paths = [...new Set(part.paths)].filter(path => !broken.has(path));
  if (!part.paths.length && !children) return null;
  return <section className={compact ? "tl-part tl-pictures tl-sent-pictures" : "tl-part tl-pictures"} aria-label="Pictures" data-single={!compact && paths.length + Children.count(children) === 1 || undefined}>
    {!compact && <header className="tl-head"><strong>Pictures</strong><span className="tl-muted">{mixed ? "" : { made: "made this turn", opened: "opened this turn", attached: "given to the agent" }[part.origin]}</span></header>}
    {paths.length || children ? <div className="tl-picture-strip">{paths.map(path => <button type="button" key={path} className="tl-picture" aria-label={`Open picture ${pictureName(path)}`} data-chat-picture={path} onClick={event => onOpen ? onOpen(path, event.currentTarget) : setSelected(path)}>
      <MediaImage path={path} resolveSrc={resolveSrc} alt={pictureName(path)} onBroken={failed => setBroken(value => new Set([...value, failed]))} />
    </button>)}{children}</div> : <p className="tl-empty">Pictures could not be loaded.</p>}
    {selected && paths.includes(selected) ? <PictureViewer initial={selected} paths={paths} resolveSrc={resolveSrc} onClose={() => setSelected(null)} /> : null}
  </section>;
}
