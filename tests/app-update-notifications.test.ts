import { describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppUpdateState } from "../src/shared/appUpdates.js";

vi.mock("electron", () => ({ Notification: { isSupported: () => false } }));

import { createUpdateNotifier, electronNotificationPort, type UpdateNotificationPort } from "../src/main/appUpdateNotifications.js";

const base: AppUpdateState = {
  revision: 1, status: "idle", currentVersion: "0.1.0", availableVersion: null,
  releaseNotes: null, releaseDate: null, checkedAt: null, progress: null,
  message: null, canCheck: true, canDownload: false, canInstall: false, channelKind: "release",
};

function port() {
  const shown: Array<{ title: string; body: string; onClick: () => void }> = [];
  const fake: UpdateNotificationPort = { show: (title, body, onClick) => { shown.push({ title, body, onClick }); } };
  return { fake, shown };
}

describe("update notifications", () => {
  it("announces a version once when it becomes available and once when it is ready", () => {
    const { fake, shown } = port();
    const open = vi.fn();
    const observe = createUpdateNotifier(fake, open);
    observe({ ...base, status: "checking" });
    observe({ ...base, status: "available", availableVersion: "0.2.0" });
    observe({ ...base, status: "available", availableVersion: "0.2.0", revision: 3 });
    observe({ ...base, status: "downloading", availableVersion: "0.2.0" });
    observe({ ...base, status: "downloaded", availableVersion: "0.2.0" });
    observe({ ...base, status: "downloaded", availableVersion: "0.2.0", revision: 9 });
    expect(shown.map(entry => entry.title)).toEqual(["AgenC 0.2.0 is available", "AgenC 0.2.0 is ready to install"]);
    expect(shown[0].body).toContain("Settings");
    shown[1].onClick();
    expect(open).toHaveBeenCalledTimes(1);
    observe({ ...base, status: "available", availableVersion: "0.3.0" });
    expect(shown).toHaveLength(3);
  });

  it("points a download-page install to agenc.ag and never promises an install", () => {
    const { fake, shown } = port();
    const open = vi.fn();
    const observe = createUpdateNotifier(fake, open);
    observe({ ...base, status: "available", availableVersion: "0.1.6", installMode: "download-page" });
    observe({ ...base, status: "available", availableVersion: "0.1.6", installMode: "download-page", revision: 4 });
    expect(shown.map((entry) => [entry.title, entry.body])).toEqual([
      ["AgenC 0.1.6 is available", "Open Settings to download it from agenc.ag."],
    ]);
    shown[0].onClick();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("stays quiet without a version, on errors, and without a notification port", () => {
    const { fake, shown } = port();
    const observe = createUpdateNotifier(fake, () => {});
    observe({ ...base, status: "available", availableVersion: null });
    observe({ ...base, status: "available", availableVersion: " " });
    observe({ ...base, status: "error", availableVersion: "0.2.0" });
    observe({ ...base, status: "current" });
    expect(shown).toHaveLength(0);
    const silent = createUpdateNotifier(null, () => { throw new Error("must not open"); });
    expect(() => silent({ ...base, status: "available", availableVersion: "0.2.0" })).not.toThrow();
  });

  it("with background downloads, announces the ready update instead of asking for a click", () => {
    const { fake, shown } = port();
    const open = vi.fn();
    const observe = createUpdateNotifier(fake, open);
    const automatic = { ...base, downloadsAutomatically: true, availableVersion: "0.2.0" } as const;
    observe({ ...automatic, status: "checking", availableVersion: null });
    observe({ ...automatic, status: "available" });
    observe({ ...automatic, status: "downloading" });
    expect(shown).toHaveLength(0);
    observe({ ...automatic, status: "downloaded" });
    observe({ ...automatic, status: "installing" });
    expect(shown.map(entry => [entry.title, entry.body])).toEqual([
      ["AgenC 0.2.0 is ready to install", "Relaunch AgenC to finish the update."],
    ]);
    shown[0].onClick();
    expect(open).toHaveBeenCalledTimes(1);
    const logged: string[] = [];
    const recorded = createUpdateNotifier(port().fake, () => {}, undefined, message => logged.push(message));
    recorded({ ...automatic, status: "downloaded" });
    expect(logged).toEqual(["notified: AgenC 0.2.0 is ready to install. Relaunch AgenC to finish the update."]);
    const emDash = String.fromCodePoint(0x2014);
    expect(shown.every(entry => !entry.title.includes(emDash) && !entry.body.includes(emDash))).toBe(true);
  });

  it("announces the version once when a background download fails, then the ready update", () => {
    const { fake, shown } = port();
    const observe = createUpdateNotifier(fake, () => {});
    const automatic = { ...base, downloadsAutomatically: true, availableVersion: "0.2.0" } as const;
    observe({ ...automatic, status: "available" });
    observe({ ...automatic, status: "downloading" });
    observe({ ...automatic, status: "error", message: "The download failed or could not be verified. Download the update again." });
    observe({ ...automatic, status: "error", revision: 7 });
    observe({ ...automatic, status: "available", revision: 8 });
    observe({ ...automatic, status: "downloaded", revision: 9 });
    expect(shown.map(entry => [entry.title, entry.body])).toEqual([
      ["AgenC 0.2.0 is available", "Open Settings to download and install the update."],
      ["AgenC 0.2.0 is ready to install", "Relaunch AgenC to finish the update."],
    ]);
    // A check that fails without a background download stays quiet, as before.
    const quiet = port();
    createUpdateNotifier(quiet.fake, () => {})({ ...base, status: "error", availableVersion: "0.3.0", downloadsAutomatically: false });
    expect(quiet.shown).toHaveLength(0);
  });

  it("has no port where the OS does not support notifications", () => {
    expect(electronNotificationPort()).toBeNull();
  });

  it("persists the last 20 announcements across restarts", async () => {
    const root = await mkdtemp(join(tmpdir(), "agenc-update-notices-"));
    try {
      const file = join(root, "notices.json");
      const { fake, shown } = port();
      const first = createUpdateNotifier(fake, () => {}, file);
      first({ ...base, status: "available", availableVersion: "0.2.0" });
      await vi.waitFor(() => expect(shown).toHaveLength(1));
      const afterRestart = createUpdateNotifier(fake, () => {}, file);
      afterRestart({ ...base, status: "available", availableVersion: "0.2.0" });
      afterRestart({ ...base, status: "downloaded", availableVersion: "0.2.0" });
      await vi.waitFor(() => expect(shown).toHaveLength(2));
      const again = createUpdateNotifier(fake, () => {}, file);
      again({ ...base, status: "downloaded", availableVersion: "0.2.0" });
      for (let index = 1; index <= 22; index += 1) again({ ...base, status: "available", availableVersion: `0.3.${index}` });
      await vi.waitFor(async () => expect(JSON.parse(await readFile(file, "utf8"))).toHaveLength(20));
      expect(shown.filter(entry => entry.title.includes("0.2.0"))).toHaveLength(2);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
