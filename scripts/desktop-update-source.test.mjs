import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  DESKTOP_UPDATE_TARGETS,
  RELEASE_FEED_URL,
  SIGNING_KEY_PLACEHOLDER,
  channelFileName,
  desktopUpdatePublishOptions,
  isLocalTestHost,
  stageDesktopUpdateSource,
  stagedUpdateSummary,
  validateDesktopUpdateSource,
} from "./desktop-update-source.mjs";
import {
  buildHostSupports,
  buildUpdateArtifacts,
  parseUpdateBuildArguments,
  signingKeyEnvironmentRefusal,
  updateArtifactBuildConfig,
} from "./build-update-artifacts.mjs";
import { generateSigningKey } from "./desktop-update-signing.mjs";

const signingKey = generateSigningKey();
const CHANNELS = { "darwin-arm64": "latest-arm64", "darwin-x64": "latest-x64", "linux-x64": "latest", "linux-x64-deb": "latest-deb", "win32-x64": "latest" };

const disabled = () => ({
  schemaVersion: 2,
  kind: "release",
  signingPublicKey: null,
  feeds: Object.fromEntries(DESKTOP_UPDATE_TARGETS.map((target) => [target, null])),
});
const configured = (kind = "release", url = "https://updates.example.test/desktop/") => ({
  schemaVersion: 2,
  kind,
  signingPublicKey: signingKey.publicKeyBase64,
  feeds: Object.fromEntries(DESKTOP_UPDATE_TARGETS.map((target) => [target, { url, channel: CHANNELS[target] }])),
});

