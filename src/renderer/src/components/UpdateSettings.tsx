import { useState, type ReactNode } from "react";

import type { AppUpdateState } from "../../../shared/appUpdates.js";
import { appUpdateLabel, appUpdateProgress } from "../appUpdatePresentation.js";
import { settingAttrs, settingRows } from "../settingsSearch.js";
import type { AppUpdateAction } from "../useAppUpdate.js";
import { AppUpdateIcon } from "./AppUpdateIcon.js";

/** Settings > General > Updates, for the settings search (settingsSearch.ts). */
export const UPDATE_ROWS = settingRows("general", {
  updates: { name: "Updates", desc: "Check for new versions of AgenC Desktop and install them.", also: ["upgrade", "version", "release notes"] },
  automaticChecks: { name: "Check for updates automatically", desc: "Checks when AgenC starts and every six hours.", under: "updates" },
});

/**
 * Copies the installed version and says how that went. It is an input rather
 * than a <button> element so the card's buttons stay its update actions.
 */
function CopyVersion({ version }: { readonly version: string }) {
  const [outcome, setOutcome] = useState<{ readonly version: string; readonly copied: boolean } | null>(null);
  const copy = async () => {
    setOutcome(null);
    try {
      await window.agenc.clipboardWrite(version);
      setOutcome({ version, copied: true });
    } catch {
      setOutcome({ version, copied: false });
    }
  };
  return (
    <>
      <input type="button" className="btn-secondary app-updates-button" value="Copy version"
        onClick={() => void copy()} />
      <span role="status">
        {outcome?.version !== version ? "" : outcome.copied ? "Version copied" : "Could not copy the version"}
      </span>
    </>
  );
}

