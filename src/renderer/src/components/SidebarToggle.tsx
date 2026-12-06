/** The panel glyph uses a filled rail, not an arrow, to show the open state. */

import type { ReactNode } from "react";

import { motionEnabled } from "../motion.js";
import { HeaderIcon } from "./HeaderIcons.js";

export function SidebarToggleIcon({
  action,
}: {
  readonly action: "collapse" | "expand";
}): ReactNode {
  // The chat look (timeline switch) draws the header's own set, the same glyph in both states.
  if (motionEnabled()) return <HeaderIcon name="sidebar" />;
  const sidebarOpen = action === "collapse";

  return (
    <svg
      viewBox="0 0 16 16"
      width="15"
      height="15"
      fill="none"
      aria-hidden="true"
      data-sidebar-state={sidebarOpen ? "open" : "closed"}
    >
      <rect
        data-part="sidebar-panel"
        x="2.45"
        y="3.25"
        width="2.7"
        height="9.5"
        rx="0.8"
        fill={sidebarOpen ? "var(--text)" : "none"}
      />
      <rect
        x="1.8"
        y="2.6"
        width="12.4"
        height="10.8"
        rx="2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
      />
      <line
        data-part="sidebar-divider"
        x1="5.8"
        y1="2.9"
        x2="5.8"
        y2="13.1"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Brings the sidebar back; rendered wherever the collapsed rail used to be.
 * `attention` names something waiting in the hidden sidebar (an app update),
 * shown as a dot on the button and read out with its label.
 */
export function SidebarReveal({
  className,
  onClick,
  attention = null,
}: {
  readonly className?: string;
  readonly onClick: () => void;
  readonly attention?: { readonly label: string; readonly tone: "accent" | "error" } | null;
}): ReactNode {
  const label = attention === null ? "Show the sidebar" : `Show the sidebar. ${attention.label}`;
  return (
    <button
      className={`icon-btn ${className ?? ""}`.trim()}
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
    >
      <SidebarToggleIcon action="expand" />
      {attention !== null && <span className={`sidebar-reveal-badge is-${attention.tone}`} aria-hidden="true" />}
    </button>
  );
}
