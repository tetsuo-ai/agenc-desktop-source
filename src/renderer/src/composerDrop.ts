/**
 * What a drag brings the composer, read from the DataTransfer alone.
 *
 * A file from Finder, Photos or another app arrives in `files`; the preload
 * turns it into a path. An image dragged out of a web page usually carries
 * no file at all, only `text/uri-list` (and often `text/html`), so those
 * URLs are kept for the main process to fetch. Anything else, plain text
 * for instance, is not an attachment and is left to the browser default.
 */

export interface DroppedTransferPlan {
  readonly files: readonly File[];
  readonly imageUrls: readonly string[];
}

export interface TransferLike {
  readonly files?: ArrayLike<File> | null;
  readonly types?: ArrayLike<string> | null;
  readonly getData?: (type: string) => string;
}

/** Same ceiling as the attachment strip; extra URLs are dropped, not queued. */
export const DROPPED_IMAGE_URL_LIMIT = 8;

const IMAGE_URL = /^(?:https?:\/\/\S+|data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+)$/iu;

function readData(transfer: TransferLike, type: string): string {
  try {
    return transfer.getData?.(type) ?? "";
  } catch {
    return "";
  }
}

export function planDroppedTransfer(
  transfer: TransferLike | null | undefined,
): DroppedTransferPlan {
  if (transfer === null || transfer === undefined) {
    return { files: [], imageUrls: [] };
  }
  const files = transfer.files ? [...Array.from(transfer.files)] : [];
  if (files.length > 0) return { files, imageUrls: [] };
  const candidates = [
    ...readData(transfer, "text/uri-list").split(/\r?\n/u),
    readData(transfer, "text/plain"),
  ];
  const imageUrls: string[] = [];
  for (const raw of candidates) {
    const value = raw.trim();
    // uri-list comments start with #; a bare fragment is not a URL either.
    if (value.length === 0 || value.startsWith("#")) continue;
    if (!IMAGE_URL.test(value) || imageUrls.includes(value)) continue;
    imageUrls.push(value);
    if (imageUrls.length >= DROPPED_IMAGE_URL_LIMIT) break;
  }
  return { files: [], imageUrls };
}

/**
 * During dragover Chromium exposes only the types, never the payload, so a
 * drop is welcomed whenever files or URLs are on their way.
 */
export function transferCarriesAttachable(
  transfer: TransferLike | null | undefined,
): boolean {
  const types = transfer?.types ? Array.from(transfer.types) : [];
  return types.includes("Files") || types.includes("text/uri-list");
}
