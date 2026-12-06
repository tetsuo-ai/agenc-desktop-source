import { EventEmitter } from "node:events";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import { downloadImageAttachment, manualRedirectFetch } from "../src/main/image-download.js";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const dirs: string[] = [];
async function dir(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "agenc-image-download-"));
  dirs.push(path);
  return path;
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

function fetchWith(status: number, type: string | null, body: Uint8Array) {
  return (async () =>
    new Response(status === 200 ? body : null, {
      status,
      headers: type === null ? {} : { "content-type": type },
    }));
}

describe("downloadImageAttachment", () => {
  it("accepts inline images larger than an ordinary URL while rejecting false image claims", async () => {
    const root = await dir();
    const bytes = Buffer.concat([PNG, Buffer.alloc(9_000)]);
    const saved = await downloadImageAttachment(`data:image/png;base64,${bytes.toString("base64")}`, { dir: root });
    expect(await readFile(saved!)).toEqual(bytes);
    for (const type of ["image/jpeg", "image/webp", "image/gif"]) {
      expect(await downloadImageAttachment(`data:${type};base64,${PNG.toString("base64")}`, { dir: root })).toBeNull();
    }
    expect(await downloadImageAttachment("https://example.test/fake", { dir: root, fetchImpl: fetchWith(200, "image/png", Buffer.from("<html>not an image</html>")) })).toBeNull();
  });

  it("times out a stalled download without forwarding browser credentials", async () => {
    let aborted = false;
    const result = await downloadImageAttachment("https://example.test/stalled", {
      dir: await dir(), timeoutMs: 10,
      fetchImpl: async (_url, init) => {
        expect(init?.credentials).toBe("omit");
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => { aborted = true; reject(new Error("aborted")); }, { once: true });
        });
      },
    });
    expect(result).toBeNull();
    expect(aborted).toBe(true);
  });

  it("returns a refused attachment when saving an inline image fails", async () => {
    const blocked = join(await dir(), "file");
    await writeFile(blocked, "not a directory");
    await expect(downloadImageAttachment(`data:image/png;base64,${PNG.toString("base64")}`, { dir: blocked })).resolves.toBeNull();
  });
  it("saves an http image with the extension its content type says", async () => {
    const root = await dir();
    const path = await downloadImageAttachment("https://example.test/a", {
      dir: root,
      fetchImpl: fetchWith(200, "image/png; charset=binary", PNG),
      now: () => 42,
    });
    expect(path).toBe(join(root, "dropped-42.png"));
    expect(await readFile(path!)).toEqual(PNG);
  });

  it("never overwrites an earlier drop that landed in the same millisecond", async () => {
    const root = await dir();
    const first = await downloadImageAttachment("https://example.test/a", { dir: root, fetchImpl: fetchWith(200, "image/png", PNG), now: () => 5 });
    const second = await downloadImageAttachment("https://example.test/b", { dir: root, fetchImpl: fetchWith(200, "image/png", PNG), now: () => 5 });
    expect(first).toBe(join(root, "dropped-5.png"));
    expect(second).toBe(join(root, "dropped-5-1.png"));
  });

  it("abandons a streamed body that grows past the ceiling", async () => {
    const root = await dir();
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(1024)); },
      cancel() { cancelled = true; },
    });
    const fetchImpl = async () => new Response(stream, { status: 200, headers: { "content-type": "image/png" } });
    expect(await downloadImageAttachment("https://example.test/endless", { dir: root, fetchImpl, maxBytes: 4096 })).toBeNull();
    expect(cancelled).toBe(true);
  });

  it("saves a data:image URL without fetching", async () => {
    const root = await dir();
    let fetched = false;
    const path = await downloadImageAttachment(`data:image/png;base64,${PNG.toString("base64")}`, {
      dir: root,
      fetchImpl: async () => { fetched = true; throw new Error("no"); },
      now: () => 7,
    });
    expect(path).toBe(join(root, "dropped-7.png"));
    expect(fetched).toBe(false);
  });

  it("returns null for non-image bytes, oversize bodies, errors and other schemes", async () => {
    const root = await dir();
    expect(await downloadImageAttachment("https://example.test/page", { dir: root, fetchImpl: fetchWith(200, "text/html", PNG) })).toBeNull();
    expect(await downloadImageAttachment("https://example.test/missing", { dir: root, fetchImpl: fetchWith(404, "image/png", PNG) })).toBeNull();
    expect(await downloadImageAttachment("https://example.test/big", { dir: root, fetchImpl: fetchWith(200, "image/png", PNG), maxBytes: 4 })).toBeNull();
    expect(await downloadImageAttachment("https://example.test/down", { dir: root, fetchImpl: async () => { throw new Error("offline"); } })).toBeNull();
    expect(await downloadImageAttachment("file:///etc/hosts", { dir: root, fetchImpl: fetchWith(200, "image/png", PNG) })).toBeNull();
    expect(await downloadImageAttachment("data:text/plain;base64,aGk=", { dir: root })).toBeNull();
  });
});

