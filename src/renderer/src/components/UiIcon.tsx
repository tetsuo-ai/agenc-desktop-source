import type { ReactNode } from "react";
import { icons } from "../icons.js";
import "./ui-icon.css";

// These are the trusted monochrome Figma exports, not arbitrary image URLs.
// Branding, plugin logos, card illustrations and media must keep their own colors.
const MONOCHROME_ASSETS = {
  archive: icons.archive,
  computer: icons.computer,
  chevron: icons.chevron,
  document: icons.document,
  share: icons.share,
  clock: icons.clock,
  comment: icons.comment,
  settings: icons.settings,
  menu: icons.menu,
  help: icons.help,
  wrench: icons.wrench,
  zsh: icons.zsh,
  link: icons.link,
  "ai-search": icons.aiSearch,
  image: icons.image,
  voice: icons.voice,
  send: icons.send,
} as const;
const assetNames = new Map<string, string>(
  Object.entries(MONOCHROME_ASSETS).map(([name, source]) => [source, name]),
);

export interface UiIconProps {
  /** Import from icons.ts. Only bundled monochrome design exports are accepted. */
  readonly src: string;
  readonly size?: number;
  /** Omit when the surrounding control already supplies its accessible name. */
  readonly label?: string;
  readonly className?: string;
}

/** Tint the original design asset through its alpha channel without altering its geometry. */
export function UiIcon({ src, size = 16, label, className }: UiIconProps): ReactNode {
  const name = assetNames.get(src);
  if (name === undefined) return null;
  const dimension = Number.isFinite(size) ? Math.max(8, Math.min(64, size)) : 16;
  const accessibleName = label?.trim() || undefined;
  const mask = `url(${JSON.stringify(src)})`;
  return <span
    className={`ui-icon${className ? ` ${className}` : ""}`}
    data-ui-icon={name}
    role={accessibleName ? "img" : undefined}
    aria-label={accessibleName}
    aria-hidden={accessibleName ? undefined : true}
    style={{ width: dimension, height: dimension, maskImage: mask, WebkitMaskImage: mask }}
  />;
}
