/**
 * Signed update manifests. electron-builder writes one channel file per
 * target (latest*.yml) with the version, file names and SHA-512 digests of
 * the completed archives. The release process signs that exact file with an
 * offline Ed25519 key; the matching public key ships inside the signed app.
 * Before an update is offered, the app fetches the channel file and its
 * signature itself, verifies the signature, and only accepts what
 * electron-updater parsed when it is byte-for-byte the same release.
 * Nothing here touches Electron, so every rule is unit tested in Node.
 */
import { createPublicKey, verify as verifyWithKey, type KeyObject } from "node:crypto";
import { FAILSAFE_SCHEMA, load as parseYaml } from "js-yaml";

/**
 * What an installed copy updates as. On Linux the AppImage ("linux-x64") and the
 * .deb installed by the system package manager ("linux-x64-deb") replace
 * different things, so each reads its own channel file.
 */
export const UPDATE_TARGETS = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-x64-deb", "win32-x64"] as const;
export type UpdateTarget = (typeof UPDATE_TARGETS)[number];
export const UPDATE_CHANNEL_KINDS = ["release", "test"] as const;
export type UpdateChannelKind = (typeof UPDATE_CHANNEL_KINDS)[number];
export const UPDATE_SIGNATURE_SUFFIX = ".sig";
export const UPDATE_VERIFICATION_ERROR = "AGENC_UPDATE_UNVERIFIED";
const SIGNATURE_CONTEXT = "agenc-desktop-update-v1\n";

const MANIFEST_MAX_BYTES = 64 * 1024;
const MANIFEST_MAX_FILES = 16;
const RELEASE_NOTES_MAX = 12_000;
const CHANNEL_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
const FILE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;
const VERSION_PATTERN = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-([0-9A-Za-z][0-9A-Za-z.-]{0,63}))?$/;
/** Ed25519 SubjectPublicKeyInfo header (RFC 8410); the raw 32-byte key follows. */
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export class UpdateVerificationError extends Error {
  readonly code = UPDATE_VERIFICATION_ERROR;
  constructor(message: string) {
    super(message);
    this.name = "UpdateVerificationError";
  }
}

export function isUpdateTarget(value: string): value is UpdateTarget {
  return (UPDATE_TARGETS as readonly string[]).includes(value);
}

export function isValidChannelName(channel: string): boolean {
  return CHANNEL_PATTERN.test(channel);
}

/**
 * electron-updater appends the platform suffix: latest-mac.yml, latest-linux.yml,
 * latest.yml. The deb's channel "latest-deb" becomes latest-deb-linux.yml.
 */
export function channelFileName(target: UpdateTarget, channel: string): string {
  if (!isValidChannelName(channel)) throw new Error("Invalid update channel name");
  if (target.startsWith("darwin-")) return `${channel}-mac.yml`;
  if (target.startsWith("linux-")) return `${channel}-linux.yml`;
  return `${channel}.yml`;
}

/** Canonical base64 only: the decoded bytes must re-encode to the same text. */
export function decodeBase64Exact(text: string, length: number): Uint8Array {
  const trimmed = text.trim();
  const bytes = Buffer.from(trimmed, "base64");
  if (bytes.length !== length || bytes.toString("base64") !== trimmed) {
    throw new Error(`Expected ${length} base64-encoded bytes`);
  }
  return bytes;
}

export function ed25519PublicKey(raw: Uint8Array): KeyObject {
  if (raw.byteLength !== 32) throw new Error("Update signing key must be 32 bytes");
  return createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(raw)]),
    format: "der",
    type: "spki",
  });
}

export function verifyManifestSignature(
  channelFile: string,
  manifest: Uint8Array,
  signature: Uint8Array,
  publicKeyRaw: Uint8Array,
): boolean {
  if (signature.byteLength !== 64 || manifest.byteLength === 0) return false;
  try {
    return verifyWithKey(null, Buffer.concat([Buffer.from(`${SIGNATURE_CONTEXT}${channelFile}\n`), Buffer.from(manifest)]), ed25519PublicKey(publicKeyRaw), Buffer.from(signature));
  } catch {
    return false;
  }
}

/** A channel may contain only archives for its target. */
export function validateChannelArtifacts(manifest: UpdateManifest, target: UpdateTarget): void {
  for (const file of manifest.files) {
    const name = file.url;
    const valid = target === "linux-x64" ? /-linux-(?:x64|x86_64)\.AppImage$/.test(name)
      : target === "linux-x64-deb" ? /-linux-amd64\.deb$/.test(name)
      : target === "win32-x64" ? /-win-x64\.exe$/.test(name)
        : new RegExp(`(?:-mac)?-${target.slice(7)}\\.(?:dmg|zip)$`).test(name);
    if (!valid) throw new Error(`Update manifest artifact ${name} does not belong to ${target}`);
  }
}

export interface UpdateManifestFile {
  readonly url: string;
  readonly sha512: string;
  readonly size: number | null;
}

export interface UpdateManifest {
  readonly version: string;
  readonly files: readonly UpdateManifestFile[];
  readonly releaseDate: string | null;
  readonly releaseNotes: string | null;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`Update manifest field ${field} is missing`);
  return value;
}

function parseFile(entry: unknown, index: number): UpdateManifestFile {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
    throw new Error(`Update manifest file ${index} is not a mapping`);
  }
  const record = entry as Record<string, unknown>;
  const url = requireString(record.url, `files[${index}].url`);
  // A bare file name resolved against the feed directory: no path, scheme or host.
  if (!FILE_NAME_PATTERN.test(url) || url === "." || url === "..") {
    throw new Error(`Update manifest file ${index} has an unsafe name`);
  }
  const sha512 = requireString(record.sha512, `files[${index}].sha512`);
  decodeBase64Exact(sha512, 64);
  let size: number | null = null;
  if (record.size !== undefined) {
    const raw = typeof record.size === "number" ? record.size : Number(requireString(record.size, `files[${index}].size`));
    if (!Number.isSafeInteger(raw) || raw <= 0) throw new Error(`Update manifest file ${index} has an invalid size`);
    size = raw;
  }
  return { url, sha512, size };
}

