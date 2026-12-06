import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ClientRequest, IncomingMessage, RequestOptions } from "node:http";
import type { LookupFunction } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { createLinkPreviewService, createSafeLookup, imageDimensions, isPublicAddress, parsePage, parsePost, parseVideo, validPreviewUrl } from "../src/main/linkPreview.js";

const png = (width: number, height: number): Buffer => {
  const bytes = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "ascii");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
};
const gif = Buffer.from("474946383961010001000000002c000000008813b80b", "hex"); // 1x1 screen, 5000x3000 frame
const jpeg = Buffer.from("ffd8ffc0000b080001000101011100", "hex");

type Reply = { status?: number; type?: string; body?: string | Buffer; location?: string; hold?: boolean; holdOpen?: boolean; chunkDelayMs?: number; chunks?: Buffer[] };
function fixture(routes: Record<string, Reply>, ip = "93.184.216.34", decodeImage = vi.fn((_bytes: Buffer, favicon: boolean) => favicon ? "data:image/png;base64,a" : "data:image/jpeg;base64,b")) {
  const calls: string[] = [];
  const requests = vi.fn((url: URL, options: RequestOptions, callback: (response: IncomingMessage) => void) => {
    const req = new EventEmitter() as ClientRequest;
    req.end = (() => {
      calls.push(url.href);
      const lookup = options.lookup as LookupFunction;
      lookup(url.hostname, {}, (error) => {
        if (error) { req.emit("error", error); return; }
        const reply = routes[url.href] ?? { status: 404 };
        if (reply.hold) return;
        const response = new PassThrough() as IncomingMessage;
        response.statusCode = reply.status ?? 200;
        response.headers = { "content-type": reply.type ?? "text/html", ...(reply.location && { location: reply.location }) };
        callback(response);
        const chunks = reply.chunks ?? [Buffer.from(reply.body ?? "")];
        if (reply.chunkDelayMs) {
          chunks.forEach((chunk, index) => setTimeout(() => response.write(chunk), index * reply.chunkDelayMs!));
          if (!reply.holdOpen) setTimeout(() => response.end(), chunks.length * reply.chunkDelayMs);
        } else {
          for (const chunk of chunks) response.write(chunk);
          if (!reply.holdOpen) response.end();
        }
      });
      return req;
    }) as ClientRequest["end"];
    options.signal?.addEventListener("abort", () => req.emit("error", new Error("aborted")), { once: true });
    return req;
  });
  const lookup = vi.fn((_host: string, _options: unknown, callback: (error: null, addresses: { address: string; family: number }[]) => void) => callback(null, [{ address: ip, family: ip.includes(":") ? 6 : 4 }])) as unknown as typeof import("node:dns").lookup;
  const service = createLinkPreviewService({ request: requests, lookup, decodeImage });
  service.setEnabled(true);
  return { service, calls, requests, lookup, decodeImage };
}