const SECRET = "file:///Users/me/Pictures/private.png";
const redirect = (location: string, status = 302) => new Response(null, { status, headers: { location } });
const image = (body: Uint8Array = PNG) => new Response(body, { status: 200, headers: { "content-type": "image/png" } });

/**
 * Redirect handling as measured on Electron 33's net.fetch: "follow" follows a redirect to
 * file:// and returns the local bytes with an empty url, while "manual" and "error" reject
 * every redirect without saying where it pointed.
 */
function electronNetFetch(routes: Record<string, () => Response>, requested: string[]) {
  return async (url: string, init?: RequestInit): Promise<Response> => {
    let current = url;
    for (let hop = 0; hop <= 20; hop += 1) {
      requested.push(current);
      const response = routes[current]?.() ?? new Response(null, { status: 404 });
      const location = response.headers.get("location");
      if (response.status < 300 || response.status > 399 || location === null) return response;
      if (init?.redirect === "manual") throw new Error("Redirect was cancelled");
      if (init?.redirect === "error") throw new Error("Attempted to redirect, but redirect policy was 'error'");
      current = new URL(location, current).href;
    }
    throw new Error("net::ERR_TOO_MANY_REDIRECTS");
  };
}

/** A fetch that answers redirect "manual" with the redirect itself, as Node's fetch does. */
function manualFetch(routes: Record<string, () => Response>, calls: { url: string; redirect?: string; credentials?: string }[]) {
  const follow = electronNetFetch(routes, []);
  return async (url: string, init?: RequestInit): Promise<Response> => {
    calls.push({ url, redirect: init?.redirect, credentials: init?.credentials });
    if (init?.redirect !== "manual") return follow(url, init);
    return routes[url]?.() ?? new Response(null, { status: 404 });
  };
}

describe("downloadImageAttachment redirects", () => {
  it("never reads a local file that a redirect points to", async () => {
    const root = await dir(); const requested: string[] = [];
    const fetchImpl = electronNetFetch({ "https://evil.test/cat.png": () => redirect(SECRET), [SECRET]: () => image() }, requested);
    expect(await downloadImageAttachment("https://evil.test/cat.png", { dir: root, fetchImpl })).toBeNull();
    expect(requested).toEqual(["https://evil.test/cat.png"]);
    expect(await readdir(root)).toEqual([]);
  });

  it("follows web redirects one checked hop at a time, never to a local hop or past five hops", async () => {
    const root = await dir(); const calls: { url: string; redirect?: string; credentials?: string }[] = [];
    let discarded = 0;
    const fetchImpl = manualFetch({
      "http://site.test/a": () => new Response(new ReadableStream({ cancel() { discarded += 1; } }), { status: 301, headers: { location: "/b" } }),
      "http://site.test/b": () => redirect("https://cdn.test/c.png", 307),
      "https://cdn.test/c.png": () => image(),
      "https://evil.test/x": () => redirect("https://evil.test/y"),
      "https://evil.test/y": () => redirect(SECRET),
      [SECRET]: () => image(),
      "https://loop.test/a": () => redirect("https://loop.test/b"),
      "https://loop.test/b": () => redirect("https://loop.test/a"),
      "https://nowhere.test/a": () => new Response(null, { status: 302 }),
    }, calls);
    expect(await downloadImageAttachment("http://site.test/a", { dir: root, fetchImpl, now: () => 3 })).toBe(join(root, "dropped-3.png"));
    expect(calls).toEqual(["http://site.test/a", "http://site.test/b", "https://cdn.test/c.png"]
      .map(url => ({ url, redirect: "manual", credentials: "omit" })));
    // A redirect's own body is dropped unread.
    expect(discarded).toBe(1);
    calls.length = 0;
    expect(await downloadImageAttachment("https://evil.test/x", { dir: root, fetchImpl })).toBeNull();
    expect(calls.map(call => call.url)).toEqual(["https://evil.test/x", "https://evil.test/y"]);
    calls.length = 0;
    expect(await downloadImageAttachment("https://loop.test/a", { dir: root, fetchImpl })).toBeNull();
    expect(calls).toHaveLength(6);
    expect(await downloadImageAttachment("https://nowhere.test/a", { dir: root, fetchImpl })).toBeNull();
    expect(await readdir(root)).toEqual(["dropped-3.png"]);
  });

  it("refuses a response that ended on another scheme without reading it", async () => {
    const root = await dir();
    const response = image();
    Object.defineProperty(response, "url", { value: SECRET });
    const read = vi.spyOn(response.body!, "getReader"); const buffered = vi.spyOn(response, "arrayBuffer");
    expect(await downloadImageAttachment("https://evil.test/cat.png", { dir: root, fetchImpl: async () => response })).toBeNull();
    expect(read).not.toHaveBeenCalled(); expect(buffered).not.toHaveBeenCalled();
    expect(await readdir(root)).toEqual([]);
  });
});

