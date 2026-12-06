import { ownValue } from "../shared/ownValue.js";
import { lookup as dnsLookup } from "node:dns";
import { request as httpRequest, type ClientRequest, type IncomingMessage, type RequestOptions } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { nativeImage } from "electron";
import type { LinkPreview } from "../shared/linkPreview.js";
import { hasExplicitHeadClose, parseMetadata } from "./linkPreviewParser.js";
import { plainUserAgent } from "./plainUserAgent.js";

const MAX_HTML = 512 * 1024;
const MAX_JSON = 256 * 1024;
const CACHE_LIMIT = 300;
const SUCCESS_TTL = 6 * 60 * 60 * 1000;
const FAILURE_TTL = 10 * 60 * 1000;

type RequestFn = (url: URL, options: RequestOptions, callback: (response: IncomingMessage) => void) => ClientRequest;
type LookupFn = typeof dnsLookup;
type ImageDecoder = (bytes: Buffer, favicon: boolean) => string | null;

export function validPreviewUrl(input: unknown): URL | null {
  if (typeof input !== "string" || input.length > 2048) return null;
  try {
    const url = new URL(input);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    if (url.port && url.port !== "80" && url.port !== "443") return null;
    const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return null;
    if (isIP(host) && !isPublicAddress(host)) return null;
    return url;
  } catch {
    return null;
  }
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const [a = 0, b = 0, c = 0, d = 0] = address.split(".").map(Number);
    if ([a, b, c, d].some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || a === 169 && b === 254 ||
      a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a === 100 && b >= 64 && b <= 127 ||
      a === 192 && b === 0 && c === 0 || a === 192 && b === 0 && c === 2 ||
      a === 198 && (b === 18 || b === 19) || a === 198 && b === 51 && c === 100 ||
      a === 203 && b === 0 && c === 113);
  }
  if (family !== 6) return false;
  const words = ipv6Words(address);
  if (!words) return false;
  const [first, second, third, fourth, fifth, sixth, seventh, eighth] = words;
  const embedded = (): boolean => isPublicAddress(`${seventh >> 8}.${seventh & 255}.${eighth >> 8}.${eighth & 255}`);
  if (first === 0 && second === 0 && third === 0 && fourth === 0 && fifth === 0) {
    if (sixth === 0xffff) return embedded();
    return false; // unspecified, loopback and IPv4-compatible addresses
  }
  if (first === 0x64 && second === 0xff9b && third === 0 && fourth === 0 && fifth === 0 && sixth === 0) return embedded();
  if (first === 0x2002) return isPublicAddress(`${second >> 8}.${second & 255}.${third >> 8}.${third & 255}`);
  return !((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 ||
    (first & 0xffc0) === 0xfec0 || (first & 0xff00) === 0xff00 ||
    first === 0x100 && second === 0 && third === 0 && fourth === 0 ||
    first === 0x2001 && second === 0xdb8);
}

function ipv6Words(address: string): number[] | null {
  let value = address.toLowerCase();
  const dotted = /(?:^|:)(\d+\.\d+\.\d+\.\d+)$/.exec(value);
  if (dotted) {
    if (isIP(dotted[1]) !== 4) return null;
    const [a, b, c, d] = dotted[1].split(".").map(Number);
    value = value.slice(0, -dotted[1].length) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = value.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string): number[] | null => {
    if (!part) return [];
    const groups = part.split(":");
    if (groups.some(group => !/^[0-9a-f]{1,4}$/.test(group))) return null;
    return groups.map(group => parseInt(group, 16));
  };
  const left = parse(halves[0]);
  const right = parse(halves[1] ?? "");
  if (!left || !right) return null;
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 && missing !== 0 || halves.length === 2 && missing < 1) return null;
  return [...left, ...Array(missing).fill(0), ...right];
}

// Page titles written by other sites may contain an em dash; decoding
// `&mdash;` is faithful to their text, not app copy, so the character is built
// from its code point here.
const EM_DASH = String.fromCodePoint(0x2014);

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  hellip: "\u2026", mdash: EM_DASH, ndash: "\u2013", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“",
  copy: "©", reg: "®", trade: "™", bull: "•", middot: "·", laquo: "«", raquo: "»",
  eacute: "é", Eacute: "É", egrave: "è", agrave: "à", aacute: "á", ouml: "ö", uuml: "ü",
  ccedil: "ç", ntilde: "ñ", pound: "£", euro: "€", yen: "¥", deg: "°", times: "×",
};
export function decodeEntities(value: string): string {
  return value.replace(/&(#(?:x[0-9a-f]+|[0-9]+)|[a-z][a-z0-9]+);?/gi, (whole, entity: string) => {
    if (entity[0] === "#") {
      const hex = entity[1]?.toLowerCase() === "x";
      const number = parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      return number > 0 && number <= 0x10ffff && !(number >= 0xd800 && number <= 0xdfff)
        ? String.fromCodePoint(number)
        : "�";
    }
    return ownValue(ENTITIES, entity) ?? ownValue(ENTITIES, entity.toLowerCase()) ?? whole;
  });
}
const clean = (value: string, limit: number): string =>
  decodeEntities(value).replace(/\s+/g, " ").trim().slice(0, limit);
