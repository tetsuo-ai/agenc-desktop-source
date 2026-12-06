import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { macosChannelManifest, parseChannelArguments, writeMacosUpdateChannel } from "./write-macos-update-channel.mjs";

const PAGE = "https://agenc.ag/core?platform=mac";
const FEED = "https://github.com/tetsuo-ai/agenc-desktop-releases/releases/latest/download/";
const source = (overrides = {}) => ({
  schemaVersion: 2, kind: "release", signingPublicKey: Buffer.alloc(32, 9).toString("base64"),
  feeds: {
    "darwin-arm64": { url: FEED, channel: "latest-arm64", downloadPage: PAGE },
    "darwin-x64": { url: FEED, channel: "latest-x64", downloadPage: PAGE },
    "linux-x64": { url: FEED, channel: "latest" },
    "linux-x64-deb": { url: FEED, channel: "latest-deb" },
    "win32-x64": { url: FEED, channel: "latest" },
    ...overrides,
  },
});

async function project(context, config = source()) {
  const root = await mkdtemp(join(tmpdir(), "agenc-mac-channel-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "packaging"));
  await mkdir(join(root, "dist"));
  await writeFile(join(root, "packaging", "desktop-update-source.json"), JSON.stringify(config));
  await writeFile(join(root, "package.json"), JSON.stringify({ version: "0.1.5" }));
  const dmg = join(root, "dist", "AgenC-0.1.5-arm64.dmg");
  await writeFile(dmg, Buffer.alloc(4096, 3));
  return { root, dmg };
}

test("writes the channel file the macOS app checks, naming the DMG with its digest and size", async (context) => {
  const { root, dmg } = await project(context);
  await writeFile(join(root, "dist", "latest-arm64-mac.yml.sig"), "stale signature\n");
  const written = await writeMacosUpdateChannel({ projectRoot: root, arch: "arm64", dmg, releaseDate: "2026-09-23T12:00:00.000Z" });
  assert.equal(written, join(root, "dist", "latest-arm64-mac.yml"));
  const sha512 = createHash("sha512").update(Buffer.alloc(4096, 3)).digest("base64");
  assert.equal(await readFile(written, "utf8"), [
    "version: 0.1.5",
    "files:",
    "  - url: AgenC-0.1.5-arm64.dmg",
    `    sha512: ${sha512}`,
    "    size: 4096",
    "path: AgenC-0.1.5-arm64.dmg",
    `sha512: ${sha512}`,
    "releaseDate: '2026-09-23T12:00:00.000Z'",
    "",
  ].join("\n"));
  // A signature of earlier bytes would be wrong; it is removed so it cannot be uploaded.
  await assert.rejects(readFile(join(root, "dist", "latest-arm64-mac.yml.sig")), { code: "ENOENT" });
});

test("refuses a target that installs in-app, a DMG of another version or arch, and unsafe names", async (context) => {
  const inApp = await project(context, source({ "darwin-arm64": { url: FEED, channel: "latest-arm64" } }));
  await assert.rejects(writeMacosUpdateChannel({ projectRoot: inApp.root, arch: "arm64", dmg: inApp.dmg }), /download page/);
  const { root } = await project(context);
  for (const name of ["AgenC-0.1.4-arm64.dmg", "AgenC-0.1.5-x64.dmg", "AgenC 0.1.5-arm64.dmg", "AgenC-0.1.5-arm64.zip"]) {
    const other = join(root, "dist", name);
    await writeFile(other, "x");
    await assert.rejects(writeMacosUpdateChannel({ projectRoot: root, arch: "arm64", dmg: other }), /DMG/, name);
  }
});

test("the manifest text is what the app's strict reader accepts", () => {
  const text = macosChannelManifest({ version: "0.1.5", file: "AgenC-0.1.5-x64.dmg", sha512: Buffer.alloc(64, 1).toString("base64"),
    size: 10, releaseDate: "2026-09-23T12:00:00.000Z" });
  assert.match(text, /^version: 0\.1\.5\nfiles:\n  - url: AgenC-0\.1\.5-x64\.dmg\n/);
  assert.throws(() => macosChannelManifest({ version: "0.1", file: "AgenC-0.1-x64.dmg", sha512: "x", size: 1, releaseDate: "2026-09-23T12:00:00.000Z" }));
});

test("the command line takes an arch and a DMG, nothing else", () => {
  assert.deepEqual(parseChannelArguments(["--arch", "x64", "--dmg", "dist/AgenC-0.1.5-x64.dmg"]), { arch: "x64", dmg: "dist/AgenC-0.1.5-x64.dmg" });
  for (const args of [[], ["--arch", "arm64"], ["--dmg", "a.dmg"], ["--arch", "ia32", "--dmg", "a.dmg"], ["--arch", "arm64", "--dmg", "a.dmg", "--out", "/tmp"]]) {
    assert.throws(() => parseChannelArguments(args));
  }
});
