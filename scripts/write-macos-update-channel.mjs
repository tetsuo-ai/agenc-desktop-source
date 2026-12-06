#!/usr/bin/env node
/**
 * Writes the channel file an installed macOS copy checks for a newer version:
 *
 *   node scripts/write-macos-update-channel.mjs --arch arm64 --dmg dist/AgenC-<version>-arm64.dmg
 *
 * macOS builds are not signed with a Developer ID, so Squirrel.Mac cannot
 * replace the app and electron-updater never runs on macOS. The app reads
 * this file (latest-arm64-mac.yml or latest-x64-mac.yml, next to the DMG) and
 * verifies its signature. When the version is newer, a copy from 0.1.7 on
 * that can replace its own bundle downloads the DMG listed here and refuses
 * any other bytes; every other copy sends the person to the download page
 * named in packaging/desktop-update-source.json. The file lists the release
 * DMG with its SHA-512 and size in the same format electron-builder writes.
 * Sign it afterwards with the release key:
 *
 *   npm run update:sign -- --keychain dist/latest-arm64-mac.yml
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { channelFileName, readDesktopUpdateSource } from "./desktop-update-source.mjs";
import { validateReleaseManifest } from "./desktop-update-signing.mjs";

const VERSION_PATTERN = /^\d{1,9}\.\d{1,9}\.\d{1,9}(?:-[0-9A-Za-z][0-9A-Za-z.-]{0,63})?$/;
const FILE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;

export function parseChannelArguments(argv) {
  let arch;
  let dmg;
  for (let index = 0; index < argv.length; index += 2) {
    const [option, value] = [argv[index], argv[index + 1]];
    if (option === "--arch" && (value === "arm64" || value === "x64") && arch === undefined) arch = value;
    else if (option === "--dmg" && typeof value === "string" && value.length > 0 && dmg === undefined) dmg = value;
    else throw new Error("usage: write-macos-update-channel.mjs --arch arm64|x64 --dmg <AgenC-<version>-<arch>.dmg>");
  }
  if (arch === undefined || dmg === undefined) throw new Error("usage: write-macos-update-channel.mjs --arch arm64|x64 --dmg <AgenC-<version>-<arch>.dmg>");
  return { arch, dmg };
}

/** The channel file text, in the layout electron-builder writes and the app's strict reader accepts. */
export function macosChannelManifest({ version, file, sha512, size, releaseDate }) {
  if (!VERSION_PATTERN.test(version)) throw new Error(`Not a release version: ${version}`);
  if (!FILE_NAME_PATTERN.test(file)) throw new Error(`Not a bare file name: ${file}`);
  if (Buffer.from(sha512, "base64").length !== 64) throw new Error("A SHA-512 digest is 64 bytes");
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error("The file size must be a positive integer");
  if (!Number.isFinite(Date.parse(releaseDate))) throw new Error("The release date must be a date");
  return [
    `version: ${version}`,
    "files:",
    `  - url: ${file}`,
    `    sha512: ${sha512}`,
    `    size: ${size}`,
    `path: ${file}`,
    `sha512: ${sha512}`,
    `releaseDate: '${new Date(releaseDate).toISOString()}'`,
    "",
  ].join("\n");
}

async function sha512Of(file) {
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("base64");
}

/**
 * Writes <channel file> next to the DMG and removes any .sig left from earlier
 * bytes. Refuses a target that installs in-app (its channel file comes from
 * electron-builder) and a DMG whose name is not this version and architecture.
 */
export async function writeMacosUpdateChannel({ projectRoot, arch, dmg, releaseDate = new Date().toISOString() }) {
  const target = `darwin-${arch}`;
  const source = await readDesktopUpdateSource(projectRoot);
  const feed = source.feeds[target];
  if (feed === null || feed.downloadPage === undefined) {
    throw new Error(`${target} has no download page in packaging/desktop-update-source.json; its channel file comes from npm run dist:mac`);
  }
  const { version } = JSON.parse(await readFile(join(projectRoot, "package.json"), "utf8"));
  const file = basename(dmg);
  if (!FILE_NAME_PATTERN.test(file) || !file.endsWith(`-${version}-${arch}.dmg`)) {
    throw new Error(`Expected the release DMG for ${version} ${arch} (…-${version}-${arch}.dmg), got ${file}`);
  }
  const info = await stat(dmg);
  if (!info.isFile()) throw new Error(`Not a DMG file: ${dmg}`);
  const text = macosChannelManifest({ version, file, sha512: await sha512Of(dmg), size: info.size, releaseDate });
  const manifest = join(dirname(resolve(dmg)), channelFileName(target, feed.channel));
  await writeFile(manifest, text);
  await rm(`${manifest}.sig`, { force: true });
  await validateReleaseManifest(manifest, Buffer.from(text), version);
  return manifest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { arch, dmg } = parseChannelArguments(process.argv.slice(2));
  const manifest = await writeMacosUpdateChannel({ projectRoot: resolve(import.meta.dirname, ".."), arch, dmg });
  console.log(`wrote ${manifest}; sign it with: npm run update:sign -- --keychain ${manifest}`);
}