const cleanParsed = (value: string, limit: number): string =>
  value.replace(/\s+/g, " ").trim().slice(0, limit);
const resolved = (value: string | undefined, base: URL, decode = true): string | undefined => {
  if (!value) return undefined;
  try {
    return validPreviewUrl(new URL(decode ? decodeEntities(value) : value, base).href)?.href;
  } catch {
    return undefined;
  }
};

export async function parsePage(
  html: string,
  url: URL,
): Promise<{ preview: LinkPreview | null; imageUrl?: string; faviconUrl?: string }> {
  // A null parse means the parser was busy or the page overran its
  // deadline; a busy parser gets two more chances.
  let parsed = await parseMetadata(html.slice(0, MAX_HTML));
  for (let attempt = 0; parsed === null && attempt < 2; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 250));
    parsed = await parseMetadata(html.slice(0, MAX_HTML));
  }
  if (!parsed) return { preview: null };
  const { meta, titleText } = parsed;
  const faviconUrl = resolved(parsed.faviconHref, url, false);
  const title = cleanParsed(meta["og:title"] || meta["twitter:title"] || titleText, 200);
  const description = cleanParsed(meta["og:description"] || meta["twitter:description"] || meta.description || "", 400);
  const siteName = cleanParsed(meta["og:site_name"] || "", 80);
  const imageUrl = resolved(meta["og:image:secure_url"] || meta["og:image"] || meta["twitter:image"], url, false);
  return {
    preview: title || description || imageUrl
      ? {
          kind: "page",
          url: url.href,
          ...(siteName && { siteName }),
          ...(title && { title }),
          ...(description && { description }),
        }
      : null,
    imageUrl,
    faviconUrl,
  };
}

