import type { AppUpdateState } from "../../shared/appUpdates.js";
import type { AppUpdateAction } from "./useAppUpdate.js";

export function appUpdateLabel(state: AppUpdateState | null | undefined): string {
  switch (state?.status) {
    case "available": return "Update available";
    case "downloading": return "Downloading update";
    case "downloaded": return "Ready to install";
    case "installing": return "Restarting to update";
    case "checking": return "Checking for updates";
    case "current": return "You're up to date";
    case "error": return "Update needs attention";
    case "unavailable": return "Updates unavailable";
    case "idle": return "Check for updates";
    default: return "Loading update status";
  }
}

export function showAppUpdateIndicator(state: AppUpdateState | null | undefined): boolean {
  if (state === null || state === undefined) return false;
  if (state.status === "error") return (state.availableVersion?.trim().length ?? 0) > 0;
  return ["available", "downloading", "downloaded", "installing"].includes(state.status);
}

export function appUpdateProgress(state: AppUpdateState | null | undefined): number {
  const percent = state?.progress?.percent ?? 0;
  return Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
}

/** The profile indicator names the download progress too, for screen readers and the tooltip. */
export function appUpdateIndicatorLabel(state: AppUpdateState | null | undefined): string {
  return state?.status === "downloading"
    ? `Downloading update, ${Math.round(appUpdateProgress(state))}%`
    : appUpdateLabel(state);
}

const DOWNLOAD_PAGE = "Download from agenc.ag";
const RELAUNCH = "Relaunch to update";
const RELAUNCHING = "Relaunching…";
const ACTIVE_WORK = "Finish active tasks first";

/** What the card above the sidebar's account row says, when there is one. */
export interface SidebarUpdateCardModel {
  /**
   * "relaunch": a verified update is downloaded and relaunching installs it.
   * "download-page": this copy cannot replace itself, so the card opens the
   * page the new version is downloaded from.
   */
  readonly kind: "relaunch" | "download-page";
  readonly title: string;
  /** The version, or why the card cannot act right now. */
  readonly detail: string;
  /** The action is under way; the card waits for the next state. */
  readonly busy: boolean;
  /** Active work has to finish first; the card says so and does nothing. */
  readonly blocked: boolean;
}

/**
 * The sidebar card appears only when one click finishes the job: relaunching
 * into a downloaded update, or, for a copy that installs from its download
 * page, opening that page.
 */
export function sidebarUpdateCard(
  state: AppUpdateState | null | undefined,
  options: { readonly busy?: AppUpdateAction | null; readonly hasActiveWork?: boolean } = {},
): SidebarUpdateCardModel | null {
  const version = state?.availableVersion?.trim();
  if (state === null || state === undefined || version === undefined || version.length === 0) return null;
  const label = `v${version}`;
  const message = state.message?.trim() ?? "";
  if (state.installMode === "download-page") {
    if (state.status !== "available") return null;
    return { kind: "download-page", title: DOWNLOAD_PAGE, detail: label, busy: options.busy === "download", blocked: false };
  }
  if (state.status === "installing" || (state.status === "downloaded" && options.busy === "install")) {
    return { kind: "relaunch", title: RELAUNCHING, detail: message.length > 0 ? message : label, busy: true, blocked: false };
  }
  if (state.status !== "downloaded") return null;
  if (options.hasActiveWork === true) {
    return { kind: "relaunch", title: RELAUNCH, detail: ACTIVE_WORK, busy: false, blocked: true };
  }
  // A refused or failed relaunch leaves its reason in the message. After an update that stayed staged, the card says why.
  const held = state.lastAttemptNote?.trim() ?? "";
  return { kind: "relaunch", title: RELAUNCH, detail: message.length > 0 ? message : held.length > 0 ? held : label, busy: false, blocked: false };
}

interface ProfileUpdateRow {
  readonly label: string;
  readonly right: string;
  readonly under: string;
  readonly action: AppUpdateAction | "download-page" | "settings" | null;
  readonly waiting: boolean;
}

/** The first Profile item. Only the download page and relaunch also have a card. */
export function profileUpdateRow(
  state: AppUpdateState | null | undefined,
  options: { readonly busy?: AppUpdateAction | null; readonly hasActiveWork?: boolean; readonly error?: string | null } = {},
): ProfileUpdateRow {
  const { busy, hasActiveWork } = options;
  const error = options.error?.trim();
  const row = (label: string, action: ProfileUpdateRow["action"], right = "", reason = ""): ProfileUpdateRow => {
    const waiting = action === null || busy != null;
    return { label, right, under: error || reason, action: waiting ? null : action, waiting };
  };
  if (busy === "check" || state?.status === "checking") return row("Checking for updates", null);
  if (!state) return row("Check for updates", null);
  const card = sidebarUpdateCard(state, options);
  const version = state.availableVersion?.trim();
  const next = version ? `v${version}` : "";
  const check = state.canCheck ? "check" : null;
  const download = !state.canDownload ? null : state.installMode === "download-page" ? "download-page" : "download";
  switch (state.status) {
    case "idle":
      return row("Check for updates", check, state.currentVersion.trim() ? `v${state.currentVersion.trim()}` : "");
    case "current":
      return row("Check for updates", check, "Up to date");
    case "available":
      if (state.installMode === "download-page") {
        return row(card?.title ?? DOWNLOAD_PAGE, download, card?.detail ?? next);
      }
      return row("Download update", download, next);
    case "downloading":
      return row("Downloading update", null, `${Math.round(appUpdateProgress(state))}%`);
    case "downloaded":
      if (card?.busy || busy === "install") return row(card?.title ?? RELAUNCHING, null);
      if (card?.blocked ?? hasActiveWork) return row(card?.title ?? RELAUNCH, null, "", card?.detail ?? ACTIVE_WORK);
      return row(card?.title ?? RELAUNCH, state.canInstall ? "install" : null, next, card?.detail === next ? "" : card?.detail);
    case "installing":
      return row(card?.title ?? RELAUNCHING, null);
    case "error": {
      const reason = state.message?.trim();
      if (download === "download-page") return row(DOWNLOAD_PAGE, download, next, reason);
      return download ? row("Download update", download, next, reason) : row("Check for updates", check, "", reason);
    }
    case "unavailable":
      return row("Updates unavailable", "settings");
  }
}

/**
 * What the main window says while an update installs, or null when none does.
 * Installing stops Core on purpose, and on Linux the administrator password
 * prompt then waits with Core stopped, so the window shows the install's
 * progress in the card's words instead of "Daemon offline" and a Reconnect
 * button (the app refuses to reconnect until the install is done or undone).
 * Once the install fails or is cancelled the status leaves "installing" and
 * the usual connection state returns, reason and all.
 */
export function updateInstallingNotice(state: AppUpdateState | null | undefined): string | null {
  if (state?.status !== "installing") return null;
  const message = state.message?.trim() ?? "";
  if (message.length > 0) return message;
  const version = state.availableVersion?.trim() ?? "";
  return version.length > 0 ? `Relaunching to install AgenC ${version}.` : "Relaunching to install the update.";
}
