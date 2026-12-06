import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { UpdateSettings } from "../src/renderer/src/components/UpdateSettings.js";
import type { AppUpdateState } from "../src/shared/appUpdates.js";
import { MAC_BUNDLE_UNAVAILABLE } from "../src/main/macBundleInstall.js";

const base: AppUpdateState = {
  revision: 1, status: "idle", currentVersion: "0.1.7", availableVersion: null,
  releaseNotes: null, releaseDate: null, checkedAt: null, progress: null,
  message: null, canCheck: true, canDownload: false, canInstall: false, channelKind: "release",
};
const available: AppUpdateState = { ...base, status: "available", availableVersion: "0.1.8", canDownload: true };
const MAC_HINT = "On this Mac, new versions are installed by downloading them from agenc.ag.";
const DEB_NOTE = "This computer cannot show the administrator password prompt that installing AgenC needs, so new versions are installed from agenc.ag.";

function render(state: AppUpdateState): string {
  (globalThis as { window?: unknown }).window = { agenc: { platform: "linux" } };
  return renderToStaticMarkup(createElement(UpdateSettings, {
    state, busy: null, error: null, appVersion: "0.1.7", hasActiveWork: false,
    onCheck: () => {}, onDownload: () => {}, onInstall: () => {},
  })).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

afterEach(() => { delete (globalThis as { window?: unknown }).window; });

describe("the Updates card for macOS bundles", () => {
  it("shows in-app actions without the non-bundle fallback", () => {
    const text = render({ ...available, installMode: "in-app" });
    expect(text).toContain("Download update");
    expect(text).not.toContain(MAC_BUNDLE_UNAVAILABLE.notBundle);
    expect(text).not.toContain(MAC_HINT);
    const downloaded = render({ ...available, status: "downloaded", installMode: "in-app", canInstall: true });
    expect(downloaded).toContain("Restart and install");
  });

  it.each([MAC_BUNDLE_UNAVAILABLE.notBundle, MAC_BUNDLE_UNAVAILABLE.inspectionFailed])("shows the actual fallback reason: %s", installNote => {
    const text = render({ ...base, status: "current", installMode: "download-page", installNote });
    expect(text).toContain(installNote);
    if (installNote !== MAC_BUNDLE_UNAVAILABLE.notBundle) expect(text).not.toContain(MAC_BUNDLE_UNAVAILABLE.notBundle);
  });
});

describe("the Updates card for the Linux .deb", () => {
  it("installs in the app with no download-page wording, whatever the note says", () => {
    const text = render({ ...base, status: "downloaded", availableVersion: "0.1.8", canInstall: true, installNote: DEB_NOTE });
    expect(text).toContain("Restart and install");
    expect(text).not.toContain(DEB_NOTE);
    expect(text).not.toContain(MAC_HINT);
  });

  it("shows what the prompt is waiting for while installing", () => {
    const text = render({ ...base, status: "installing", availableVersion: "0.1.8", canCheck: false, installNote: DEB_NOTE,
      message: "Waiting for the administrator password. Enter it in the prompt to install the update." });
    expect(text).toContain("Waiting for the administrator password. Enter it in the prompt to install the update.");
  });

  it("says why it installs from agenc.ag on a computer without the prompt, never in the Mac's words", () => {
    const text = render({ ...available, installMode: "download-page", installNote: DEB_NOTE });
    expect(text).toContain(DEB_NOTE);
    expect(text).toContain("Download from agenc.ag");
    expect(text).not.toContain(MAC_HINT);
  });

  it("explains an install that continued from the download page in its own words", () => {
    const text = render({ ...available, installMode: "download-page", installNote: DEB_NOTE,
      message: "This desktop cannot show the administrator password prompt that installing needs, so AgenC cannot install the update " +
        "itself. Download AgenC 0.1.8 from agenc.ag instead." });
    expect(text).toContain("Download AgenC 0.1.8 from agenc.ag instead.");
    expect(text).toContain("Download from agenc.ag");
    expect(text).not.toContain("Restart and install");
    expect(text).not.toContain(MAC_HINT);
  });

  it("asks for a new download when the package no longer matched", () => {
    const text = render({ ...available, message: "The downloaded update no longer matched the verified release. Download the update again." });
    expect(text).toContain("Download the update again.");
    expect(text).toContain("Download update");
  });
});
