import type { WhisperModel, WhisperStatus } from "../../shared/whisper.js";

/**
 * A speech model is downloaded only when the person asks: from Settings, or
 * from the note voice input shows when the selected model is not on this
 * computer. Setup never downloads one.
 */

/** No new bytes for this long, after at least one measurement, is a stalled download. */
export const WHISPER_DOWNLOAD_STALL_MS = 15_000;

export type WhisperDownloadProgress = Readonly<{
  /** The model being downloaded. */
  model: WhisperModel;
  /** Bytes Core has written, or null until the first measurement. */
  receivedBytes: number | null;
  /** The model's size as Core reports it, or null when Core gave none. */
  totalBytes: number | null;
  /** Measured bytes, then none for WHISPER_DOWNLOAD_STALL_MS. */
  stalled: boolean;
}>;

export const WHISPER_MODEL_NAMES: Readonly<Record<WhisperModel, string>> = { base: "Base", small: "Small" };

/** The size Core reports for a model, or null when it reported none. */
export function whisperModelBytes(status: WhisperStatus | null | undefined, model: WhisperModel): number | null {
  const bytes = status?.models.find(entry => entry.id === model)?.bytes;
  return typeof bytes === "number" && Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null;
}

export function whisperModelInstalled(status: WhisperStatus | null | undefined, model: WhisperModel): boolean {
  return status?.available === true && status.models.some(entry => entry.id === model && entry.installed);
}

const MIB = 1024 * 1024;

/** "141 MB". MB is 2^20 bytes everywhere the app names a speech model's size. */
export function formatWhisperSize(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / MIB))} MB`;
}

/**
 * "35 of 141 MB", or "35 MB" when Core gave no size. The count rounds down,
 * so it never claims bytes that have not arrived.
 */
export function formatWhisperDownload(receivedBytes: number, totalBytes: number | null): string {
  if (totalBytes === null || totalBytes <= 0) return `${Math.floor(receivedBytes / MIB)} MB`;
  const total = Math.round(totalBytes / MIB);
  const received = receivedBytes >= totalBytes ? total : Math.min(total, Math.floor(receivedBytes / MIB));
  return `${received} of ${total} MB`;
}

/** How much of the model has arrived, from 0 to 1, or null while that is not known. */
export function whisperDownloadFraction(download: WhisperDownloadProgress): number | null {
  const { receivedBytes, totalBytes } = download;
  if (receivedBytes === null || totalBytes === null || totalBytes <= 0) return null;
  return Math.min(1, Math.max(0, receivedBytes / totalBytes));
}

/** What a download is doing, in the app's lowercase ticker words. */
export function whisperDownloadPhrase(download: WhisperDownloadProgress): string {
  const { receivedBytes, totalBytes } = download;
  // Every byte is in: Core is checking and placing the file.
  if (receivedBytes !== null && totalBytes !== null && receivedBytes >= totalBytes) return "checking the speech model";
  return download.stalled ? "download stalled, still waiting" : "downloading the speech model";
}
