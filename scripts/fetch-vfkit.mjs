#!/usr/bin/env node
/**
 * vfkit, the program the job room on a Mac starts its virtual machines with
 * (src/main/market/jobRoom/vz.ts), from its official release.
 *
 * packaging/vfkit.json pins one build: Red Hat's own, signed with their
 * Developer ID and the virtualization entitlement the Virtualization framework
 * asks for. This downloads it and its license into vendor/, and refuses
 * anything that is not that build: another size or checksum, on a Mac also
 * another signer or no entitlement. The room checks the bytes again before
 * every job, and a packaged app carries it beside the job room's program
 * (scripts/stage-job-room.mjs). Nothing downloads it at run time.
 *
 *   node scripts/fetch-vfkit.mjs           download into vendor/ (kept when it is already the pinned build)
 *   node scripts/fetch-vfkit.mjs --check   check vendor/vfkit and its license, download nothing
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const VFKIT_PIN_FILE = "packaging/vfkit.json";
export const VFKIT_FILE = "vendor/vfkit";
export const VFKIT_LICENSE_FILE = "vendor/vfkit-LICENSE.txt";
/** The release binary is about 66 MB; anything far larger is not it. */
const MAX_BYTES = 256 * 1024 * 1024;
const SHA256 = /^[0-9a-f]{64}$/;

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function validateVfkitPin(pin) {
  const fail = (why) => {
    throw new Error(`${VFKIT_PIN_FILE}: ${why}`);
  };
  if (!isObject(pin) || pin.schemaVersion !== 1 || pin.name !== "vfkit") fail("not a vfkit pin");
  if (typeof pin.version !== "string" || !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(pin.version)) fail("version is missing");
  for (const [key, entry] of [["binary", pin.binary], ["licenseFile", pin.licenseFile]]) {
    if (
      !isObject(entry) ||
      typeof entry.url !== "string" ||
      !entry.url.startsWith("https://") ||
      !Number.isSafeInteger(entry.bytes) ||
      entry.bytes <= 0 ||
      entry.bytes > MAX_BYTES ||
      !SHA256.test(entry.sha256 ?? "")
    ) {
      fail(`${key} must give an https address, its size and its sha256`);
    }
  }
  if (!/^[A-Z0-9]{10}$/.test(pin.binary.teamId ?? "")) fail("binary.teamId must be the signer's team");
  if (pin.binary.entitlement !== "com.apple.security.virtualization") fail("binary.entitlement must be the virtualization entitlement");
  return pin;
}

export function readVfkitPin(projectRoot) {
  return validateVfkitPin(JSON.parse(readFileSync(join(projectRoot, VFKIT_PIN_FILE), "utf8")));
}

/** A plain file, not a link, at most `limit` bytes. */
function readPlainFile(path, limit = MAX_BYTES) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size <= 0 || info.size > limit) throw new Error(`${path} is not a plain file of a usable size`);
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** The bytes are the pinned ones. */
export function checkBytes(bytes, entry, what) {
  if (bytes.length !== entry.bytes || sha256(bytes) !== entry.sha256) {
    throw new Error(`${what} is not the pinned build (${entry.sha256.slice(0, 12)}, ${entry.bytes} bytes)`);
  }
}

/**
 * On a Mac: signed by the pinned team with Apple's Developer ID chain, the
 * signature intact, and the virtualization entitlement in it.
 */
export function checkSignature(file, pin, run = spawnSync) {
  const requirement = `anchor apple generic and certificate leaf[subject.OU] = "${pin.binary.teamId}"`;
  const verified = run("/usr/bin/codesign", ["--verify", "--strict", `-R=${requirement}`, file], { encoding: "utf8" });
  if (verified.status !== 0) throw new Error(`${file} is not signed by ${pin.binary.teamId}: ${(verified.stderr ?? "").trim()}`);
  const entitlements = run("/usr/bin/codesign", ["-d", "--entitlements", "-", "--xml", file], { encoding: "utf8" });
  const xml = entitlements.stdout ?? "";
  if (entitlements.status !== 0 || !new RegExp(`<key>${pin.binary.entitlement.replace(/\./g, "\\.")}</key>\\s*<true/>`).test(xml)) {
    throw new Error(`${file} does not carry ${pin.binary.entitlement}`);
  }
}

/** Check vendor/vfkit and its license against the pin. */
export function verifyVendoredVfkit({ projectRoot, pin = readVfkitPin(projectRoot), platform = process.platform, run = spawnSync }) {
  const file = join(projectRoot, VFKIT_FILE);
  if (!existsSync(file)) throw new Error(`no vfkit at ${VFKIT_FILE}: run "node scripts/fetch-vfkit.mjs"`);
  checkBytes(readPlainFile(file), pin.binary, VFKIT_FILE);
  checkBytes(readPlainFile(join(projectRoot, VFKIT_LICENSE_FILE), 1024 * 1024), pin.licenseFile, VFKIT_LICENSE_FILE);
  if (platform === "darwin") checkSignature(file, pin, run);
  return { file, license: join(projectRoot, VFKIT_LICENSE_FILE) };
}

async function download(url, limit) {
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > limit) throw new Error(`${url} is larger than expected`);
  return bytes;
}

export async function fetchVfkit({ projectRoot, pin = readVfkitPin(projectRoot), platform = process.platform }) {
  try {
    return { ...verifyVendoredVfkit({ projectRoot, pin, platform }), fetched: false };
  } catch {
    // Not there, or not the pinned build: fetch it again.
  }
  mkdirSync(join(projectRoot, "vendor"), { recursive: true });
  const binary = await download(pin.binary.url, MAX_BYTES);
  checkBytes(binary, pin.binary, pin.binary.url);
  const license = await download(pin.licenseFile.url, 1024 * 1024);
  checkBytes(license, pin.licenseFile, pin.licenseFile.url);
  const file = join(projectRoot, VFKIT_FILE);
  const partial = `${file}.download`;
  rmSync(partial, { force: true });
  writeFileSync(partial, binary, { mode: 0o755 });
  try {
    if (platform === "darwin") checkSignature(partial, pin);
    chmodSync(partial, 0o755);
    renameSync(partial, file);
  } finally {
    rmSync(partial, { force: true });
  }
  writeFileSync(join(projectRoot, VFKIT_LICENSE_FILE), license, { mode: 0o644 });
  return { ...verifyVendoredVfkit({ projectRoot, pin, platform }), fetched: true };
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  try {
    const pin = readVfkitPin(projectRoot);
    if (process.argv.includes("--check")) {
      verifyVendoredVfkit({ projectRoot, pin });
      process.stdout.write(`fetch-vfkit: ${VFKIT_FILE} is vfkit ${pin.version} (${pin.binary.sha256.slice(0, 12)})\n`);
    } else {
      const result = await fetchVfkit({ projectRoot, pin });
      process.stdout.write(`fetch-vfkit: ${result.fetched ? "fetched" : "kept"} vfkit ${pin.version} (${pin.binary.sha256.slice(0, 12)}) at ${VFKIT_FILE}\n`);
    }
  } catch (error) {
    process.stderr.write(`fetch-vfkit: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