function stripTags(value: string): string {
  return decodeEntities(value.replace(/<br\s*\/?\s*>/gi, "\n").replace(/<[^>]*>/g, ""))
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*/g, "\n")
    .trim();
}
export function parsePost(embed: Record<string, unknown>, url: string): LinkPreview | null {
  const html = typeof embed.html === "string" ? embed.html : "";
  const paragraph = /<blockquote\b[^>]*>[\s\S]*?<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(html)?.[1] ?? "";
  const description = stripTags(paragraph.replace(/<a\b[^>]*href=["'][^"']*(?:t\.co|pic\.twitter\.com)[^"']*["'][^>]*>[\s\S]*?<\/a>/gi, ""))
    .replace(/\b(?:https?:\/\/)?(?:pic\.twitter\.com|t\.co)\/\S+/gi, "")
    .trim()
    .slice(0, 400);
  const author = clean(typeof embed.author_name === "string" ? embed.author_name : "", 200);
  const authorUrl = typeof embed.author_url === "string" ? embed.author_url : "";
  const handle = /^https:\/\/(?:www\.)?(?:x|twitter)\.com\/([^/?#]+)/i.exec(authorUrl)?.[1]?.slice(0, 80);
  const links = [...html.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)];
  const date = links.length ? clean(stripTags(links[links.length - 1][1]), 80) : "";
  if (!description && !author) return null;
  return {
    kind: "post", url,
    ...(author && { author }),
    ...(handle && { handle }),
    ...(date && { date }),
    ...(description && { description }),
  };
}

export function parseVideo(
  embed: Record<string, unknown>,
  url: string,
): { preview: LinkPreview | null; imageUrl?: string } {
  const title = clean(typeof embed.title === "string" ? embed.title : "", 200);
  const siteName = clean(typeof embed.author_name === "string" ? embed.author_name : "", 80);
  const imageUrl = typeof embed.thumbnail_url === "string" ? resolved(embed.thumbnail_url, new URL(url)) : undefined;
  return {
    preview: title ? { kind: "video", url, title, ...(siteName && { siteName }) } : null,
    imageUrl,
  };
}

/** Read the canvas size without asking Chromium to allocate decoded pixels. */
export function imageDimensions(bytes: Buffer, type: string): { width: number; height: number } | null {
  if (type === "image/png") {
    if (bytes.length < 24 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
      bytes.toString("ascii", 12, 16) !== "IHDR" || bytes.readUInt32BE(8) !== 13) return null;
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  if (type === "image/webp") {
    if (bytes.length < 30 || bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WEBP") return null;
    const kind = bytes.toString("ascii", 12, 16);
    if (kind === "VP8X") return {
      width: 1 + bytes[24] + (bytes[25] << 8) + (bytes[26] << 16),
      height: 1 + bytes[27] + (bytes[28] << 8) + (bytes[29] << 16),
    };
    if (kind === "VP8L" && bytes[20] === 0x2f) return {
      width: 1 + bytes[21] + ((bytes[22] & 0x3f) << 8),
      height: 1 + (bytes[22] >> 6) + (bytes[23] << 2) + ((bytes[24] & 0x0f) << 10),
    };
    if (kind === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) return {
      width: bytes.readUInt16LE(26) & 0x3fff,
      height: bytes.readUInt16LE(28) & 0x3fff,
    };
    return null;
  }
  if (type === "image/jpeg") {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    let offset = 2;
    while (offset + 3 < bytes.length) {
      if (bytes[offset++] !== 0xff) return null;
      while (bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++];
      if (marker === 0xd9 || marker === 0xda || offset + 2 > bytes.length) return null;
      if (marker === 0x01 || marker >= 0xd0 && marker <= 0xd7) continue;
      const length = bytes.readUInt16BE(offset);
      if (length < 2 || offset + length > bytes.length) return null;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
        if (length < 7) return null;
        return { width: bytes.readUInt16BE(offset + 5), height: bytes.readUInt16BE(offset + 3) };
      }
      offset += length;
    }
  }
  return null;
}

// Decode in main so renderer images are bounded data URLs, not live remote loads.
function defaultDecode(bytes: Buffer, favicon: boolean): string | null {
  const image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty()) return null;
  if (favicon) return image.resize({ width: 32, height: 32 }).toDataURL();
  const size = image.getSize();
  const scaled = size.width > 480 ? image.resize({ width: 480 }) : image;
  return `data:image/jpeg;base64,${scaled.toJPEG(82).toString("base64")}`;
}

/**
 * The connect-time address check. Node asks with `{ all: true }` when it
 * tries several addresses (autoSelectFamily, on by default since Node 20)
 * and then needs the whole list back; a single address makes the request
 * fail with ERR_INVALID_IP_ADDRESS. Every address must be public either way.
 */
export function createSafeLookup(lookupFn: LookupFn): NonNullable<RequestOptions["lookup"]> {
  return (hostname, options, callback) => {
    const all = typeof options === "object" && options !== null && (options as { all?: unknown }).all === true;
    const reply = callback as unknown as (
      error: NodeJS.ErrnoException | null,
      address: string | { address: string; family: number }[],
      family?: number,
    ) => void;
    const answer = (list: { address: string; family: number }[]): void => {
      if (all) {
        reply(null, list);
      } else {
        reply(null, list[0]!.address, list[0]!.family);
      }
    };
    const refuse = (error?: NodeJS.ErrnoException | null): void => {
      const failure = error ?? Object.assign(new Error("Private address"), { code: "ENOTFOUND" });
      if (all) {
        reply(failure, []);
      } else {
        reply(failure, "", 4);
      }
    };
    const family = isIP(hostname);
    if (family !== 0) {
      if (isPublicAddress(hostname)) {
        answer([{ address: hostname, family }]);
      } else {
        refuse();
      }
      return;
    }
    lookupFn(hostname, { all: true, verbatim: true }, (error, addresses) => {
      const list = Array.isArray(addresses) ? addresses : [];
      if (error || list.length === 0 || list.some(item => !isPublicAddress(item.address))) {
        refuse(error);
        return;
      }
      answer(list);
    });
  };
}

export function createLinkPreviewService(
  deps: { request?: RequestFn; lookup?: LookupFn; decodeImage?: ImageDecoder; now?: () => number } = {},
) {
  const cache = new Map<string, { value: LinkPreview | null; expires: number }>();
  const pending = new Map<string, { work: Promise<LinkPreview | null>; controller: AbortController }>();
  // Off until the renderer says the person turned link previews on.
  let enabled = false;
  const now = deps.now ?? Date.now;
  const requestFn: RequestFn = deps.request ?? ((url, options, callback) =>
    (url.protocol === "https:" ? httpsRequest : httpRequest)(url, options, callback));
  const lookupFn = deps.lookup ?? dnsLookup;
  const decode = deps.decodeImage ?? defaultDecode;

  const safeLookup = createSafeLookup(lookupFn);

  async function fetchBytes(
    start: URL,
    cap: number,
    signal: AbortSignal,
    htmlHead = false,
  ): Promise<{ bytes: Buffer; type: string; url: URL } | null> {
    if (signal.aborted || !enabled) return null;
    let url = start;
    for (let hop = 0; hop <= 3; hop++) {
      if (signal.aborted || !enabled) return null;
      const result = await new Promise<{ bytes: Buffer; type: string; redirect?: string } | null>((resolve) => {
        let settled = false;
        const finish = (value: { bytes: Buffer; type: string; redirect?: string } | null): void => {
          if (!settled) {
            settled = true;
            resolve(value);
          }
        };
        const req = requestFn(url, {
          method: "GET",
          lookup: safeLookup,
          signal,
          headers: {
            "User-Agent": plainUserAgent(),
            "Accept-Language": "en",
            Accept: htmlHead ? "text/html,application/xhtml+xml" : "*/*",
          },
        }, response => {
          const status = response.statusCode ?? 0;
          if (status >= 300 && status < 400) {
            const redirect = response.headers.location;
            response.resume();
            finish(redirect ? { bytes: Buffer.alloc(0), type: "", redirect } : null);
            return;
          }
          if (status < 200 || status >= 300) {
            response.destroy();
            finish(null);
            return;
          }
          const type = String(response.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
          if (htmlHead && !["text/html", "application/xhtml+xml"].includes(type)) {
            response.destroy();
            finish(null);
            return;
          }
          // Keep raw bytes up to the cap. HTML is decoded once after fetching.
          const chunks: Buffer[] = [];
          let length = 0;
          let headTail = "";
          let pendingHeadEnd = false;
          let confirmationInFlight = false;
          let confirmationWanted = false;
          let confirmationVersion = 0;
          const confirmHead = (): void => {
            if (confirmationInFlight || !confirmationWanted || settled) return;
            confirmationInFlight = true;
            confirmationWanted = false;
            const checkedVersion = confirmationVersion;
            void hasExplicitHeadClose(Buffer.concat(chunks, length).toString("utf8")).then(closed => {
              confirmationInFlight = false;
              if (settled) return;
              if (closed) {
                finish({ bytes: Buffer.concat(chunks, length), type });
                response.destroy();
              } else if (closed === null) {
                // Not an answer: the parser was busy or failed. Ask again
                // shortly; the fetch deadline still bounds the whole read.
                setTimeout(() => {
                  confirmationWanted = true;
                  confirmHead();
                }, 250).unref?.();
              } else if (confirmationVersion > checkedVersion) {
                confirmHead();
              }
            });
          };
          response.on("data", (part: Buffer) => {
            if (settled) return;
            const remaining = cap - length;
            if (!htmlHead && part.length > remaining) {
              response.destroy();
              finish(null);
              return;
            }
            const kept = part.subarray(0, remaining);
            chunks.push(kept);
            length += kept.length;
            if (htmlHead) {
              const probe = headTail + kept.toString("latin1");
              const candidate = /<\/head/i.exec(probe);
              const completePending = pendingHeadEnd && kept.includes(62);
              if (candidate || completePending) {
                confirmationWanted = true;
                confirmationVersion++;
                confirmHead();
                pendingHeadEnd = !!candidate && probe.indexOf(">", candidate.index + 6) === -1;
              }
              headTail = probe.slice(-5);
            }
            if (htmlHead && length === cap) {
              response.destroy();
              finish({ bytes: Buffer.concat(chunks, length), type });
            }
          });
          response.on("end", () => finish({ bytes: Buffer.concat(chunks, length), type }));
          response.on("error", () => finish(null));
        });
        req.on("error", () => finish(null));
        req.end();
      });
      if (!result || signal.aborted || !enabled) return null;
      if (result.redirect) {
        // A redirect is a new target: apply the URL guard again before connecting.
        const next = validPreviewUrl(new URL(result.redirect, url).href);
        if (!next || hop === 3) return null;
        url = next;
        continue;
      }
      return { ...result, url };
    }
    return null;
  }

  async function image(
    url: string | undefined,
    favicon: boolean,
    signal: AbortSignal,
  ): Promise<string | undefined> {
    const parsed = validPreviewUrl(url);
    if (!parsed) return undefined;
    const result = await fetchBytes(parsed, favicon ? 100 * 1024 : 2 * 1024 * 1024, signal);
    if (!result || signal.aborted || !enabled) return undefined;
    const size = imageDimensions(result.bytes, result.type);
    if (!size || size.width < 1 || size.height < 1 || size.width > 4096 || size.height > 4096 ||
      size.width * size.height > 12_000_000) return undefined;
    try {
      return decode(result.bytes, favicon) ?? undefined;
    } catch {
      return undefined;
    }
  }

  async function uncached(url: URL, signal: AbortSignal): Promise<LinkPreview | null> {
    const post = /^\/(\w{1,30})\/status\/(\d+)(?:\/)?$/.exec(url.pathname);
    // X posts expose their author, text and date through oEmbed, not page metadata.
    if (
      url.protocol === "https:" &&
      ["x.com", "twitter.com", "mobile.twitter.com", "www.x.com"].includes(url.hostname) &&
      post
    ) {
      const canonical = `https://x.com/${post[1]}/status/${post[2]}`;
      const endpoint = new URL(`https://publish.twitter.com/oembed?url=${encodeURIComponent(canonical)}&omit_script=true&dnt=true&hide_thread=true`);
      const result = await fetchBytes(endpoint, MAX_JSON, signal);
      if (!result || result.type !== "application/json") return null;
      try {
        return parsePost(JSON.parse(result.bytes.toString("utf8")), url.href);
      } catch {
        return null;
      }
    }
    const videoId = url.hostname === "youtu.be"
      ? url.pathname.split("/")[1]
      : /^(?:www\.)?youtube\.com$/.test(url.hostname)
        ? url.pathname === "/watch"
          ? url.searchParams.get("v")
          : /^\/shorts\/([^/]+)/.exec(url.pathname)?.[1]
        : null;
    // YouTube oEmbed gives a stable title and thumbnail for watch and shorts URLs.
    if (videoId && /^[\w-]+$/.test(videoId)) {
      const endpoint = new URL(`https://www.youtube.com/oembed?url=${encodeURIComponent(url.href)}&format=json`);
      const result = await fetchBytes(endpoint, MAX_JSON, signal);
      if (!result || result.type !== "application/json") return null;
      try {
        const parsed = parseVideo(JSON.parse(result.bytes.toString("utf8")), url.href);
        if (!parsed.preview) return null;
        const thumbnail = await image(parsed.imageUrl, false, signal);
        return { ...parsed.preview, ...(thumbnail && { image: thumbnail }) };
      } catch {
        return null;
      }
    }
    const result = await fetchBytes(url, MAX_HTML, signal, true);
    if (!result) return null;
    const parsed = await parsePage(result.bytes.toString("utf8"), result.url);
    if (!parsed.preview) return null;
    const [thumbnail, favicon] = await Promise.all([
      image(parsed.imageUrl, false, signal),
      image(parsed.faviconUrl, true, signal),
    ]);
    if (!parsed.preview.title && !parsed.preview.description && !thumbnail) return null;
    return { ...parsed.preview, ...(thumbnail && { image: thumbnail }), ...(favicon && { favicon }) };
  }

  function setEnabled(value: boolean): void {
    enabled = value;
    if (!value) {
      for (const entry of pending.values()) entry.controller.abort();
      pending.clear();
    }
  }

  function linkPreview(input: unknown): Promise<LinkPreview | null> {
    if (!enabled) return Promise.resolve(null);
    const url = validPreviewUrl(input);
    if (!url) return Promise.resolve(null);
    const key = url.href;
    const cached = cache.get(key);
    if (cached && cached.expires > now()) {
      cache.delete(key);
      cache.set(key, cached);
      return Promise.resolve(cached.value);
    }
    const existing = pending.get(key);
    if (existing) return existing.work;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const work = Promise.race([
      uncached(url, controller.signal),
      new Promise<null>(resolve => controller.signal.addEventListener("abort", () => resolve(null), { once: true })),
    ])
      .catch(() => null)
      .then(value => {
        if (controller.signal.aborted || !enabled) return null;
        cache.delete(key);
        cache.set(key, { value, expires: now() + (value ? SUCCESS_TTL : FAILURE_TTL) });
        if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
        return value;
      })
      .finally(() => {
        clearTimeout(timer);
        if (pending.get(key)?.work === work) pending.delete(key);
        controller.abort();
      });
    pending.set(key, { work, controller });
    return work;
  }
  return Object.assign(linkPreview, { setEnabled });
}

export const linkPreview = createLinkPreviewService();