export function UpdateSettings({ state, busy, error, appVersion, hasActiveWork,
  onCheck, onDownload, onInstall, onSetAutomaticChecks }: {
  readonly state: AppUpdateState | null;
  readonly busy: AppUpdateAction | null;
  readonly error: string | null;
  readonly appVersion: string;
  readonly hasActiveWork: boolean;
  readonly onCheck: () => void;
  readonly onDownload: () => void;
  readonly onInstall: () => void;
  readonly onSetAutomaticChecks?: (enabled: boolean) => void;
}): ReactNode {
  const downloading = state?.status === "downloading";
  const downloaded = state?.status === "downloaded";
  const installing = state?.status === "installing";
  const progress = appUpdateProgress(state);
  const actionPending = busy !== null || downloading || installing || state?.status === "checking";
  const available = state?.availableVersion !== null && state?.availableVersion !== undefined;
  const statusLabel = error !== null && state === null ? "Updates unavailable" : appUpdateLabel(state);
  const message = error ?? state?.message;
  const hasError = error !== null || state?.status === "error";
  // Why updates are unavailable, or why a restart did not happen, is text the
  // user needs to act on; a tooltip on a status line hides it from anyone not
  // hovering (and from the keyboard). Other statuses already say it all.
  const downloadPage = state?.installMode === "download-page";
  const explanation = !hasError && message !== null && message !== undefined && message.trim().length > 0 &&
    // "available" carries a message only after a download page opened, or
    // when an install could not finish and the update has to be downloaded again.
    (state?.status === "unavailable" || downloaded || installing || state?.status === "available")
    ? message : null;
  // Why this copy installs from its download page. A fallback after a failed
  // in-app install explains itself in the message instead.
  const installNote = state?.installNote === undefined ? "On this Mac, new versions are installed by downloading them from agenc.ag."
    : state.installNote;
  const checkedDate = state?.checkedAt !== null && state?.checkedAt !== undefined
    ? new Date(state.checkedAt) : null;
  const releaseDate = state?.releaseDate !== null && state?.releaseDate !== undefined
    ? new Date(state.releaseDate) : null;
  const installedVersion = state?.currentVersion ?? appVersion;
  return (
    <section className="app-updates" aria-labelledby="app-updates-heading" {...settingAttrs(UPDATE_ROWS.updates)}>
      <h2 id="app-updates-heading" className="settings-group-label">{UPDATE_ROWS.updates.name}</h2>

      <div className="app-updates-body">
        <div className="app-updates-summary">
          <span className={`app-updates-mark ${state?.status === "available" || downloaded ? "is-ready" : ""}`}>
            <AppUpdateIcon status={state?.status} />
          </span>
          <div className="app-updates-identity">
            <h3>AgenC Desktop</h3>
            <span title={installedVersion}>v{installedVersion}</span>
            <CopyVersion version={installedVersion} />
          </div>
          <button className="btn-secondary app-updates-button" type="button"
            title={checkedDate !== null && !Number.isNaN(checkedDate.valueOf())
              ? `Last checked ${checkedDate.toLocaleString()}` : undefined}
            disabled={state?.canCheck !== true || actionPending} onClick={onCheck}>
            {state?.status === "checking" || busy === "check" ? "Checking…" : "Check for updates"}
          </button>
        </div>

        <div className="app-updates-status" role="status" aria-live="polite" aria-atomic="true"
          title={!hasError && explanation === null ? message ?? undefined : undefined}>
          <span className="app-updates-status-title">{statusLabel}</span>
          {available && <span className="app-updates-version">Version {state.availableVersion}</span>}
        </div>
        {explanation !== null && (
          <p className="app-updates-message" aria-live="polite">{explanation}</p>
        )}

        {downloaded && state?.lastAttemptNote != null && state.lastAttemptNote.trim().length > 0 && (
          <p className="app-updates-message" aria-live="polite" data-update-held>{state.lastAttemptNote}</p>
        )}

        {state?.channelKind === "test" && (
          <p className="app-updates-message is-error">
            Test update channel: this build follows a local lab feed, not the public release channel.
          </p>
        )}
        {downloadPage && state?.status !== "unavailable" && installNote !== null && explanation === null && (
          <p className="app-updates-hint">{installNote}</p>
        )}
        {state?.channelKind === "release" && !downloadPage && (
          <p className="app-updates-hint">
            Updates are signed with the AgenC release key and verified before anything is downloaded or installed.
          </p>
        )}
        {hasError && message !== null && message !== undefined && (
          <p className="app-updates-message is-error">
            {message}
          </p>
        )}
        {downloading && (
          <div className="app-updates-progress">
            <progress value={progress} max={100} aria-label="Update download progress" />
            <span>{Math.round(progress)}%</span>
          </div>
        )}

        {(state?.canDownload === true || downloaded || installing) && (
          <div className="app-updates-actions">
            {state?.canDownload === true && !downloaded && !installing && (
              <button className="btn-primary app-updates-button" type="button"
                disabled={actionPending} onClick={onDownload}>
                <AppUpdateIcon />
                {downloadPage
                  ? busy === "download" ? "Opening agenc.ag…" : "Download from agenc.ag"
                  : busy === "download" ? "Starting download…" : "Download update"}
              </button>
            )}
            {(downloaded || installing) && (
              <button className="btn-primary app-updates-button" type="button"
                disabled={state?.canInstall !== true || actionPending || hasActiveWork}
                aria-describedby={hasActiveWork ? "app-updates-active-work" : undefined}
                onClick={onInstall}>
                <AppUpdateIcon status="downloaded" />
                {installing || busy === "install" ? "Restarting…" : "Restart and install"}
              </button>
            )}
            {downloaded && hasActiveWork && explanation === null && (
              <p id="app-updates-active-work" className="app-updates-hint">
                Finish or stop active tasks before restarting.
              </p>
            )}
          </div>
        )}

        {onSetAutomaticChecks !== undefined && state !== null && state.status !== "unavailable" &&
          typeof state.automaticChecks === "boolean" && (
          <div className="app-updates-automatic" {...settingAttrs(UPDATE_ROWS.automaticChecks)}>
            <span id="app-updates-automatic-label">{UPDATE_ROWS.automaticChecks.name}</span>
            <button type="button" className={`switch ${state.automaticChecks ? "on" : ""}`} role="switch"
              aria-checked={state.automaticChecks} aria-labelledby="app-updates-automatic-label"
              title={state.automaticChecks
                ? state.downloadsAutomatically === true
                  ? "Checks when AgenC starts and every six hours, and downloads new versions in the background"
                  : "Checks when AgenC starts and every six hours"
                : undefined}
              onClick={() => onSetAutomaticChecks(!state.automaticChecks)}>
              <span className="knob" />
            </button>
          </div>
        )}
      </div>

      {state?.releaseNotes !== null && state?.releaseNotes !== undefined && state.releaseNotes.trim().length > 0 && (
        <div className="app-updates-release">
          <h3>What's new{available ? ` in ${state.availableVersion}` : ""}</h3>
          {releaseDate !== null && !Number.isNaN(releaseDate.valueOf()) && <span>{releaseDate.toLocaleDateString()}</span>}
          <p>{state.releaseNotes}</p>
        </div>
      )}
    </section>
  );
}