async function fixture(context) {
  const root = await mkdtemp(join(tmpdir(), "agenc-update-config-test-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "packaging"));
  await writeFile(join(root, "package.json"), JSON.stringify({ version: "0.1.1" }));
  return root;
}

// The public half of the release key created on 2026-09-23 in the release
// Mac's login Keychain (service agenc-desktop-update-signing, account release).
const RELEASE_PUBLIC_KEY = "iz6rRr0+XTwJoj7fWkrYhuU1+lsueMK71nDzmBttloM=";

test("the checked-in feeds point every target at the GitHub release directory, signed by the release key", async () => {
  const source = JSON.parse(await readFile(new URL("../packaging/desktop-update-source.json", import.meta.url), "utf8"));
  assert.equal(RELEASE_FEED_URL, "https://github.com/tetsuo-ai/agenc-desktop-releases/releases/latest/download/");
  assert.equal(source.signingPublicKey, RELEASE_PUBLIC_KEY);
  assert.notEqual(source.signingPublicKey, SIGNING_KEY_PLACEHOLDER);
  assert.equal(Buffer.from(source.signingPublicKey, "base64").length, 32);
  const validated = validateDesktopUpdateSource(source);
  assert.equal(validated.kind, "release");
  for (const target of DESKTOP_UPDATE_TARGETS) {
    assert.equal(validated.feeds[target].url, RELEASE_FEED_URL);
    assert.equal(validated.feeds[target].channel, CHANNELS[target]);
  }
  // Owner decision: macOS has no Developer ID, so Squirrel.Mac cannot replace
  // the app. It checks the signed feed and sends people to agenc.ag instead.
  for (const target of ["darwin-arm64", "darwin-x64"]) {
    assert.equal(validated.feeds[target].downloadPage, "https://agenc.ag/core?platform=mac");
    assert.equal(desktopUpdatePublishOptions(validated, target), null);
  }
  for (const target of ["linux-x64", "linux-x64-deb", "win32-x64"]) {
    assert.equal(validated.feeds[target].downloadPage, undefined);
    assert.equal(desktopUpdatePublishOptions(validated, target).channel, CHANNELS[target]);
  }
  // The .deb installs in the app; without an administrator prompt it continues from the Linux page.
  assert.equal(validated.feeds["linux-x64-deb"].fallbackPage, "https://agenc.ag/core?platform=linux");
  for (const target of ["darwin-arm64", "darwin-x64", "linux-x64", "win32-x64"]) assert.equal(validated.feeds[target].fallbackPage, undefined);
  assert.deepEqual([...new Set(DESKTOP_UPDATE_TARGETS.map((target) => channelFileName(target, CHANNELS[target])))],
    ["latest-arm64-mac.yml", "latest-x64-mac.yml", "latest-linux.yml", "latest-deb-linux.yml", "latest.yml"]);
});

test("packaging stops at the placeholder before any app resource is written", async (context) => {
  const root = await fixture(context);
  await writeFile(join(root, "packaging", "desktop-update-source.json"), JSON.stringify({ ...configured(), signingPublicKey: SIGNING_KEY_PLACEHOLDER }));
  const resourcesDirectory = join(root, "Resources");
  await assert.rejects(stageDesktopUpdateSource({ projectRoot: root, resourcesDirectory, target: "darwin-arm64" }), /placeholder/);
  await assert.rejects(readFile(join(resourcesDirectory, "desktop-update-source.json")), { code: "ENOENT" });
  // A test channel with the placeholder is refused too.
  assert.throws(() => validateDesktopUpdateSource({ ...configured("test", "http://127.0.0.1:8890/"), signingPublicKey: SIGNING_KEY_PLACEHOLDER }), /placeholder/);
});

test("names one channel file per target and keeps them apart on a shared directory", () => {
  assert.equal(channelFileName("darwin-arm64", "latest-arm64"), "latest-arm64-mac.yml");
  assert.equal(channelFileName("darwin-x64", "latest-x64"), "latest-x64-mac.yml");
  assert.equal(channelFileName("linux-x64", "latest"), "latest-linux.yml");
  assert.equal(channelFileName("linux-x64-deb", "latest-deb"), "latest-deb-linux.yml");
  assert.equal(channelFileName("win32-x64", "latest"), "latest.yml");
  assert.throws(() => channelFileName("win32-x64", "Latest"));
  assert.throws(() => channelFileName("linux-arm64", "latest"));
  const actual = validateDesktopUpdateSource(configured());
  assert.deepEqual(actual.feeds["darwin-x64"], { url: "https://updates.example.test/desktop/", channel: "latest-x64" });
  const clash = configured();
  clash.feeds["darwin-x64"].channel = "latest-arm64";
  assert.throws(() => validateDesktopUpdateSource(clash), /distinct channel file/);
  // The AppImage and the .deb live in one release directory, so they need different channels.
  const linuxClash = configured();
  linuxClash.feeds["linux-x64-deb"].channel = "latest";
  assert.throws(() => validateDesktopUpdateSource(linuxClash), /distinct channel file/);
});

test("a feed may name a fallback page: the target installs in the app, and continues from the page only when it cannot", () => {
  const source = configured();
  source.feeds["linux-x64-deb"].fallbackPage = "https://agenc.ag/core?platform=linux";
  const validated = validateDesktopUpdateSource(source);
  assert.deepEqual(validated.feeds["linux-x64-deb"], {
    url: "https://updates.example.test/desktop/", channel: "latest-deb", fallbackPage: "https://agenc.ag/core?platform=linux",
  });
  // Still an in-app target: electron-builder writes its channel file.
  assert.deepEqual(desktopUpdatePublishOptions(validated, "linux-x64-deb"), {
    provider: "generic", url: "https://updates.example.test/desktop/", channel: "latest-deb", useMultipleRangeRequest: false,
  });
  const lab = configured("test", "http://127.0.0.1:8890/");
  lab.feeds["linux-x64-deb"].fallbackPage = "http://127.0.0.1:8890/download";
  assert.equal(validateDesktopUpdateSource(lab).feeds["linux-x64-deb"].fallbackPage, "http://127.0.0.1:8890/download");
  for (const page of ["http://agenc.ag/core", "https://user:secret@agenc.ag/core", "https://agenc.ag/core#secret", "javascript:alert(1)", "", 42, null]) {
    const bad = configured();
    bad.feeds["linux-x64-deb"].fallbackPage = page;
    assert.throws(() => validateDesktopUpdateSource(bad), (error) =>
      error instanceof Error && error.message.includes("fallback page") && !error.message.includes("secret"));
  }
});

test("normalizes credential-free HTTPS directories and defaults the channel", () => {
  const source = configured();
  source.feeds["darwin-arm64"] = { url: "https://updates.example.test/mac/arm64" };
  const actual = validateDesktopUpdateSource(source);
  assert.deepEqual(actual.feeds["darwin-arm64"], { url: "https://updates.example.test/mac/arm64/", channel: "latest" });
  assert.equal(desktopUpdatePublishOptions(disabled(), "darwin-arm64"), null);
  assert.deepEqual(desktopUpdatePublishOptions(actual, "win32-x64"), {
    provider: "generic", channel: "latest", url: "https://updates.example.test/desktop/", useMultipleRangeRequest: false,
  });
});

test("test channels may use plain HTTP on loopback or private addresses only", () => {
  assert.equal(isLocalTestHost("127.0.0.1"), true);
  assert.equal(isLocalTestHost("10.0.2.2"), true);
  assert.equal(isLocalTestHost("192.168.1.218"), true);
  assert.equal(isLocalTestHost("localhost"), true);
  assert.equal(isLocalTestHost("8.8.8.8"), false);
  assert.equal(isLocalTestHost("updates.example.test"), false);
  const local = validateDesktopUpdateSource(configured("test", "http://10.0.2.2:18764/feed"));
  assert.equal(local.feeds["win32-x64"].url, "http://10.0.2.2:18764/feed/");
  assert.throws(() => validateDesktopUpdateSource(configured("release", "http://10.0.2.2:18764/feed")), /credential-free HTTPS/);
  assert.throws(() => validateDesktopUpdateSource(configured("test", "http://updates.example.test/feed")), /loopback or private/);
});

test("a feed may name a download page: the target checks the feed and installs from that page", () => {
  const source = configured();
  source.feeds["darwin-arm64"].downloadPage = "https://agenc.ag/core?platform=mac";
  const validated = validateDesktopUpdateSource(source);
  assert.deepEqual(validated.feeds["darwin-arm64"], {
    url: "https://updates.example.test/desktop/", channel: "latest-arm64", downloadPage: "https://agenc.ag/core?platform=mac",
  });
  assert.equal(desktopUpdatePublishOptions(validated, "darwin-arm64"), null);
  assert.deepEqual(desktopUpdatePublishOptions(validated, "darwin-x64"), {
    provider: "generic", url: "https://updates.example.test/desktop/", channel: "latest-x64", useMultipleRangeRequest: false,
  });
  const lab = configured("test", "http://127.0.0.1:8890/");
  lab.feeds["darwin-arm64"].downloadPage = "http://127.0.0.1:8890/download-page";
  assert.equal(validateDesktopUpdateSource(lab).feeds["darwin-arm64"].downloadPage, "http://127.0.0.1:8890/download-page");
  for (const page of ["http://agenc.ag/core", "https://user:secret@agenc.ag/core", "https://agenc.ag/core#secret", "javascript:alert(1)",
    "file:///tmp/page.html", " https://agenc.ag/core", "https://agenc.ag/co re", "", 42, null]) {
    const bad = configured();
    bad.feeds["darwin-arm64"].downloadPage = page;
    assert.throws(() => validateDesktopUpdateSource(bad), (error) =>
      error instanceof Error && error.message.includes("download page") && !error.message.includes("secret"));
  }
  const labOnRelease = configured("release");
  labOnRelease.feeds["darwin-arm64"].downloadPage = "http://127.0.0.1:8890/download-page";
  assert.throws(() => validateDesktopUpdateSource(labOnRelease), /download page/);
});

test("rejects unsafe URLs without reflecting possible secrets into errors", () => {
  for (const url of [
    "http://updates.example.test/", "file:///tmp/release/", "https://user:secret@updates.example.test/",
    "https://updates.example.test/?token=secret", "https://updates.example.test/#secret",
    "https://updates.example.test/?", "https://updates.example.test/#", " https://updates.example.test/",
    "https://updates.example.test/\n", "https:\\updates.example.test/", "not a URL", "", 42, undefined,
  ]) {
    const source = configured();
    source.feeds["darwin-arm64"] = { url, channel: "latest-arm64" };
    assert.throws(() => validateDesktopUpdateSource(source), (error) =>
      error instanceof Error && error.message.includes("credential-free HTTPS") && !error.message.includes("secret"));
  }
});

test("rejects unknown schema keys, kinds, targets, channel names and missing signing keys", () => {
  for (const source of [
    null, [], {}, { ...disabled(), schemaVersion: 1 }, { ...disabled(), kind: "beta" },
    { ...disabled(), token: "secret" }, { ...disabled(), feeds: [] },
    { ...disabled(), feeds: { "darwin-arm64": null } },
    { ...disabled(), feeds: { ...disabled().feeds, "linux-arm64": null } },
    { ...configured(), feeds: { ...configured().feeds, "darwin-arm64": "https://updates.example.test/" } },
    { ...configured(), feeds: { ...configured().feeds, "darwin-arm64": { url: "https://updates.example.test/", channel: "Bad Channel" } } },
    { ...configured(), feeds: { ...configured().feeds, "darwin-arm64": { url: "https://updates.example.test/", extra: 1 } } },
    { ...configured(), signingPublicKey: null },
    { ...configured(), signingPublicKey: "not base64!" },
    { ...configured(), signingPublicKey: Buffer.alloc(16, 1).toString("base64") },
  ]) assert.throws(() => validateDesktopUpdateSource(source));
  assert.throws(() => desktopUpdatePublishOptions(disabled(), "darwin-universal"));
});

test("stages the exact feed configuration and optional updater YAML into Resources", async (context) => {
  const root = await fixture(context);
  const sourcePath = join(root, "packaging", "desktop-update-source.json");
  const resourcesDirectory = join(root, "AgenC.app", "Contents", "Resources");
  await writeFile(sourcePath, JSON.stringify(configured()));
  await stageDesktopUpdateSource({ projectRoot: root, resourcesDirectory, target: "darwin-arm64" });
  assert.deepEqual(JSON.parse(await readFile(join(resourcesDirectory, "desktop-update-source.json"), "utf8")), configured());
  assert.deepEqual(JSON.parse(await readFile(join(resourcesDirectory, "app-update.yml"), "utf8")), {
    provider: "generic", url: "https://updates.example.test/desktop/", channel: "latest-arm64", useMultipleRangeRequest: false,
    updaterCacheDirName: "agenc-desktop-updater",
  });
  await stageDesktopUpdateSource({ projectRoot: root, resourcesDirectory: join(root, "win", "resources"), target: "win32-x64" });
  assert.deepEqual(JSON.parse(await readFile(join(root, "win", "resources", "app-update.yml"), "utf8")), {
    provider: "generic", url: "https://updates.example.test/desktop/", channel: "latest", useMultipleRangeRequest: false,
    updaterCacheDirName: "agenc-desktop-updater",
  });
  await writeFile(sourcePath, JSON.stringify(disabled()));
  await stageDesktopUpdateSource({ projectRoot: root, resourcesDirectory, target: "darwin-arm64" });
  await assert.rejects(readFile(join(resourcesDirectory, "app-update.yml")), { code: "ENOENT" });
  assert.deepEqual(JSON.parse(await readFile(join(resourcesDirectory, "desktop-update-source.json"), "utf8")), disabled());
});

test("linux-x64 stages the deb marker whenever the deb feed is configured, independently of the AppImage feed", async (context) => {
  const root = await fixture(context);
  for (const appImageEnabled of [true, false]) {
    const source = configured();
    if (!appImageEnabled) source.feeds["linux-x64"] = null;
    await writeFile(join(root, "packaging", "desktop-update-source.json"), JSON.stringify(source));
    const resourcesDirectory = join(root, String(appImageEnabled), "resources");
    const keyFile = join(resourcesDirectory, "desktop-update-source.json");
    await mkdir(resourcesDirectory, { recursive: true });
    await writeFile(keyFile, "{}");
    await chmod(keyFile, 0o666);
    await stageDesktopUpdateSource({ projectRoot: root, resourcesDirectory, target: "linux-x64" });
    if (process.platform !== "win32") assert.equal((await stat(keyFile)).mode & 0o777, 0o644);
    assert.deepEqual(JSON.parse(await readFile(keyFile, "utf8")).signingPublicKey, source.signingPublicKey);
    assert.equal(await readFile(join(resourcesDirectory, "package-type"), "utf8"), "deb");
  }
});

test("linux-x64 omits the marker and removes a stale one when the deb feed is disabled", async (context) => {
  const root = await fixture(context);
  const source = configured();
  source.feeds["linux-x64-deb"] = null;
  await writeFile(join(root, "packaging", "desktop-update-source.json"), JSON.stringify(source));
  const resourcesDirectory = join(root, "resources");
  const marker = join(resourcesDirectory, "package-type");
  await stageDesktopUpdateSource({ projectRoot: root, resourcesDirectory, target: "linux-x64" });
  await assert.rejects(readFile(marker), { code: "ENOENT" });
  await writeFile(marker, "deb");
  await stageDesktopUpdateSource({ projectRoot: root, resourcesDirectory, target: "linux-x64" });
  await assert.rejects(readFile(marker), { code: "ENOENT" });
});

test("other staging targets never retain a deb marker, even with the deb feed configured", async (context) => {
  const root = await fixture(context);
  await writeFile(join(root, "packaging", "desktop-update-source.json"), JSON.stringify(configured()));
  for (const target of DESKTOP_UPDATE_TARGETS.filter((target) => target !== "linux-x64")) {
    const resourcesDirectory = join(root, target, "resources");
    const marker = join(resourcesDirectory, "package-type");
    await stageDesktopUpdateSource({ projectRoot: root, resourcesDirectory, target });
    await assert.rejects(readFile(marker), { code: "ENOENT" }, target);
    await writeFile(marker, "deb");
    await stageDesktopUpdateSource({ projectRoot: root, resourcesDirectory, target });
    await assert.rejects(readFile(marker), { code: "ENOENT" }, target);
  }
});

test("a download-page target is staged with its page, no updater YAML, and a summary that does not say disabled", async (context) => {
  const root = await fixture(context);
  const source = configured();
  source.feeds["darwin-arm64"].downloadPage = "https://agenc.ag/core?platform=mac";
  await writeFile(join(root, "packaging", "desktop-update-source.json"), JSON.stringify(source));
  const resourcesDirectory = join(root, "AgenC.app", "Contents", "Resources");
  await mkdir(resourcesDirectory, { recursive: true });
  await writeFile(join(resourcesDirectory, "app-update.yml"), "stale");
  const staged = await stageDesktopUpdateSource({ projectRoot: root, resourcesDirectory, target: "darwin-arm64" });
  assert.equal(JSON.parse(await readFile(join(resourcesDirectory, "desktop-update-source.json"), "utf8"))
    .feeds["darwin-arm64"].downloadPage, "https://agenc.ag/core?platform=mac");
  await assert.rejects(readFile(join(resourcesDirectory, "app-update.yml")), { code: "ENOENT" });
  assert.equal(staged.summary, "release channel latest-arm64; installs from https://agenc.ag/core?platform=mac");
  const inApp = await stageDesktopUpdateSource({ projectRoot: root, resourcesDirectory: join(root, "win", "resources"), target: "win32-x64" });
  assert.equal(inApp.summary, "release channel latest");
  await writeFile(join(root, "packaging", "desktop-update-source.json"), JSON.stringify(disabled()));
  const off = await stageDesktopUpdateSource({ projectRoot: root, resourcesDirectory, target: "darwin-arm64" });
  assert.equal(off.summary, "no feed configured; updates disabled");
});

test("the packaging hook prints the staged summary", async () => {
  const hook = await readFile(new URL("./electron-builder-after-pack.cjs", import.meta.url), "utf8");
  assert.match(hook, /console\.log\(`\[desktop-update\] \$\{target\}: \$\{updateChannel\.summary\}`\)/u);
});

test("invalid release configuration fails before any app resource is written", async (context) => {
  const root = await fixture(context);
  await writeFile(join(root, "packaging", "desktop-update-source.json"), JSON.stringify({ ...disabled(), schemaVersion: 8 }));
  const resourcesDirectory = join(root, "Resources");
  await assert.rejects(stageDesktopUpdateSource({ projectRoot: root, resourcesDirectory, target: "darwin-arm64" }));
  await assert.rejects(readFile(join(resourcesDirectory, "desktop-update-source.json")), { code: "ENOENT" });
});

test("build command selects only supported architectures without path overrides", () => {
  assert.deepEqual(parseUpdateBuildArguments(["--platform", "darwin"]), ["darwin-arm64", "darwin-x64"]);
  assert.deepEqual(parseUpdateBuildArguments(["--platform", "darwin", "--arch", "arm64"]), ["darwin-arm64"]);
  // The .deb comes out of the linux-x64 build; it is never built on its own.
  assert.deepEqual(parseUpdateBuildArguments(["--platform", "linux"]), ["linux-x64"]);
  assert.deepEqual(parseUpdateBuildArguments(["--platform", "linux", "--arch", "x64"]), ["linux-x64"]);
  assert.deepEqual(parseUpdateBuildArguments(["--platform", "win32"]), ["win32-x64"]);
  for (const args of [[], ["--platform"], ["--platform", "freebsd"], ["--platform", "linux", "--arch", "arm64"],
    ["--platform", "win32", "--arch", "arm64"], ["--platform", "darwin", "--platform", "linux"], ["--platform", "darwin", "--output", "/tmp"]]) {
    assert.throws(() => parseUpdateBuildArguments(args));
  }
});

test("each target gets isolated output and explicit disabled or public generic publish config", () => {
  const root = resolve("/tmp/agenc-update-test-project");
  const arm = updateArtifactBuildConfig(root, configured(), "darwin-arm64");
  const win = updateArtifactBuildConfig(root, configured(), "win32-x64");
  assert.equal(arm.directories.output, resolve(root, "dist", "updates", "darwin-arm64"));
  assert.equal(win.directories.output, resolve(root, "dist", "updates", "win32-x64"));
  assert.deepEqual(arm.publish, { provider: "generic", url: "https://updates.example.test/desktop/", channel: "latest-arm64", useMultipleRangeRequest: false });
  assert.deepEqual(win.publish, { provider: "generic", url: "https://updates.example.test/desktop/", channel: "latest", useMultipleRangeRequest: false });
  assert.equal(updateArtifactBuildConfig(root, disabled(), "linux-x64").publish, null);
  // The deb publishes to its own channel, so latest-linux.yml keeps only the AppImage.
  assert.deepEqual(updateArtifactBuildConfig(root, configured(), "linux-x64").deb, {
    publish: { provider: "generic", url: "https://updates.example.test/desktop/", channel: "latest-deb", useMultipleRangeRequest: false },
  });
  const debOff = configured();
  debOff.feeds["linux-x64-deb"] = null;
  assert.deepEqual(updateArtifactBuildConfig(root, debOff, "linux-x64").deb, { publish: null });
  assert.deepEqual(updateArtifactBuildConfig(root, disabled(), "linux-x64").deb, { publish: null });
  assert.equal(Object.hasOwn(arm, "deb") || Object.hasOwn(win, "deb"), false);
});

test("one Linux build writes the AppImage's and the deb's channel files, each listing only its own package", async (context) => {
  // Like electron-builder 25: each package joins the channel file of the publish
  // configuration that applies to it (its own target's first, then the build's).
  const linuxBuilder = (suffix = "") => ({
    Platform: { LINUX: { createTarget: (targets, arch) => ({ platform: "linux", targets, arch }) } },
    Arch: { arm64: "arm64", x64: "x64" },
    calls: [],
    async build(options) {
      this.calls.push(options);
      const { config } = options;
      const output = config.directories.output;
      await mkdir(output, { recursive: true });
      const channels = new Map();
      for (const [file, publish] of [[`AgenC-0.1.1-linux-x86_64${suffix}.AppImage`, config.publish],
        [`AgenC-0.1.1-linux-amd64${suffix}.deb`, config.deb?.publish === undefined ? config.publish : config.deb.publish]]) {
        const bytes = Buffer.from(`bytes of ${file}`);
        await writeFile(join(output, file), bytes);
        if (publish === null) continue;
        const channelFile = `${publish.channel}-linux.yml`;
        channels.set(channelFile, `${channels.get(channelFile) ?? ""}  - url: ${file}\n    sha512: ${createHash("sha512").update(bytes).digest("base64")}\n    size: ${bytes.length}\n`);
      }
      for (const [file, entries] of channels) await writeFile(join(output, file), `version: 0.1.1\nfiles:\n${entries}`);
      return [];
    },
  });
  const root = await fixture(context);
  const builder = linuxBuilder();
  const results = await buildUpdateArtifacts({ projectRoot: root, targets: ["linux-x64"], builder, source: configured() });
  assert.equal(builder.calls.length, 1, "the deb and the AppImage come out of one build");
  assert.deepEqual(builder.calls[0].targets, { platform: "linux", targets: ["AppImage", "deb"], arch: "x64" });
  assert.deepEqual(results.map(({ target, manifest }) => ({ target, manifest })), [
    { target: "linux-x64", manifest: join(root, "dist", "updates", "linux-x64", "latest-linux.yml") },
    { target: "linux-x64-deb", manifest: join(root, "dist", "updates", "linux-x64", "latest-deb-linux.yml") },
  ]);
  const appImage = await readFile(results[0].manifest, "utf8");
  assert.match(appImage, /AgenC-0\.1\.1-linux-x86_64\.AppImage/);
  assert.doesNotMatch(appImage, /\.deb/);
  const deb = await readFile(results[1].manifest, "utf8");
  assert.match(deb, /AgenC-0\.1\.1-linux-amd64\.deb/);
  assert.doesNotMatch(deb, /AppImage/);
  // Local names must never be accepted as release artifacts, or vice versa.
  const local = { projectRoot: await fixture(context), targets: ["linux-x64"], source: configured() };
  const builds = await buildUpdateArtifacts({ ...local, builder: linuxBuilder("-test"), localTest: true });
  assert.equal(builds.length, 2);
  const { validateLinuxTestManifest, validateReleaseManifest } = await import("./desktop-update-signing.mjs");
  for (const { manifest } of builds) {
    const data = await readFile(manifest);
    await assert.rejects(validateReleaseManifest(manifest, data, "0.1.1"), /does not belong/);
    const changed = Buffer.from(data.toString().replace(/sha512: .+/, "sha512: wrong"));
    await assert.rejects(validateLinuxTestManifest(manifest, changed, "0.1.1"), /SHA-512/);
  }
  await assert.rejects(buildUpdateArtifacts({ ...local, builder: linuxBuilder("-test") }), /does not belong/);
  await assert.rejects(buildUpdateArtifacts({ ...local, builder: linuxBuilder(), localTest: true }), /does not belong/);
  // With the deb's feed off, the deb joins no channel file at all.
  const debOff = configured();
  debOff.feeds["linux-x64-deb"] = null;
  const offRoot = await fixture(context);
  const offResults = await buildUpdateArtifacts({ projectRoot: offRoot, targets: ["linux-x64"], builder: linuxBuilder(), source: debOff });
  assert.deepEqual(offResults.map(({ target, manifest }) => [target, manifest === null]), [["linux-x64", false], ["linux-x64-deb", true]]);
  assert.doesNotMatch(await readFile(offResults[0].manifest, "utf8"), /\.deb/);
  await assert.rejects(readFile(join(offRoot, "dist", "updates", "linux-x64", "latest-deb-linux.yml")), { code: "ENOENT" });
  // A builder that forgets the deb's channel file fails the build instead of shipping a deb nobody is offered.
  const forgetful = linuxBuilder();
  const original = forgetful.build;
  forgetful.build = async function (options) {
    const artifacts = await original.call(this, options);
    await rm(join(options.config.directories.output, "latest-deb-linux.yml"));
    return artifacts;
  };
  await assert.rejects(buildUpdateArtifacts({ projectRoot: await fixture(context), targets: ["linux-x64"], builder: forgetful, source: configured() }),
    /did not write latest-deb-linux\.yml for linux-x64-deb/);
});

test("the staging summary names the deb's channel next to the AppImage's", () => {
  assert.equal(stagedUpdateSummary(configured(), "linux-x64"), "release channel latest; linux-x64-deb: release channel latest-deb");
  const debOff = configured();
  debOff.feeds["linux-x64-deb"] = null;
  assert.equal(stagedUpdateSummary(debOff, "linux-x64"), "release channel latest; linux-x64-deb: no feed configured; updates disabled");
  assert.equal(stagedUpdateSummary(configured(), "win32-x64"), "release channel latest");
});

test("builds one target at a time with publishing disabled and leaves each channel file for Keychain signing", async (context) => {
  const root = await fixture(context);
  const calls = [];
  const builder = {
    Platform: { MAC: { createTarget: (targets, arch) => ({ platform: "mac", targets, arch }) }, LINUX: { createTarget: (targets, arch) => ({ platform: "linux", targets, arch }) }, WINDOWS: { createTarget: (targets, arch) => ({ platform: "win", targets, arch }) } },
    Arch: { arm64: "arm64", x64: "x64" },
    build: async (options) => {
      calls.push(options);
      const output = options.config.directories.output;
      await mkdir(output, { recursive: true });
      const target = options.config.directories.output.split("/").pop();
      if (options.config.publish !== null) {
        const archive = target === "darwin-arm64" ? "AgenC-0.1.1-mac-arm64.zip" : "AgenC-0.1.1-win-x64.exe";
        const bytes = Buffer.from(`archive for ${target}`);
        await writeFile(join(output, archive), bytes);
        await writeFile(join(output, channelFileName(target, CHANNELS[target])), `version: 0.1.1\nfiles:\n  - url: ${archive}\n    sha512: ${createHash("sha512").update(bytes).digest("base64")}\n    size: ${bytes.length}\n`);
        await writeFile(join(output, `${channelFileName(target, CHANNELS[target])}.sig`), "stale signature\n");
      }
      return [join(output, `${target}.bin`)];
    },
  };
  const results = await buildUpdateArtifacts({ projectRoot: root, targets: ["darwin-arm64", "win32-x64"], builder, source: configured() });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map((call) => call.publish), ["never", "never"]);
  assert.deepEqual(calls[0].targets, { platform: "mac", targets: ["dmg", "zip"], arch: "arm64" });
  assert.deepEqual(calls[1].targets, { platform: "win", targets: ["nsis"], arch: "x64" });
  for (const { target, manifest } of results) {
    assert.equal(manifest, join(root, "dist", "updates", target, channelFileName(target, CHANNELS[target])));
    await assert.rejects(readFile(`${manifest}.sig`), { code: "ENOENT" }, "a build removes any stale signature");
  }
  const disabledResults = await buildUpdateArtifacts({ projectRoot: root, targets: ["linux-x64"], builder, source: disabled() });
  assert.equal(disabledResults[0].manifest, null);
  const wrongTarget = { ...builder, build: async (options) => {
    const output = options.config.directories.output;
    await mkdir(output, { recursive: true });
    await writeFile(join(output, "latest-linux.yml"), "version: 0.1.1\nfiles:\n  - url: AgenC-0.1.1-win-x64.exe\n    sha512: bad\n    size: 10\n");
    return [];
  } };
  await assert.rejects(buildUpdateArtifacts({ projectRoot: root, targets: ["linux-x64"], builder: wrongTarget, source: configured() }),
    /does not belong to linux-x64/);
  const missing = { ...builder, build: async () => [] };
  await assert.rejects(buildUpdateArtifacts({ projectRoot: await fixture(context), targets: ["linux-x64"], builder: missing, source: configured() }),
    /did not write latest-linux\.yml/);
});

test("a download-page target is built without an electron-updater channel file", async (context) => {
  const root = await fixture(context);
  const source = configured();
  source.feeds["darwin-arm64"].downloadPage = "https://agenc.ag/core?platform=mac";
  const calls = [];
  const builder = {
    Platform: { MAC: { createTarget: (targets, arch) => ({ platform: "mac", targets, arch }) } },
    Arch: { arm64: "arm64", x64: "x64" },
    build: async (options) => { calls.push(options); return []; },
  };
  const results = await buildUpdateArtifacts({ projectRoot: root, targets: ["darwin-arm64"], builder, source });
  assert.equal(calls[0].config.publish, null);
  assert.deepEqual(results.map(({ target, manifest }) => ({ target, manifest })), [{ target: "darwin-arm64", manifest: null }]);
});

test("refuses a signing key file in the environment: the release key is read from the Keychain at signing time", () => {
  assert.equal(signingKeyEnvironmentRefusal({}), null);
  assert.match(signingKeyEnvironmentRefusal({ DESKTOP_UPDATE_SIGNING_KEY: "/secure/desktop-update-signing.key" }), /login Keychain/);
  assert.match(signingKeyEnvironmentRefusal({ DESKTOP_UPDATE_SIGNING_KEY: "/secure/desktop-update-signing.key" }), /update:sign -- --keychain/);
});

test("builds macOS and Linux targets on their own OS and Windows on Windows or the Linux release host", () => {
  assert.equal(buildHostSupports("darwin", "darwin-arm64"), true);
  assert.equal(buildHostSupports("darwin", "darwin-x64"), true);
  assert.equal(buildHostSupports("linux", "linux-x64"), true);
  assert.equal(buildHostSupports("win32", "win32-x64"), true);
  // NSIS runs under wine on the Linux release host; there is no native Windows build host.
  assert.equal(buildHostSupports("linux", "win32-x64"), true);
  assert.equal(buildHostSupports("darwin", "win32-x64"), false);
  assert.equal(buildHostSupports("linux", "darwin-arm64"), false);
  assert.equal(buildHostSupports("win32", "linux-x64"), false);
});

test("a private Messages directory cannot pick up a standard update", async (context) => {
  const root = await fixture(context);
  const source = configured();
  const file = join(root, "packaging", "desktop-update-source.json");
  await writeFile(file, JSON.stringify(source));
  const saved = new Map(["AGENC_ALLOW_NON_MAIN_BUILD", "AGENC_MESSAGES_PILOT"].map(k => [k, process.env[k]]));
  context.after(() => {
    for (const [k,v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  for (const target of ["darwin-arm64", "linux-x64"]) {
    const resourcesDirectory = join(root, target, "resources");
    const stage = () => stageDesktopUpdateSource({ projectRoot: root, resourcesDirectory, target });
    for (const key of saved.keys()) process.env[key] = "1";
    assert.deepEqual((await stage()).source, source);
    const dir = join(resourcesDirectory, "app.asar.unpacked", "out/main/messages-assets");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "arc"), "fixture");
    const result = await stage();
    assert.deepEqual(result.source, { ...disabled(), kind: "test" });
    assert.equal(result.publish, null);
    for (const name of ["app-update.yml", "package-type"]) {
      await assert.rejects(stat(join(resourcesDirectory, name)), { code: "ENOENT" });
    }
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), source);
    for (const key of saved.keys()) {
      delete process.env[key];
      await assert.rejects(stage(), /Unexpected Messages helper/);
      process.env[key] = "1";
    }
  }
});