const page = "https://example.com/story";
describe("link preview parsing", () => {
  it("reads OG and twitter tags, title fallback, entities, relative URLs and clamps", async () => {
    const html = `<head><meta content="News &amp; Co" property="og:site_name"><meta name="twitter:title" content="Tweet title"><meta property="og:title" content="${"A".repeat(220)}"><meta property="og:description" content="${"B".repeat(420)}"><meta property="og:image" content="/cover.jpg"><link href="icons/a.png" rel="shortcut icon"><title>Fallback &#x1F680;</title></head>`;
    const found = await parsePage(html, new URL(page));
    expect(found.preview).toMatchObject({ title: "A".repeat(200), description: "B".repeat(400), siteName: "News & Co" });
    expect(found.imageUrl).toBe("https://example.com/cover.jpg");
    expect(found.faviconUrl).toBe("https://example.com/icons/a.png");
    expect((await parsePage("<title>Fallback &#x1F680; &amp; more</title>", new URL(page))).preview?.title).toBe("Fallback 🚀 & more");
    expect((await parsePage("<title>Caf&eacute; &Eacute;cole</title>", new URL(page))).preview?.title).toBe("Café École");
    expect((await parsePage('<meta name="twitter:description" content="Hi  &amp;  bye">', new URL(page))).preview?.description).toBe("Hi & bye");
  });
  it("keeps quoted > characters inside meta attributes", async () => {
    expect((await parsePage("<meta content='A > B' property='og:title'>", new URL(page))).preview?.title).toBe("A > B");
    expect((await parsePage('<meta content="C > D" property="og:title">', new URL(page))).preview?.title).toBe("C > D");
  });
  it("uses original offsets after Unicode title text", async () => {
    expect((await parsePage("<title>İ</title><meta property=og:title content=News>", new URL(page))).preview?.title).toBe("News");
    expect((await parsePage("<title>İİ</title><meta property=og:title content=News>", new URL(page))).preview?.title).toBe("News");
  });
  it("ignores comments and script and style contents while finding head metadata", async () => {
    const html = '<head><!-- </head><meta property="og:title" content="Comment"> -->' +
      '<script>const less = 1 < 2; const fake = "</head><meta property=og:title content=Script>";</script>' +
      '<style>/* </head><meta property=og:title content=Style> */ a::before { content: "<"; }</style>' +
      '<meta property="og:title" content="News"></head><meta property="og:title" content="After">';
    expect((await parsePage(html, new URL(page))).preview?.title).toBe("News");
    expect((await parsePage('<head><script>const less = 1 < 2;</script><meta property=og:title content=News></head>', new URL(page))).preview?.title).toBe("News");
  });
  it("parses adversarial HTML within a bounded time", async () => {
    const inputs = [
      "<meta".repeat(100_000).slice(0, 512 * 1024),
      "<metax".repeat(90_000).slice(0, 512 * 1024),
      "<meta content='" + "x".repeat(512 * 1024 - 15),
      "<title>".repeat(400) + "x".repeat(500_000),
      "<meta x='" + "a".repeat(500_000) + "'>",
      "<head><script>ignored</script " + " ".repeat(300_000) + "><meta property=og:title content=Good></head>",
      "<head><title>Good</title></head>" + "<div>".repeat(100_000),
      "<head><title>Good</title></head>" + "<section>".repeat(60_000),
    ];
    for (const html of inputs) {
      const started = performance.now();
      await parsePage(html, new URL(page));
      expect(performance.now() - started).toBeLessThan(1500);
    }
    expect((await parsePage('<head><title>Before</title></head><meta property="og:title" content="After">', new URL(page))).preview?.title).toBe("Before");
    expect((await parsePage('<meta name="description" content="First">'.repeat(400) + '<meta property="og:title" content="Late">', new URL(page))).preview?.title).toBeUndefined();
    expect((await parsePage('<meta name="description" content="First">'.repeat(399) + '<title>Last</title>', new URL(page))).preview?.title).toBe("Last");
  });
  it("parses a long script end tag in bounded time", async () => {
    const html = "<head><script>ignored</script " + " ".repeat(300_000) + "><meta property=og:title content=Good></head>";
    const started = performance.now();
    expect((await parsePage(html, new URL(page))).preview?.title).toBe("Good");
    expect(performance.now() - started).toBeLessThan(1500);
  });
  it("keeps script escape text out of metadata", async () => {
    const escapedScript = "<head><script><!--<script></script>" +
      "<meta property=og:title content=Fake></script>" +
      "<meta property=og:title content=Real></head>";
    expect((await parsePage(escapedScript, new URL(page))).preview?.title).toBe("Real");
  });
  it("keeps SVG CDATA text out of metadata", async () => {
    expect((await parsePage("<head><svg><![CDATA[x><meta property=og:title content=Fake>]]></svg></head>", new URL(page))).preview).toBeNull();
  });
  it("does not treat an apostrophe in an unquoted value as a quote", async () => {
    expect((await parsePage("<head><meta property=og:title content=O'Reilly><meta name=description content=Later></head>", new URL(page))).preview)
      .toMatchObject({ title: "O'Reilly", description: "Later" });
  });
  it("bounds a 50,000-attribute tag and preserves normal attributes", async () => {
    const flooded = `<head><title>Safe</title><meta ${Array.from({ length: 50_000 }, (_, i) => `a${i}=x`).join(" ")}><meta name=description content=Late>`;
    const started = performance.now();
    expect((await parsePage(flooded, new URL(page))).preview).toBeNull();
    expect(performance.now() - started).toBeLessThan(1500);
    expect((await parsePage("<head><meta property=og:title content=O'Reilly><meta name=description content=Later></head>", new URL(page))).preview)
      .toMatchObject({ title: "O'Reilly", description: "Later" });
  });
  it("collects metadata in the body when the head has no explicit close", async () => {
    const found = await parsePage('<head><title>Fallback</title><body><meta property=og:title content=News><meta name=description content=Story><link rel=icon href=/icon>', new URL(page));
    expect(found.preview).toMatchObject({ title: "News", description: "Story" });
    expect(found.faviconUrl).toBe("https://example.com/icon");
    expect((await parsePage("<body><meta property=og:title content=Body>", new URL(page))).preview?.title).toBe("Body");
    const late = await parsePage(`<body>${"x".repeat(9000)}<section><meta property=og:title content=Late></section>`, new URL(page));
    expect(late.preview?.title).toBe("Late");
    const capped = await parsePage(`<body>${'<meta name=description content=First>'.repeat(400)}<meta property=og:title content=TooLate>`, new URL(page));
    expect(capped.preview?.title).toBeUndefined();
    expect((await parsePage("<body></body><meta property=og:title content=Fake>", new URL(page))).preview).toBeNull();
    expect((await parsePage("<body></body></html><meta property=og:title content=Fake>", new URL(page))).preview).toBeNull();
  });
  it("parses X blockquotes and YouTube oEmbed", async () => {
    const html = '<blockquote class="twitter-tweet"><p lang="en">First &amp; second<br>third <a href="https://t.co/abc">pic.twitter.com/abc</a></p>&mdash; Name <a href="https://twitter.com/u/status/1">September 23, 2026</a></blockquote>';
    expect(parsePost({ html, author_name: "Space X", author_url: "https://twitter.com/SpaceXAI" }, "https://x.com/SpaceXAI/status/1")).toMatchObject({ kind: "post", author: "Space X", handle: "SpaceXAI", description: "First & second\nthird", date: "September 23, 2026" });
    expect(parseVideo({ title: "A video", author_name: "A channel", thumbnail_url: "//i.ytimg.com/a.jpg" }, "https://youtu.be/abc")).toMatchObject({ preview: { kind: "video", title: "A video", siteName: "A channel" }, imageUrl: "https://i.ytimg.com/a.jpg" });
  });
});