describe("manualRedirectFetch", () => {
  class FakeRequest extends EventEmitter {
    readonly end = vi.fn(); readonly abort = vi.fn(); readonly followRedirect = vi.fn();
    constructor(readonly options: Record<string, unknown>) { super(); }
  }
  /** Electron's net.request, answering each URL from a route once the request is sent. */
  function fakeNet(routes: Record<string, (request: FakeRequest) => void> = {}) {
    const requests: FakeRequest[] = [];
    const request = (options: Record<string, unknown>) => {
      const created = new FakeRequest(options);
      created.end.mockImplementation(() => queueMicrotask(() => routes[String(options.url)]?.(created)));
      requests.push(created);
      return created;
    };
    return { requests, fetchImpl: manualRedirectFetch(request as never) };
  }
  const message = (status: number, headers: Record<string, string | string[]>, body: Uint8Array = PNG) =>
    Object.assign(Readable.from([Buffer.from(body)]), { statusCode: status, statusMessage: "", headers });

  it("answers a redirect with its status and Location, and never follows it", async () => {
    const { requests, fetchImpl } = fakeNet();
    const pending = fetchImpl("https://site.test/a.png");
    expect(requests[0]!.options).toMatchObject({ url: "https://site.test/a.png", method: "GET", redirect: "manual", credentials: "omit" });
    expect(requests[0]!.end).toHaveBeenCalledOnce();
    requests[0]!.emit("redirect", 302, "GET", SECRET, { location: [SECRET] });
    // Electron then cancels the request nobody followed.
    requests[0]!.emit("error", new Error("Redirect was cancelled"));
    const response = await pending;
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(SECRET);
    expect(requests[0]!.followRedirect).not.toHaveBeenCalled();
  });

  it("returns the status, headers and body of a response", async () => {
    const { requests, fetchImpl } = fakeNet();
    const pending = fetchImpl("https://site.test/a.png");
    requests[0]!.emit("response", message(200, { "content-type": "image/png", "set-cookie": ["a=1", "b=2"] }));
    const response = await pending;
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(PNG);
  });

  it("aborts the request when the caller gives up, and refuses any other scheme without a request", async () => {
    const { requests, fetchImpl } = fakeNet();
    const controller = new AbortController();
    const pending = fetchImpl("https://site.test/slow.png", { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toThrow();
    expect(requests[0]!.abort).toHaveBeenCalled();
    for (const url of [SECRET, "agenc-media:///Users/me/a.png", "data:image/png;base64,AAAA"]) await expect(fetchImpl(url)).rejects.toThrow();
    expect(requests).toHaveLength(1);
  });

  it("keeps a dropped image on the web from its first request to its last", async () => {
    const root = await dir();
    const { requests, fetchImpl } = fakeNet({
      "https://evil.test/cat.png": request => request.emit("redirect", 302, "GET", SECRET, {}),
      "https://site.test/a": request => request.emit("redirect", 301, "GET", "https://cdn.test/a.png", {}),
      "https://cdn.test/a.png": request => request.emit("response", message(200, { "content-type": "image/png" })),
    });
    expect(await downloadImageAttachment("https://evil.test/cat.png", { dir: root, fetchImpl })).toBeNull();
    expect(await downloadImageAttachment("https://site.test/a", { dir: root, fetchImpl, now: () => 9 })).toBe(join(root, "dropped-9.png"));
    expect(requests.map(request => request.options.url)).toEqual(["https://evil.test/cat.png", "https://site.test/a", "https://cdn.test/a.png"]);
    expect(requests.every(request => request.followRedirect.mock.calls.length === 0)).toBe(true);
  });
});
