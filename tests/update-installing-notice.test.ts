import { describe, expect, it } from "vitest";

import type { AppUpdateState } from "../src/shared/appUpdates.js";
import { sidebarUpdateCard, updateInstallingNotice } from "../src/renderer/src/appUpdatePresentation.js";

const base: AppUpdateState = {
  revision: 1, status: "downloaded", currentVersion: "0.1.7", availableVersion: "0.1.8",
  releaseNotes: null, releaseDate: null, checkedAt: null, progress: null,
  message: null, canCheck: false, canDownload: false, canInstall: true, installMode: "in-app",
};
const installing = { ...base, status: "installing" as const, canInstall: false };

describe("what the main window says while an update installs", () => {
  it("uses the card's words for each step of the install", () => {
    for (const message of [
      "Waiting for the administrator password. Enter it in the prompt to install the update.",
      "Installing AgenC 0.1.8.",
      "The update was not installed. Restoring the app connection…",
    ]) {
      expect(updateInstallingNotice({ ...installing, message })).toBe(message);
      expect(sidebarUpdateCard({ ...installing, message })?.detail).toBe(message);
    }
  });

  it("still reads as an install when the installer says nothing (macOS, Windows)", () => {
    expect(updateInstallingNotice(installing)).toBe("Relaunching to install AgenC 0.1.8.");
    expect(updateInstallingNotice({ ...installing, message: "  " })).toBe("Relaunching to install AgenC 0.1.8.");
    expect(updateInstallingNotice({ ...installing, availableVersion: null })).toBe("Relaunching to install the update.");
  });

  it("says nothing once the install stopped, so the usual connection state comes back", () => {
    expect(updateInstallingNotice(null)).toBeNull();
    expect(updateInstallingNotice(undefined)).toBeNull();
    for (const status of ["idle", "checking", "current", "available", "downloading", "downloaded", "error", "unavailable"] as const) {
      expect(updateInstallingNotice({ ...base, status, message: "The update was not installed because the password prompt was closed." })).toBeNull();
    }
  });
});
