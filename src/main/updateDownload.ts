/**
 * Downloads one update file named by a verified channel manifest and accepts
 * it only when its size and SHA-512 are exactly what the signed manifest
 * says. Nothing here touches Electron: callers pass the fetch (the app passes
 * Chromium's net.fetch), so every rule is unit tested in Node.
 */
import { replaceFile } from "./replaceFile.js";
import { createHash } from "node:crypto";
import { open, rm } from "node:fs/promises";
import { UpdateVerificationError } from "./updateManifest.js";

/** What a manifest says about one file, plus where it is served and saved. */
export interface VerifiedDownload {
  readonly url: string;
  readonly destination: string;
  readonly size: number;
  /** Base64 SHA-512 from the signed manifest. */
  readonly sha512: string;
  /** Release channels are HTTPS end to end, redirects included. */
  readonly requireHttps: boolean;
}

export interface DownloadProgress {
  readonly percent: number;
  readonly transferred: number;
  readonly total: number;
  readonly bytesPerSecond: number;
}

/** The part of a WHATWG Response the download reads. */
export interface DownloadResponse {
  readonly status: number;
  readonly url: string;
  readonly headers: { get(name: string): string | null };
  readonly body: ReadableStream<Uint8Array> | null;
}

export type DownloadFetcher = (url: string) => Promise<DownloadResponse>;

const PROGRESS_INTERVAL_MS = 250;

/**
 * Streams the file to `<destination>.partial`, hashing as it goes, and moves
 * it into place only after the size and digest match. A mismatch, a body
 * longer than the manifest allows, or a redirect off HTTPS on a release
 * channel is an UpdateVerificationError and leaves no file behind.
 */
export async function downloadVerifiedFile(
  target: VerifiedDownload,
  fetcher: DownloadFetcher,
  onProgress: (progress: DownloadProgress) => void = () => {},
  now: () => number = Date.now,
): Promise<void> {
  if (!Number.isSafeInteger(target.size) || target.size <= 0) throw new UpdateVerificationError("The signed manifest gives no size for the update");
  const partial = `${target.destination}.partial`;
  await rm(partial, { force: true });
  const response = await fetcher(target.url);
  const refuse = async (error: Error): Promise<never> => {
    await response.body?.cancel().catch(() => undefined);
    throw error;
  };
  if (target.requireHttps && !(response.url || target.url).startsWith("https://")) {
    await refuse(new UpdateVerificationError("The update download was not served over HTTPS"));
  }
  if (response.status !== 200 || response.body === null) await refuse(new Error(`The update download answered ${response.status}`));
  const declared = response.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) !== target.size) {
    await refuse(new UpdateVerificationError(`The update download is ${declared} bytes, not the ${target.size} the signed manifest lists`));
  }
  const hash = createHash("sha512");
  const file = await open(partial, "wx", 0o600);
  const reader = response.body!.getReader();
  const started = now();
  let transferred = 0;
  let reported = 0;
  let complete = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      transferred += value.byteLength;
      if (transferred > target.size) {
        throw new UpdateVerificationError("The update download is larger than the signed manifest allows");
      }
      hash.update(value);
      let offset = 0;
      while (offset < value.byteLength) offset += (await file.write(value, offset, value.byteLength - offset)).bytesWritten;
      const time = now();
      if (time - reported >= PROGRESS_INTERVAL_MS || transferred === target.size) {
        reported = time;
        const seconds = Math.max((time - started) / 1000, 0.001);
        onProgress({ percent: (transferred / target.size) * 100, transferred, total: target.size, bytesPerSecond: Math.round(transferred / seconds) });
      }
    }
    if (transferred !== target.size) {
      throw new UpdateVerificationError(`The update download ended at ${transferred} of ${target.size} bytes`);
    }
    if (hash.digest("base64") !== target.sha512) {
      throw new UpdateVerificationError("The downloaded update does not match the SHA-512 in the signed release manifest");
    }
    await file.sync();
    complete = true;
  } finally {
    await file.close().catch(() => undefined);
    if (!complete) {
      await reader.cancel().catch(() => undefined);
      await rm(partial, { force: true }).catch(() => undefined);
    }
  }
  await replaceFile(partial, target.destination);
}
