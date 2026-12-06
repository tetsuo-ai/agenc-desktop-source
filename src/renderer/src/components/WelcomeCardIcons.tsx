/**
 * The welcome-card glyphs, drawn to the artwork supplied for this screen.
 *
 * Each keeps its own colour: on this screen the icon is the only thing
 * carrying the card's identity, since the cards themselves have no border and
 * no accent of their own. The colour comes from the card (welcomeCards.ts)
 * through currentColor, so the light theme can swap in the darker accent;
 * the bright dark-theme strokes measured 1.4 to 2.1:1 on a light card.
 */

import type { ReactNode } from "react";

const BOX = {
  width: 64,
  height: 64,
  viewBox: "0 0 28 28",
  fill: "none",
  xmlns: "http://www.w3.org/2000/svg",
  "aria-hidden": true as const,
  focusable: "false" as const,
};

const STROKE = {
  strokeWidth: 1.7,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

/** A chip: what runs on this machine. */
export function LocalModelIcon(): ReactNode {
  return (
    <svg {...BOX} className="welcome-card-svg" data-card="local">
      <g stroke="currentColor" {...STROKE}>
        <rect x="7.25" y="7.25" width="13.5" height="13.5" rx="3.25" />
        <rect x="11" y="11" width="6" height="6" rx="1.6" />
        <path d="M10 3.75V7.25M14 3.75V7.25M18 3.75V7.25M10 20.75V24.25M14 20.75V24.25M18 20.75V24.25" />
        <path d="M3.75 10H7.25M3.75 14H7.25M3.75 18H7.25M20.75 10H24.25M20.75 14H24.25M20.75 18H24.25" />
        <path d="M14 12.4V15.6M12.4 14H15.6" opacity=".9" />
      </g>
    </svg>
  );
}

/** A key: one you already hold. */
export function ApiKeyIcon(): ReactNode {
  return (
    <svg {...BOX} className="welcome-card-svg" data-card="key">
      <g stroke="currentColor" {...STROKE}>
        <circle cx="9.25" cy="10" r="4.25" />
        <path d="M13.5 10H23.5" />
        <path d="M19.2 10V13.5" />
        <path d="M23.5 10V15" />
        <circle cx="8.4" cy="9.15" r=".75" fill="currentColor" stroke="none" />
      </g>
    </svg>
  );
}
