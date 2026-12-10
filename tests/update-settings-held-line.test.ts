/** Settings > General > Updates shows why the last update stayed staged only while the update is downloaded and ready. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AppUpdateState } from "../src/shared/appUpdates.js";
import { UpdateSettings } from "../src/renderer/src/components/UpdateSettings.js";

const held = "The update did not install because a program was still using AgenC. Relaunch to try again.";
const base: AppUpdateState = {
  revision: 1, status: "downloaded", currentVersion: "0.1.30", availableVersion: "0.1.31",
  releaseNotes: null, releaseDate: null, checkedAt: null, progress: null,
  message: null, canCheck: true, canDownload: false, canInstall: true, installMode: "in-app", lastAttemptNote: held,
};
const html = (state: AppUpdateState): string => renderToStaticMarkup(createElement(UpdateSettings, {
  state, busy: null, error: null, appVersion: "0.1.30", hasActiveWork: false,
  onCheck: () => {}, onDownload: () => {}, onInstall: () => {},
}));

describe("Settings update line after an update stayed staged", () => {
  it("shows it while the update is downloaded", () => {
    expect(html(base)).toContain(held);
  });

  it.each(["idle", "checking", "available", "downloading", "installing", "current", "error", "unavailable"] as const)(
    "does not show it while the status is %s", status => {
      expect(html({ ...base, status, canInstall: false })).not.toContain(held);
    });

  it("shows nothing when there is no note", () => {
    expect(html({ ...base, lastAttemptNote: null })).not.toContain("did not install");
  });
});
