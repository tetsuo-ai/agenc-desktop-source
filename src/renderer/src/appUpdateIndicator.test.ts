// The profile indicator's label. While a download runs it names the progress; otherwise it is the usual label.
import { describe, expect, it } from "vitest";
import type { AppUpdateState, AppUpdateStatus } from "../../shared/appUpdates.js";
import { appUpdateIndicatorLabel, appUpdateLabel } from "./appUpdatePresentation.js";

const state = (status: AppUpdateStatus, percent?: number): AppUpdateState => ({
  revision: 1, status, currentVersion: "1.0.0", availableVersion: "1.1.0", releaseNotes: null, releaseDate: null, checkedAt: null,
  progress: percent === undefined ? null : { percent, transferred: 0, total: 1000, bytesPerSecond: 0 },
  message: null, canCheck: false, canDownload: false, canInstall: false,
});

describe("update indicator label", () => {
  it.each([
    [0, "Downloading update, 0%"],
    [0.4, "Downloading update, 0%"],
    [41.4, "Downloading update, 41%"],
    [41.5, "Downloading update, 42%"],
    [99.4, "Downloading update, 99%"],
    [100, "Downloading update, 100%"],
  ])("shows %d percent as a whole number", (percent, label) => {
    expect(appUpdateIndicatorLabel(state("downloading", percent))).toBe(label);
  });

  it("stays between 0 and 100, and starts at 0 when there is no usable number", () => {
    expect(appUpdateIndicatorLabel(state("downloading", -3))).toBe("Downloading update, 0%");
    expect(appUpdateIndicatorLabel(state("downloading", 120))).toBe("Downloading update, 100%");
    expect(appUpdateIndicatorLabel(state("downloading", Number.NaN))).toBe("Downloading update, 0%");
    expect(appUpdateIndicatorLabel(state("downloading"))).toBe("Downloading update, 0%");
  });

  it.each([
    ["available", "Update available"],
    ["downloaded", "Ready to install"],
    ["installing", "Restarting to update"],
    ["checking", "Checking for updates"],
    ["current", "You're up to date"],
    ["error", "Update needs attention"],
    ["unavailable", "Updates unavailable"],
    ["idle", "Check for updates"],
  ] as const)("shows the usual label, without progress, when %s", (status, label) => {
    expect(appUpdateIndicatorLabel(state(status, 55.5))).toBe(label);
    expect(appUpdateLabel(state(status, 55.5))).toBe(label);
  });

  it.each([[null], [undefined]])("shows the usual label when the state is %s", missing => {
    expect(appUpdateIndicatorLabel(missing)).toBe("Loading update status");
    expect(appUpdateLabel(missing)).toBe("Loading update status");
  });
});
