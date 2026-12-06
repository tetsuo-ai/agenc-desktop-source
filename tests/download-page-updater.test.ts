import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { isPackaged: false, getVersion: () => "0.1.5", getPath: () => "/tmp/agenc-download-page-test" },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: () => {} },
  net: { fetch: vi.fn() },
  shell: { openExternal: vi.fn() },
}));

import { DownloadPageUpdater } from "../src/main/downloadPageUpdater.js";
import { AppUpdateController } from "../src/main/appUpdateController.js";
import type { FetchedBytes, UpdateChannel } from "../src/main/appUpdates.js";
import { manifestSigningMessage } from "../scripts/desktop-update-signing.mjs";
import { UPDATE_VERIFICATION_ERROR } from "../src/main/updateManifest.js";
import { UpdateVersionStore } from "../src/main/updateVersionStore.js";
import type { AppUpdateState } from "../src/shared/appUpdates.js";

const key = generateKeyPairSync("ed25519");
const publicKey = new Uint8Array(key.publicKey.export({ format: "der", type: "spki" }).subarray(-32));
const digest = Buffer.alloc(64, 4).toString("base64");
const channel: UpdateChannel = {
  target: "darwin-arm64", url: "https://github.com/tetsuo-ai/agenc-desktop-releases/releases/latest/download/",
  channel: "latest-arm64", kind: "release", publicKey, downloadPage: "https://agenc.ag/core?platform=mac",
};
const manifestUrl = `${channel.url}latest-arm64-mac.yml`;
const manifestFor = (version: string) => [
  `version: ${version}`, "files:", `  - url: AgenC-${version}-arm64.dmg`, `    sha512: ${digest}`, "    size: 12345",
  `path: AgenC-${version}-arm64.dmg`, `sha512: ${digest}`, "releaseDate: '2026-09-23T12:00:00.000Z'",
  "releaseNotes: 'Faster sessions.'", "",
].join("\n");
const signatureOf = (text: string) => `${sign(null, manifestSigningMessage("latest-arm64-mac.yml", Buffer.from(text)), key.privateKey).toString("base64")}\n`;

type Served = Record<string, { status?: number; body?: string } | "offline">;
function feed(files: Served) {
  const requested: string[] = [];
  const fetcher = async (url: string): Promise<FetchedBytes> => {
    requested.push(url);
    const entry = files[url];
    if (entry === "offline") throw new Error("net::ERR_INTERNET_DISCONNECTED");
    if (entry === undefined) return { status: 404, finalUrl: url, bytes: new Uint8Array(0) };
    return { status: entry.status ?? 200, finalUrl: url, bytes: new Uint8Array(Buffer.from(entry.body ?? "")) };
  };
  return { fetcher, requested };
}
const published = (version: string, signature = signatureOf(manifestFor(version))): Served => ({
  [manifestUrl]: { body: manifestFor(version) }, [`${manifestUrl}.sig`]: { body: signature },
});

function updater(files: Served, currentVersion = "0.1.5", versionStore?: UpdateVersionStore) {
  const { fetcher, requested } = feed(files);
  const driver = new DownloadPageUpdater({ channel, currentVersion, fetcher, versionStore });
  const events: Array<[string, unknown]> = [];
  for (const name of ["update-available", "update-not-available", "error"]) driver.on(name, (info) => events.push([name, info]));
  return { driver, events, requested };
}