function parseReleaseNotes(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") return value.slice(0, RELEASE_NOTES_MAX);
  if (Array.isArray(value)) {
    const notes = value.map((entry) => {
      if (entry === null || typeof entry !== "object") throw new Error("Update manifest release notes are malformed");
      const record = entry as Record<string, unknown>;
      return `${typeof record.version === "string" ? record.version : ""}\n${typeof record.note === "string" ? record.note : ""}`.trim();
    });
    return notes.join("\n\n").slice(0, RELEASE_NOTES_MAX);
  }
  throw new Error("Update manifest release notes are malformed");
}

/**
 * Strict reading of an electron-builder channel file. Every scalar is read
 * as text (FAILSAFE schema) so "1.0" cannot silently become a number, and
 * only the fields the updater needs are accepted.
 */
export function parseUpdateManifest(text: string): UpdateManifest {
  if (Buffer.byteLength(text, "utf8") > MANIFEST_MAX_BYTES) throw new Error("Update manifest is too large");
  const parsed: unknown = parseYaml(text, { schema: FAILSAFE_SCHEMA });
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Update manifest is not a mapping");
  }
  const record = parsed as Record<string, unknown>;
  const version = requireString(record.version, "version");
  if (!VERSION_PATTERN.test(version)) throw new Error("Update manifest version is malformed");
  if (!Array.isArray(record.files) || record.files.length === 0 || record.files.length > MANIFEST_MAX_FILES) {
    throw new Error("Update manifest file list is malformed");
  }
  const files = record.files.map(parseFile);
  if (new Set(files.map((file) => file.url)).size !== files.length) throw new Error("Update manifest lists a file twice");
  if (record.path !== undefined && !files.some((file) => file.url === record.path)) {
    throw new Error("Update manifest path does not match its file list");
  }
  if (record.sha512 !== undefined && !files.some((file) => file.sha512 === record.sha512)) {
    throw new Error("Update manifest digest does not match its file list");
  }
  let releaseDate: string | null = null;
  if (record.releaseDate !== undefined) {
    const raw = requireString(record.releaseDate, "releaseDate");
    if (!Number.isFinite(Date.parse(raw))) throw new Error("Update manifest release date is malformed");
    releaseDate = raw;
  }
  return { version, files, releaseDate, releaseNotes: parseReleaseNotes(record.releaseNotes) };
}

export function isValidVersion(value: unknown): value is string {
  return typeof value === "string" && VERSION_PATTERN.test(value);
}

/**
 * SemVer 2.0.0 precedence for prerelease identifiers: numeric ones compare
 * as numbers and sort before alphanumeric ones, and a shorter list sorts
 * first when every shared identifier is equal. electron-updater orders
 * versions with the semver package, so this must agree with it: "test.10"
 * is newer than "test.2".
 */
function comparePrerelease(a: string, b: string): number {
  const left = a.split(".");
  const right = b.split(".");
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const x = left[index];
    const y = right[index];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xNumeric = /^\d+$/.test(x);
    const yNumeric = /^\d+$/.test(y);
    if (xNumeric && yNumeric) return BigInt(x) < BigInt(y) ? -1 : 1;
    if (xNumeric) return -1;
    if (yNumeric) return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/** Numeric semantic version order; a release sorts after its own prereleases. */
export function compareVersions(a: string, b: string): number {
  const left = VERSION_PATTERN.exec(a);
  const right = VERSION_PATTERN.exec(b);
  if (left === null || right === null) throw new Error("Invalid version");
  for (let index = 1; index <= 3; index += 1) {
    const difference = Number(left[index]) - Number(right[index]);
    if (difference !== 0) return difference < 0 ? -1 : 1;
  }
  const leftPre = left[4];
  const rightPre = right[4];
  if (leftPre === undefined && rightPre === undefined) return 0;
  if (leftPre === undefined) return 1;
  if (rightPre === undefined) return -1;
  return comparePrerelease(leftPre, rightPre);
}

export interface OfferedUpdateInfo {
  readonly version?: unknown;
  readonly files?: unknown;
}

/**
 * The update electron-updater parsed from its own fetch must be exactly the
 * release the signed manifest describes, and strictly newer than what runs.
 * Returns the reason for refusing, or null when the offer is acceptable.
 */
export function manifestRejectsUpdateInfo(
  manifest: UpdateManifest,
  info: OfferedUpdateInfo,
  currentVersion: string,
): string | null {
  if (info.version !== manifest.version) return "the offered version differs from the signed manifest";
  if (!VERSION_PATTERN.test(currentVersion) || compareVersions(manifest.version, currentVersion) <= 0) {
    return "the signed manifest does not describe a newer version";
  }
  if (!Array.isArray(info.files) || info.files.length !== manifest.files.length) {
    return "the offered file list differs from the signed manifest";
  }
  for (const entry of info.files) {
    if (entry === null || typeof entry !== "object") return "the offered file list is malformed";
    const record = entry as Record<string, unknown>;
    const expected = manifest.files.find((file) => file.url === record.url);
    if (expected === undefined || expected.sha512 !== record.sha512) return "an offered file is not in the signed manifest";
    if (expected.size !== null && record.size !== undefined && record.size !== expected.size) {
      return "an offered file size differs from the signed manifest";
    }
  }
  return null;
}
