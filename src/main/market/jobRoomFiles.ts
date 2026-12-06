/**
 * The job room's system files, downloaded once, when the person asks.
 *
 * A job room boots its own kernel and a read-only system image (jobRoom/room.ts).
 * Together they are 300 to 400 MB, so the installers do not carry them: they
 * come down when the person turns on Settings > Market's "Take jobs from other
 * agents", like the speech model in Settings > Whisper (the rule: an
 * optional part downloads only when the person asks for it).
 *
 * What may come down is pinned in this app. packaging/job-room/<arch>/manifest.json
 * is a copy of the manifest the image build wrote (scripts/build-job-room-image.sh
 * for x86_64): each file's name, size and SHA-256. A file is hashed as it
 * arrives, a resumed one from its first byte. A file that does not match is
 * deleted, with everything this download wrote. The room checks the files
 * against the pin again before every job.
 *
 * The files land in `<userData>/market-job-room`, where resolveJobRoom looks.
 * Nothing there is ever written over in place: a running room holds its files
 * open. Each file comes down beside its place as `.<name>.partial`, and only
 * when every file is checked and on disk do they take their names (a rename,
 * so a room still holding the old file keeps reading it), the manifest last.
 * A download that does not finish leaves the files that were there untouched;
 * one that was cancelled or broke off goes on from its partial files. A
 * connection that breaks off goes on by itself, a few times, before the person
 * is told (receiveRoomFile).
 *
 * Nothing here touches Electron: the app passes a fetch on its own network
 * stack (manualRedirectFetch), so every rule is tested in Node.
 */

import { createHash, type Hash } from "node:crypto";
import { constants, createReadStream, lstatSync, readFileSync, statfsSync } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm, rmdir, unlink, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import aarch64Manifest from "../../../packaging/job-room/aarch64/manifest.json";
import releaseConfig from "../../../packaging/job-room/release.json";
import x86Manifest from "../../../packaging/job-room/x86_64/manifest.json";

/** The kind of computer a room's machine is, as the system files' manifest names it. */
export type RoomArch = "x86_64" | "aarch64";

/** One file of the room, as pinned: its name in the room's folder, its size, its SHA-256 and where it is served. */
export interface RoomFile {
  readonly name: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly url: string;
}

/** What this app may download for one kind of computer. */
export interface RoomFilesPin {
  readonly arch: RoomArch;
  readonly version: number;
  /** The manifest as the image build wrote it. It is written beside the files, where the room reads it. */
  readonly manifest: Readonly<Record<string, unknown>>;
  /** The kernel, then the system image. */
  readonly files: readonly RoomFile[];
  /** Everything there is to download. */
  readonly bytes: number;
  /** The release the files are published under, kept beside them. */
  readonly release: string;
}

/** Where the room's files live in the app's data folder (resolveJobRoom looks here). */
export const ROOM_FILES_DIR = "market-job-room";
/** Beside the files: says this app downloaded them, and which ones. */
export const ROOM_FILES_RECORD = "downloaded.json";
/** Beside them while a download is under way: which files its partial files belong to. */
export const ROOM_FILES_DOWNLOADING = ".download.json";
const MANIFEST = "manifest.json";
const PARTIAL = ".partial";
/** A file of this app's that is not in its place yet. A pinned name never starts with a dot. */
const PARTIAL_FILE = /^\..+\.partial$/;

/** The least system files' version this app downloads. room.ts refuses older ones (its MIN_ASSET_VERSION). */
export const MIN_ROOM_FILES_VERSION = 3;
/** One file of the room is far smaller than this; a manifest that says otherwise is not one. */
const MAX_FILE_BYTES = 4 * 1024 ** 3;
const MANIFEST_MAX_BYTES = 64 * 1024;
/** The room's own rule for a file name in its manifest (`manifestFile` in jobRoom/room.ts). */
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const RESERVED_NAMES = new Set([MANIFEST, ROOM_FILES_RECORD]);
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const PROGRESS_INTERVAL_MS = 250;
/** Nothing from the server for this long, an answer or a byte, ends a try as one that stopped. Every byte starts it again. */
const IDLE_MS = 60_000;
/**
 * A try that broke off (the connection dropped, nothing answered, the server went silent after sending)
 * goes on by itself from where it stopped, as Resume does: a range request, and the part already kept
 * checked from its first byte. These are the pauses before each resume in a row that brought less than
 * RESUME_PROGRESS_BYTES; a try that brought that much starts them again, so a connection that keeps
 * breaking off while the bytes flow keeps going. The person sees the words only when every pause here
 * was waited in a row, or when a try heard nothing at all for IDLE_MS.
 */