describe("download-page updater: checks the signed feed, never downloads", () => {
  it("offers a newer version only after its manifest verifies against the release key", async () => {
    const f = updater(published("0.1.6"));
    await f.driver.checkForUpdates();
    expect(f.events).toEqual([["update-available", {
      version: "0.1.6", releaseDate: "2026-09-23T12:00:00.000Z", releaseNotes: "Faster sessions.",
    }]]);
    expect(f.requested.sort()).toEqual([manifestUrl, `${manifestUrl}.sig`]);
  });

  it("reads the same or an older signed version as up to date", async () => {
    for (const version of ["0.1.5", "0.1.4", "0.1.5-rc.1"]) {
      const f = updater(published(version));
      await f.driver.checkForUpdates();
      expect(f.events).toEqual([["update-not-available", { version }]]);
    }
  });

  it("says no newer version after a signed feed rolls back across a restart", async () => {
    const root = await mkdtemp(join(tmpdir(), "agenc-page-version-"));
    try {
      const path = join(root, "highest.json");
      await updater(published("0.1.8"), "0.1.5", new UpdateVersionStore(path)).driver.checkForUpdates();
      const replay = updater(published("0.1.6"), "0.1.5", new UpdateVersionStore(path));
      await replay.driver.checkForUpdates();
      expect(replay.events).toEqual([["update-not-available", { version: "0.1.6" }]]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("records a manual install as the version floor", async () => {
    const root = await mkdtemp(join(tmpdir(), "agenc-page-version-"));
    try {
      const path = join(root, "highest.json");
      const f = updater(published("0.1.7"), "0.1.8", new UpdateVersionStore(path));
      await f.driver.checkForUpdates();
      expect(f.events).toEqual([["update-not-available", { version: "0.1.7" }]]);
      expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ version: "0.1.8" });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("never announces a forged, unsigned or mismatched manifest", async () => {
    const forged = published("0.1.6", Buffer.alloc(64, 7).toString("base64"));
    const unsigned: Served = { [manifestUrl]: { body: manifestFor("0.1.6") } };
    const tampered: Served = { ...published("0.1.6"), [manifestUrl]: { body: manifestFor("0.1.6").replace("12345", "54321") } };
    for (const files of [forged, unsigned, tampered]) {
      const f = updater(files);
      await expect(f.driver.checkForUpdates()).rejects.toMatchObject({ code: UPDATE_VERIFICATION_ERROR });
      expect(f.events).toEqual([]);
    }
  });

  it("tells a missing channel file and an unreachable feed apart from a forgery", async () => {
    const missing = updater({});
    await expect(missing.driver.checkForUpdates()).rejects.toMatchObject({ code: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND" });
    for (const files of [{ [manifestUrl]: "offline", [`${manifestUrl}.sig`]: "offline" } as Served,
      { [manifestUrl]: { status: 502 }, [`${manifestUrl}.sig`]: { status: 502 } } as Served]) {
      const f = updater(files);
      const failure = await f.driver.checkForUpdates().catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      expect((failure as { code?: unknown }).code).not.toBe(UPDATE_VERIFICATION_ERROR);
      expect((failure as { code?: unknown }).code).not.toBe("ERR_UPDATER_CHANNEL_FILE_NOT_FOUND");
    }
  });

  it("has nothing to download or install", async () => {
    const f = updater(published("0.1.6"));
    await expect(f.driver.downloadUpdate()).rejects.toThrow(/download page/);
    expect(() => f.driver.quitAndInstall()).toThrow(/download page/);
  });
});

const controllers: AppUpdateController[] = [];
afterEach(() => { for (const controller of controllers.splice(0)) controller.dispose(); });

function controller(files: Served, openDownloadPage = vi.fn(async () => undefined)) {
  const { driver, requested } = updater(files);
  const download = vi.spyOn(driver, "downloadUpdate");
  const states: AppUpdateState[] = [];
  const updates = new AppUpdateController({
    currentVersion: "0.1.5", driver, installMode: "download-page", openDownloadPage,
    emit: (state) => states.push(state), installationBlocked: () => null,
    prepareInstall: async () => undefined, recoverInstall: async () => undefined,
  });
  controllers.push(updates);
  return { updates, states, openDownloadPage, download, requested };
}

describe("update controller on a download-page install", () => {
  it("announces the verified version and opens the download page instead of downloading", async () => {
    const f = controller(published("0.1.6"));
    expect(f.updates.state).toMatchObject({ status: "idle", installMode: "download-page" });
    await f.updates.check();
    expect(f.updates.state).toMatchObject({ status: "available", availableVersion: "0.1.6", canDownload: true, canInstall: false,
      releaseNotes: "Faster sessions.", installMode: "download-page" });
    await f.updates.download();
    expect(f.openDownloadPage).toHaveBeenCalledTimes(1);
    expect(f.download).not.toHaveBeenCalled();
    expect(f.updates.state).toMatchObject({ status: "available", availableVersion: "0.1.6", canDownload: true, canInstall: false });
    expect(f.updates.state.message).toBe("The download page for AgenC 0.1.6 is open in your browser.");
    expect(f.states.some((state) => state.status === "downloading" || state.status === "downloaded")).toBe(false);
    expect(await f.updates.install()).toMatchObject({ canInstall: false });
    expect(f.requested.every((url) => url.startsWith(manifestUrl))).toBe(true);
  });

  it("says plainly when the page could not be opened, and lets the person try again", async () => {
    const open = vi.fn(async () => { throw new Error("no browser"); });
    const f = controller(published("0.1.6"), open);
    await f.updates.check();
    await f.updates.download();
    expect(f.updates.state).toMatchObject({ status: "error", availableVersion: "0.1.6", canDownload: true });
    expect(f.updates.state.message).toBe("Could not open the download page. Go to agenc.ag to download AgenC 0.1.6.");
    open.mockResolvedValueOnce(undefined);
    await f.updates.download();
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("shows the release-key refusal for a forged feed and plain words for offline or missing files", async () => {
    const forged = controller(published("0.1.6", Buffer.alloc(64, 7).toString("base64")));
    await forged.updates.check();
    expect(forged.updates.state).toMatchObject({ status: "error", availableVersion: null, canDownload: false });
    expect(forged.updates.state.message).toContain("could not be verified against the AgenC release key");
    const offline = controller({ [manifestUrl]: "offline", [`${manifestUrl}.sig`]: "offline" });
    await offline.updates.check();
    expect(offline.updates.state.message).toBe("Could not check for updates. Check your connection and try again.");
    const missing = controller({});
    await missing.updates.check();
    expect(missing.updates.state.message).toBe("No update has been published for this computer yet. Try again later.");
  });
});
