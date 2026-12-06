import { generateKeyPairSync, sign } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: IpcMainInvokeEvent) => Promise<unknown>>(),
  macUpdater: vi.fn(),
  appImageUpdater: vi.fn(),
  nsisUpdater: vi.fn(),
  debUpdater: vi.fn(),
  debInstances: [] as { requestHeaders: Record<string, string> | null }[],
  openExternal: vi.fn(async () => undefined),
}));

vi.mock("electron", () => ({
  app: { isPackaged: false, getVersion: () => "0.1.0", getPath: () => "/tmp/agenc-update-test-user-data" },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: (channel: string, handler: (event: IpcMainInvokeEvent) => Promise<unknown>) => mocks.handlers.set(channel, handler) },
  net: { fetch: vi.fn() },
  shell: { openExternal: mocks.openExternal },
}));

vi.mock("electron-updater", async () => {
  const { EventEmitter } = await import("node:events");
  // Enough of electron-updater's DebUpdater for the updater to arm on top of it.
  class DebUpdater extends EventEmitter {
    logger: unknown = null;
    autoRunAppAfterInstall = false;
    requestHeaders: Record<string, string> | null = null;
    constructor(options: unknown) {
      super();
      mocks.debUpdater(options);
      mocks.debInstances.push(this);
    }
    async checkForUpdates(): Promise<null> { return null; }
    async isUpdateSupported(): Promise<boolean> { return true; }
    async downloadUpdate(): Promise<string[]> { return []; }
    quitAndInstall(): void {}
  }
  return { default: { MacUpdater: mocks.macUpdater, AppImageUpdater: mocks.appImageUpdater, NsisUpdater: mocks.nsisUpdater, DebUpdater } };
});

import {
  cacheBustedUrl, configuredUpdateChannel, createAppUpdater, UPDATE_REQUEST_HEADERS, DEB_DOWNLOAD_PAGE_NOTE, debInstallerMissing, fetchWithChromium, isLocalTestHost,
  registerAppUpdateIpc, checkSignedNativeFeed, fetchSignedChannelFiles, resolveUpdateAvailability, UPDATE_UNAVAILABLE, verifyOfferedUpdate,
  verifySignedChannelManifest, type FetchedBytes, type UpdateChannel,
} from "../src/main/appUpdates.js";
import type { AppUpdateController } from "../src/main/appUpdateController.js";
import { downloadedPackage } from "../src/main/debPackageUpdater.js";
import { trustedShellSender } from "../src/main/trustedSender.js";
import { manifestSigningMessage } from "../scripts/desktop-update-signing.mjs";
import { UPDATE_VERIFICATION_ERROR } from "../src/main/updateManifest.js";
import { UpdateVersionStore } from "../src/main/updateVersionStore.js";

beforeEach(() => {
  mocks.handlers.clear();
  mocks.macUpdater.mockClear();
  mocks.appImageUpdater.mockClear();
  mocks.nsisUpdater.mockClear();
  mocks.debUpdater.mockClear();
  mocks.openExternal.mockClear();
});

const key = generateKeyPairSync("ed25519");
const publicKey = Buffer.from(key.publicKey.export({ format: "der", type: "spki" }).subarray(-32));
const publicKeyBase64 = publicKey.toString("base64");
const feed = (url: string | null, channel = "latest") => (url === null ? null : { url, channel });
const configuration = (options: {
  kind?: "release" | "test"; arm?: string | null; x64?: string | null; linux?: string | null; deb?: string | null; win?: string | null;
  armChannel?: string; x64Channel?: string; debChannel?: string; key?: string | null;
} = {}) => ({
  schemaVersion: 2,
  kind: options.kind ?? "release",
  signingPublicKey: options.key === undefined ? publicKeyBase64 : options.key,
  feeds: {
    "darwin-arm64": feed(options.arm === undefined ? "https://updates.example/desktop" : options.arm, options.armChannel ?? "latest-arm64"),
    "darwin-x64": feed(options.x64 ?? null, options.x64Channel ?? "latest-x64"),
    "linux-x64": feed(options.linux ?? null),
    "linux-x64-deb": feed(options.deb ?? null, options.debChannel ?? "latest-deb"),
    "win32-x64": feed(options.win ?? null),
  },
});

