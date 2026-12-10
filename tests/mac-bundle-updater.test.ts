/**
 * The macOS in-app updater with its system tools faked: the "disk image" is a
 * folder the fake attach copies into the mount point, and Info.plist is a JSON
 * file. Everything else is real: the signed channel file, the SHA-512 check,
 * the staging folder next to the bundle and the records it keeps.
 */
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmod, cp, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { manifestSigningMessage } from "../scripts/desktop-update-signing.mjs";
import { inspectMacBundle, locateBundle, MAC_BUNDLE_UNAVAILABLE, MAC_SYSTEM_TOOLS, removeEmptyStagingRoot, removeTree, stagingRoot, type MacBundleTools } from "../src/main/macBundleInstall.js";
import { MacBundleUpdater, MacUpdateFallback, selectDiskImage, tidyStaging } from "../src/main/macBundleUpdater.js";
import type { RelaunchParameters } from "../src/main/macRelaunch.js";
import type { FetchedBytes, UpdateChannel } from "../src/main/updateChannelFiles.js";
import type { DownloadResponse } from "../src/main/updateDownload.js";
import { parseUpdateManifest, UPDATE_VERIFICATION_ERROR } from "../src/main/updateManifest.js";

const key = generateKeyPairSync("ed25519");
const publicKey = Buffer.from(key.publicKey.export({ format: "der", type: "spki" }).subarray(-32));
const channel: UpdateChannel = { target: "darwin-arm64", url: "http://127.0.0.1:8891/feed/", channel: "latest-arm64", kind: "test",
  publicKey, downloadPage: "http://127.0.0.1:8891/download" };
const IDENTIFIER = "ai.tetsuo.agenc.desktop";
const CDHASH = "1".repeat(40);
const ADHOC = `Signature=adhoc\nCDHash=${CDHASH}\nTeamIdentifier=not set\n`;
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await chmod(join(root, "Applications"), 0o755).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});

async function app(bundle: string, info: { identifier?: string; version: string; executable?: string },
  marks: { signature?: "bad"; quarantine?: boolean } = {}): Promise<void> {
  await mkdir(join(bundle, "Contents", "MacOS"), { recursive: true });
  await writeFile(join(bundle, "Contents", "MacOS", "AgenC"), "#!/bin/sh\n");
  await chmod(join(bundle, "Contents", "MacOS", "AgenC"), 0o755);
  await writeFile(join(bundle, "Contents", "Info.json"), JSON.stringify({ identifier: IDENTIFIER, executable: "AgenC", ...info }));
  await writeFile(join(bundle, "Contents", "signature"), ADHOC);
  if (marks.signature === "bad") await writeFile(join(bundle, "Contents", "signature-bad"), "");
  if (marks.quarantine === true) await writeFile(join(bundle, "Contents", "quarantine"), "");
}

function fakeTools(image: string) {
  const calls: string[] = [];
  const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);
  const tools: MacBundleTools = {
    attach: async (_diskImage, mountPoint) => { calls.push("attach"); await cp(image, mountPoint, { recursive: true }); },
    detach: async (mountPoint) => { calls.push("detach"); await rm(mountPoint, { recursive: true, force: true }); await mkdir(mountPoint); },
    copyBundle: async (source, destination) => { calls.push("copy"); await cp(source, destination, { recursive: true }); },
    signatureDetails: bundle => readFile(join(bundle, "Contents", "signature"), "utf8"),
    verifySignature: async (bundle, requirement) => {
      calls.push("verify");
      if (await exists(join(bundle, "Contents", "signature-bad"))) throw new Error("codesign --verify failed (1): a sealed resource is missing or invalid");
      if (requirement) {
        const details = await tools.signatureDetails(bundle);
        const hash = /^CDHash=(.+)$/m.exec(details)?.[1];
        if (!requirement.includes(`cdhash H"${hash}"`)) throw new Error("code requirement mismatch");
      }
    },
    readInfo: async (bundle) => JSON.parse(await readFile(join(bundle, "Contents", "Info.json"), "utf8")) as { identifier: string; version: string; executable: string },
    hasQuarantine: async (bundle) => exists(join(bundle, "Contents", "quarantine")),
  };
  return { tools, calls };
}