const RESUME_DELAYS_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000];
const RESUME_PROGRESS_BYTES = 1024 * 1024;
/** Kept free beside the files, so the download never fills the disk to the last byte. */
const SPACE_MARGIN_BYTES = 64 * 1024 * 1024;

/** The manifests this app pins, one per kind of computer: copies of what each image build wrote, or a placeholder. */
export const PINNED_ROOM_MANIFESTS: Readonly<Record<RoomArch, unknown>> = {
  x86_64: x86Manifest,
  aarch64: aarch64Manifest,
};

/** Where the pinned files are published: a GitHub release whose assets are named `job-room-<arch>-<file>`. */
export const ROOM_FILES_RELEASE: { readonly repository: string; readonly tag: string } = releaseConfig;

/** The room's kind of computer for Node's `process.arch`, or null where there is no room for it. */
export function roomArch(arch: string): RoomArch | null {
  if (arch === "x64") return "x86_64";
  if (arch === "arm64") return "aarch64";
  return null;
}

/** The release asset a pinned file is published as. */
export function roomAssetName(arch: RoomArch, file: string): string {
  return `job-room-${arch}-${file}`;
}

function isLoopback(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
}

/**
 * Where the files are fetched from: the release, or `AGENC_JOB_ROOM_FILES_URL`
 * (https, or http on this computer only, for tests). Only the place can be
 * changed this way, never what is accepted: every byte still has to match the
 * pin. Null when the override is not such an address.
 */
export function roomFilesBaseUrl(env: NodeJS.ProcessEnv = process.env, release = ROOM_FILES_RELEASE): string | null {
  const override = env.AGENC_JOB_ROOM_FILES_URL?.trim();
  if (override === undefined || override.length === 0) {
    return `https://github.com/${release.repository}/releases/download/${encodeURIComponent(release.tag)}/`;
  }
  try {
    const url = new URL(override.endsWith("/") ? override : `${override}/`);
    if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") return null;
    if (url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url.hostname))) return url.href;
  } catch {
    // not an address
  }
  return null;
}

interface ManifestEntry {
  readonly file: string;
  readonly bytes: number;
  readonly sha256: string;
}

function manifestEntry(value: unknown): ManifestEntry | null {
  const record = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const { file, bytes, sha256 } = record;
  if (
    typeof file !== "string" ||
    !FILE_NAME.test(file) ||
    RESERVED_NAMES.has(file) ||
    file.endsWith(PARTIAL) ||
    typeof bytes !== "number" ||
    !Number.isSafeInteger(bytes) ||
    bytes <= 0 ||
    bytes > MAX_FILE_BYTES ||
    typeof sha256 !== "string" ||
    !SHA256.test(sha256)
  ) {
    return null;
  }
  return { file, bytes, sha256 };
}

/**
 * The pin for one kind of computer, read from the manifest the image build
 * wrote, or null when it is a placeholder or anything but a manifest for that
 * computer at a version the room runs. Its checks are the room's own
 * (`loadRoomAssets` in jobRoom/room.ts), so a pin never names files the room
 * would refuse.
 */
export function readRoomFilesPin(
  arch: RoomArch,
  manifest: unknown,
  baseUrl: string | null,
  release: string = ROOM_FILES_RELEASE.tag,
): RoomFilesPin | null {
  if (baseUrl === null || typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) return null;
  const record = manifest as Record<string, unknown>;
  if (record.arch !== arch) return null;
  const version = record.version;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < MIN_ROOM_FILES_VERSION) return null;
  const kernel = manifestEntry(record.kernel);
  const rootfs = manifestEntry(record.rootfs);
  if (kernel === null || rootfs === null || kernel.file === rootfs.file) return null;
  const files = [kernel, rootfs].map((entry) => ({
    name: entry.file,
    bytes: entry.bytes,
    sha256: entry.sha256,
    url: new URL(encodeURIComponent(roomAssetName(arch, entry.file)), baseUrl).href,
  }));
  return { arch, version, manifest: record, files, bytes: kernel.bytes + rootfs.bytes, release };
}

/** What this app may download for this computer's processor (`process.arch`), or null when nothing. */
export function pinnedRoomFiles(
  processArch: string = process.arch,
  env: NodeJS.ProcessEnv = process.env,
  manifests: Readonly<Record<RoomArch, unknown>> = PINNED_ROOM_MANIFESTS,
): RoomFilesPin | null {
  const arch = roomArch(processArch);
  return arch === null ? null : readRoomFilesPin(arch, manifests[arch], roomFilesBaseUrl(env));
}