describe("bundled Desktop update channels", () => {
  it("selects the exact target, normalizes the directory and keeps disabled targets off", () => {
    const channel = configuredUpdateChannel(configuration({ win: "https://updates.example/desktop/" }), "darwin-arm64");
    expect(channel).toMatchObject({ target: "darwin-arm64", url: "https://updates.example/desktop/", channel: "latest-arm64", kind: "release" });
    expect(Buffer.from(channel!.publicKey)).toEqual(publicKey);
    expect(configuredUpdateChannel(configuration({ win: "https://updates.example/desktop/" }), "win32-x64")).toMatchObject({ target: "win32-x64", channel: "latest" });
    expect(configuredUpdateChannel(configuration(), "darwin-x64")).toBeNull();
    expect(configuredUpdateChannel(configuration(), "linux-x64")).toBeNull();
    expect(configuredUpdateChannel(configuration({ arm: null, key: null }), "darwin-arm64")).toBeNull();
    expect(configuredUpdateChannel(configuration(), "darwin-universal")).toBeNull();
  });

  it("lets one release directory serve every target through distinct channel files", () => {
    const shared = "https://github.com/tetsuo-ai/agenc-desktop-releases/releases/latest/download/";
    const source = configuration({ arm: shared, x64: shared, linux: shared, win: shared });
    expect(configuredUpdateChannel(source, "darwin-x64")).toMatchObject({ channel: "latest-x64" });
    expect(configuredUpdateChannel(source, "linux-x64")).toMatchObject({ channel: "latest" });
    expect(() => configuredUpdateChannel(configuration({ arm: shared, x64: shared, x64Channel: "latest-arm64" }), "darwin-x64")).toThrow(/share a manifest/);
    // The .deb reads latest-deb-linux.yml; it may never read the AppImage's latest-linux.yml.
    const both = configuration({ linux: shared, deb: shared });
    expect(configuredUpdateChannel(both, "linux-x64-deb")).toMatchObject({ target: "linux-x64-deb", channel: "latest-deb" });
    expect(() => configuredUpdateChannel(configuration({ linux: shared, deb: shared, debChannel: "latest" }), "linux-x64-deb")).toThrow(/share a manifest/);
  });

  it("allows plain HTTP only for test channels on loopback or private addresses", () => {
    expect(isLocalTestHost("127.0.0.1")).toBe(true);
    expect(isLocalTestHost("10.0.2.2")).toBe(true);
    expect(isLocalTestHost("192.168.1.218")).toBe(true);
    expect(isLocalTestHost("172.20.0.1")).toBe(true);
    expect(isLocalTestHost("localhost")).toBe(true);
    expect(isLocalTestHost("8.8.8.8")).toBe(false);
    expect(isLocalTestHost("172.32.0.1")).toBe(false);
    expect(isLocalTestHost("updates.example")).toBe(false);
    expect(configuredUpdateChannel(configuration({ kind: "test", arm: "http://127.0.0.1:8790/feed" }), "darwin-arm64")).toMatchObject({ kind: "test", url: "http://127.0.0.1:8790/feed/" });
    expect(() => configuredUpdateChannel(configuration({ kind: "release", arm: "http://127.0.0.1:8790/feed" }), "darwin-arm64")).toThrow();
    expect(() => configuredUpdateChannel(configuration({ kind: "test", arm: "http://updates.example/feed" }), "darwin-arm64")).toThrow();
  });

  it.each([
    "file:///tmp/release", "javascript:alert(1)", "https://user:secret@updates.example/release",
    "https://updates.example/release?token=secret", "https://updates.example/release#latest",
    "https://updates.example\\release", " https://updates.example/release", "https://updates.example/re lease",
    "//updates.example/release", "", 42,
  ])("rejects unsafe or ambiguous feed %s", url => {
    expect(() => configuredUpdateChannel(configuration({ arm: url as string }), "darwin-arm64")).toThrow();
  });

  it("rejects malformed schemas, unknown fields, missing targets, bad channels and missing keys", () => {
    for (const source of [null, [], {}, { ...configuration(), schemaVersion: 1 }, { ...configuration(), kind: "beta" },
      { ...configuration(), override: "https://other.example" },
      { schemaVersion: 2, kind: "release", signingPublicKey: publicKeyBase64, feeds: [] },
      { schemaVersion: 2, kind: "release", signingPublicKey: publicKeyBase64, feeds: { "darwin-arm64": null } },
      { ...configuration(), feeds: { ...configuration().feeds, "linux-arm64": null } },
      { ...configuration(), feeds: { ...configuration().feeds, "darwin-arm64": "https://updates.example/" } },
      { ...configuration(), feeds: { ...configuration().feeds, "darwin-arm64": { url: "https://updates.example/", channel: "Latest" } } },
      { ...configuration(), feeds: { ...configuration().feeds, "darwin-arm64": { url: "https://updates.example/", token: "x" } } },
      configuration({ key: null }), configuration({ key: "not-base64!" }), configuration({ key: Buffer.alloc(31, 1).toString("base64") }),
    ]) {
      expect(() => configuredUpdateChannel(source, "darwin-arm64")).toThrow();
    }
  });

  it("carries a download page for targets that install by hand, and refuses unsafe ones", () => {
    const page = "https://agenc.ag/core?platform=mac";
    const source = configuration();
    (source.feeds["darwin-arm64"] as Record<string, unknown>).downloadPage = page;
    expect(configuredUpdateChannel(source, "darwin-arm64")).toMatchObject({ channel: "latest-arm64", downloadPage: page });
    expect(configuredUpdateChannel(configuration({ win: "https://updates.example/desktop/" }), "win32-x64")).toMatchObject({ downloadPage: null });
    const lab = configuration({ kind: "test", arm: "http://127.0.0.1:8890/" });
    (lab.feeds["darwin-arm64"] as Record<string, unknown>).downloadPage = "http://127.0.0.1:8890/download-page";
    expect(configuredUpdateChannel(lab, "darwin-arm64")).toMatchObject({ downloadPage: "http://127.0.0.1:8890/download-page" });
    for (const bad of ["http://agenc.ag/core", "https://user:secret@agenc.ag/core", "https://agenc.ag/core#x", "javascript:alert(1)",
      "file:///tmp/x.html", " https://agenc.ag/core", 42, null]) {
      const unsafe = configuration();
      (unsafe.feeds["darwin-arm64"] as Record<string, unknown>).downloadPage = bad;
      expect(() => configuredUpdateChannel(unsafe, "darwin-arm64")).toThrow();
    }
    const labOnRelease = configuration();
    (labOnRelease.feeds["darwin-arm64"] as Record<string, unknown>).downloadPage = "http://127.0.0.1:8890/download-page";
    expect(() => configuredUpdateChannel(labOnRelease, "darwin-arm64")).toThrow();
  });

  it("does not require an updatable signature or an AppImage for a download-page install", async () => {
    const page = "https://agenc.ag/core?platform=mac";
    const shared = "https://github.com/tetsuo-ai/agenc-desktop-releases/releases/latest/download/";
    const source = configuration({ arm: shared, x64: shared, linux: shared, win: shared });
    (source.feeds["darwin-arm64"] as Record<string, unknown>).downloadPage = page;
    (source.feeds["linux-x64"] as Record<string, unknown>).downloadPage = page;
    const verifyBundle = vi.fn(async () => { throw new Error("Release signature required"); });
    const environment = { isPackaged: true, appImage: undefined, readSource: async () => source, verifyBundle };
    expect(await resolveUpdateAvailability({ ...environment, platform: "darwin", arch: "arm64" }))
      .toMatchObject({ channel: { target: "darwin-arm64", downloadPage: page } });
    expect(verifyBundle).not.toHaveBeenCalled();
    expect(await resolveUpdateAvailability({ ...environment, platform: "linux", arch: "x64" }))
      .toMatchObject({ channel: { target: "linux-x64", downloadPage: page } });
    // An in-app target keeps its requirement: this x64 Mac feed has no download page.
    expect(await resolveUpdateAvailability({ ...environment, platform: "darwin", arch: "x64" })).toMatchObject({ reason: UPDATE_UNAVAILABLE.macSignature });
    expect(verifyBundle).toHaveBeenCalledTimes(1);
  });

  it("installs a Mac update in the app when the bundle can replace itself, and says why when it cannot", async () => {
    const page = "https://agenc.ag/core?platform=mac";
    const shared = "https://github.com/tetsuo-ai/agenc-desktop-releases/releases/latest/download/";
    const source = configuration({ arm: shared, x64: shared, linux: shared, win: shared });
    (source.feeds["darwin-arm64"] as Record<string, unknown>).downloadPage = page;
    (source.feeds["linux-x64"] as Record<string, unknown>).downloadPage = page;
    const install = { bundle: "/Users/me/Applications/AgenC.app", executable: "Contents/MacOS/AgenC", identifier: "ai.tetsuo.agenc.desktop" };
    const verifyBundle = vi.fn(async () => { throw new Error("Release signature required"); });
    const inspectMacBundle = vi.fn(async () => ({ install }));
    const environment = { isPackaged: true, appImage: undefined, readSource: async () => source, verifyBundle, inspectMacBundle };
    expect(await resolveUpdateAvailability({ ...environment, platform: "darwin", arch: "arm64" }))
      .toEqual({ channel: expect.objectContaining({ target: "darwin-arm64", downloadPage: page }), macBundle: install });
    // No Squirrel.Mac: the signature it would need is never asked for.
    expect(verifyBundle).not.toHaveBeenCalled();
    const reason = "AgenC cannot replace itself in the folder it is installed in, so new versions are installed from agenc.ag.";
    inspectMacBundle.mockResolvedValueOnce({ reason, detail: "not writable by this user: /Applications/AgenC.app" } as never);
    expect(await resolveUpdateAvailability({ ...environment, platform: "darwin", arch: "arm64" })).toEqual({
      channel: expect.objectContaining({ target: "darwin-arm64" }), installNote: reason, detail: "not writable by this user: /Applications/AgenC.app",
    });
    // Other targets with a download page are unchanged.
    expect(await resolveUpdateAvailability({ ...environment, platform: "linux", arch: "x64" })).toEqual({
      channel: expect.objectContaining({ target: "linux-x64", downloadPage: page }),
    });
    expect(inspectMacBundle).toHaveBeenCalledTimes(2);
  });

  it("trusts the release key in the checked-in configuration for every target's GitHub feed", async () => {
    const checkedIn = JSON.parse(await readFile(new URL("../packaging/desktop-update-source.json", import.meta.url), "utf8")) as {
      signingPublicKey: string;
    };
    const releaseKey = Buffer.from("iz6rRr0+XTwJoj7fWkrYhuU1+lsueMK71nDzmBttloM=", "base64");
    const github = "https://github.com/tetsuo-ai/agenc-desktop-releases/releases/latest/download/";
    for (const [target, channel] of [["darwin-arm64", "latest-arm64"], ["darwin-x64", "latest-x64"], ["linux-x64", "latest"],
      ["linux-x64-deb", "latest-deb"], ["win32-x64", "latest"]]) {
      const selected = configuredUpdateChannel(checkedIn, target);
      expect(selected).toMatchObject({ target, url: github, channel, kind: "release",
        downloadPage: target.startsWith("darwin-") ? "https://agenc.ag/core?platform=mac" : null,
        // A .deb on a desktop without an administrator prompt continues from the Linux download page.
        fallbackPage: target === "linux-x64-deb" ? "https://agenc.ag/core?platform=linux" : null });
      expect(Buffer.from(selected!.publicKey)).toEqual(releaseKey);
    }
    // The placeholder that stood in for the key is still refused if it ever comes back.
    expect(() => configuredUpdateChannel({ ...checkedIn, signingPublicKey: "SET-RELEASE-PUBLIC-KEY-BEFORE-PACKAGING" }, "win32-x64")).toThrow();
  });

  it.each(["arm64", "x64"])("selects bundle replacement from the public feed for installed %s Macs", async arch => {
    const source = JSON.parse(await readFile(new URL("../packaging/desktop-update-source.json", import.meta.url), "utf8"));
    const verifyBundle = vi.fn(async () => { throw Error("ad hoc signature"); });
    for (const bundle of ["/Users/owner/Applications/AgenC.app", "/Applications/AgenC.app"]) {
      const install = { bundle, executable: "Contents/MacOS/AgenC", identifier: "ai.tetsuo.agenc.desktop" };
      const inspectMacBundle = vi.fn(async () => ({ install }));
      const environment = { isPackaged: true, platform: "darwin", arch, appImage: undefined,
        readSource: async () => source, verifyBundle, inspectMacBundle };
      expect(await resolveUpdateAvailability(environment)).toMatchObject({
        channel: { target: `darwin-${arch}`, kind: "release", channel: `latest-${arch}`,
          url: "https://github.com/tetsuo-ai/agenc-desktop-releases/releases/latest/download/" },
        macBundle: install,
      });
      expect(inspectMacBundle).toHaveBeenCalledTimes(1);
      expect(await resolveUpdateAvailability({ ...environment, isPackaged: false })).toEqual({ reason: UPDATE_UNAVAILABLE.development });
      expect(inspectMacBundle).toHaveBeenCalledTimes(1);
    }
    expect(verifyBundle).not.toHaveBeenCalled();
  });

  it("explains in plain words why an installed copy cannot update itself", async () => {
    const shared = "https://github.com/tetsuo-ai/agenc-desktop-releases/releases/latest/download/";
    const everywhere = configuration({ arm: shared, x64: shared, linux: shared, win: shared });
    const verifyBundle = vi.fn(async () => undefined);
    const environment = (overrides: Partial<Parameters<typeof resolveUpdateAvailability>[0]>) => ({
      isPackaged: true, platform: "darwin", arch: "arm64", appImage: undefined,
      readSource: async () => everywhere, verifyBundle, ...overrides,
    });
    expect(await resolveUpdateAvailability(environment({ isPackaged: false }))).toEqual({ reason: UPDATE_UNAVAILABLE.development });
    expect(await resolveUpdateAvailability(environment({ platform: "linux", arch: "arm64" }))).toEqual({ reason: UPDATE_UNAVAILABLE.unsupportedTarget });
    expect(await resolveUpdateAvailability(environment({ readSource: async () => configuration({ arm: null, key: null }) }))).toEqual({ reason: UPDATE_UNAVAILABLE.noChannel });
    const tampered = await resolveUpdateAvailability(environment({ readSource: async () => ({ ...everywhere, kind: "beta" }) }));
    expect(tampered).toMatchObject({ reason: UPDATE_UNAVAILABLE.invalid });
    // The deb and the installer that extracts the AppImage are not the AppImage file itself.
    const extracted = await resolveUpdateAvailability(environment({ platform: "linux", arch: "x64" }));
    expect(extracted).toEqual({ reason: UPDATE_UNAVAILABLE.linuxPackage });
    expect(UPDATE_UNAVAILABLE.linuxPackage).not.toMatch(/package manager/);
    expect(UPDATE_UNAVAILABLE.linuxPackage).toContain("agenc.ag");
    expect(await resolveUpdateAvailability(environment({ platform: "linux", arch: "x64", appImage: "/home/u/AgenC.AppImage" })))
      .toMatchObject({ channel: { target: "linux-x64", channel: "latest" } });
    expect(verifyBundle).not.toHaveBeenCalled();
    // An ad-hoc signed release app cannot be replaced by Squirrel.Mac; it is not "a local build".
    verifyBundle.mockRejectedValueOnce(new Error("Release signature required"));
    const adHoc = await resolveUpdateAvailability(environment({}));
    expect(adHoc).toMatchObject({ reason: UPDATE_UNAVAILABLE.macSignature });
    expect(UPDATE_UNAVAILABLE.macSignature).not.toMatch(/local build/);
    expect(UPDATE_UNAVAILABLE.macSignature).toContain("agenc.ag");
    expect(await resolveUpdateAvailability(environment({}))).toMatchObject({ channel: { target: "darwin-arm64", kind: "release" } });
    expect(verifyBundle).toHaveBeenLastCalledWith("release");
    expect(await resolveUpdateAvailability(environment({ platform: "win32", arch: "x64" }))).toMatchObject({ channel: { target: "win32-x64" } });
    const emDash = String.fromCodePoint(0x2014);
    for (const reason of Object.values(UPDATE_UNAVAILABLE)) expect(reason).not.toContain(emDash);
  });

  it("updates a .deb the package manager installed through the .deb's own channel", async () => {
    const shared = "https://github.com/tetsuo-ai/agenc-desktop-releases/releases/latest/download/";
    const source = configuration({ linux: shared, deb: shared });
    (source.feeds["linux-x64-deb"] as Record<string, unknown>).fallbackPage = "https://agenc.ag/core?platform=linux";
    const verifyDebInstall = vi.fn(async () => undefined);
    const environment = (overrides: Partial<Parameters<typeof resolveUpdateAvailability>[0]>) => ({
      isPackaged: true, platform: "linux", arch: "x64", appImage: undefined, packageType: "deb", verifyDebInstall,
      readSource: async () => source, verifyBundle: vi.fn(async () => undefined), ...overrides,
    });
    expect(await resolveUpdateAvailability(environment({}))).toMatchObject({
      channel: { target: "linux-x64-deb", channel: "latest-deb", fallbackPage: "https://agenc.ag/core?platform=linux", downloadPage: null } });
    expect(verifyDebInstall).toHaveBeenCalledTimes(1);
    // The AppImage runtime names the AppImage file: that file updates itself, whatever package-type says.
    expect(await resolveUpdateAvailability(environment({ appImage: "/home/u/AgenC.AppImage" })))
      .toMatchObject({ channel: { target: "linux-x64", channel: "latest" } });
    // A copy unpacked from the .deb carries its package-type file but no package-manager record.
    verifyDebInstall.mockRejectedValueOnce(new Error("dpkg-query: no path found matching pattern /home/u/AgenC/agenc-desktop"));
    expect(await resolveUpdateAvailability(environment({}))).toEqual({ reason: UPDATE_UNAVAILABLE.linuxPackage,
      detail: "dpkg-query: no path found matching pattern /home/u/AgenC/agenc-desktop" });
    expect(await resolveUpdateAvailability(environment({ verifyDebInstall: undefined }))).toMatchObject({ reason: UPDATE_UNAVAILABLE.linuxPackage });
    // Other package formats are not updated in place.
    expect(await resolveUpdateAvailability(environment({ packageType: "rpm" }))).toEqual({ reason: UPDATE_UNAVAILABLE.linuxPackage });
    expect(await resolveUpdateAvailability(environment({ readSource: async () => configuration({ linux: shared }) })))
      .toEqual({ reason: UPDATE_UNAVAILABLE.noChannel });
    expect(await resolveUpdateAvailability(environment({ arch: "arm64" }))).toEqual({ reason: UPDATE_UNAVAILABLE.unsupportedTarget });
    for (const reason of [UPDATE_UNAVAILABLE.linuxPackage, UPDATE_UNAVAILABLE.linuxPrompt]) {
      expect(reason).toContain("agenc.ag");
      expect(reason).not.toContain(String.fromCodePoint(0x2014));
    }
  });

  it("finds pkexec and the packaged helper only when both can be run", async () => {
    const root = await mkdtemp(join(tmpdir(), "agenc-deb-installer-"));
    try {
      const runnable = join(root, "pkexec");
      const plain = join(root, "install-update");
      await writeFile(runnable, "#!/bin/sh\n", { mode: 0o755 });
      await writeFile(plain, "#!/bin/sh\n", { mode: 0o644 });
      await expect(debInstallerMissing([runnable])).resolves.toBeNull();
      await expect(debInstallerMissing([runnable, plain])).resolves.toBe(`${plain} is missing`);
      await expect(debInstallerMissing([join(root, "absent"), runnable])).resolves.toBe(`${join(root, "absent")} is missing`);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  describe("arming the updater of a .deb", () => {
    const shared = "http://127.0.0.1:8890/feed/";
    const page = "http://127.0.0.1:8890/download";
    const lab = (fallback: boolean) => {
      const source = configuration({ kind: "test", arm: null, linux: shared, deb: shared });
      if (fallback) (source.feeds["linux-x64-deb"] as Record<string, unknown>).fallbackPage = page;
      return source;
    };
    async function arm(source: unknown, missing: string | null) {
      const electron = await import("electron");
      const directory = await mkdtemp(join(tmpdir(), "agenc-deb-arm-"));
      const saved = {
        platform: Object.getOwnPropertyDescriptor(process, "platform")!,
        arch: Object.getOwnPropertyDescriptor(process, "arch")!,
        resourcesPath: Object.getOwnPropertyDescriptor(process, "resourcesPath"),
        appImage: process.env.APPIMAGE,
      };
      await writeFile(join(directory, "desktop-update-source.json"), JSON.stringify(source));
      Object.defineProperty(process, "platform", { value: "linux", configurable: true });
      Object.defineProperty(process, "arch", { value: "x64", configurable: true });
      Object.defineProperty(process, "resourcesPath", { value: directory, configurable: true, writable: true });
      delete process.env.APPIMAGE;
      (electron.app as { isPackaged: boolean }).isPackaged = true;
      const logged: string[] = [];
      const log = { info: (m: string) => logged.push(`info ${m}`), warn: (m: string) => logged.push(`warn ${m}`),
        error: (m: string) => logged.push(`error ${m}`), debug: () => {}, flush: async () => {} };
      try {
        const updater = await createAppUpdater({ installationBlocked: () => null, prepareInstall: async () => undefined,
          recoverInstall: async () => undefined, log, preferencesFile: join(directory, "update-preferences.json"),
          versionFile: join(directory, "update-highest-version.json"),
          linuxInstall: { packageType: async () => "deb", verifyDebInstall: async () => undefined, debInstallerMissing: async () => missing } });
        return { updater, logged };
      } finally {
        (electron.app as { isPackaged: boolean }).isPackaged = false;
        Object.defineProperty(process, "platform", saved.platform);
        Object.defineProperty(process, "arch", saved.arch);
        if (saved.resourcesPath === undefined) delete (process as { resourcesPath?: string }).resourcesPath;
        else Object.defineProperty(process, "resourcesPath", saved.resourcesPath);
        if (saved.appImage !== undefined) process.env.APPIMAGE = saved.appImage;
        await rm(directory, { recursive: true, force: true });
      }
    }

    it("installs in the app behind the administrator prompt, with the page as the way out", async () => {
      const { updater, logged } = await arm(lab(true), null);
      expect(mocks.debUpdater).toHaveBeenCalledWith({ provider: "generic", url: shared, channel: "latest-deb", useMultipleRangeRequest: false });
      expect(mocks.appImageUpdater).not.toHaveBeenCalled();
      // The note says why, should an install ever continue from the page; in the app it is not shown.
      expect(updater.state).toMatchObject({ status: "idle", canCheck: true, installMode: "in-app", channelKind: "test",
        installNote: DEB_DOWNLOAD_PAGE_NOTE });
      expect(logged).toContain(`info updater armed: linux-x64-deb, test channel latest-deb at ${shared}, app 0.1.0`);
      updater.dispose();
    });

    it("sends one fixed staging id, the same for every install, over electron-updater's own", async () => {
      mocks.debInstances.length = 0;
      const { updater } = await arm(lab(true), null);
      const native = mocks.debInstances.at(-1)!;
      expect(native.requestHeaders).toEqual(UPDATE_REQUEST_HEADERS);
      expect(UPDATE_REQUEST_HEADERS["x-user-staging-id"]).toBe("00000000-0000-0000-0000-000000000000");
      // electron-updater's own merge (AppUpdater.computeFinalHeaders): the app's headers go over the per-install id.
      const real = (await vi.importActual<typeof import("electron-updater")>("electron-updater")).AppUpdater.prototype as unknown as
        { computeFinalHeaders(this: unknown, headers: Record<string, string>): Record<string, string> };
      const perInstall = "3f2c1b9e-1111-5222-8333-444455556666";
      expect(real.computeFinalHeaders.call(native, { "x-user-staging-id": perInstall })).toEqual({ "x-user-staging-id": "00000000-0000-0000-0000-000000000000" });
      updater.dispose();
    });

    it("continues from the configured page on a computer without pkexec", async () => {
      const { updater, logged } = await arm(lab(true), "/usr/bin/pkexec is missing");
      expect(mocks.debUpdater).not.toHaveBeenCalled();
      expect(updater.state).toMatchObject({ status: "idle", canCheck: true, installMode: "download-page",
        installNote: DEB_DOWNLOAD_PAGE_NOTE });
      expect(logged).toContain("warn the .deb cannot install updates in place: /usr/bin/pkexec is missing");
      expect(logged).toContain(`info updater armed: linux-x64-deb, test channel latest-deb at ${shared}, installs from ${page}, app 0.1.0`);
      updater.dispose();
    });

    it("says why it cannot update when there is neither a prompt nor a page", async () => {
      const { updater } = await arm(lab(false), "/usr/lib/agenc-desktop/install-update is missing");
      expect(mocks.debUpdater).not.toHaveBeenCalled();
      expect(updater.state).toMatchObject({ status: "unavailable", canCheck: false, message: UPDATE_UNAVAILABLE.linuxPrompt });
      updater.dispose();
    });
  });

  it("keeps development builds unavailable without creating a native downloader", async () => {
    const prepareInstall = vi.fn(async () => undefined);
    const recoverInstall = vi.fn(async () => undefined);
    const observed: unknown[] = [];
    const logged: string[] = [];
    const log = { info: (m: string) => logged.push(`info ${m}`), warn: (m: string) => logged.push(`warn ${m}`), error: (m: string) => logged.push(`error ${m}`), debug: () => {}, flush: async () => {} };
    const updater = await createAppUpdater({ installationBlocked: () => null, prepareInstall, recoverInstall, observe: state => observed.push(state), log });
    expect(logged.some(line => line.startsWith("info updater not armed"))).toBe(true);
    expect(updater.state).toMatchObject({ status: "unavailable", currentVersion: "0.1.0", canCheck: false, canDownload: false, canInstall: false, channelKind: null });
    expect(updater.state.message).toContain("installed release build");
    await updater.check();
    await updater.download();
    await updater.install();
    expect(mocks.macUpdater).not.toHaveBeenCalled();
    expect(mocks.appImageUpdater).not.toHaveBeenCalled();
    expect(mocks.nsisUpdater).not.toHaveBeenCalled();
    expect(prepareInstall).not.toHaveBeenCalled();
    expect(recoverInstall).not.toHaveBeenCalled();
    expect(observed).toHaveLength(0);
    updater.dispose();
  });
});

describe("signed channel manifest", () => {
  const digest = Buffer.alloc(64, 3).toString("base64");
  const manifest = `version: 0.1.1\nfiles:\n  - url: AgenC-0.1.1-win-x64.exe\n    sha512: ${digest}\n    size: 10\npath: AgenC-0.1.1-win-x64.exe\nsha512: ${digest}\nreleaseDate: '2026-09-18T20:00:00.000Z'\n`;
  const signature = `${sign(null, manifestSigningMessage("latest.yml", Buffer.from(manifest)), key.privateKey).toString("base64")}\n`;
  const channel: UpdateChannel = { target: "win32-x64", url: "https://updates.example/desktop/", channel: "latest", kind: "release", publicKey, downloadPage: null };
  const served = (files: Record<string, { status?: number; body: string; finalUrl?: string }>) => {
    const requested: string[] = [];
    const fetcher = async (url: string): Promise<FetchedBytes> => {
      requested.push(url);
      const entry = files[url];
      if (entry === undefined) return { status: 404, finalUrl: url, bytes: new Uint8Array(0) };
      return { status: entry.status ?? 200, finalUrl: entry.finalUrl ?? url, bytes: new Uint8Array(Buffer.from(entry.body)) };
    };
    return { fetcher, requested };
  };
  const base = "https://updates.example/desktop/latest.yml";

  it("fetches the channel file and its signature from the feed and returns the parsed release", async () => {
    const { fetcher, requested } = served({ [base]: { body: manifest }, [`${base}.sig`]: { body: signature } });
    await expect(verifySignedChannelManifest(channel, fetcher)).resolves.toMatchObject({ version: "0.1.1", files: [{ url: "AgenC-0.1.1-win-x64.exe", sha512: digest, size: 10 }] });
    expect(requested.sort()).toEqual([base, `${base}.sig`]);
  });

  it("carries the exact signed Debian bytes through a native download event", async () => {
    const debChannel: UpdateChannel = { ...channel, channel: "latest-deb", target: "linux-x64-deb" };
    const name = "AgenC-0.1.1-linux-amd64.deb";
    const file = { url: name, sha512: digest, size: 10 };
    const info = { version: "0.1.1", files: [file] };
    const raw = manifest.replaceAll("AgenC-0.1.1-win-x64.exe", name).replaceAll("\n", "\r\n");
    const fileName = "latest-deb-linux.yml";
    const url = debChannel.url + fileName;
    const sig = sign(null, manifestSigningMessage(fileName, Buffer.from(raw)), key.privateKey).toString("base64");
    const { fetcher } = served({ [url]: { body: raw }, [`${url}.sig`]: { body: sig + "\n" } });
    const downloadEvent = () => ({ ...info, downloadedFile: "/pending/" + name });
    expect(downloadedPackage(downloadEvent())).toBeNull();
    await verifyOfferedUpdate(debChannel, info, "0.1.0", fetcher);
    expect(downloadedPackage(downloadEvent())?.proof).toEqual({
      manifestBase64: Buffer.from(raw).toString("base64"), signatureBase64: sig,
    });
  });

  it("refuses a Windows manifest and signature replayed on the Linux channel", async () => {
    const linux: UpdateChannel = { ...channel, target: "linux-x64" };
    const linuxUrl = "https://updates.example/desktop/latest-linux.yml";
    const { fetcher } = served({ [linuxUrl]: { body: manifest }, [`${linuxUrl}.sig`]: { body: signature } });
    await expect(verifySignedChannelManifest(linux, fetcher)).rejects.toMatchObject({ code: UPDATE_VERIFICATION_ERROR });
    const resigned = `${sign(null, manifestSigningMessage("latest-linux.yml", Buffer.from(manifest)), key.privateKey).toString("base64")}\n`;
    const second = served({ [linuxUrl]: { body: manifest }, [`${linuxUrl}.sig`]: { body: resigned } });
    await expect(verifySignedChannelManifest(linux, second.fetcher)).rejects.toThrow(/does not belong/);
  });

  it.each([
    ["a missing signature", { [base]: { body: manifest } }],
    ["a missing manifest", { [`${base}.sig`]: { body: signature } }],
    ["a tampered manifest", { [base]: { body: manifest.replace("0.1.1", "0.1.2") }, [`${base}.sig`]: { body: signature } }],
    ["a malformed signature", { [base]: { body: manifest }, [`${base}.sig`]: { body: "not base64!" } }],
    ["a redirect off HTTPS", { [base]: { body: manifest, finalUrl: "http://updates.example/desktop/latest.yml" }, [`${base}.sig`]: { body: signature } }],
    ["an oversized manifest", { [base]: { body: `${manifest}${"#".repeat(70_000)}` }, [`${base}.sig`]: { body: signature } }],
    ["a server error", { [base]: { body: manifest, status: 500 }, [`${base}.sig`]: { body: signature } }],
  ])("refuses %s with a verification error", async (_label, files) => {
    const { fetcher } = served(files as Record<string, { status?: number; body: string; finalUrl?: string }>);
    await expect(verifySignedChannelManifest(channel, fetcher)).rejects.toMatchObject({ code: UPDATE_VERIFICATION_ERROR });
  });

  it("accepts plain HTTP for a test channel but never for a release channel", async () => {
    const testChannel: UpdateChannel = { ...channel, kind: "test", url: "http://127.0.0.1:8790/" };
    const local = "http://127.0.0.1:8790/latest.yml";
    const { fetcher } = served({ [local]: { body: manifest }, [`${local}.sig`]: { body: signature } });
    await expect(verifySignedChannelManifest(testChannel, fetcher)).resolves.toMatchObject({ version: "0.1.1" });
    const network = async (url: string): Promise<FetchedBytes> => ({ status: 200, finalUrl: url.replace("https:", "http:"), bytes: new Uint8Array(Buffer.from(url.endsWith(".sig") ? signature : manifest)) });
    await expect(verifySignedChannelManifest(channel, network)).rejects.toMatchObject({ code: UPDATE_VERIFICATION_ERROR });
  });

  it("never lets Chromium's HTTP cache answer for the feed", async () => {
    expect(cacheBustedUrl("https://updates.example/desktop/latest.yml", 1_000_000)).toBe("https://updates.example/desktop/latest.yml?nocache=lfls");
    expect(cacheBustedUrl("http://10.0.2.2:18764/latest.yml.sig", 7)).toBe("http://10.0.2.2:18764/latest.yml.sig?nocache=7");
    const electron = await import("electron");
    const fetchMock = electron.net.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValueOnce({ status: 200, url: "https://updates.example/desktop/latest.yml?nocache=x", body: new Response(new Uint8Array([1, 2, 3])).body });
    const fetched = await fetchWithChromium("https://updates.example/desktop/latest.yml", 65536);
    expect(fetched).toMatchObject({ status: 200, bytes: new Uint8Array([1, 2, 3]) });
    const [url, init] = fetchMock.mock.calls[0] as [string, { headers: Record<string, string>; redirect: string }];
    expect(url).toMatch(/^https:\/\/updates\.example\/desktop\/latest\.yml\?nocache=[0-9a-z]+$/);
    expect(init.headers["Cache-Control"]).toBe("no-cache, no-store");
    expect(init.redirect).toBe("follow");
  });

  it.each([65536, 256])("cancels the stream past %i bytes", async (limit) => {
    const cancel = vi.fn();
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(limit));
        controller.enqueue(new Uint8Array(1));
      },
      cancel,
    });
    vi.mocked((await import("electron")).net.fetch).mockResolvedValueOnce(new Response(body));
    await expect(fetchWithChromium("https://updates.example/latest", limit)).rejects.toMatchObject({ code: UPDATE_VERIFICATION_ERROR });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("reports a fetch failure as a verification error, not a crash", async () => {
    await expect(verifySignedChannelManifest(channel, async () => { throw new Error("offline"); })).rejects.toMatchObject({ code: UPDATE_VERIFICATION_ERROR });
  });
});

describe("channel files fetched for a check", () => {
  const channel: UpdateChannel = { target: "darwin-arm64", url: "https://updates.example/desktop/", channel: "latest-arm64", kind: "release", publicKey, downloadPage: null };
  const base = "https://updates.example/desktop/latest-arm64-mac.yml";
  const fetcherFor = (manifest: number | "offline", signature: number | "offline") => async (url: string): Promise<FetchedBytes> => {
    const status = url.endsWith(".sig") ? signature : manifest;
    if (status === "offline") throw new Error("net::ERR_INTERNET_DISCONNECTED");
    return { status, finalUrl: url, bytes: new Uint8Array(Buffer.from("body")) };
  };

  it("names a missing channel file, an unreachable feed and a missing signature differently", async () => {
    await expect(fetchSignedChannelFiles(channel, fetcherFor(404, 404))).rejects.toMatchObject({ code: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND" });
    for (const [manifest, signature] of [["offline", "offline"], [502, 200], [200, "offline"]] as const) {
      const failure = await fetchSignedChannelFiles(channel, fetcherFor(manifest, signature)).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      expect((failure as { code?: unknown }).code).not.toBe(UPDATE_VERIFICATION_ERROR);
      expect((failure as { code?: unknown }).code).not.toBe("ERR_UPDATER_CHANNEL_FILE_NOT_FOUND");
    }
    await expect(fetchSignedChannelFiles(channel, fetcherFor(200, 404))).rejects.toMatchObject({ code: UPDATE_VERIFICATION_ERROR });
    await expect(fetchSignedChannelFiles(channel, fetcherFor(200, 200))).resolves.toMatchObject({ manifest: { status: 200 }, signature: { status: 200 } });
  });
});

describe("offer decision", () => {
  const digest = Buffer.alloc(64, 5).toString("base64");
  const manifestFor = (version: string) => `version: ${version}\nfiles:\n  - url: AgenC-${version}-win-x64.exe\n    sha512: ${digest}\n    size: 10\n`;
  const offer = (version: string) => ({ version, files: [{ url: `AgenC-${version}-win-x64.exe`, sha512: digest, size: 10 }] });
  const channel: UpdateChannel = { target: "win32-x64", url: "https://updates.example/desktop/", channel: "latest", kind: "release", publicKey, downloadPage: null };
  const feed = (text: string, signature = sign(null, manifestSigningMessage("latest.yml", Buffer.from(text)), key.privateKey).toString("base64")) => async (url: string): Promise<FetchedBytes> => ({
    status: 200, finalUrl: url, bytes: new Uint8Array(Buffer.from(url.endsWith(".sig") ? `${signature}\n` : text)),
  });

  it("checks an equal-version feed before the native updater can report up to date", async () => {
    const unsigned = async (url: string): Promise<FetchedBytes> => ({ status: url.endsWith(".sig") ? 404 : 200, finalUrl: url,
      bytes: new Uint8Array(Buffer.from(url.endsWith(".sig") ? "" : manifestFor("0.1.0"))) });
    const nativeCheck = vi.fn(async () => ({ updateInfo: offer("0.1.0") }));
    await expect(checkSignedNativeFeed(channel, "0.1.0", unsigned, undefined, nativeCheck)).rejects.toMatchObject({ code: UPDATE_VERIFICATION_ERROR });
    expect(nativeCheck).not.toHaveBeenCalled();
    await expect(checkSignedNativeFeed(channel, "0.1.0", feed(manifestFor("0.1.0")), undefined, nativeCheck))
      .resolves.toMatchObject({ updateInfo: { version: "0.1.0" } });
    expect(nativeCheck).toHaveBeenCalledTimes(1);
  });

  it("accepts a release published between the precheck and the native check, and refuses an unsigned change", async () => {
    // First read: signed 0.1.0. Second read (after the native check saw 0.1.1): signed 0.1.1.
    let reads = 0;
    const releasing = async (url: string): Promise<FetchedBytes> => {
      if (!url.endsWith(".sig")) reads += 1;
      return feed(manifestFor(reads <= 1 ? "0.1.0" : "0.1.1"))(url);
    };
    const nativeCheck = vi.fn(async () => ({ updateInfo: offer("0.1.1") }));
    await expect(checkSignedNativeFeed(channel, "0.1.0", releasing, undefined, nativeCheck))
      .resolves.toMatchObject({ updateInfo: { version: "0.1.1" } });
    // If the signed channel still says 0.1.0, the native result is refused.
    await expect(checkSignedNativeFeed(channel, "0.1.0", feed(manifestFor("0.1.0")), undefined, nativeCheck))
      .rejects.toMatchObject({ code: UPDATE_VERIFICATION_ERROR });
  });

  it("keeps a missing channel and an unreachable feed distinct during the native precheck", async () => {
    const nativeCheck = vi.fn(async () => ({ updateInfo: offer("0.1.0") }));
    const missing = async (url: string): Promise<FetchedBytes> => ({ status: 404, finalUrl: url, bytes: new Uint8Array() });
    await expect(checkSignedNativeFeed(channel, "0.1.0", missing, undefined, nativeCheck))
      .rejects.toMatchObject({ code: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND" });
    await expect(checkSignedNativeFeed(channel, "0.1.0", async () => { throw new Error("offline"); }, undefined, nativeCheck))
      .rejects.toThrow(/could not be reached/);
    expect(nativeCheck).not.toHaveBeenCalled();
  });

  it("offers a newer release only when the signed manifest describes it exactly", async () => {
    await expect(verifyOfferedUpdate(channel, offer("0.1.1"), "0.1.0", feed(manifestFor("0.1.1")))).resolves.toMatchObject({ version: "0.1.1" });
    await expect(verifyOfferedUpdate(channel, offer("0.1.2"), "0.1.0", feed(manifestFor("0.1.1")))).rejects.toMatchObject({ code: UPDATE_VERIFICATION_ERROR });
  });

  it("treats a correctly signed release that is not newer as no update, not as a forgery", async () => {
    // A feed rolled back to an earlier signed release must read as up to date.
    await expect(verifyOfferedUpdate(channel, offer("0.1.1"), "0.2.0", feed(manifestFor("0.1.1")))).resolves.toBeNull();
    await expect(verifyOfferedUpdate(channel, offer("0.1.5-test.2"), "0.1.5-test.10", feed(manifestFor("0.1.5-test.2")))).resolves.toBeNull();
  });

  it("still refuses a forged or mismatched offer whatever its version", async () => {
    const forged = feed(manifestFor("0.1.1"), Buffer.alloc(64, 1).toString("base64"));
    await expect(verifyOfferedUpdate(channel, offer("0.1.1"), "0.2.0", forged)).rejects.toMatchObject({ code: UPDATE_VERIFICATION_ERROR });
    await expect(verifyOfferedUpdate(channel, offer("0.1.1"), "0.1.0", forged)).rejects.toMatchObject({ code: UPDATE_VERIFICATION_ERROR });
    await expect(verifyOfferedUpdate(channel, offer("0.1.1"), "0.2.0", feed(manifestFor("0.3.0")))).rejects.toMatchObject({ code: UPDATE_VERIFICATION_ERROR });
  });

  it("remembers the highest verified version across checks and app restarts", async () => {
    const root = await mkdtemp(join(tmpdir(), "agenc-version-store-"));
    try {
      const path = join(root, "highest.json");
      const first = new UpdateVersionStore(path);
      await expect(verifyOfferedUpdate(channel, offer("0.1.8"), "0.1.5", feed(manifestFor("0.1.8")), first)).resolves.toMatchObject({ version: "0.1.8" });
      await expect(first.accept("0.1.7")).resolves.toBe(false);
      const afterRestart = new UpdateVersionStore(path);
      await expect(verifyOfferedUpdate(channel, offer("0.1.6"), "0.1.5", feed(manifestFor("0.1.6")), afterRestart)).resolves.toBeNull();
      await expect(verifyOfferedUpdate(channel, offer("0.1.9"), "0.1.5", feed(manifestFor("0.1.9")), afterRestart)).resolves.toMatchObject({ version: "0.1.9" });
      expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ version: "0.1.9" });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("uses the running version as the floor when the store is missing or corrupt", async () => {
    const root = await mkdtemp(join(tmpdir(), "agenc-version-store-"));
    try {
      const path = join(root, "highest.json");
      const warnings: string[] = [];
      const store = new UpdateVersionStore(path, { warn: message => warnings.push(message) });
      await expect(store.accept("0.1.7", "0.1.8")).resolves.toBe(false);
      expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ version: "0.1.8" });
      await expect(store.accept("0.1.8", "0.1.8")).resolves.toBe(true);
      await writeFile(path, "broken json");
      await expect(store.accept("0.1.8", "0.1.8")).resolves.toBe(true);
      expect(warnings.some(message => message.includes("saved update version"))).toBe(true);
      expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ version: "0.1.8" });
      const unreadable = join(root, "directory-as-store");
      await mkdir(unreadable);
      await expect(new UpdateVersionStore(unreadable, { warn: message => warnings.push(message) }).accept("0.1.9", "0.1.8"))
        .resolves.toBe(true);
      expect(warnings.length).toBeGreaterThanOrEqual(2);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("raises the stored floor after a manual install and accepts a re-signed equal version", async () => {
    const root = await mkdtemp(join(tmpdir(), "agenc-version-store-"));
    try {
      const path = join(root, "highest.json");
      await writeFile(path, '{"version":"0.1.7"}\n');
      const store = new UpdateVersionStore(path);
      await expect(verifyOfferedUpdate(channel, offer("0.1.8"), "0.1.9", feed(manifestFor("0.1.8")), store)).resolves.toBeNull();
      expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ version: "0.1.9" });
      await expect(store.accept("0.1.9", "0.1.9")).resolves.toBe(true);
      await expect(store.accept("0.1.8", "0.1.9")).resolves.toBe(false);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

function ipcFixture() {
  const url = "file:///app/renderer/index.html";
  const frame = { url };
  const webContents = { mainFrame: frame, isDestroyed: () => false };
  const window = { isDestroyed: vi.fn(() => false), webContents };
  const updater = {
    state: { revision: 3, status: "available" },
    check: vi.fn(async () => ({ revision: 4, status: "current" })),
    download: vi.fn(async () => ({ revision: 4, status: "downloaded" })),
    install: vi.fn(async () => ({ revision: 4, status: "installing" })),
    setAutomaticChecks: vi.fn(async (enabled: boolean) => ({ revision: 4, status: "idle", automaticChecks: enabled })),
  };
  let trusted: typeof window | null = window;
  registerAppUpdateIpc(Promise.resolve(updater as unknown as AppUpdateController), trustedShellSender(() => trusted as unknown as BrowserWindow | null, url));
  const invoke = (channel: string, sender: unknown = webContents, senderFrame: unknown = frame, ...args: unknown[]) => {
    const handler = mocks.handlers.get(channel) as ((event: IpcMainInvokeEvent, ...rest: unknown[]) => Promise<unknown>) | undefined;
    if (handler === undefined) throw Error(`Missing updater IPC ${channel}`);
    return handler({ sender, senderFrame } as IpcMainInvokeEvent, ...args);
  };
  return { window, updater, invoke, clearWindow: () => { trusted = null; } };
}

describe("Desktop updater IPC boundary", () => {
  it("exposes snapshot and explicit actions to the trusted main frame", async () => {
    const f = ipcFixture();
    expect(mocks.handlers.size).toBe(5);
    await expect(f.invoke("agenc:appUpdateState")).resolves.toEqual(f.updater.state);
    await expect(f.invoke("agenc:checkForAppUpdates")).resolves.toMatchObject({ status: "current" });
    await expect(f.invoke("agenc:downloadAppUpdate")).resolves.toMatchObject({ status: "downloaded" });
    const installing = f.invoke("agenc:installAppUpdate");
    expect(f.updater.install).toHaveBeenCalledTimes(1);
    await expect(installing).resolves.toMatchObject({ status: "installing" });
    expect(f.updater.check).toHaveBeenCalledTimes(1);
    expect(f.updater.download).toHaveBeenCalledTimes(1);
    expect(f.updater.install).toHaveBeenCalledTimes(1);
  });

  it("lets the trusted main frame switch automatic checks with a boolean only", async () => {
    const f = ipcFixture();
    const channel = "agenc:setAppUpdateAutomaticChecks";
    await expect(f.invoke(channel, f.window.webContents, f.window.webContents.mainFrame, false)).resolves.toMatchObject({ automaticChecks: false });
    expect(f.updater.setAutomaticChecks).toHaveBeenCalledWith(false);
    for (const value of ["false", 0, null, undefined, {}]) {
      await expect(f.invoke(channel, f.window.webContents, f.window.webContents.mainFrame, value)).rejects.toThrow("Invalid update preference");
    }
    await expect(f.invoke(channel, { mainFrame: f.window.webContents.mainFrame }, f.window.webContents.mainFrame, true)).rejects.toThrow("Untrusted update request");
    expect(f.updater.setAutomaticChecks).toHaveBeenCalledTimes(1);
  });

  it.each(["agenc:appUpdateState", "agenc:checkForAppUpdates", "agenc:downloadAppUpdate", "agenc:installAppUpdate", "agenc:setAppUpdateAutomaticChecks"])(
    "rejects another window, a subframe, and destroyed or absent shell for %s", async channel => {
      const f = ipcFixture();
      await expect(f.invoke(channel, { mainFrame: f.window.webContents.mainFrame })).rejects.toThrow("Untrusted update request");
      await expect(f.invoke(channel, f.window.webContents, {})).rejects.toThrow("Untrusted update request");
      await expect(f.invoke(channel, f.window.webContents, null)).rejects.toThrow("Untrusted update request");
      const frame = f.window.webContents.mainFrame;
      const expectedUrl = frame.url;
      frame.url += "?other";
      await expect(f.invoke(channel)).rejects.toThrow("Untrusted update request");
      frame.url = expectedUrl;
      f.window.isDestroyed.mockReturnValue(true);
      await expect(f.invoke(channel)).rejects.toThrow("Untrusted update request");
      f.window.isDestroyed.mockReturnValue(false);
      f.clearWindow();
      await expect(f.invoke(channel)).rejects.toThrow("Untrusted update request");
      expect(f.updater.check).not.toHaveBeenCalled();
      expect(f.updater.download).not.toHaveBeenCalled();
      expect(f.updater.install).not.toHaveBeenCalled();
      expect(f.updater.setAutomaticChecks).not.toHaveBeenCalled();
    },
  );
});
