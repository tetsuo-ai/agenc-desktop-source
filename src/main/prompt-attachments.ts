import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { extname } from "node:path";

import type { MessageContent } from "../vendor/agenc-sdk/index.js";
import type { ApprovedFileIdentity } from "./audio-recording.js";
import {
  MAX_NATIVE_IMAGE_ATTACHMENTS,
  MAX_NATIVE_IMAGE_PAYLOAD_BYTES,
  MAX_NATIVE_IMAGE_SOURCE_BYTES,
  nativeImageProviderRejection,
  nativeImageMimeTypeForPath,
} from "../shared/promptAttachments.js";

export {
  MAX_NATIVE_IMAGE_ATTACHMENTS,
  MAX_NATIVE_IMAGE_PAYLOAD_BYTES,
  MAX_NATIVE_IMAGE_SOURCE_BYTES,
};

export function imageMimeTypeForPath(path: string): string {
  // Keep extension parsing at the shared renderer/main policy boundary. The
  // extname check rejects extension-less and misleading trailing-dot paths.
  const extension = extname(path);
  const mimeType = extension.length > 1
    ? nativeImageMimeTypeForPath(path)
    : undefined;
  if (mimeType === undefined) {
    throw new Error("Unsupported image attachment format");
  }
  return mimeType;
}

export function parsePromptImageAttachments(value: unknown): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new Error("Image attachments must be an array");
  }
  if (value.length > MAX_NATIVE_IMAGE_ATTACHMENTS) {
    throw new Error(
      `Up to ${MAX_NATIVE_IMAGE_ATTACHMENTS} image attachments may be sent`,
    );
  }
  const paths: string[] = [];
  for (const path of value) {
    if (typeof path !== "string" || path.trim().length === 0) {
      throw new Error("Every image attachment path must be a nonempty string");
    }
    if (!paths.includes(path)) paths.push(path);
  }
  return paths;
}

/**
 * Reads the exact inode approved by `agenc:fileInfo`. Opening with NOFOLLOW
 * and re-checking dev/ino prevents a selected file from being swapped for a
 * symlink or another file between the picker and Send.
 */
export async function readApprovedImageDataUrl(
  path: string,
  expectedIdentity: ApprovedFileIdentity,
  encodedBudgetBytes = MAX_NATIVE_IMAGE_PAYLOAD_BYTES,
  provider?: string | null,
): Promise<string> {
  const mimeType = imageMimeTypeForPath(path);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size <= 0) {
      throw new Error("Image attachment is empty or unavailable");
    }
    const providerRejection = nativeImageProviderRejection(
      path,
      Number(info.size),
      provider,
    );
    if (providerRejection !== null) throw new Error(providerRejection);
    if (info.size > MAX_NATIVE_IMAGE_SOURCE_BYTES) {
      throw new Error("Image attachments exceed the 7 MB source limit");
    }
    if (info.dev !== expectedIdentity.dev || info.ino !== expectedIdentity.ino) {
      throw new Error("Approved image attachment changed before sending");
    }
    const header = `data:${mimeType};base64,`;
    const encodedBytes =
      Buffer.byteLength(header) + 4 * Math.ceil(Number(info.size) / 3);
    if (encodedBytes > encodedBudgetBytes) {
      throw new Error("Image attachments exceed the message payload limit");
    }
    const bytes = Buffer.alloc(Number(info.size));
    let offset = 0;
    while (offset < bytes.byteLength) {
      const { bytesRead } = await handle.read(
        bytes,
        offset,
        bytes.byteLength - offset,
        offset,
      );
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    if (offset !== bytes.byteLength) {
      throw new Error("Image attachment changed while it was being read");
    }
    return `${header}${bytes.toString("base64")}`;
  } finally {
    await handle.close().catch(() => {});
  }
}

/** Remove transport-only image Markdown while preserving the visible prompt. */
export function nativeImagePromptText(
  content: string,
  imagePaths: readonly string[],
): string {
  let text = content;
  for (const path of imagePaths) {
    text = text.replaceAll(`![attachment](${path})`, "");
  }
  return text.replace(/\n{3,}/g, "\n\n").trim();
}

export function nativeImageMessageContent(
  content: string,
  images: readonly { readonly path: string; readonly dataUrl: string }[],
): MessageContent {
  if (images.length === 0) return content;
  const text = nativeImagePromptText(
    content,
    images.map((image) => image.path),
  );
  const blocks = [
    ...(text.length > 0 ? [{ type: "text" as const, text }] : []),
    ...images.map(({ dataUrl }) => ({
      type: "image_url" as const,
      image_url: { url: dataUrl },
    })),
  ];
  // Measure the serialized representation rather than string lengths: user
  // text containing quotes/backslashes expands when placed in the RPC frame.
  const payloadBytes = Buffer.byteLength(JSON.stringify(blocks));
  if (payloadBytes > MAX_NATIVE_IMAGE_PAYLOAD_BYTES) {
    throw new Error("Image attachments exceed the message payload limit");
  }
  return blocks;
}

/**
 * Native blocks are transport-only. Core must persist the exact renderer
 * prompt as the user message so a canonical snapshot can absorb the
 * optimistic message after reopen without an identity/content conflict.
 */
export function nativePromptDisplayUserMessage(
  messageContent: MessageContent,
  visibleContent: string,
): string | undefined {
  return typeof messageContent === "string" ? undefined : visibleContent;
}
