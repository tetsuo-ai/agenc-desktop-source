/** The card above the sidebar's account row once an update is one click away. */

import type { ReactNode } from "react";

import type { AppUpdateState } from "../../../shared/appUpdates.js";
import { sidebarUpdateCard } from "../appUpdatePresentation.js";
import type { AppUpdateAction } from "../useAppUpdate.js";

/*
 * The card's glyphs are drawn like the sidebar's own icons: 18px on an 18px
 * grid, a 1.4 stroke with round caps and joins, in the row's ink.
 */

/**
 * An arrow rising in a ring: the new version is here, one relaunch away.
 * While the app relaunches the ring opens and turns; the arrow holds still.
 */
function RelaunchGlyph({ spinning }: { readonly spinning: boolean }): ReactNode {
  return (
    <svg className="sidebar-update-card-glyph" viewBox="0 0 18 18" width="18" height="18"
      aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      {spinning
        ? <path className="sidebar-update-card-ring is-spinning" d="M9 2.4a6.6 6.6 0 1 1-6.6 6.6" />
        : <circle className="sidebar-update-card-ring" cx="9" cy="9" r="6.6" />}
      <path d="M9 12.1V6.2M6.5 8.6 9 6.1l2.5 2.5" />
    </svg>
  );
}

/** An arrow into a tray: the new version comes from its download page. */
function DownloadGlyph(): ReactNode {
  return (
    <svg className="sidebar-update-card-glyph" viewBox="0 0 18 18" width="18" height="18" aria-hidden="true"
      fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 3v7.6m-2.9-2.8L9 10.6l2.9-2.8" />
      <path d="M3.4 11.6v1.9c0 .8.6 1.4 1.4 1.4h8.4c.8 0 1.4-.6 1.4-1.4v-1.9" />
    </svg>
  );
}

/** Points on: relaunching stays in the app, the download page opens outside it. */
function ArrowGlyph({ external }: { readonly external: boolean }): ReactNode {
  return (
    <svg className="sidebar-update-card-arrow" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"
      fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      {external ? <path d="M5 11 11 5M6 5h5v5" /> : <path d="M3 8h9.5M8.8 4.3 12.5 8l-3.7 3.7" />}
    </svg>
  );
}

export function SidebarUpdateCard({ state, busy, hasActiveWork, onRelaunch, onOpenDownloadPage }: {
  readonly state: AppUpdateState | null | undefined;
  readonly busy: AppUpdateAction | null;
  readonly hasActiveWork: boolean;
  readonly onRelaunch: () => void;
  readonly onOpenDownloadPage: () => void;
}): ReactNode {
  const card = sidebarUpdateCard(state, { busy, hasActiveWork });
  if (card === null) return null;
  const relaunch = card.kind === "relaunch";
  const inactive = card.busy || card.blocked;
  // Only a downloaded update that one click installs carries the moving light.
  const ready = relaunch && !inactive;
  return (
    <button
      type="button"
      className={`sidebar-update-card is-${card.kind}${card.blocked ? " is-blocked" : ""}${card.busy ? " is-busy" : ""}${ready ? " is-ready" : ""}`}
      data-update-status={state?.status}
      // Stays focusable while it cannot act, so the reason can still be read.
      aria-disabled={inactive || undefined}
      aria-busy={card.busy || undefined}
      title={card.detail.length > 40 ? card.detail : undefined}
      onClick={() => {
        if (inactive) return;
        if (relaunch) onRelaunch();
        else onOpenDownloadPage();
      }}
    >
      {ready && <span className="sidebar-update-card-light" aria-hidden="true" />}
      <span className="sidebar-update-card-mark">
        {relaunch ? <RelaunchGlyph spinning={card.busy} /> : <DownloadGlyph />}
      </span>
      <span className="sidebar-update-card-text">
        <span className="sidebar-update-card-title">{card.title}</span>
        <span className="sidebar-update-card-detail">{card.detail}</span>
      </span>
      {!card.busy && <ArrowGlyph external={!relaunch} />}
    </button>
  );
}