/** A plain file's size, or null for anything else (a link, a folder, nothing). */
function plainFileSize(path: string): number | null {
  try {
    const info = lstatSync(path);
    return info.isFile() ? info.size : null;
  } catch {
    return null;
  }
}

/** A small JSON file of this app's own, or null. */
function readSmallJson(path: string): unknown {
  const size = plainFileSize(path);
  if (size === null || size > MANIFEST_MAX_BYTES) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/** Whether a manifest names the pin's own files: the same kernel and system image, for the same computer and version. */
function samePinned(manifest: unknown, pin: RoomFilesPin): boolean {
  if (typeof manifest !== "object" || manifest === null) return false;
  const record = manifest as Record<string, unknown>;
  if (record.arch !== pin.arch || record.version !== pin.version) return false;
  const entries = [manifestEntry(record.kernel), manifestEntry(record.rootfs)];
  return pin.files.every((file, index) => {
    const entry = entries[index];
    return entry !== null && entry !== undefined && entry.file === file.name && entry.bytes === file.bytes && entry.sha256 === file.sha256;
  });
}

/**
 * What a room's folder holds, against the pin:
 *   - "none": no system files there.
 *   - "current": the pinned files (by their manifest; the room checks the bytes before every job).
 *   - "outdated": files this app downloaded before, for another pin. A download replaces them.
 *   - "other": files built on this computer (scripts/build-job-room-image.sh). They are left alone.
 */
export function roomFilesOnDisk(dir: string, pin: RoomFilesPin): "none" | "current" | "outdated" | "other" {
  if (plainFileSize(join(dir, MANIFEST)) === null) return "none";
  if (samePinned(readSmallJson(join(dir, MANIFEST)), pin)) return "current";
  return plainFileSize(join(dir, ROOM_FILES_RECORD)) !== null ? "outdated" : "other";
}

/** The room's folder in the app's data folder, where a download writes too. */
export function roomFilesPlaces(userDataPath: string): { readonly target: string } {
  return { target: join(userDataPath, ROOM_FILES_DIR) };
}

/** Where one file comes down before it takes its name. */
export function roomFilePartial(dir: string, name: string): string {
  return join(dir, `.${name}${PARTIAL}`);
}

/** What the download record says the partial files are for. */
function downloadRecord(pin: RoomFilesPin): { readonly arch: RoomArch; readonly files: readonly string[] } {
  return { arch: pin.arch, files: pin.files.map((file) => `${file.name} ${file.bytes} ${file.sha256}`) };
}

function downloadingFor(dir: string, pin: RoomFilesPin): boolean {
  return JSON.stringify(readSmallJson(join(dir, ROOM_FILES_DOWNLOADING))) === JSON.stringify(downloadRecord(pin));
}

/** How many of the pin's bytes a download that stopped already left in the room's folder. */
export function roomFilesHave(userDataPath: string, pin: RoomFilesPin): number {
  const { target } = roomFilesPlaces(userDataPath);
  if (!downloadingFor(target, pin)) return 0;
  let have = 0;
  for (const file of pin.files) {
    const part = plainFileSize(roomFilePartial(target, file.name));
    if (part !== null && part <= file.bytes) have += part;
  }
  return have;
}

/** How far a download is: bytes of the room's files on this computer, of all there are. */
export interface RoomFilesProgress {
  readonly phase: "downloading" | "checking";
  readonly received: number;
  readonly total: number;
}

/**
 * Why a download did not finish. `message` is one plain sentence for the
 * person; `detail` is for the log only.
 *   - mismatch: what came was not the pinned files. Everything downloaded is deleted.
 *   - stopped: the connection broke off. What came stays, and the next try goes on from there.
 *   - offline: nothing answered.
 *   - unavailable: the place that serves the files refused (not found, busy).
 *   - space: not enough free disk space.
 *   - disk: the files could not be written.
 *   - cancelled: the person stopped it. What came stays.
 */
export type RoomFilesFailure = "mismatch" | "stopped" | "offline" | "unavailable" | "space" | "disk" | "cancelled";

export class RoomFilesError extends Error {
  constructor(
    readonly failure: RoomFilesFailure,
    message: string,
    readonly detail: string = message,
  ) {
    super(message);
    this.name = "RoomFilesError";
  }
}

const MIB = 1024 * 1024;

/** A size as the app names a download's size everywhere: "MB" is 2^20 bytes (whisperDownload.ts). */
export function roomFilesSize(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / MIB))} MB`;
}

/** The sentences a download that did not finish is said in. */
export const ROOM_FILES_WORDS = {
  mismatch: "The download did not match the job room AgenC expects, so it was deleted. Try again.",
  stopped: "The download stopped before it finished. Try again to go on from where it stopped.",
  offline: "The download could not reach the server. Try again later.",
  unavailable: "The job room cannot be downloaded right now. Try again later.",
  space: (bytes: number): string => `There is not enough free disk space for the job room. It needs ${roomFilesSize(bytes)}.`,
  disk: "The job room could not be saved on this computer.",
  cancelled: "The download was cancelled.",
} as const;

/** The part of a WHATWG Response the download reads. */
export interface RoomFetchResponse {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  readonly body: ReadableStream<Uint8Array> | null;
}

/**
 * A fetch that does not follow redirects itself (redirect "manual"): it answers
 * a redirect with its status and Location. The app passes manualRedirectFetch
 * over Electron's net.request; Node's own fetch behaves the same.
 */
export type RoomFetch = (
  url: string,
  init: {
    readonly redirect: "manual";
    readonly credentials: "omit";
    /** Hundreds of megabytes: never a second copy in an HTTP cache. */
    readonly cache: "no-store";
    readonly headers: Record<string, string>;
    readonly signal?: AbortSignal;
  },
) => Promise<RoomFetchResponse>;

/** A try that broke off, for the log: the download goes on by itself from byte `from` of `file` after `afterMs`. */
export interface RoomFilesResume {
  readonly file: string;
  readonly from: number;
  readonly afterMs: number;
  /** Why the try stopped. */
  readonly detail: string;
}

export interface RoomFilesDownload {
  readonly pin: RoomFilesPin;
  readonly userDataPath: string;
  readonly fetch: RoomFetch;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: RoomFilesProgress) => void;
  /** A try broke off and the download goes on by itself. */
  readonly onResume?: (resume: RoomFilesResume) => void;
  /** Free bytes on the disk that holds `dir`, or null when that cannot be told. Tests pass their own. */
  readonly freeBytes?: (dir: string) => number | null;
  readonly now?: () => number;
  /** How long the server may stay silent before a try counts as stopped. Tests set it short. */
  readonly idleMs?: number;
  /** The pauses before each resume in a row that goes on by itself (RESUME_DELAYS_MS). Tests set them short, or none. */
  readonly resumeDelaysMs?: readonly number[];
}

function diskFree(dir: string): number | null {
  try {
    const stats = statfsSync(dir);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

/** A redirect's target, when it may be followed: https, or http from and to this computer only. */
function nextUrl(location: string | null, from: string): string | null {
  if (location === null || location.length > 8192) return null;
  try {
    const current = new URL(from);
    const next = new URL(location, from);
    if (next.protocol === "https:") return next.href;
    if (next.protocol === "http:" && current.protocol === "http:" && isLoopback(current.hostname) && isLoopback(next.hostname)) {
      return next.href;
    }
  } catch {
    // not an address
  }
  return null;
}

function aborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function cancelled(): RoomFilesError {
  return new RoomFilesError("cancelled", ROOM_FILES_WORDS.cancelled);
}

function isNoSpace(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOSPC" || code === "EDQUOT";
}

/** A write that failed, said as the person needs it: no room on the disk, or no way to save. */
function writeFailure(error: unknown, bytes: number): RoomFilesError {
  return isNoSpace(error)
    ? new RoomFilesError("space", ROOM_FILES_WORDS.space(bytes), String(error))
    : new RoomFilesError("disk", ROOM_FILES_WORDS.disk, String(error));
}

/**
 * Silence on one try's connection: the request is ended when nothing came
 * for `idleMs` (`silent` then says why), and when the person cancels. An
 * answer and every chunk of the body poke it, so a slow file that keeps
 * coming is never ended by it, however long it takes.
 */
interface QuietWatch {
  readonly signal: AbortSignal;
  /** Something came: the silence starts again from now. */
  poke(): void;
  /** The try was ended because nothing came for `idleMs`. */
  silent(): boolean;
  stop(): void;
}

function watchSilence(outer: AbortSignal | undefined, idleMs: number): QuietWatch {
  const controller = new AbortController();
  let silent = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const forward = (): void => controller.abort();
  if (outer?.aborted === true) controller.abort();
  else outer?.addEventListener("abort", forward, { once: true });
  const poke = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      silent = true;
      controller.abort();
    }, idleMs);
    timer.unref?.();
  };
  poke();
  return {
    signal: controller.signal,
    poke,
    silent: () => silent,
    stop: () => {
      if (timer !== undefined) clearTimeout(timer);
      outer?.removeEventListener("abort", forward);
    },
  };
}

/** Ask for a file, following each redirect only after checking where it goes. */
async function request(
  fetch: RoomFetch,
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal | undefined,
  watch: QuietWatch,
  idleMs: number,
): Promise<RoomFetchResponse> {
  let target = url;
  // The bytes as they are kept, never packed on the way: they are counted and hashed as they come.
  const asked = { "Accept-Encoding": "identity", ...headers };
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    let response: RoomFetchResponse;
    try {
      response = await fetch(target, { redirect: "manual", credentials: "omit", cache: "no-store", headers: asked, signal: watch.signal });
    } catch (error) {
      if (aborted(signal)) throw cancelled();
      if (watch.silent()) throw new RoomFilesError("stopped", ROOM_FILES_WORDS.stopped, `no answer from ${new URL(target).host} for ${idleMs} ms`);
      throw new RoomFilesError("offline", ROOM_FILES_WORDS.offline, `no answer from ${new URL(target).host} (${String(error)})`);
    }
    watch.poke();
    if (!REDIRECT_STATUSES.has(response.status)) return response;
    const location = response.headers.get("location");
    await response.body?.cancel().catch(() => undefined);
    const next = nextUrl(location, target);
    if (next === null) {
      throw new RoomFilesError("unavailable", ROOM_FILES_WORDS.unavailable, `a redirect that is not followed (${String(location).slice(0, 120)})`);
    }
    target = next;
  }
  throw new RoomFilesError("unavailable", ROOM_FILES_WORDS.unavailable, "too many redirects");
}

/** Feed a file's first `bytes` to `hash`, so a resumed download is checked from its first byte. */
async function hashExisting(path: string, hash: Hash, bytes: number, signal?: AbortSignal): Promise<void> {
  if (bytes === 0) return;
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(path, { start: 0, end: bytes - 1 });
    const stop = (): void => {
      stream.destroy();
      reject(cancelled());
    };
    signal?.addEventListener("abort", stop, { once: true });
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", (error) => {
      signal?.removeEventListener("abort", stop);
      reject(new RoomFilesError("disk", ROOM_FILES_WORDS.disk, `reading ${path} (${String(error)})`));
    });
    stream.on("end", () => {
      signal?.removeEventListener("abort", stop);
      resolve();
    });
  });
}

/** "bytes 100-999/1000": the range a 206 answer holds, or null when it is not one. */
function contentRange(value: string | null): { readonly start: number; readonly end: number; readonly total: number } | null {
  const match = /^bytes (\d{1,15})-(\d{1,15})\/(\d{1,15})$/.exec((value ?? "").trim());
  return match === null ? null : { start: Number(match[1]), end: Number(match[2]), total: Number(match[3]) };
}

/** A folder of this app's own: made when missing, and never a link (a link there is removed, not followed). */
async function ownFolder(path: string): Promise<void> {
  try {
    const info = await lstat(path);
    if (info.isDirectory()) return;
    await rm(path, { force: true });
  } catch {
    // not there
  }
  await mkdir(path, { recursive: true, mode: 0o700 });
}

/**
 * Download the pinned files into the room's folder, every byte checked before
 * any of them takes its name. Resolves once they are in place; throws
 * RoomFilesError otherwise. Nothing that was there is written over in place,
 * and a download that does not finish leaves it as it was. A connection that
 * breaks off goes on by itself a few times (receiveRoomFile). A cancel, or one
 * that kept breaking off, keeps the partial files, and the next call goes on
 * from them with a range request (or from the start, when the server does not
 * do ranges).
 */
export async function downloadRoomFiles(options: RoomFilesDownload): Promise<void> {
  const { pin, userDataPath, fetch, signal } = options;
  const now = options.now ?? Date.now;
  const dir = roomFilesPlaces(userDataPath).target;
  if (aborted(signal)) throw cancelled();
  try {
    await mkdir(userDataPath, { recursive: true });
    await ownFolder(dir);
    if (!downloadingFor(dir, pin)) {
      // Partial files there are for other files (an earlier pin): none of them count.
      await dropPartials(dir);
      await writeInPlace(dir, ROOM_FILES_DOWNLOADING, `${JSON.stringify(downloadRecord(pin))}\n`, 0o600);
    }
  } catch (error) {
    throw writeFailure(error, pin.bytes);
  }

  const have = roomFilesHave(userDataPath, pin);
  const free = (options.freeBytes ?? diskFree)(dir);
  if (free !== null && free < pin.bytes - have + SPACE_MARGIN_BYTES) {
    throw new RoomFilesError("space", ROOM_FILES_WORDS.space(pin.bytes - have), `${free} bytes free`);
  }

  let received = have;
  let reported = Number.NEGATIVE_INFINITY;
  const report = (phase: RoomFilesProgress["phase"], force = false): void => {
    const time = now();
    if (!force && time - reported < PROGRESS_INTERVAL_MS) return;
    reported = time;
    options.onProgress?.({ phase, received: Math.max(0, Math.min(received, pin.bytes)), total: pin.bytes });
  };
  report("downloading", true);

  /** What came is not the pinned files: what this download wrote is deleted, and nothing else. */
  const mismatch = async (detail: string): Promise<never> => {
    await dropPartials(dir).catch(() => undefined);
    await rm(join(dir, ROOM_FILES_DOWNLOADING), { force: true }).catch(() => undefined);
    throw new RoomFilesError("mismatch", ROOM_FILES_WORDS.mismatch, detail);
  };

  const ready: Array<{ readonly from: string; readonly to: string }> = [];
  for (const file of pin.files) {
    const final = join(dir, file.name);
    const partial = roomFilePartial(dir, file.name);
    if (plainFileSize(final) === file.bytes) {
      // Already in its place (the same file in an earlier pin, or a run that stopped among its renames): kept when it checks.
      report("checking", true);
      const inPlace = createHash("sha256");
      await hashExisting(final, inPlace, file.bytes, signal);
      if (inPlace.digest("hex") === file.sha256) {
        const stale = plainFileSize(partial);
        if (stale !== null) {
          await rm(partial, { force: true });
          if (stale <= file.bytes) received -= stale;
        }
        received += file.bytes;
        continue;
      }
    }
    try {
      await clearNonFile(partial);
    } catch (error) {
      throw writeFailure(error, file.bytes);
    }
    let offset = plainFileSize(partial) ?? 0;
    if (offset > file.bytes) {
      // Longer than the file can be (and not counted in `have`): it starts again.
      await rm(partial, { force: true });
      offset = 0;
    }
    await receiveRoomFile({
      file, partial, offset, fetch, signal, mismatch, idleMs: options.idleMs,
      resumeDelaysMs: options.resumeDelaysMs, onResume: options.onResume,
      checking: () => report("checking", true),
      restart: (from) => {
        received -= from;
        report("downloading", true);
      },
      progress: (bytes) => {
        received += bytes;
        report("downloading");
      },
    });
    ready.push({ from: partial, to: join(dir, file.name) });
    report("downloading", true);
  }

  // Every file is the pinned one and on the disk. Only now do they take their names, one rename each, so a
  // room that holds an older file open keeps reading it; then the note that this app downloaded them, and
  // the manifest last. Files of the download these replace that the pin does not name go after.
  report("checking", true);
  // Cancelled now: every file is checked and kept, and the next download only gives them their names.
  if (aborted(signal)) throw cancelled();
  try {
    const previous = plainFileSize(join(dir, ROOM_FILES_RECORD)) !== null ? listedFiles(readSmallJson(join(dir, MANIFEST))) : [];
    for (const { from, to } of ready) {
      await clearNonFile(to);
      await rename(from, to);
    }
    const record = {
      release: pin.release,
      arch: pin.arch,
      version: pin.version,
      files: pin.files.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 })),
    };
    await writeInPlace(dir, ROOM_FILES_RECORD, `${JSON.stringify(record, null, 2)}\n`, 0o644);
    await writeInPlace(dir, MANIFEST, `${JSON.stringify(pin.manifest, null, 2)}\n`, 0o644);
    await rm(join(dir, ROOM_FILES_DOWNLOADING), { force: true });
    for (const name of previous) {
      if (!pin.files.some((file) => file.name === name)) await rm(join(dir, name), { force: true });
    }
    await syncFolder(dir);
  } catch (error) {
    throw writeFailure(error, pin.bytes);
  }
}

/** One pinned file to bring in, from `offset` bytes already kept in `partial`. */
export interface RoomFileStep {
  readonly file: RoomFile;
  readonly partial: string;
  readonly offset: number;
  readonly fetch: RoomFetch;
  readonly signal?: AbortSignal;
  readonly mismatch: (detail: string) => Promise<never>;
  /** The kept part is being checked from its first byte. */
  readonly checking: () => void;
  /** The server sent the whole file although only its end was asked for: the `from` bytes counted for it start again. */
  readonly restart: (from: number) => void;
  /** Bytes just written. */
  readonly progress: (bytes: number) => void;
  readonly idleMs?: number;
  readonly resumeDelaysMs?: readonly number[];
  readonly onResume?: (resume: RoomFilesResume) => void;
}

/**
 * Check the kept part and bring in the rest of one pinned file. A try that
 * broke off goes on by itself from where it stopped, as Resume does
 * (RESUME_DELAYS_MS): never after a mismatch, a refusal, a disk that is full or
 * a cancel, never after a try that heard nothing at all for `idleMs`, and only
 * when the kept part is just what this download wrote.
 */
export async function receiveRoomFile(step: RoomFileStep): Promise<void> {
  const { file, partial, signal } = step;
  const idleMs = step.idleMs ?? IDLE_MS;
  const pauses = step.resumeDelaysMs ?? RESUME_DELAYS_MS;
  let offset = step.offset;
  // Tries in a row after which the kept part did not grow by RESUME_PROGRESS_BYTES.
  let fruitless = 0;
  for (;;) {
    if (aborted(signal)) throw cancelled();
    const hash = createHash("sha256");
    if (offset > 0) {
      step.checking();
      await hashExisting(partial, hash, offset, signal);
    }
    if (offset >= file.bytes) {
      if (hash.digest("hex") !== file.sha256) await step.mismatch(file.name + " differs from its pin");
      try { await syncFile(partial); } catch (error) { throw writeFailure(error, file.bytes); }
      return;
    }
    // Where this try's bytes start (0 again when the server sends the whole file), and how many it brought.
    let start = offset;
    let brought = 0;
    const watch = watchSilence(signal, idleMs);
    let stopped: RoomFilesError;
    try {
      const digest = await fetchWatched({
        file, partial, offset, hash, fetch: step.fetch, signal, mismatch: step.mismatch, idleMs,
        restart: (from) => {
          start = 0;
          brought = 0;
          step.restart(from);
        },
        progress: (bytes) => {
          brought += bytes;
          step.progress(bytes);
        },
      }, watch);
      if (digest !== file.sha256) await step.mismatch(file.name + " differs from its pin");
      return;
    } catch (error) {
      if (!(error instanceof RoomFilesError) || (error.failure !== "stopped" && error.failure !== "offline") || aborted(signal)) throw error;
      stopped = error;
    } finally {
      watch.stop();
    }
    const kept = plainFileSize(partial) ?? 0;
    fruitless = kept >= offset + RESUME_PROGRESS_BYTES ? 0 : fruitless + 1;
    const pause = pauses[Math.max(0, fruitless - 1)];
    if (pause === undefined || (watch.silent() && brought === 0) || kept !== start + brought) throw stopped;
    step.onResume?.({ file: file.name, from: kept, afterMs: pause, detail: stopped.detail });
    await rest(pause, signal);
    offset = kept;
  }
}

/** Wait `ms` before a try goes on, or stop at once when the person cancels. */
function rest(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (aborted(signal)) {
      reject(cancelled());
      return;
    }
    const stop = (): void => {
      clearTimeout(timer);
      reject(cancelled());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/**
 * One try at bringing one file in from `offset`, hashing and writing as it
 * comes, and give back its SHA-256. `hash` already holds the first `offset`
 * bytes. `watch` ends the try when the server is silent for `idleMs`.
 */
async function fetchWatched(step: {
  readonly file: RoomFile;
  readonly partial: string;
  readonly offset: number;
  readonly hash: Hash;
  readonly fetch: RoomFetch;
  readonly signal?: AbortSignal;
  readonly mismatch: (detail: string) => Promise<never>;
  readonly restart: (from: number) => void;
  readonly progress: (bytes: number) => void;
  readonly idleMs: number;
}, watch: QuietWatch): Promise<string> {
  const { file, partial, fetch, signal, mismatch } = step;
  let offset = step.offset;
  let hash = step.hash;
  const response = await request(fetch, file.url, offset > 0 ? { Range: `bytes=${offset}-` } : {}, signal, watch, step.idleMs);
  const drop = async (): Promise<void> => {
    await response.body?.cancel().catch(() => undefined);
  };
  if (response.status === 416 && offset > 0) {
    // The served file is shorter than what already came: it is not the pinned file.
    await drop();
    return await mismatch(`${file.name}: the server's copy is shorter than ${offset} bytes`);
  }
  if (response.status === 206 && offset > 0) {
    const range = contentRange(response.headers.get("content-range"));
    if (range === null || range.start !== offset || range.end !== file.bytes - 1 || range.total !== file.bytes) {
      await drop();
      return await mismatch(`${file.name}: the server sent ${response.headers.get("content-range") ?? "no range"}`);
    }
  } else if (response.status === 200) {
    if (offset > 0) {
      step.restart(offset);
      offset = 0;
      hash = createHash("sha256");
    }
  } else {
    await drop();
    throw new RoomFilesError("unavailable", ROOM_FILES_WORDS.unavailable, `${file.name}: the server answered ${response.status}`);
  }
  if (response.body === null) throw new RoomFilesError("stopped", ROOM_FILES_WORDS.stopped, `${file.name}: no body`);
  const declared = response.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared.trim()) && Number(declared) !== file.bytes - offset) {
    await drop();
    return await mismatch(`${file.name}: ${declared} bytes served, ${file.bytes - offset} expected`);
  }

  let handle: FileHandle;
  try {
    // Never through a link left under the file's name.
    const flags = (offset > 0 ? constants.O_RDWR : constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC) | (constants.O_NOFOLLOW ?? 0);
    handle = await open(partial, flags, 0o644);
  } catch (error) {
    await drop();
    throw writeFailure(error, file.bytes - offset);
  }
  const reader = response.body.getReader();
  let position = offset;
  let complete = false;
  try {
    for (;;) {
      let chunk: Awaited<ReturnType<typeof reader.read>>;
      try {
        chunk = await reader.read();
      } catch (error) {
        if (aborted(signal)) throw cancelled();
        const why = watch.silent() ? `nothing for ${step.idleMs} ms` : String(error);
        throw new RoomFilesError("stopped", ROOM_FILES_WORDS.stopped, `${file.name}: ${why}`);
      }
      if (chunk.done) {
        if (aborted(signal)) throw cancelled();
        if (watch.silent()) throw new RoomFilesError("stopped", ROOM_FILES_WORDS.stopped, `${file.name}: nothing for ${step.idleMs} ms`);
        break;
      }
      watch.poke();
      const value = chunk.value;
      if (position + value.byteLength > file.bytes) await mismatch(`${file.name}: more than ${file.bytes} bytes served`);
      hash.update(value);
      try {
        let written = 0;
        while (written < value.byteLength) {
          written += (await handle.write(value, written, value.byteLength - written, position + written)).bytesWritten;
        }
      } catch (error) {
        throw writeFailure(error, file.bytes - position);
      }
      position += value.byteLength;
      step.progress(value.byteLength);
      if (aborted(signal)) throw cancelled();
    }
    if (position !== file.bytes) {
      throw new RoomFilesError("stopped", ROOM_FILES_WORDS.stopped, `${file.name}: ended at ${position} of ${file.bytes} bytes`);
    }
    await handle.sync();
    complete = true;
  } finally {
    if (!complete) await reader.cancel().catch(() => undefined);
    await handle.close().catch(() => undefined);
  }
  return hash.digest("hex");
}

