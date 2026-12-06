import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { extname } from "node:path";
import { pathToFileURL } from "node:url";

const MEDIA_EXTENSIONS = /\.(png|jpe?g|gif|webp|svg|avif|mp4|webm|mov|m4v|mp3|wav|ogg|oga|opus|m4a|flac)$/i;
const MEDIA_TYPES: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".svg": "image/svg+xml", ".avif": "image/avif",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".m4v": "video/x-m4v",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".oga": "audio/ogg",
  ".opus": "audio/opus", ".m4a": "audio/mp4", ".flac": "audio/flac",
};

export function mediaPathFromUrl(url: string): string | null {
  if (!url.startsWith("agenc-media://")) return null;
  try {
    const encoded = url.slice("agenc-media://".length).split("?")[0] ?? "";
    const path = decodeURIComponent(encoded);
    if (!path.startsWith("/") || path.includes("\0") || !MEDIA_EXTENSIONS.test(path)) return null;
    if (path.split("/").some(segment => segment === ".." || segment === ".")) return null;
    return path;
  } catch { return null; }
}

/** Serve a local media file. Chromium asks for the MP4 tail and seek points with byte ranges. */
export async function mediaFileResponse(
  request: { readonly url: string; readonly headers: Headers },
  fetchWhole: (url: string) => Promise<Response>,
): Promise<Response> {
  const path = mediaPathFromUrl(request.url);
  if (path === null) return new Response("unsupported media path", { status: 403 });
  const range = request.headers.get("range");
  if (range === null) return fetchWhole(pathToFileURL(path).toString());
  let size: number;
  try {
    const info = await stat(path);
    if (!info.isFile()) return new Response("media file not found", { status: 404 });
    size = info.size;
  } catch { return new Response("media file not found", { status: 404 }); }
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
  const stream = Readable.toWeb(createReadStream(path, { start, end }));
  return new Response(stream as ReadableStream<Uint8Array>, {
    status: 206,
    headers: {
      "Accept-Ranges": "bytes",
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Content-Length": String(end - start + 1),
      "Content-Type": MEDIA_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream",
    },
  });
}