describe("guarded preview requests", () => {
  it("keeps the main event loop responsive during three worker deadlines", async () => {
    const attributes = Array.from({ length: 50_000 }, (_, i) => `a${i}=x`).join(" ");
    const cases = [
      ["nested body", "<body>" + "<div>".repeat(50_000)],
      ["script quote", `<script><x a="</script><meta ${attributes}>`],
      ["attribute tag", `<meta ${attributes}>`],
    ] as const;
    for (const [name, body] of cases) {
      const f = fixture({ [page]: { body } });
      let last = performance.now();
      let maxGap = 0;
      let ticks = 0;
      const timer = setInterval(() => {
        const next = performance.now();
        maxGap = Math.max(maxGap, next - last);
        last = next;
        ticks++;
      }, 5);
      const started = performance.now();
      try {
        expect(await f.service(page)).toBeNull();
      } finally {
        clearInterval(timer);
      }
      console.info(`${name}: ${maxGap.toFixed(1)} ms max main-thread tick gap (${ticks} ticks)`);
      if (name === "nested body") expect(performance.now() - started).toBeGreaterThan(180);
      expect(ticks).toBeGreaterThan(5);
      expect(maxGap).toBeLessThan(100);
    }
    const recovered = fixture({ [page]: { body: "<head><title>Recovered</title></head>" } });
    await expect(recovered.service(page)).resolves.toMatchObject({ title: "Recovered" });
  });
  it("refuses local, private, mapped, CGNAT and invalid URL targets", async () => {
    for (const ip of ["127.0.0.1", "10.2.3.4", "192.168.1.1", "169.254.1.2", "100.64.0.1", "224.0.0.1", "0.0.0.0", "255.255.255.255", "fc00::1", "fe80::1", "fec0::1", "feff::1", "100::1", "100:0:0:0:ffff::1", "2001:db8::1", "2001:db8:abcd::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "64:ff9b::a00:1", "2002:0a00:0001::1"]) expect(isPublicAddress(ip), ip).toBe(false);
    for (const ip of ["2606:2800:220:1::1", "::ffff:93.184.216.34", "64:ff9b::5db8:d822", "2002:5db8:d822::1"]) expect(isPublicAddress(ip), ip).toBe(true);
    for (const url of ["http://localhost/a", "https://thing.local/a", "https://thing.local./a", "https://u:p@example.com/a", "http://example.com:8080/a", "file:///etc/passwd", "https://127.0.0.1/a", "https://[fec0::1]/", "https://[64:ff9b::a00:1]/", `https://example.com/${"a".repeat(2049)}`]) expect(validPreviewUrl(url), url).toBeNull();
    const rebound = fixture({ [page]: { body: "<title>bad</title>" } }, "10.0.0.1");
    expect(await rebound.service(page)).toBeNull();
    expect(rebound.requests).toHaveBeenCalledTimes(1);
  });
  it("rechecks redirects and rejects private destinations", async () => {
    const f = fixture({ [page]: { status: 302, location: "http://127.0.0.1/private" } });
    expect(await f.service(page)).toBeNull();
    expect(f.calls).toEqual([page]);
    const chain = fixture({
      [page]: { status: 302, location: "/one" },
      "https://example.com/one": { status: 302, location: "/two" },
      "https://example.com/two": { status: 302, location: "/three" },
      "https://example.com/three": { status: 302, location: "/four" },
    });
    expect(await chain.service(page)).toBeNull();
    expect(chain.calls).toHaveLength(4);
  });
  it("caps HTML, ignores non-HTML and stops after head", async () => {
    const tooBig = fixture({ [page]: { body: "x".repeat(512 * 1024 + 1) } });
    expect(await tooBig.service(page)).toBeNull();
    const wrong = fixture({ [page]: { type: "text/plain", body: "<title>No</title>" } });
    expect(await wrong.service(page)).toBeNull();
    const early = fixture({ [page]: { body: "<head><title>Good</title></head>" + "x".repeat(512 * 1024 + 1) } });
    expect((await early.service(page))?.title).toBe("Good");
    const utf8 = Buffer.from("<head><title>Café</title></head>");
    const split = utf8.indexOf(Buffer.from("é")) + 1;
    const chunks = fixture({ [page]: { chunks: [utf8.subarray(0, split), utf8.subarray(split)] } });
    expect((await chunks.service(page))?.title).toBe("Café");
  });
  it("does not stop the streamed head at closes inside comments or script", async () => {
    const html = '<head><!-- </head> --><script>const less = 1 < 2; const x = "</head>";</script><meta property="og:title" content="News"></head>' + "x".repeat(512 * 1024 + 1);
    const split = html.indexOf("</head>") + 3;
    const f = fixture({ [page]: { chunks: [Buffer.from(html.slice(0, split)), Buffer.from(html.slice(split))] } });
    expect((await f.service(page))?.title).toBe("News");
  });
  it("returns a streamed preview when the explicit head closes but the response stays open", async () => {
    const f = fixture({ [page]: { chunks: [Buffer.from("<head><title>News</title></he"), Buffer.from("ad>")], holdOpen: true } });
    await expect(f.service(page)).resolves.toMatchObject({ title: "News" });
    const splitAfterMarker = fixture({ [page]: { chunks: [Buffer.from("<head><title>Split</title></head"), Buffer.from(">")], holdOpen: true } });
    await expect(splitAfterMarker.service(page)).resolves.toMatchObject({ title: "Split" });
  });
  it("ignores false head closes in an open streamed response", async () => {
    const f = fixture({ [page]: { chunks: [
      Buffer.from('<head><!-- </head> --><script>const x = "</head>";</script><title>News</title>'),
      Buffer.from("</head>"),
    ], chunkDelayMs: 50, holdOpen: true } });
    let settled = false;
    const work = f.service(page).then(value => { settled = true; return value; });
    await new Promise(resolve => setTimeout(resolve, 25));
    expect(settled).toBe(false);
    await expect(work).resolves.toMatchObject({ title: "News" });
  });
  it("finds a real head close after six false candidates in an open response", async () => {
    const chunks = [Buffer.from("<head><!-- "), ...Array.from({ length: 6 }, () => Buffer.from("</head> ")),
      Buffer.from("--><title>After comments</title></head>")];
    const f = fixture({ [page]: { chunks, chunkDelayMs: 20, holdOpen: true } });
    const started = performance.now();
    await expect(f.service(page)).resolves.toMatchObject({ title: "After comments" });
    expect(performance.now() - started).toBeLessThan(1500);
  });
  it("resolves many concurrent open responses without losing a head check", async () => {
    const pages = Array.from({ length: 12 }, (_, index) => `https://site${index}.example/`);
    const f = fixture(Object.fromEntries(pages.map((url, index) => [url,
      { chunks: [Buffer.from(`<head><title>News ${index}</title></head>`)], chunkDelayMs: 5, holdOpen: true }])));
    const results = await Promise.all(pages.map(url => f.service(url)));
    expect(results.map(result => result?.title)).toEqual(pages.map((_, index) => `News ${index}`));
  });
  it("slices an oversized HTML chunk at the byte cap before decoding", async () => {
    const body = Buffer.concat([
      Buffer.from("<head><title>Within cap</title>"),
      Buffer.alloc(512 * 1024, 32),
      Buffer.from("<meta property=og:title content=Beyond></head>"),
    ]);
    const f = fixture({ [page]: { chunks: [body] } });
    expect((await f.service(page))?.title).toBe("Within cap");
  });
  it("times out a hanging request", async () => {
    vi.useFakeTimers();
    try {
      const f = fixture({ [page]: { hold: true } });
      const work = f.service(page);
      await vi.advanceTimersByTimeAsync(5001);
      expect(await work).toBeNull();
    } finally { vi.useRealTimers(); }
  });
  it("aborts in-flight page, oEmbed and image requests when disabled", async () => {
    const x = "https://x.com/u/status/1";
    const imagePage = "https://example.com/image";
    const f = fixture({
      [page]: { hold: true },
      [imagePage]: { body: '<head><title>Image</title><meta property="og:image" content="/cover"></head>' },
      "https://example.com/cover": { hold: true },
    });
    const pageWork = f.service(page);
    const postWork = f.service(x);
    const imageWork = f.service(imagePage);
    await vi.waitFor(() => expect(f.calls).toHaveLength(3));
    f.service.setEnabled(false);
    expect(await Promise.all([pageWork, postWork, imageWork])).toEqual([null, null, null]);
    for (const [, options] of f.requests.mock.calls) expect(options.signal?.aborted).toBe(true);
    const count = f.calls.length;
    expect(await f.service("https://example.com/after")).toBeNull();
    expect(f.calls).toHaveLength(count);
    f.service.setEnabled(true);
    const resumed = f.service(page);
    await vi.waitFor(() => expect(f.calls).toHaveLength(count + 1));
    f.service.setEnabled(false);
    expect(await resumed).toBeNull();
  });
  it("reads image dimensions before decoding and rejects oversized or unknown headers", async () => {
    expect(imageDimensions(png(12, 13), "image/png")).toEqual({ width: 12, height: 13 });
    expect(imageDimensions(gif, "image/gif")).toBeNull();
    expect(imageDimensions(jpeg, "image/jpeg")).toEqual({ width: 1, height: 1 });
    const webp = Buffer.alloc(30);
    webp.write("RIFF", 0); webp.write("WEBP", 8); webp.write("VP8X", 12);
    expect(imageDimensions(webp, "image/webp")).toEqual({ width: 1, height: 1 });
    webp.write("VP8L", 12); webp[20] = 0x2f;
    expect(imageDimensions(webp, "image/webp")).toEqual({ width: 1, height: 1 });
    webp.write("VP8 ", 12); webp[23] = 0x9d; webp[24] = 0x01; webp[25] = 0x2a;
    webp.writeUInt16LE(2, 26); webp.writeUInt16LE(3, 28);
    expect(imageDimensions(webp, "image/webp")).toEqual({ width: 2, height: 3 });
    for (const bytes of [png(50_000, 1), png(4000, 4000), Buffer.from("bad")]) {
      const f = fixture({ [page]: { body: '<head><title>Story</title><meta property="og:image" content="/cover"></head>' }, "https://example.com/cover": { type: "image/png", body: bytes } });
      expect(await f.service(page)).toMatchObject({ title: "Story" });
      expect(f.decodeImage).not.toHaveBeenCalled();
    }
  });
  it("rejects GIF thumbnails and favicons before decoding", async () => {
    const f = fixture({
      [page]: { body: '<head><title>Story</title><meta property="og:image" content="/cover"><link rel="icon" href="/icon"></head>' },
      "https://example.com/cover": { type: "image/gif", body: gif },
      "https://example.com/icon": { type: "image/gif", body: gif },
    });
    expect(await f.service(page)).toMatchObject({ title: "Story" });
    expect(f.decodeImage).not.toHaveBeenCalled();
  });
  it("fetches allowed images and drops failed images without losing the card", async () => {
    const f = fixture({ [page]: { body: '<head><title>Story</title><meta property="og:image" content="/cover"><link rel="icon" href="/icon"></head>' }, "https://example.com/cover": { type: "image/png", body: png(400, 300) }, "https://example.com/icon": { type: "text/plain", body: "bad" } });
    expect(await f.service(page)).toMatchObject({ title: "Story", image: "data:image/jpeg;base64,b" });
    expect(f.decodeImage).toHaveBeenCalledTimes(1);
    const huge = fixture({ [page]: { body: '<head><title>Story</title><meta property="og:image" content="/cover"></head>' }, "https://example.com/cover": { type: "image/png", body: Buffer.alloc(2 * 1024 * 1024 + 1) } });
    expect(await huge.service(page)).toMatchObject({ title: "Story" });
    expect(huge.decodeImage).not.toHaveBeenCalled();
    const empty = fixture({ [page]: { body: '<head><title>Story</title><meta property="og:image" content="/cover"><link rel="icon" href="/icon"></head>' }, "https://example.com/cover": { type: "image/gif", body: gif }, "https://example.com/icon": { type: "image/png", body: Buffer.alloc(100 * 1024 + 1) } }, "93.184.216.34", vi.fn(() => null));
    const preview = await empty.service(page);
    expect(preview).toMatchObject({ title: "Story" });
    expect(preview).not.toHaveProperty("image");
    expect(preview).not.toHaveProperty("favicon");
    expect(empty.decodeImage).not.toHaveBeenCalled();
  });
  it("uses oEmbed endpoints and caches and deduplicates a URL", async () => {
    const x = "https://x.com/SpaceXAI/status/123";
    const endpoint = `https://publish.twitter.com/oembed?url=${encodeURIComponent(x)}&omit_script=true&dnt=true&hide_thread=true`;
    const f = fixture({ [endpoint]: { type: "application/json", body: JSON.stringify({ html: '<blockquote><p>Hello</p><a>Sep 23</a></blockquote>', author_name: "Writer", author_url: "https://x.com/writer" }) } });
    const [a, b] = await Promise.all([f.service(x), f.service(x)]);
    expect(a).toEqual(b);
    expect(a).toMatchObject({ kind: "post", description: "Hello" });
    expect(await f.service(x)).toEqual(a);
    expect(f.calls).toEqual([endpoint]);
    const youtube = "https://youtu.be/abc";
    const yEndpoint = `https://www.youtube.com/oembed?url=${encodeURIComponent(youtube)}&format=json`;
    const y = fixture({ [yEndpoint]: { type: "application/json", body: JSON.stringify({ title: "Video", author_name: "Channel", thumbnail_url: "https://i.ytimg.com/a.jpg" }) }, "https://i.ytimg.com/a.jpg": { type: "image/jpeg", body: jpeg } });
    expect(await y.service(youtube)).toMatchObject({ kind: "video", title: "Video", siteName: "Channel", image: "data:image/jpeg;base64,b" });
    const oversized = fixture({ [endpoint]: { type: "application/json", body: "x".repeat(256 * 1024 + 1) } });
    expect(await oversized.service(x)).toBeNull();
  });
  it("fetches nothing until link previews are turned on, and then sends a plain browser identity", async () => {
    const off = fixture({ [page]: { body: "<head><title>Story</title></head>" } });
    const service = createLinkPreviewService({ request: off.requests, lookup: off.lookup, decodeImage: off.decodeImage });
    await expect(service(page)).resolves.toBeNull();
    expect(off.requests).not.toHaveBeenCalled();
    service.setEnabled(true);
    await expect(service(page)).resolves.toMatchObject({ title: "Story" });
    const options = off.requests.mock.calls[0]?.[1] as RequestOptions;
    const agent = String((options.headers as Record<string, string>)["User-Agent"]);
    expect(agent).toMatch(/^Mozilla\/5\.0 \(.+\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/\d+\.0\.0\.0 Safari\/537\.36$/);
    expect(agent).not.toMatch(/agenc|electron/i);
  });
  it("expires successful and failed entries at their separate lifetimes", async () => {
    let time = 0;
    const good = fixture({ [page]: { body: "<head><title>Good</title></head>" } });
    const service = createLinkPreviewService({ request: good.requests, lookup: good.lookup, decodeImage: good.decodeImage, now: () => time });
    service.setEnabled(true);
    await service(page);
    time = 6 * 60 * 60 * 1000 - 1;
    await service(page);
    expect(good.calls.filter(url => url === page)).toHaveLength(1);
    time += 2;
    await service(page);
    expect(good.calls.filter(url => url === page)).toHaveLength(2);
    const bad = fixture({ [page]: { type: "text/plain", body: "bad" } });
    const failures = createLinkPreviewService({ request: bad.requests, lookup: bad.lookup, now: () => time });
    failures.setEnabled(true);
    await failures(page);
    time += 10 * 60 * 1000 - 1;
    await failures(page);
    expect(bad.calls).toHaveLength(1);
    time += 2;
    await failures(page);
    expect(bad.calls).toHaveLength(2);
  });
  it("evicts the least recently used entry after 300 URLs", async () => {
    const urls = Array.from({ length: 301 }, (_, index) => `https://example.com/${index}`);
    const routes = Object.fromEntries(urls.map(url => [url, { body: "<head><title>Cached</title></head>" }]));
    const f = fixture(routes);
    for (const url of urls) await f.service(url);
    await f.service(urls[300]);
    expect(f.calls.filter(url => url === urls[300])).toHaveLength(1);
    await f.service(urls[0]);
    expect(f.calls.filter(url => url === urls[0])).toHaveLength(2);
  });
});

describe("the connect-time address check", () => {
  const resolving = (addresses: { address: string; family: number }[]) =>
    ((_host: string, _options: unknown, callback: (error: null, list: typeof addresses) => void) => callback(null, addresses)) as unknown as typeof import("node:dns").lookup;
  const ask = (lookup: ReturnType<typeof createSafeLookup>, options: object) => new Promise<{ error: unknown; address: unknown; family: unknown }>((resolve) => {
    (lookup as unknown as (host: string, options: object, callback: (error: unknown, address: unknown, family?: unknown) => void) => void)(
      "example.com", options, (error, address, family) => resolve({ error, address, family }));
  });

  it("answers Node's all-addresses request with the whole list", async () => {
    // Node asks with { all: true } when it tries several addresses (the
    // default since Node 20) and fails with ERR_INVALID_IP_ADDRESS on a
    // single address.
    const lookup = createSafeLookup(resolving([{ address: "93.184.216.34", family: 4 }, { address: "2606:2800:220:1::1", family: 6 }]));
    expect(await ask(lookup, { all: true })).toMatchObject({ error: null, address: [{ address: "93.184.216.34", family: 4 }, { address: "2606:2800:220:1::1", family: 6 }] });
    expect(await ask(lookup, {})).toMatchObject({ error: null, address: "93.184.216.34", family: 4 });
  });

  it("refuses a name with any private address, in both answer forms", async () => {
    const lookup = createSafeLookup(resolving([{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.8", family: 4 }]));
    const listed = await ask(lookup, { all: true });
    expect(listed.error).toBeInstanceOf(Error);
    expect(listed.address).toEqual([]);
    expect((await ask(lookup, {})).error).toBeInstanceOf(Error);
  });
});