function signedManifest(files: readonly { url: string; bytes: Buffer; size?: number }[], version = "0.2.0") {
  const lines = [`version: ${version}`, "files:"];
  for (const file of files) {
    lines.push(`  - url: ${file.url}`, `    sha512: ${createHash("sha512").update(file.bytes).digest("base64")}`, `    size: ${file.size ?? file.bytes.length}`);
  }
  lines.push(`path: ${files[0]!.url}`, `releaseDate: '2026-09-25T12:00:00.000Z'`, "");
  const text = lines.join("\n");
  return { text, signature: sign(null, manifestSigningMessage("latest-arm64-mac.yml", Buffer.from(text)), key.privateKey).toString("base64") };
}

async function lab(options: {
  image?: { identifier?: string; version?: string; signature?: "bad"; quarantine?: boolean; twoApps?: boolean };
  served?: Buffer; manifestFiles?: readonly { url: string; bytes: Buffer }[]; rollback?: boolean; leaving?: () => void;
} = {}) {
  const root = await mkdtemp(join(tmpdir(), "agenc-mac-updater-"));
  roots.push(root);
  const bundle = join(root, "Applications", "AgenC.app");
  await app(bundle, { version: "0.1.0" });
  const image = join(root, "image");
  await app(join(image, "AgenC.app"), { version: options.image?.version ?? "0.2.0", ...(options.image?.identifier ? { identifier: options.image.identifier } : {}) },
    { ...(options.image?.signature ? { signature: options.image.signature } : {}), ...(options.image?.quarantine ? { quarantine: true } : {}) });
  if (options.image?.twoApps === true) await app(join(image, "Other.app"), { version: "0.2.0" });
  const diskImage = Buffer.from("fake disk image bytes ".repeat(400));
  const manifest = signedManifest(options.manifestFiles ?? [{ url: "AgenC-0.2.0-arm64.dmg", bytes: diskImage }]);
  const feed = `${channel.url}latest-arm64-mac.yml`;
  const fetcher = vi.fn(async (url: string): Promise<FetchedBytes> => ({
    status: 200, finalUrl: url, bytes: new Uint8Array(Buffer.from(url === feed ? manifest.text : url === `${feed}.sig` ? manifest.signature : "")),
  }));
  const served = options.served ?? diskImage;
  const download = vi.fn(async (url: string): Promise<DownloadResponse> => ({
    status: 200, url, headers: { get: () => null },
    body: new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(served)); controller.close(); } }),
  }));
  const { tools, calls } = fakeTools(image);
  const logs: string[] = [];
  const log = { info: (m: string) => logs.push(`info ${m}`), warn: (m: string) => logs.push(`warn ${m}`), error: (m: string) => logs.push(`error ${m}`) };
  const started: RelaunchParameters[] = [];
  const quit = vi.fn();
  const launch = { argv: ["/Applications/AgenC.app/Contents/MacOS/AgenC", "--remote-debugging-pipe", "--user-data-dir=/tmp/profile", "--use-mock-keychain"],
    env: { AGENC_HOME: "/tmp/home", PATH: "/usr/bin:/bin" }, cwd: "/" };
  const startHelper = vi.fn(async (input: { parameters: RelaunchParameters }) => { started.push(input.parameters); return 777; });
  const make = () => new MacBundleUpdater({
    channel, currentVersion: "0.1.0", install: { bundle, executable: "Contents/MacOS/AgenC", identifier: IDENTIFIER }, arch: "arm64",
    fetcher, download, tools, log, launch, pid: 4242, helperRuntime: () => process.execPath,
    inspector: join(root, "bundle-processes"), profile: join(root, "profile"),
    logFile: join(root, "updates.log"), quit, startHelper: startHelper as never,
    ...(options.leaving === undefined ? {} : { leaving: options.leaving }),
    rollback: options.rollback === true ? { failedVersion: "0.2.0", restoredVersion: "0.1.0", reason: "quit before it finished starting", at: "" } : null,
  });
  const updater = make();
  const events: string[] = [];
  for (const name of ["update-available", "update-not-available", "download-progress", "update-downloaded"]) {
    updater.on(name, (info: { version?: string }) => events.push(`${name}${info?.version === undefined ? "" : ` ${info.version}`}`));
  }
  return { root, bundle, image, diskImage, manifest, tools, staging: stagingRoot(bundle), updater, make, events, calls, download, fetcher,
    logs, started, quit, startHelper, launch };
}