/**
 * Where a file of this app's goes, anything that is not a plain file is taken
 * away first: a link is unlinked (what it points to is never touched), an empty
 * folder removed. A folder with something in it is left as it is, never
 * emptied, and the write that follows fails.
 */
async function clearNonFile(path: string): Promise<void> {
  let info;
  try {
    info = await lstat(path);
  } catch {
    return;
  }
  if (info.isFile()) return;
  await removeOwn(path);
}

/** The partial files of this app's in the room's folder, and only those, deleted (never recursing into anything). */
async function dropPartials(dir: string): Promise<void> {
  for (const entry of await readdir(dir)) {
    if (PARTIAL_FILE.test(entry)) await removeOwn(join(dir, entry));
  }
}

/** One entry of this app's taken away: a file or a link unlinked, an empty folder removed; nothing is emptied. */
async function removeOwn(path: string): Promise<void> {
  let info;
  try {
    info = await lstat(path);
  } catch {
    return;
  }
  if (info.isDirectory()) await rmdir(path);
  else await unlink(path);
}

/** A small file of this app's written beside its place, on the disk, then given its name. */
async function writeInPlace(dir: string, name: string, text: string, mode: number): Promise<void> {
  const partial = roomFilePartial(dir, name);
  await clearNonFile(partial);
  const handle = await open(partial, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0), mode);
  try {
    await handle.writeFile(text);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(partial, join(dir, name));
}

/** Make sure a file's bytes are on the disk. */
async function syncFile(path: string): Promise<void> {
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Make sure the folder's new names are on the disk, where the system lets a folder be synced. */
export async function syncFolder(dir: string): Promise<void> {
  try {
    const handle = await open(dir, constants.O_RDONLY);
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // Not every system syncs a folder; the renames are done either way.
  }
}

/** The files a manifest names, when it names them as the room reads them. */
function listedFiles(manifest: unknown): string[] {
  if (typeof manifest !== "object" || manifest === null) return [];
  const record = manifest as Record<string, unknown>;
  return [manifestEntry(record.kernel), manifestEntry(record.rootfs)].flatMap((entry) => (entry === null ? [] : [entry.file]));
}
