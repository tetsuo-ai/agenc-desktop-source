import { constants } from "node:fs";
import { chmod, mkdir, open, writeFile } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve } from "node:path";

/** Fits inside Core's 16 MiB JSON frame after base64 expansion. */
export const MAX_RECORDING_BYTES = 10 * 1024 * 1024;

const RECORDING_FORMATS = {
  "audio/webm": { extension: "webm", mimeType: "audio/webm" },
  "audio/ogg": { extension: "ogg", mimeType: "audio/ogg" },
  "audio/mp4": { extension: "m4a", mimeType: "audio/mp4" },
} as const;

export type SupportedRecordingMimeType = keyof typeof RECORDING_FORMATS;

/** Drop codec parameters while retaining the actual MediaRecorder container. */
export function normalizeRecordingMimeType(mimeType: string): SupportedRecordingMimeType {
  const base = mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (base in RECORDING_FORMATS) {
    return base as SupportedRecordingMimeType;
  }
  throw new Error("Unsupported recording format");
}

export function recordingExtensionForMime(mimeType: string): string {
  return RECORDING_FORMATS[normalizeRecordingMimeType(mimeType)].extension;
}

export function audioMimeTypeForPath(path: string): string {
  switch (extname(path).toLowerCase()) {
    case ".webm":
      return "audio/webm";
    case ".ogg":
    case ".oga":
      return "audio/ogg";
    case ".m4a":
    case ".mp4":
      return "audio/mp4";
    case ".mp3":
      return "audio/mpeg";
    case ".wav":
      return "audio/wav";
    case ".opus":
      return "audio/opus";
    case ".flac":
      return "audio/flac";
    default:
      throw new Error("Unsupported recording format");
  }
}

export const recordingMimeTypeForPath = audioMimeTypeForPath;

/** True only when candidate is a child of directory, never the directory itself. */
export function pathIsInside(directory: string, candidate: string): boolean {
  const child = relative(resolve(directory), resolve(candidate));
  return child.length > 0 && !child.startsWith("..") && !isAbsolute(child);
}

/** Existing profiles may predate the private-mode rule, so always chmod. */
export async function ensurePrivateRecordingDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  await chmod(path, 0o700);
}

export async function writePrivateRecording(
  path: string,
  bytes: Uint8Array,
): Promise<void> {
  await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
  await chmod(path, 0o600);
}

export interface ApprovedFileIdentity {
  readonly dev: number;
  readonly ino: number;
}

export function fileIdentity(info: {
  readonly dev: number;
  readonly ino: number;
}): ApprovedFileIdentity {
  return { dev: info.dev, ino: info.ino };
}

type PositionalRead = (
  buffer: Uint8Array,
  offset: number,
  length: number,
  position: number,
) => Promise<number>;

/**
 * Read exactly the size observed by fstat, plus at most one sentinel byte.
 * The sentinel detects a file that grew after validation without ever asking
 * Node to allocate or read an unbounded amount of attacker-controlled data.
 */
export async function readBoundedAudioBytes(
  read: PositionalRead,
  expectedSize: number,
): Promise<Uint8Array> {
  if (
    !Number.isSafeInteger(expectedSize) ||
    expectedSize <= 0 ||
    expectedSize > MAX_RECORDING_BYTES
  ) {
    throw new Error("Recording is empty, unavailable, or too large");
  }

  const bytes = Buffer.alloc(expectedSize + 1);
  let offset = 0;
  while (offset < bytes.byteLength) {
    const bytesRead = await read(
      bytes,
      offset,
      bytes.byteLength - offset,
      offset,
    );
    if (bytesRead <= 0) break;
    offset += bytesRead;
  }
  if (offset !== expectedSize) {
    throw new Error("Recording changed while it was being read");
  }
  return bytes.subarray(0, expectedSize);
}

/**
 * Open once, reject symlinks, bind the approved inode, then read through the
 * same handle. This closes the realpath/stat/readFile replacement window for
 * files selected from directories the app does not control.
 */
export async function readApprovedAudioFile(
  path: string,
  expectedIdentity?: ApprovedFileIdentity,
): Promise<Uint8Array> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size <= 0) {
      throw new Error("Recording is empty or unavailable");
    }
    if (
      expectedIdentity !== undefined &&
      (info.dev !== expectedIdentity.dev || info.ino !== expectedIdentity.ino)
    ) {
      throw new Error("Approved audio file changed before transcription");
    }
    if (info.size > MAX_RECORDING_BYTES) {
      throw new Error("Recording must be 10MB or smaller");
    }
    return await readBoundedAudioBytes(
      async (buffer, offset, length, position) =>
        (await handle.read(buffer, offset, length, position)).bytesRead,
      info.size,
    );
  } finally {
    await handle.close().catch(() => {});
  }
}
