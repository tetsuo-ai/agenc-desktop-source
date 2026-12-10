import { describe, expect, it } from "vitest";
import type { AppUpdateState } from "../src/shared/appUpdates.js";
import { sidebarUpdateCard } from "../src/renderer/src/appUpdatePresentation.js";

const base: AppUpdateState = {
  revision: 1, status: "idle", currentVersion: "0.1.6", availableVersion: null,
  releaseNotes: null, releaseDate: null, checkedAt: null, progress: null,
  message: null, canCheck: true, canDownload: false, canInstall: false, installMode: "in-app",
};
const emDash = String.fromCodePoint(0x2014);

describe("sidebar update card", () => {
  it("offers a relaunch once a verified update is downloaded", () => {
    expect(sidebarUpdateCard({ ...base, status: "downloaded", availableVersion: "0.1.7", canInstall: true })).toEqual({
      kind: "relaunch", title: "Relaunch to update", detail: "v0.1.7", busy: false, blocked: false,
    });
  });

  it("says it is relaunching while the install runs, and waits", () => {
    const downloaded = { ...base, status: "downloaded" as const, availableVersion: "0.1.7", canInstall: true };
    expect(sidebarUpdateCard(downloaded, { busy: "install" })).toMatchObject({ title: "Relaunching…", busy: true });
    expect(sidebarUpdateCard({ ...downloaded, status: "installing", canInstall: false })).toMatchObject({
      kind: "relaunch", title: "Relaunching…", detail: "v0.1.7", busy: true,
    });
    expect(sidebarUpdateCard({ ...downloaded, status: "installing", message: "Restart could not complete. Restoring the app connection…" }))
      .toMatchObject({ detail: "Restart could not complete. Restoring the app connection…", busy: true });
  });

  it("holds the relaunch while work is running, and shows why a relaunch was refused", () => {
    const downloaded = { ...base, status: "downloaded" as const, availableVersion: "0.1.7", canInstall: true };
    expect(sidebarUpdateCard(downloaded, { hasActiveWork: true })).toEqual({
      kind: "relaunch", title: "Relaunch to update", detail: "Finish active tasks first", busy: false, blocked: true,
    });
    const refused = "Close terminal tabs before restarting so their processes are not interrupted.";
    expect(sidebarUpdateCard({ ...downloaded, message: refused })).toMatchObject({ detail: refused, blocked: false });
  });

  it("says why the last update stayed staged, unless a refusal has its own reason", () => {
    const held = "The update did not install because a program was still using AgenC. Relaunch to try again.";
    const downloaded = { ...base, status: "downloaded" as const, availableVersion: "0.1.7", canInstall: true, lastAttemptNote: held };
    expect(sidebarUpdateCard(downloaded)).toMatchObject({ detail: held, blocked: false });
    expect(sidebarUpdateCard({ ...downloaded, message: "Close terminal tabs first." })).toMatchObject({ detail: "Close terminal tabs first." });
  });

  it("opens the download page for a copy that installs by hand", () => {
    const page = { ...base, status: "available" as const, availableVersion: "0.1.7", canDownload: true, installMode: "download-page" as const };
    expect(sidebarUpdateCard(page)).toEqual({ kind: "download-page", title: "Update available", detail: "v0.1.7", busy: false, blocked: false });
    expect(sidebarUpdateCard(page, { busy: "download" })).toMatchObject({ busy: true });
    // Active work does not matter: nothing restarts.
    expect(sidebarUpdateCard(page, { hasActiveWork: true })).toMatchObject({ blocked: false });
  });

  it("composes with an installer that waits on the person or falls back to the download page", () => {
    // The .deb updater keeps the state "installing" while its administrator
    // prompt is up, and says what the prompt waits for in the message.
    const waiting = "Waiting for the administrator password. Enter it in the prompt to install the update.";
    expect(sidebarUpdateCard({ ...base, status: "installing", availableVersion: "0.1.7", message: waiting })).toEqual({
      kind: "relaunch", title: "Relaunching…", detail: waiting, busy: true, blocked: false,
    });
    // A dismissed prompt keeps the download ready to retry, with its reason.
    const dismissed = "The administrator prompt was closed, so nothing was installed.";
    expect(sidebarUpdateCard({ ...base, status: "downloaded", availableVersion: "0.1.7", canInstall: true, message: dismissed }))
      .toMatchObject({ title: "Relaunch to update", detail: dismissed, busy: false });
    // No prompt on this desktop: the update continues from the download page.
    expect(sidebarUpdateCard({ ...base, status: "available", availableVersion: "0.1.7", canDownload: true, installMode: "download-page",
      downloadsAutomatically: false, message: "This desktop cannot ask for the administrator password. Download AgenC 0.1.7 from agenc.ag." }))
      .toEqual({ kind: "download-page", title: "Update available", detail: "v0.1.7", busy: false, blocked: false });
    // A package discarded for a new download is not one click from done.
    expect(sidebarUpdateCard({ ...base, status: "available", availableVersion: "0.1.7", canDownload: true, message: "Download it again." })).toBeNull();
  });

  it("stays away while nothing is one click from done", () => {
    for (const status of ["idle", "checking", "current", "available", "downloading", "error", "unavailable"] as const) {
      expect(sidebarUpdateCard({ ...base, status, availableVersion: "0.1.7" })).toBeNull();
    }
    for (const status of ["checking", "current", "downloading", "error", "unavailable"] as const) {
      expect(sidebarUpdateCard({ ...base, status, availableVersion: "0.1.7", installMode: "download-page" })).toBeNull();
    }
    expect(sidebarUpdateCard({ ...base, status: "downloaded", availableVersion: null })).toBeNull();
    expect(sidebarUpdateCard({ ...base, status: "downloaded", availableVersion: "  " })).toBeNull();
    expect(sidebarUpdateCard(null)).toBeNull();
    expect(sidebarUpdateCard(undefined)).toBeNull();
  });

  it("never uses an em dash", () => {
    const states: AppUpdateState[] = [
      { ...base, status: "downloaded", availableVersion: "0.1.7" },
      { ...base, status: "installing", availableVersion: "0.1.7" },
      { ...base, status: "available", availableVersion: "0.1.7", installMode: "download-page" },
    ];
    for (const state of states) {
      for (const options of [{}, { hasActiveWork: true }, { busy: "install" as const }]) {
        const card = sidebarUpdateCard(state, options);
        expect(`${card?.title} ${card?.detail}`).not.toContain(emDash);
      }
    }
  });
});
