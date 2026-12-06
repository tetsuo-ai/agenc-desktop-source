/**
 * Save an image dragged out of a web page as an attachment file.
 *
 * The renderer runs under `default-src 'self'`, so it cannot fetch the
 * image itself; the main process does, with the same 7 MB ceiling the
 * native image path enforces, and only for http(s) or data:image URLs whose
 * bytes really are an image. Every redirect is checked before it is
 * requested, so a dropped URL never reaches anything but http(s).
 */

import { ownValue } from "../shared/ownValue.js";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";

import { MAX_NATIVE_IMAGE_SOURCE_BYTES } from "../shared/promptAttachments.js";

/** Redirects a dropped image may follow, each one checked before it is requested. */
const MAX_REDIRECTS = 5;
const MAX_URL_LENGTH = 8192;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
/** Statuses whose response has no body, as in the fetch standard. */
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

/** The absolute http(s) form of a URL, resolved against `base`, or null for any other scheme. */
function webUrl(value: string, base?: string): string | null {
  if (value.length > MAX_URL_LENGTH) return null;
  try {
    const url = new URL(value, base);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/** Drop a body without reading it. */
async function discard(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => {});
}

const EXTENSION_BY_MIME: Readonly<Record<string, string>> = Object.freeze({
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
});

export type ImageFetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface DownloadImageOptions {
  readonly dir: string;
  /**
   * Only ever called with an http(s) URL and redirect "manual". It must answer a redirect with the
   * redirect itself, or fail. Electron's net.fetch does not qualify: it follows a redirect to file://
   * and reads the local file. Use manualRedirectFetch(net.request) in the app.
   */
  readonly fetchImpl?: ImageFetch;
  readonly maxBytes?: number;
  readonly now?: () => number;
  readonly timeoutMs?: number;
}

function extensionFor(mimeType: string): string | undefined {
  const bare = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  return ownValue(EXTENSION_BY_MIME, bare);
}

async function save(
  dir: string,
  extension: string,
  bytes: Uint8Array,
  now: () => number,
): Promise<string> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const stamp = now();
  // Two URLs dropped in the same millisecond must not overwrite each other.
  for (let attempt = 0; ; attempt += 1) {
    const suffix = attempt === 0 ? "" : `-${attempt}`;
    const path = join(dir, `dropped-${stamp}${suffix}.${extension}`);
    try {
      await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
      return path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt >= 99) {
        throw error;
      }
    }
  }
}

