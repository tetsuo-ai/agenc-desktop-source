/**
 * Anything that asks the user something rises off the composer: the
 * permission sheet, the question card. They all need the same rect, so
 * they measure it the same way instead of each guessing.
 *
 * The composer moves without the window resizing — the browser pane
 * opening beside the chat, the sidebar collapsing — so the box follows
 * the element itself, not just the window. ResizeObserver streams during
 * those layout animations, which keeps the sheet glued to the input the
 * whole way instead of jumping at the end.
 */

import { useLayoutEffect, useState } from "react";

export interface SheetBox {
  readonly bottom: number;
  readonly left: number;
  readonly width: number;
}

export function useComposerSheetBox(...deps: readonly unknown[]): SheetBox | null {
  return useComposerAnchoredBox({ inset: 22, gap: 0 }, ...deps);
}

/** A detached card can share the same tracking without changing attached sheets. */
export function useComposerAnchoredBox(
  { inset, gap, enabled = true }: { readonly inset: number; readonly gap: number; readonly enabled?: boolean },
  ...deps: readonly unknown[]
): SheetBox | null {
  const [box, setBox] = useState<SheetBox | null>(null);
  useLayoutEffect(() => {
    if (!enabled) return;
    const place = (): void => {
      const composer = document.querySelector(".composer");
      if (composer === null) {
        setBox(null);
        return;
      }
      const rect = composer.getBoundingClientRect();
      // Browser previews scale the root with CSS zoom. Rects are viewport
      // pixels, but the portalled card's fixed styles are pre-zoom CSS pixels.
      // Native Electron zoom already normalizes rects and leaves CSS zoom at 1.
      const cssZoom = Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
      const next = {
        bottom: (window.innerHeight - rect.top) / cssZoom + gap,
        left: rect.left / cssZoom + inset,
        width: Math.max(0, rect.width / cssZoom - inset * 2),
      };
      // The slow tick calls this every 350ms: only a real move re-renders.
      setBox((old) =>
        old !== null &&
        old.bottom === next.bottom &&
        old.left === next.left &&
        old.width === next.width
          ? old
          : next,
      );
    };
    place();
    window.addEventListener("resize", place);
    const observer = new ResizeObserver(place);
    const composer = document.querySelector(".composer");
    if (composer !== null) {
      observer.observe(composer);
      // The panel resizes when a pane opens beside it or the sidebar
      // folds; the composer may keep its width while its position moves.
      const panel = composer.closest(".panel");
      if (panel !== null) observer.observe(panel);
    }
    // Size observers miss two real moves: switching sessions REMOUNTS
    // the composer (the observed node dies), and things mounting under
    // it (git rail, todo card) shift it without resizing anything. A
    // slow tick re-measures — and re-finds the live node — so the sheet
    // never sits where the composer used to be until a manual resize.
    const timer = window.setInterval(place, 350);
    return () => {
      window.removeEventListener("resize", place);
      window.clearInterval(timer);
      observer.disconnect();
    };
    // Callers pass what changes their own height.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inset, gap, enabled, ...deps]);
  return box;
}
