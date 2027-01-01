import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { extname } from "node:path";
import type { MediaFiles } from "./mediaFiles.js";

/**
 * Local media for the chat, served to the app's own window: file:// is blocked for a renderer on http://localhost. The window
 * shows these files and never reads them, so its policy names the scheme (index.html) and the scheme gets no more than a video
 * needs: no fetch, and no way around the policy.
 */
export const MEDIA_SCHEME = { scheme: "agenc-media", privileges: { stream: true } } as const;

const MEDIA_EXTENSIONS = /\.(png|jpe?g|gif|webp|svg|avif|mp4|webm|mov|m4v|mp3|wav|ogg|oga|opus|m4a|flac)$/i;
const NAMES_MEDIA = new RegExp(MEDIA_EXTENSIONS.source.replace(/\$$/, "\\b"), "i");
/** A path that ends like a media file or, with `inside`, a text that names one. */
export const hasMediaName = (text: string, inside = false): boolean => (inside ? NAMES_MEDIA : MEDIA_EXTENSIONS).test(text);
const MEDIA_TYPES: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".svg": "image/svg+xml", ".avif": "image/avif",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".m4v": "video/x-m4v",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".oga": "audio/ogg",
  ".opus": "audio/opus", ".m4a": "audio/mp4", ".flac": "audio/flac",
};

/**
 * The path in an address the app's own window made (`mediaSrc` in MediaImage.tsx). `key` is made anew in each run and only that
 * window gets it, through its preload, so an address from anywhere else names nothing.
 */
export function mediaPathFromUrl(url: string, key: string, platform = process.platform): string | null {
  const own = `agenc-media://${key}/`;
  if (key.length === 0 || !url.startsWith(own)) return null;
  try {
    const encoded = url.slice(own.length).split("?")[0] ?? "";
    const path = decodeURIComponent(encoded);
    if (path.includes("\0") || !MEDIA_EXTENSIONS.test(path)) return null;
    if (platform === "win32") {
      const drive = path.replace(/^\\\\\?\\/, "");
      if (!/^(?:[a-z]:[\\/]|\/(?![\\/]))/i.test(drive) || drive.replace(/^[a-z]:/i, "").includes(":")) return null;
      if (drive.split(/[\\/]/).some(part => part === "." || part === "..")) return null;
    } else if (!path.startsWith("/") || path.split("/").some(segment => segment === ".." || segment === ".")) return null;
    return path;
  } catch { return null; }
}

/**
 * Serve a local media file, read here and never asked of Chromium: the app's session refuses every file beyond its page's folder
 * (shellFiles.ts), and since Electron 45 a request of this process passes there too. Chromium asks for the MP4 tail and seek
 * points with byte ranges.
 */
export async function mediaFileResponse(request: { readonly headers: Headers }, path: string): Promise<Response> {
  let size: number;
  try {
    const info = await stat(path);
    if (!info.isFile()) return new Response("media file not found", { status: 404 });
    size = info.size;
  } catch { return new Response("media file not found", { status: 404 }); }
  // A file that is still being written can grow meanwhile: what is sent ends where its length was read.
  const part = (status: number, start: number, end: number, more: Record<string, string> = {}): Response => new Response(
    end < start ? null : Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream<Uint8Array>,
    { status, headers: {
      "Accept-Ranges": "bytes",
      "Content-Length": String(end - start + 1),
      "Content-Type": MEDIA_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream",
      ...more,
    } },
  );
  const range = request.headers.get("range");
  if (range === null) return part(200, 0, size - 1);
  const unsatisfiable = (): Response => new Response(null, {
    status: 416,
    headers: { "Content-Range": `bytes */${size}`, "Accept-Ranges": "bytes" },
  });
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (match === null || (match[1] === "" && match[2] === "") || size === 0) return unsatisfiable();
  const first = match[1] === "" ? null : Number(match[1]);
  const last = match[2] === "" ? null : Number(match[2]);
  if ((first !== null && !Number.isSafeInteger(first)) || (last !== null && !Number.isSafeInteger(last))) return unsatisfiable();
  const start = first === null ? Math.max(0, size - last!) : first;
  const end = first === null ? size - 1 : last === null ? size - 1 : Math.min(last, size - 1);
  if (start >= size || end < start || (first === null && last === 0)) return unsatisfiable();
  return part(206, start, end, { "Content-Range": `bytes ${start}-${end}/${size}` });
}

/** Answers the scheme. `key`: see mediaPathFromUrl. `files` says which files there are, `logo` which file a plugin logo's id stands for. */
export function mediaHandler(
  key: string,
  files: Pick<MediaFiles, "find">,
  logo: (id: string) => string | undefined,
): (request: { readonly url: string; readonly headers: Headers }) => Promise<Response> {
  return async request => {
    // Plugin artwork never travels as a raw path: only opaque ids that
    // were registered after Core vouched for the file resolve, and they
    // resolve to that exact file: traversal, symlink escapes and
    // unregistered ids all died at registration.
    if (request.url.startsWith("agenc-media://plugin-logo/")) {
      const resolved = logo(request.url.slice("agenc-media://plugin-logo/".length).split("?")[0] ?? "");
      return resolved === undefined ? new Response("unknown plugin logo", { status: 403 }) : mediaFileResponse(request, resolved);
    }
    // A `?take=N` suffix is the renderer re-requesting a file that was
    // still being written; it is no part of the path.
    const file = await files.find(mediaPathFromUrl(request.url, key));
    return file === null ? new Response("unsupported media path", { status: 403 }) : mediaFileResponse(request, file);
  };
}