/** Read at most maxBytes; a body that keeps going past the ceiling is abandoned. */
async function readBounded(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array | null> {
  const reader = response.body?.getReader();
  if (reader === undefined) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    return bytes.byteLength > maxBytes ? null : bytes;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * Request a dropped image, following redirects one checked hop at a time: only http(s) is ever
 * requested, at most MAX_REDIRECTS redirects are followed, and a redirect's body is never read.
 * Returns the final response, or null when the chain leaves the web or never ends.
 */
async function fetchOnTheWeb(fetchImpl: ImageFetch, start: string, signal: AbortSignal): Promise<Response | null> {
  let target = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetchImpl(target, { redirect: "manual", credentials: "omit", signal });
    // A fetch that followed a redirect on its own must still have ended on the web.
    if (response.url !== "" && webUrl(response.url) === null) {
      await discard(response);
      return null;
    }
    if (!REDIRECT_STATUSES.has(response.status)) return response;
    const location = response.headers.get("location");
    await discard(response);
    const next = location === null ? null : webUrl(location, target);
    if (next === null) return null;
    target = next;
  }
  return null;
}

/**
 * A fetch on Electron's network stack (net.request) that never follows a redirect. Electron's own
 * net.fetch follows a redirect to file:// and reads the local file, and with redirect "manual" it
 * fails without saying where the redirect pointed. This answers a redirect with its status and
 * Location instead, so the caller checks each hop before it asks for it. Only http(s), no credentials,
 * and no request headers but the ones the caller passes.
 */
export function manualRedirectFetch(
  request: (options: Electron.ClientRequestConstructorOptions) => Electron.ClientRequest,
): ImageFetch {
  return (url, init) => new Promise<Response>((resolve, reject) => {
    const signal = init?.signal ?? undefined;
    if (webUrl(url) === null) {
      reject(new TypeError(`Only http(s) images are fetched: ${url.slice(0, 80)}`));
      return;
    }
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    let settled = false;
    const settle = (action: () => void): void => {
      if (settled) return;
      settled = true;
      action();
    };
    // The job room's download keeps its bytes out of Chromium's HTTP cache (`cache`); nothing else asks.
    const pending = request({ url, method: "GET", redirect: "manual", credentials: "omit", ...((init as { cache?: string } | undefined)?.cache === "no-store" ? { cache: "no-store" as const } : {}) });
    // Only the headers the caller names (the job room's download asks for a range); none by default.
    new Headers(init?.headers).forEach((value, name) => pending.setHeader(name, value));
    // Electron cancels a redirect nobody followed and reports that as an error; once settled, an
    // error only ends the request.
    pending.on("error", error => settle(() => reject(error)));
    pending.on("redirect", (status, _method, location) => settle(() => {
      try {
        resolve(new Response(null, { status, headers: { location } }));
      } catch (error) {
        reject(error);
      }
    }));
    pending.on("response", message => settle(() => {
      try {
        resolve(responseOf(message));
      } catch (error) {
        pending.abort();
        reject(error);
      }
    }));
    signal?.addEventListener("abort", () => {
      pending.abort();
      settle(() => reject(signal.reason));
    }, { once: true });
    pending.end();
  });
}

function responseOf(message: Electron.IncomingMessage): Response {
  const headers = new Headers();
  for (const [name, value] of Object.entries(message.headers)) {
    for (const entry of Array.isArray(value) ? value : [value]) headers.append(name, entry);
  }
  const body = NULL_BODY_STATUSES.has(message.statusCode) ? null
    : Readable.toWeb(message as unknown as Readable) as ReadableStream<Uint8Array>;
  return new Response(body, { status: message.statusCode, headers });
}

/**
 * Returns the saved path, or null when the URL is not an image the
 * composer can attach (wrong scheme, non-image bytes, over the ceiling,
 * unreachable). Never throws: a refused drop shows a hint, not a crash.
 */
export async function downloadImageAttachment(
  url: string,
  options: DownloadImageOptions,
): Promise<string | null> {
  const maxBytes = Math.min(options.maxBytes ?? MAX_NATIVE_IMAGE_SOURCE_BYTES, MAX_NATIVE_IMAGE_SOURCE_BYTES);
  const now = options.now ?? Date.now;
  const value = url.trim();
  const isData = /^data:/iu.test(value);
  if (value.length > (isData ? Math.ceil(maxBytes / 3) * 4 + 64 : 8192)) return null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 15_000);
  try {
    const dataUrl = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/iu.exec(value);
    if (dataUrl !== null) {
      const extension = extensionFor(dataUrl[1] ?? "");
      if (extension === undefined) return null;
      const bytes = Buffer.from(dataUrl[2] ?? "", "base64");
      if (bytes.byteLength === 0 || bytes.byteLength > maxBytes ||
          bytes.toString("base64") !== dataUrl[2] || !hasImageSignature(extension, bytes)) return null;
      return await save(options.dir, extension, bytes, now);
    }
    const start = webUrl(value);
    if (start === null) return null;
    const response = await fetchOnTheWeb(options.fetchImpl ?? fetch, start, controller.signal);
    if (response === null) return null;
    const extension = extensionFor(response.headers.get("content-type") ?? "");
    const declared = Number(response.headers.get("content-length") ?? "0");
    if (!response.ok || extension === undefined || (Number.isFinite(declared) && declared > maxBytes)) {
      await discard(response);
      return null;
    }
    const bytes = await readBounded(response, maxBytes);
    if (bytes === null || !hasImageSignature(extension, bytes)) return null;
    return await save(options.dir, extension, bytes, now);
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

/** Check the advertised container signature before approving an image path. */
function hasImageSignature(extension: string, bytes: Uint8Array): boolean {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (extension === "png") return data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (extension === "jpg") return data[0] === 255 && data[1] === 216 && data[2] === 255;
  return extension === "webp" && data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WEBP";
}
