import type { DisplayAttachment } from "./types.js";

/** Drop malformed entries without losing the rest of a Core completion. */
export function displayAttachmentsFrom(value: unknown): readonly DisplayAttachment[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 8).flatMap((entry: unknown) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return [];
    const record = entry as Record<string, unknown>;
    const kind = record.kind;
    if (typeof kind !== "string" || kind !== "chart" && kind !== "table" && kind !== "image" && kind !== "file") return [];
    if (typeof record.id !== "string" || typeof record.digest !== "string" || typeof record.title !== "string" ||
        typeof record.mimeType !== "string" || typeof record.size !== "number") return [];
    return [{
      id: record.id,
      digest: record.digest,
      kind,
      title: record.title.slice(0, 120),
      mimeType: record.mimeType,
      size: record.size,
      ...(record.data !== undefined ? { data: record.data } : {}),
    }];
  });
}
