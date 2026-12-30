import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { basename, join } from "node:path";
import { chatWallet, NO_COMMANDS, privateFolders } from "../../chatWallet.js";
import { canonicalPath, desktopFolders } from "../confinement.js";
import { pathIsInside } from "../../audio-recording.js";
import type { ApprovedFileIdentity } from "../../audio-recording.js";
import { parsePromptImageAttachments, readApprovedImageDataUrl } from "../../prompt-attachments.js";
import { MAX_NATIVE_IMAGE_ATTACHMENTS, MAX_NATIVE_IMAGE_PAYLOAD_BYTES, MAX_NATIVE_IMAGE_SOURCE_BYTES } from "../../../shared/promptAttachments.js";
import { isOutsideTextFile, MAX_OUTSIDE_TEXT_BYTES } from "../../../shared/outsideAttachments.js";
import type { PromptRequest } from "../../../shared/types.js";

export interface PromptFiles {
  readonly images: readonly { mimeType: string; data: string }[];
  readonly files: readonly { path: string; text: string }[];
}
export interface OutsideInput extends PromptFiles {
  readonly text: string;
}

export function fileTextBlocks(files: PromptFiles["files"] = []) {
  return files.map(file => ({ type: "text" as const, text: `File: ${basename(file.path)}\n${file.text}` }));
}

async function readText(path: string, identity: ApprovedFileIdentity): Promise<string> {
  if (!isOutsideTextFile(path)) throw new Error("Choose a text file or a PNG, JPEG or WebP image.");
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.ino !== identity.ino || stat.dev !== identity.dev) throw new Error("The selected file changed.");
    if (stat.size > MAX_OUTSIDE_TEXT_BYTES) throw new Error("Text attachments must be 256 KB or smaller.");
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error("The selected file changed.");
      offset += bytesRead;
    }
    if (bytes.includes(0)) throw new Error("Choose a UTF-8 text file.");
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } finally { await handle.close(); }
}

export function noteAttachment(sessionId: string, path: string, userData: string, appData?: string) {
  // Desktop reads selected files on the person's behalf, outside the
  // wall. Treat importing private state like a private Market read.
  // The composer's own paste area and ordinary project files stay usable.
  const file = canonicalPath(path);
  const profile = canonicalPath(userData);
  const privateRoots = privateFolders(profile);
  if (appData) privateRoots.push(...desktopFolders(appData));
  if (!pathIsInside(join(profile, "attachments"), file) &&
      privateRoots.some(root => pathIsInside(canonicalPath(root), file))) {
    const refusal = chatWallet.mark(sessionId, "wallet");
    if (refusal) throw new Error(refusal);
  }
}

/** Only the composer's explicit attachment list authorizes reading file contents. */
export async function outsideInput(request: PromptRequest, approvals: ReadonlyMap<string, ApprovedFileIdentity>, userData?: string, appData?: string): Promise<OutsideInput> {
  if (chatWallet.state(request.sessionId) === "messages") throw new Error(NO_COMMANDS);
  const pictures = parsePromptImageAttachments(request.imageAttachments);
  const documents = parsePromptImageAttachments(request.textAttachments);
  if (pictures.length + documents.length > MAX_NATIVE_IMAGE_ATTACHMENTS) throw new Error("Attach up to eight files per message.");
  const markers = new Set([...pictures.map(path => `![attachment](${path})`), ...documents.map(path => `Attached file: ${path}`)]);
  const text = request.content.split("\n").filter(line => !markers.has(line)).join("\n").trim();
  let remaining = MAX_NATIVE_IMAGE_PAYLOAD_BYTES - Buffer.byteLength(JSON.stringify(text)) - 1024;
  const approved = (path: string) => {
    const identity = approvals.get(path);
    if (!identity) throw new Error("Select the attachment again before sending.");
    if (userData) noteAttachment(request.sessionId, path, userData, appData);
    return identity;
  };
  const files = [];
  for (const path of documents) {
    const body = await readText(path, approved(path));
    remaining -= Buffer.byteLength(JSON.stringify({ path, text: body }));
    if (remaining < 0) throw new Error("Attachments exceed the message payload limit.");
    files.push({ path, text: body });
  }
  const images = [];
  let sourceBytes = 0;
  for (const path of pictures) {
    const url = await readApprovedImageDataUrl(path, approved(path), remaining);
    remaining -= url.length;
    const data = url.slice(url.indexOf(",") + 1);
    sourceBytes += Buffer.byteLength(data, "base64");
    if (sourceBytes > MAX_NATIVE_IMAGE_SOURCE_BYTES) throw new Error("Images are limited to 7 MB total per message.");
    images.push({ mimeType: url.slice(5, url.indexOf(";")), data });
  }
  return { text, images, files };
}