const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);

describe("macOS bundle updater", () => {
  it("downloads the signed disk image, stages its app next to the bundle and reports it ready", async () => {
    const f = await lab();
    const attach = vi.spyOn(f.tools, "attach");
    await f.updater.checkForUpdates();
    await f.updater.downloadUpdate();
    expect(f.events.filter(event => event !== "download-progress")).toEqual(["update-available 0.2.0", "update-downloaded 0.2.0"]);
    expect(f.events).toContain("download-progress");
    expect(f.download).toHaveBeenCalledWith("http://127.0.0.1:8891/feed/AgenC-0.2.0-arm64.dmg");
    expect(f.calls).toEqual(["attach", "verify", "copy", "detach", "verify"]);
    const staged = join(f.staging, "staged", "0.2.0", "AgenC.app");
    expect(JSON.parse(await readFile(join(staged, "Contents", "Info.json"), "utf8"))).toMatchObject({ version: "0.2.0" });
    expect(JSON.parse(await readFile(join(f.staging, "staged.json"), "utf8"))).toEqual({ version: "0.2.0" });
    // The disk image is gone once its app is staged; the running copy is untouched.
    const [downloaded] = attach.mock.calls[0]!;
    expect(downloaded.startsWith(f.staging + "/")).toBe(false);
    expect(await exists(downloaded)).toBe(false);
    expect(await exists(join(f.staging, "download"))).toBe(false);
    expect(JSON.parse(await readFile(join(f.bundle, "Contents", "Info.json"), "utf8"))).toMatchObject({ version: "0.1.0" });
    expect(f.logs.some(line => line.includes("SHA-512 and size match the signed manifest"))).toBe(true);
  });

  it("refuses a disk image whose bytes differ from the signed manifest, before mounting anything", async () => {
    const f = await lab({ served: Buffer.from("tampered ".repeat(978)) });
    await f.updater.checkForUpdates();
    await expect(f.updater.downloadUpdate()).rejects.toMatchObject({ code: UPDATE_VERIFICATION_ERROR });
    expect(f.calls).toEqual([]);
    expect(f.events).not.toContain("update-downloaded 0.2.0");
    expect(await exists(join(f.staging, "staged"))).toBe(false);
    expect(await exists(join(f.staging, "download"))).toBe(false);
  });

  it.each([
    ["another app", { identifier: "com.example.other" }, "is com.example.other"],
    ["another version", { version: "0.3.0" }, "not the offered 0.2.0"],
    ["a broken signature", { signature: "bad" as const }, "codesign --verify failed"],
    ["a quarantine attribute", { quarantine: true }, "quarantine"],
    ["two apps", { twoApps: true }, "2 apps"],
  ])("refuses a disk image with %s and always detaches it", async (_label, image, message) => {
    const f = await lab({ image });
    await f.updater.checkForUpdates();
    await expect(f.updater.downloadUpdate()).rejects.toThrow(message);
    expect(f.calls.filter(call => call === "attach")).toHaveLength(1);
    expect(f.calls.filter(call => call === "detach")).toHaveLength(1);
    expect(await exists(join(f.staging, "staged", "0.2.0", "AgenC.app"))).toBe(false);
    expect(await exists(join(f.staging, "staged.json"))).toBe(false);
  });

  it("downloads only a disk image the signed manifest lists for this architecture", async () => {
    // Another architecture's image makes the channel file itself invalid here.
    const other = await lab({ manifestFiles: [{ url: "AgenC-0.2.0-x64.dmg", bytes: Buffer.from("x64") }] });
    await expect(other.updater.checkForUpdates()).rejects.toMatchObject({ code: UPDATE_VERIFICATION_ERROR });
    // A channel that lists only the zip has nothing this updater installs.
    const zipOnly = await lab({ manifestFiles: [{ url: "AgenC-0.2.0-mac-arm64.zip", bytes: Buffer.from("zip") }] });
    await zipOnly.updater.checkForUpdates();
    await expect(zipOnly.updater.downloadUpdate()).rejects.toMatchObject({ code: UPDATE_VERIFICATION_ERROR });
    expect(zipOnly.download).not.toHaveBeenCalled();
    const manifest = parseUpdateManifest(signedManifest([{ url: "AgenC-0.2.0-arm64.zip", bytes: Buffer.from("zip") },
      { url: "AgenC-0.2.0-arm64.dmg", bytes: Buffer.from("dmg") }]).text);
    expect(selectDiskImage(manifest, "arm64")).toMatchObject({ url: "AgenC-0.2.0-arm64.dmg", size: 3 });
    expect(() => selectDiskImage(manifest, "x64")).toThrow(/0 disk images/);
  });

  it("reuses a staged copy that still verifies instead of downloading it again", async () => {
    const f = await lab();
    await f.updater.checkForUpdates();
    await f.updater.downloadUpdate();
    await f.updater.checkForUpdates();
    const ready = vi.fn();
    f.updater.on("update-downloaded", ready);
    f.calls.length = 0;
    await f.updater.downloadUpdate();
    expect(ready).toHaveBeenCalledWith({ version: "0.2.0" });
    expect(f.calls).toEqual(["verify"]);
    expect(f.download).toHaveBeenCalledTimes(1);
    expect(f.logs.some(line => line.includes("reusing the staged 0.2.0"))).toBe(true);
  });

  it.each(["same process", "fresh process"])("replaces a substituted stage with a matching cache record (%s)", async mode => {
    const f = await lab();
    await f.updater.checkForUpdates();
    await f.updater.downloadUpdate();
    const bundle = join(f.staging, "staged", "0.2.0", "AgenC.app");
    const sha512 = parseUpdateManifest(f.manifest.text).files[0]!.sha512;
    const other = ADHOC.replace(CDHASH, "2".repeat(40));
    await writeFile(join(bundle, "Contents", "signature"), other);
    await writeFile(join(f.staging, "staged.json"), JSON.stringify({ bundle, version: "0.2.0", sha512, signature: other }));
    const updater = mode === "same process" ? f.updater : f.make();
    await updater.checkForUpdates();
    await updater.downloadUpdate();
    expect(f.download).toHaveBeenCalledTimes(2);
    expect(await f.tools.signatureDetails(bundle)).toBe(ADHOC);
  });

  it.each(["digest", "size"])("drops the cached pin when the signed %s changes at the same version", async field => {
    const f = await lab();
    await f.updater.checkForUpdates();
    await f.updater.downloadUpdate();
    const file = parseUpdateManifest(f.manifest.text).files[0]!;
    const changed = signedManifest([{ url: file.url, bytes: field === "digest" ? Buffer.alloc(f.diskImage.length) : f.diskImage,
      size: field === "size" ? f.diskImage.length + 1 : f.diskImage.length }]);
    f.fetcher.mockImplementation(async url => ({
      status: 200, finalUrl: url, bytes: Buffer.from(url.endsWith(".sig") ? changed.signature : changed.text),
    }));
    await expect(f.updater.downloadUpdate()).rejects.toMatchObject({ code: UPDATE_VERIFICATION_ERROR });
    expect(f.download).toHaveBeenCalledTimes(2);
    await expect(f.updater.quitAndInstall()).rejects.toThrow("No update is staged");
  });

  it("pins the signing team and exact build of a team-signed image", async () => {
    const f = await lab();
    await writeFile(join(f.image, "AgenC.app", "Contents", "signature"), `CDHash=${CDHASH}\nTeamIdentifier=ABCDE12345\n`);
    await f.updater.checkForUpdates();
    await f.updater.downloadUpdate();
    await f.updater.quitAndInstall();
    const requirement = f.started[0]!.requirement;
    expect(requirement).toContain('anchor apple generic and certificate leaf[subject.OU] = "ABCDE12345"');
    expect(requirement).toContain(`cdhash H"${CDHASH}"`);
  });

  it.each(["Signature=adhoc", `CDHash=${CDHASH}\nTeamIdentifier=not set`])("refuses incomplete signing details", async details => {
    const f = await lab();
    await writeFile(join(f.image, "AgenC.app", "Contents", "signature"), details);
    await f.updater.checkForUpdates();
    await expect(f.updater.downloadUpdate()).rejects.toMatchObject({ code: UPDATE_VERIFICATION_ERROR });
    expect(f.events).not.toContain("update-downloaded 0.2.0");
  });

  it("refuses a different signed copy before announcing the update", async () => {
    const f = await lab();
    const copy = f.tools.copyBundle;
    f.tools.copyBundle = async (source, destination) => {
      await copy(source, destination);
      await writeFile(join(destination, "Contents", "signature"), ADHOC.replace(CDHASH, "2".repeat(40)));
    };
    await f.updater.checkForUpdates();
    await expect(f.updater.downloadUpdate()).rejects.toThrow("code requirement mismatch");
    expect(f.events).not.toContain("update-downloaded 0.2.0");
  });

  it("checks the deep seal again before asking the current app to quit", async () => {
    const f = await lab();
    await f.updater.checkForUpdates();
    await f.updater.downloadUpdate();
    await writeFile(join(f.staging, "staged", "0.2.0", "AgenC.app", "Contents", "signature-bad"), "");
    await expect(f.updater.quitAndInstall()).rejects.toThrow("a sealed resource");
    expect(f.startHelper).not.toHaveBeenCalled();
    expect(f.quit).not.toHaveBeenCalled();
  });

  it("does not try a version that failed to start again, and says why", async () => {
    const f = await lab({ rollback: true });
    await f.updater.checkForUpdates();
    const failure = f.updater.downloadUpdate();
    await expect(failure).rejects.toBeInstanceOf(MacUpdateFallback);
    await expect(failure).rejects.toMatchObject({ userMessage: "AgenC 0.2.0 did not start after the last update, so AgenC 0.1.0 was put back." });
    expect(f.download).not.toHaveBeenCalled();
  });

  it("hands the exact command line and environment to the relaunch helper, then quits", async () => {
    const f = await lab();
    await expect(f.updater.quitAndInstall()).rejects.toThrow("No update is staged");
    await f.updater.checkForUpdates();
    await f.updater.downloadUpdate();
    await f.updater.quitAndInstall();
    expect(f.startHelper).toHaveBeenCalledTimes(1);
    expect(f.started[0]!.requirement).toEqual(`cdhash H"${CDHASH}" and identifier "${IDENTIFIER}" and ` +
      `info[CFBundleIdentifier] = "${IDENTIFIER}" and info[CFBundleShortVersionString] = "0.2.0" and info[CFBundleExecutable] = "AgenC"`);
    expect(f.started[0]).toMatchObject({
      pid: 4242, profile: join(f.root, "profile"), inspector: join(f.root, "bundle-processes"), bundle: f.bundle, staged: join(f.staging, "staged", "0.2.0", "AgenC.app"),
      previous: join(f.staging, "previous", "AgenC.app"), executable: "Contents/MacOS/AgenC",
      argv: ["--user-data-dir=/tmp/profile", "--use-mock-keychain"], env: f.launch.env, cwd: "/",
      fromVersion: "0.1.0", toVersion: "0.2.0", log: join(f.root, "updates.log"),
    });
    expect(f.quit).toHaveBeenCalledTimes(1);
    expect(f.startHelper.mock.invocationCallOrder[0]!).toBeLessThan(f.quit.mock.invocationCallOrder[0]!);
    // The helper waits for programs that leave late, up to 30 seconds.
    expect(f.started[0]!.busyWaitMs).toBe(30_000);
  });

  it("tells Market bridges to leave after the helper runs and before the app quits, and clears an old held record", async () => {
    const leaving = vi.fn();
    const f = await lab({ leaving });
    await f.updater.checkForUpdates();
    await f.updater.downloadUpdate();
    await mkdir(f.staging, { recursive: true });
    await writeFile(join(f.staging, "held.json"), "{}");
    await f.updater.quitAndInstall();
    await expect(stat(join(f.staging, "held.json"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(leaving).toHaveBeenCalledTimes(1);
    expect(f.startHelper.mock.invocationCallOrder[0]!).toBeLessThan(leaving.mock.invocationCallOrder[0]!);
    expect(leaving.mock.invocationCallOrder[0]!).toBeLessThan(f.quit.mock.invocationCallOrder[0]!);
  });

  it("does not tell them when the helper cannot start", async () => {
    const leaving = vi.fn();
    const f = await lab({ leaving });
    await f.updater.checkForUpdates();
    await f.updater.downloadUpdate();
    f.startHelper.mockRejectedValueOnce(new Error("The relaunch helper did not start"));
    await expect(f.updater.quitAndInstall()).rejects.toThrow();
    expect(leaving).not.toHaveBeenCalled();
  });

  it("does not quit when the helper cannot start", async () => {
    const f = await lab();
    await f.updater.checkForUpdates();
    await f.updater.downloadUpdate();
    f.startHelper.mockRejectedValueOnce(new Error("The relaunch helper did not start"));
    await expect(f.updater.quitAndInstall()).rejects.toThrow("did not start");
    expect(f.quit).not.toHaveBeenCalled();
  });

  it("removes bundle folders only inside a staging folder", async () => {
    const f = await lab();
    const leftover = join(f.staging, "previous", "AgenC.app", "Contents", "Resources");
    await mkdir(leftover, { recursive: true });
    // Electron's fs would read this as a folder; /bin/rm removes the file.
    await writeFile(join(leftover, "app.asar"), "archive");
    await removeTree(join(f.staging, "previous"));
    expect(await exists(join(f.staging, "previous"))).toBe(false);
    await expect(removeTree(f.bundle)).rejects.toThrow(/not inside an update staging folder/);
    await expect(removeTree(f.staging)).rejects.toThrow(/not inside an update staging folder/);
    await expect(removeTree("previous")).rejects.toThrow(/not inside an update staging folder/);
    expect(await exists(f.bundle)).toBe(true);
  });

  it("tidies interrupted downloads and staged copies that are not newer", async () => {
    const f = await lab();
    await mkdir(join(f.staging, "download"), { recursive: true });
    await writeFile(join(f.staging, "download", "AgenC-0.2.0-arm64.dmg.partial"), "half");
    await mkdir(join(f.staging, "staged", "0.2.0", "AgenC.app"), { recursive: true });
    await writeFile(join(f.staging, "staged.json"), JSON.stringify({ version: "0.2.0" }));
    await tidyStaging(f.staging, "0.1.0");
    expect(await exists(join(f.staging, "download"))).toBe(false);
    expect(await exists(join(f.staging, "staged", "0.2.0"))).toBe(true);
    await tidyStaging(f.staging, "0.2.0");
    expect(await exists(f.staging)).toBe(false);
  });

  it("removes an empty legacy staging root at startup", async () => {
    const f = await lab();
    await mkdir(f.staging);
    await tidyStaging(f.staging, "0.1.11");
    expect(await exists(f.staging)).toBe(false);
    await expect(tidyStaging(f.staging, "0.1.11")).resolves.toBeUndefined();
  });

  it("keeps a staging root with content owned by an update", async () => {
    const f = await lab();
    await mkdir(f.staging);
    await writeFile(join(f.staging, "swap.json"), "keep");
    await tidyStaging(f.staging, "0.1.11");
    expect(await readdir(f.staging)).toEqual(["swap.json"]);
    expect(await readFile(join(f.staging, "swap.json"), "utf8")).toBe("keep");
  });

  it("never follows a symlinked root during startup cleanup", async () => {
    const f = await lab();
    const target = join(f.root, "keep");
    await mkdir(join(target, "download"), { recursive: true });
    await symlink(target, f.staging);
    await tidyStaging(f.staging + "/", "0.1.11");
    expect((await lstat(f.staging)).isSymbolicLink()).toBe(true);
    expect(await readdir(target)).toEqual(["download"]);
  });

  it("only removes empty staging roots, never links or other folders", async () => {
    const f = await lab();
    await mkdir(f.staging);
    await writeFile(join(f.staging, "keep"), "keep");
    await removeEmptyStagingRoot(f.staging);
    expect(await readFile(join(f.staging, "keep"), "utf8")).toBe("keep");
    await rm(join(f.staging, "keep"));
    await removeEmptyStagingRoot(f.staging);
    expect(await exists(f.staging)).toBe(false);
    await expect(removeEmptyStagingRoot(f.staging)).resolves.toBeUndefined();
    const target = join(f.root, "empty");
    await mkdir(target);
    await symlink(target, f.staging);
    await removeEmptyStagingRoot(f.staging + "/");
    expect((await lstat(f.staging)).isSymbolicLink()).toBe(true);
    expect(await readdir(target)).toEqual([]);
    await expect(removeEmptyStagingRoot(target)).rejects.toThrow(/not an update staging folder/);
    await expect(removeEmptyStagingRoot(".AgenC-update.noindex")).rejects.toThrow(/not an update staging folder/);
  });
});

describe("whether a macOS copy can replace itself", () => {
  const tools = { readInfo: async (bundle: string) => JSON.parse(await readFile(join(bundle, "Contents", "Info.json"), "utf8")) as never };

  it.skipIf(process.platform !== "darwin").each(["xml1", "binary1"])("reads a real %s plist through the system tool", async format => {
    const root = await mkdtemp(join(tmpdir(), "agenc-mac-plist-"));
    roots.push(root);
    const bundle = join(root, "Applications", "AgenC.app");
    await app(bundle, { version: "0.1.9" });
    const plist = join(bundle, "Contents", "Info.plist");
    await writeFile(plist, JSON.stringify({ CFBundleIdentifier: IDENTIFIER, CFBundleExecutable: "AgenC", CFBundleShortVersionString: "0.1.9" }));
    execFileSync("/usr/bin/plutil", ["-convert", format, plist]);
    expect(await MAC_SYSTEM_TOOLS.readInfo(bundle)).toEqual({ identifier: IDENTIFIER, executable: "AgenC", version: "0.1.9" });
    expect(await inspectMacBundle(join(bundle, "Contents", "MacOS", "AgenC"), MAC_SYSTEM_TOOLS)).toEqual({
      install: { bundle, executable: "Contents/MacOS/AgenC", identifier: IDENTIFIER },
    });
  });

  it("finds the bundle of the running executable", () => {
    expect(locateBundle("/Applications/AgenC.app/Contents/MacOS/AgenC")).toEqual({ bundle: "/Applications/AgenC.app", executable: "Contents/MacOS/AgenC" });
    expect(locateBundle("/usr/local/bin/agenc")).toBeNull();
    expect(locateBundle("/tmp/AgenC/Contents/MacOS/AgenC")).toBeNull();
    expect(stagingRoot("/Users/me/Applications/AgenC.app")).toBe("/Users/me/Applications/.AgenC-update.noindex");
  });

  it("accepts a bundle in a folder this user may change", async () => {
    const root = await mkdtemp(join(tmpdir(), "agenc-mac-inspect-"));
    roots.push(root);
    const bundle = join(root, "Applications", "AgenC.app");
    await app(bundle, { version: "0.1.0" });
    expect(await inspectMacBundle(join(bundle, "Contents", "MacOS", "AgenC"), tools)).toEqual({
      install: { bundle, executable: "Contents/MacOS/AgenC", identifier: IDENTIFIER },
    });
  });

  it("refuses a translocated copy and one whose executable is not the bundle's", async () => {
    const root = await mkdtemp(join(tmpdir(), "agenc-mac-inspect-"));
    roots.push(root);
    const translocated = join(root, "AppTranslocation", "1234", "d", "AgenC.app");
    await app(translocated, { version: "0.1.0" });
    expect(await inspectMacBundle(join(translocated, "Contents", "MacOS", "AgenC"), tools)).toMatchObject({ reason: MAC_BUNDLE_UNAVAILABLE.translocated });
    const renamed = join(root, "Applications", "AgenC.app");
    await app(renamed, { version: "0.1.0", executable: "Other" });
    expect(await inspectMacBundle(join(renamed, "Contents", "MacOS", "AgenC"), tools)).toMatchObject({ reason: MAC_BUNDLE_UNAVAILABLE.notBundle });
  });

  it.skipIf(process.getuid?.() === 0)("refuses a bundle in a folder this user cannot change", async () => {
    const root = await mkdtemp(join(tmpdir(), "agenc-mac-inspect-"));
    roots.push(root);
    const bundle = join(root, "Applications", "AgenC.app");
    await app(bundle, { version: "0.1.0" });
    await chmod(join(root, "Applications"), 0o555);
    expect(await inspectMacBundle(join(bundle, "Contents", "MacOS", "AgenC"), tools)).toMatchObject({ reason: MAC_BUNDLE_UNAVAILABLE.notWritable });
    const emDash = String.fromCodePoint(0x2014);
    for (const reason of Object.values(MAC_BUNDLE_UNAVAILABLE)) expect(reason).not.toContain(emDash);
  });
});
