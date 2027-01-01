/**
 * The AgenC mark while a turn works (owner pick 2026-11-18, "Trace"): the four corner clusters rest at half
 * ink, the core sits faint, and its outline draws itself, then fades and draws again. It is drawn in
 * ink, like the verb beside it (owner pick, same day). Shapes in agencMark.ts, styles in look/lead.css.
 */
import { useEffect, useRef, type ReactNode } from "react";
import { MARK_BOX, MARK_CORE, MARK_CORNERS } from "../../agencMark.js";
import { reducedMotion } from "../../motion.js";
import { isWindowVisible, onWindowVisibility } from "../../windowVisibility.js";

/** One pass: the outline draws for 55% of it, holds, then fades out by 75%. */
const STEPS = 24;
/**
 * Ten updates a second from one timer, not a CSS animation: measured in Electron (2026-11-18) a CSS
 * stroke animation cost 5.7% of a core (9.7% unstepped) while the timer costs 1.3%. Nothing runs while
 * the window is hidden, and reduced motion shows the whole outline still.
 */
const TICK_MS = 100;

export function AgencTraceMark({ size = 16 }: { readonly size?: number }): ReactNode {
  const line = useRef<SVGPathElement>(null);
  useEffect(() => {
    const path = line.current;
    if (path === null) return undefined;
    if (reducedMotion()) { path.style.strokeDashoffset = "0"; path.style.opacity = "1"; return undefined; }
    let step = 0;
    let timer: number | undefined;
    const paint = (): void => {
      const at = (step % STEPS) / STEPS;
      step += 1;
      const offset = at < 0.55 ? 100 - 100 * (at / 0.55) : 0;
      const opacity = at < 0.55 ? 1 : at < 0.75 ? 1 - (at - 0.55) / 0.2 : 0;
      path.style.strokeDashoffset = offset.toFixed(1);
      path.style.opacity = opacity.toFixed(2);
    };
    const syncVisibility = (): void => {
      window.clearInterval(timer);
      timer = isWindowVisible() ? window.setInterval(paint, TICK_MS) : undefined;
    };
    syncVisibility();
    const unsubscribe = onWindowVisibility(syncVisibility);
    return () => {
      unsubscribe();
      window.clearInterval(timer);
    };
  }, []);
  return (
    <svg className="agenc-trace" width={size} height={size} viewBox={MARK_BOX} aria-hidden="true">
      <path className="agenc-trace-corners" d={MARK_CORNERS} fill="currentColor" />
      <path className="agenc-trace-core" d={MARK_CORE} fill="currentColor" />
      <path ref={line} className="agenc-trace-line" d={MARK_CORE} fill="none" stroke="currentColor" pathLength={100} strokeDasharray="100" />
    </svg>
  );
}
