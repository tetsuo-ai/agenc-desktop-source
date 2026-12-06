/**
 * Frameless-Linux window controls. Every full-screen view must mount its
 * own titlebar strip (the `.topbar` provides the drag region) or the
 * window can neither be moved nor minimized from that view.
 */

import type { ReactNode } from "react";

export function WindowControls(): ReactNode {
  return (
    <div className="win-controls">
      <button
        type="button"
        className="win-btn"
        title="Minimize"
        aria-label="Minimize"
        onClick={() => void window.agenc.windowControl("minimize")}
      >
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <path d="M3 12h10" stroke="currentColor" strokeWidth="2" />
        </svg>
      </button>
      <button
        type="button"
        className="win-btn"
        title="Maximize"
        aria-label="Maximize"
        onClick={() => void window.agenc.windowControl("maximize")}
      >
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <rect x="4" y="4" width="8" height="8" fill="none" stroke="currentColor" strokeWidth="2" />
        </svg>
      </button>
      <button
        type="button"
        className="win-btn close"
        title="Close"
        aria-label="Close"
        onClick={() => void window.agenc.windowControl("close")}
      >
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <path d="m4 4 8 8M12 4l-8 8" stroke="currentColor" strokeWidth="2" strokeLinecap="square" />
        </svg>
      </button>
    </div>
  );
}
