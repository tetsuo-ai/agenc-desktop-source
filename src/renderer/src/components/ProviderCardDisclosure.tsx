import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

const COLLAPSE_SETTLE_MS = 360;

/** Keep the body alive through collapse, and measure the body rather than the
 * animated viewport. Async model/auth results can then resize an open card
 * without snapping or stretching its text. CSS retargets from the current
 * interpolated height when the user reverses direction. */
export function ProviderCardDisclosure({ open, id, triggerRef, children }: {
  readonly open: boolean;
  readonly id: string;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly children: ReactNode;
}): ReactNode {
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const [retained, setRetained] = useState(open);
  const [reducedMotion, setReducedMotion] = useState(() =>
    typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true);
  const rendered = open || retained;

  useLayoutEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = (): void => setReducedMotion(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const content = contentRef.current;
    if (viewport === null) return;
    // Resolve the previous height before assigning the next target. This is
    // necessary on the first opening, when the body has only just mounted.
    void viewport.getBoundingClientRect().height;
    if (!open) {
      if (viewport.contains(document.activeElement)) triggerRef.current?.focus({ preventScroll: true });
      viewport.style.height = "0px";
      if (reducedMotion) {
        setRetained(false);
        return;
      }
      // transitionend handles the normal case; this covers hidden windows or
      // cancelled transitions. Reopening always cancels this cleanup timer.
      const timer = window.setTimeout(() => {
        if (!openRef.current) setRetained(false);
      }, COLLAPSE_SETTLE_MS);
      return () => window.clearTimeout(timer);
    }
    if (content === null) return;
    setRetained(true);
    const measure = (): void => {
      if (!openRef.current) return;
      const height = content.getBoundingClientRect().height;
      if (Math.abs(height - Number.parseFloat(viewport.style.height || "0")) > 0.25) {
        viewport.style.height = `${height}px`;
      }
    };
    measure();
    let frame = 0;
    const observer = new ResizeObserver(() => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(measure);
    });
    observer.observe(content);
    return () => {
      observer.disconnect();
      window.cancelAnimationFrame(frame);
    };
  }, [open, rendered, reducedMotion, triggerRef]);

  return (
    <div ref={viewportRef} id={id} className="prov-card-disclosure"
      data-open={open} aria-hidden={!open} inert={!open}
      onTransitionEnd={event => {
        if (event.target === event.currentTarget && event.propertyName === "height" && !openRef.current) {
          setRetained(false);
        }
      }}>
      {rendered && <div ref={contentRef} className="prov-detail">{children}</div>}
    </div>
  );
}
