import type { ReactNode } from "react";

/**
 * The window header's glyphs in the chat look (timeline switch on), drawn as one set to sit
 * beside the context ring (ChatContextRing): a 16 px grid, 1.5 px strokes in currentColor with
 * round caps and joins, no fills, about 13 to 14 px of extent. Straight strokes keep both edges
 * on the half-pixel grid (centrelines on .25 or .75), so they fill whole device pixels at 2x and
 * keep one solid pixel at 1x; outer edges sit on whole pixels where they can, as the ring's do.
 * Screens with the switch off keep their own icons.
 */
export type HeaderIconName =
  | "sidebar"
  | "back"
  | "forward"
  | "search"
  | "bell"
  | "folder"
  | "chevron"
  | "lineage"
  | "git"
  | "whisper"
  | "terminal"
  | "browser";

const GLYPHS: Readonly<Record<HeaderIconName, ReactNode>> = {
  // A window and its side panel; the frame is the terminal's.
  sidebar: <><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.25" /><path d="M6.25 2.75v10.5" /></>,
  back: <path d="M7.25 3.75 3.25 7.75l4 4M3.25 7.75h9.5" />,
  forward: <path d="m8.75 3.75 4 4-4 4M12.75 7.75h-9.5" />,
  search: <><circle cx="7.25" cy="7.25" r="5" /><path d="m10.75 10.75 3.25 3.25" /></>,
  bell: <><path d="M3.75 7a4.25 4.25 0 0 1 8.5 0v1.75c0 1.1.5 1.85 1.5 2.5H2.25c1-.65 1.5-1.4 1.5-2.5V7Z" /><path d="M6.5 13.75h3" /></>,
  folder: <path d="M1.75 4.25c0-.83.67-1.5 1.5-1.5h2.5l2 2h5c.83 0 1.5.67 1.5 1.5v5.5c0 .83-.67 1.5-1.5 1.5h-9.5c-.83 0-1.5-.67-1.5-1.5v-7.5Z" />,
  chevron: <path d="m5 6.25 3 3 3-3" />,
  // A chat and the chat it led to (a fork, a move to another agent, a sub-agent).
  lineage: <><rect x="1.75" y="1.75" width="5" height="4" rx="1.25" /><rect x="9.25" y="10.25" width="5" height="4" rx="1.25" /><path d="M4.25 5.75v4.5a2 2 0 0 0 2 2h3" /></>,
  git: <><circle cx="4.25" cy="3.5" r="1.75" /><circle cx="4.25" cy="12.5" r="1.75" /><circle cx="11.75" cy="4.75" r="1.75" /><path d="M4.25 5.25v5.5M11.75 6.5c0 2.75-2.25 4-7.5 4.25" /></>,
  whisper: <path d="M2.25 6.75v2.5M5.25 4.75v6.5M8.25 2.75v10.5M11.25 4.75v6.5M14.25 6.75v2.5" />,
  terminal: <><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.25" /><path d="m4.75 6 2 2-2 2M8.75 10.25h2.5" /></>,
  // The ring's own circle, with a meridian and the equator.
  browser: <><circle cx="8" cy="8" r="6.25" /><ellipse cx="8" cy="8" rx="3.25" ry="6.25" /><path d="M1.75 7.75h12.5" /></>,
};

export function HeaderIcon({
  name,
  className,
}: {
  readonly name: HeaderIconName;
  readonly className?: string;
}): ReactNode {
  return (
    <svg
      className={className === undefined ? "look-icon" : `look-icon ${className}`}
      data-look-icon={name}
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {GLYPHS[name]}
    </svg>
  );
}
