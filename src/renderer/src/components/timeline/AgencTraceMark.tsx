/**
 * The AgenC mark while a turn works (owner pick 2026-11-18, "Trace"): the four corner clusters rest at half
 * ink, the core sits faint, and its outline draws itself, then fades and draws again. The shapes are the
 * official mark's (AgencLogo.tsx), split into corners and core so each can be styled. It is drawn in ink, like
 * the verb beside it (owner pick, same day). Styles in look/lead.css.
 */
import { useEffect, useRef, type ReactNode } from "react";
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

const CORE = "M451.82,152.77l-25.51-25.43-73.15,73.16-101.83-101.83,73.24-73.16L299.09,0l-73.2,73.24L152.7,0l-25.43,25.51,73.16,73.16-34.97,35.01-31.76,31.85-35.06,35.01L25.43,127.34,0,152.77l73.2,73.2L0,299.16l25.43,25.43,73.2-73.2,66.82,66.82,34.97,35.01-73.16,73.2,25.43,25.43,73.2-73.2,73.2,73.2,25.47-25.43-73.24-73.2,66.82-66.78,35.02-35.06,73.15,73.2,25.51-25.43-73.15-73.2,73.15-73.2ZM225.89,321.38l-95.46-95.46,95.46-95.41,95.5,95.41-95.5,95.46Z";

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
    <svg className="agenc-trace" width={size} height={size} viewBox="-14 -14 480 480" aria-hidden="true">
      <g className="agenc-trace-corners" fill="currentColor">
        <path d="M25.43,76.42L0,101.85l25.43,25.49,25.49-25.49-25.49-25.43ZM50.91.02L0,50.93l25.43,25.49,50.92-50.92L50.91.02ZM101.77.02l-25.43,25.49,25.43,25.43,25.49-25.43L101.77.02Z" />
        <path d="M349.99,0l-25.43,25.51,25.43,25.43,25.43-25.43L349.99,0ZM400.88,0l-25.47,25.51,50.9,50.9,25.51-25.47L400.88,0ZM426.31,76.41l-25.43,25.43,25.43,25.51,25.51-25.51-25.51-25.43Z" />
        <polygon points="451.82 350.07 426.33 375.49 400.9 350.07 426.33 324.58 451.82 350.07" />
        <polygon points="451.82 400.98 400.9 451.84 375.41 426.41 426.33 375.49 451.82 400.98" />
        <rect x="332.01" y="408.43" width="35.96" height="35.96" transform="translate(-199.01 372.39) rotate(-45)" />
        <polygon points="50.91 350.07 25.43 375.49 0 350.07 25.43 324.58 50.91 350.07" />
        <polygon points="76.34 426.41 50.91 451.84 0 400.98 25.43 375.49 76.34 426.41" />
        <polygon points="127.26 426.41 101.83 451.84 76.34 426.41 101.77 400.98 127.26 426.41" />
      </g>
      <path className="agenc-trace-core" d={CORE} fill="currentColor" />
      <path ref={line} className="agenc-trace-line" d={CORE} fill="none" stroke="currentColor" pathLength={100} strokeDasharray="100" />
    </svg>
  );
}
