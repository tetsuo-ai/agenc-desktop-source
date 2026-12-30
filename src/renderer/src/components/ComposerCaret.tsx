import { useLayoutEffect, useRef, type RefObject } from "react";
import { drawWritingCursor } from "../writingCursor.js";

/** Presentation only. The textarea retains editing, selection, IME and a11y. */
export function ComposerCaret({ textareaRef, highlightRef, value, disabled }: {
  readonly textareaRef: RefObject<HTMLTextAreaElement | null>;
  readonly highlightRef: RefObject<HTMLDivElement | null>;
  readonly value: string;
  readonly disabled: boolean;
}) {
  const layerRef = useRef<HTMLDivElement>(null);
  const refreshRef = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    const highlight = highlightRef.current;
    const layer = layerRef.current;
    if (!textarea || !highlight || !layer?.firstElementChild) return;
    const cursor = drawWritingCursor(textarea, highlight, layer);
    refreshRef.current = cursor.refresh;
    return () => {
      refreshRef.current = null;
      cursor.stop();
    };
  }, [textareaRef, highlightRef]);

  useLayoutEffect(() => { refreshRef.current?.(); }, [value, disabled]);

  return <div ref={layerRef} className="composer-caret-layer" aria-hidden="true">
    <span className="composer-caret"><span className="composer-caret-shape" /></span>
  </div>;
}
