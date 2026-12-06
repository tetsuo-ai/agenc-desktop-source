#!/usr/bin/env node
/**
 * Plain static file server for exercising Desktop updates against a test
 * channel:
 *
 *   node scripts/serve-update-feed.mjs <directory> [port] [host] [--github <tag>] [--rate <bytes/s>]
 *
 * Serves exactly the files in the directory (no listing, no traversal, no
 * dotfiles) with no-cache headers and single-range support, so
 * electron-updater's differential download works. A multi-range request gets
 * the whole file, as object stores answer it. Test use only; release channels
 * are HTTPS on the published feed.
 *
 * --github <tag> answers only the way GitHub serves a release asset:
 * .../releases/latest/download/<file> redirects to
 * .../releases/download/<tag>/<file>, which redirects to a one-off
 * /release-assets/<file>?sig=... URL that serves the bytes. A test channel
 * pointed at http://127.0.0.1:<port>/<owner>/<repo>/releases/latest/download/
 * then proves the app follows both redirects for the manifest, its signature,
 * the archive and the blockmap.
 *
 * --rate throttles response bodies so download progress can be watched.
 * Detached .sig files are served unchanged. Their signatures bind both the
 * channel file name and its exact bytes; this test server never rewrites one.
 */
import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { Transform } from "node:stream";
import { pathToFileURL } from "node:url";

/** 8790 belongs to another local service on the maintainers' machines. */
export const DEFAULT_FEED_PORT = 8890;

const TYPES = { ".yml": "text/yaml", ".sig": "text/plain", ".zip": "application/zip", ".exe": "application/octet-stream",
  ".AppImage": "application/octet-stream", ".blockmap": "application/octet-stream", ".dmg": "application/octet-stream", ".deb": "application/octet-stream" };
const NO_CACHE = { "Cache-Control": "no-cache, no-store, must-revalidate", Pragma: "no-cache", Expires: "0" };
const LATEST = /^(\/.*)?\/releases\/latest\/download\/([^/]+)$/;
const TAGGED = /^(\/.*)?\/releases\/download\/([^/]+)\/([^/]+)$/;
const ASSET = /^\/release-assets\/([^/]+)$/;

export function parseFeedArguments(argv) {
  const positional = [];
  let github = null;
  let rate = null;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--github" || argument === "--rate") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`${argument} needs a value`);
      if (argument === "--github") {
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value)) throw new Error("--github needs a release tag");
        github = value;
      } else {
        rate = Number(value);
        if (!Number.isSafeInteger(rate) || rate <= 0) throw new Error("--rate needs a positive number of bytes per second");
      }
      index += 1;
    } else if (argument.startsWith("--")) {
      throw new Error(`Unknown option ${argument}`);
    } else {
      positional.push(argument);
    }
  }
  const [directory, port = String(DEFAULT_FEED_PORT), host = "127.0.0.1", ...extra] = positional;
  const portNumber = Number(port);
  if (!directory || extra.length > 0 || !Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
    throw new Error("usage: serve-update-feed.mjs <directory> [port] [host] [--github <tag>] [--rate <bytes/s>]");
  }
  return { directory, port: portNumber, host, github, rate };
}

/** Passes bytes on at most `rate` per second, in small slices so progress moves smoothly. */
function throttle(rate) {
  const slice = Math.max(1024, Math.floor(rate / 20));
  return new Transform({
    transform(chunk, _encoding, done) {
      const parts = [];
      for (let offset = 0; offset < chunk.length; offset += slice) parts.push(chunk.subarray(offset, offset + slice));
      const next = () => {
        const part = parts.shift();
        if (part === undefined) { done(); return; }
        this.push(part);
        setTimeout(next, (part.length / rate) * 1000);
      };
      next();
    },
  });
}

export function createFeedServer(directory, log = () => {}, { github = null, rate = null } = {}) {
  const root = resolve(directory);
  const serveFile = async (request, response, name) => {
    const file = join(root, name);
    let info;
    try { info = await stat(file); } catch { info = null; }
    if (name === "" || name.startsWith(".") || name !== basename(name) || info === null || !info.isFile()) {
      log(`${request.method} ${request.url} -> 404`);
      response.writeHead(404, NO_CACHE); response.end(); return;
    }
    const extension = name.slice(name.lastIndexOf("."));
    const headers = { "Content-Type": TYPES[extension] ?? "application/octet-stream", "Accept-Ranges": "bytes", ...NO_CACHE };
    const send = (options) => {
      if (request.method === "HEAD") { response.end(); return; }
      const stream = createReadStream(file, options);
      (rate === null ? stream : stream.pipe(throttle(rate))).pipe(response);
    };
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? "");
    if (range) {
      const start = Number(range[1]);
      const end = range[2] === "" ? info.size - 1 : Math.min(Number(range[2]), info.size - 1);
      if (start > end || start >= info.size) {
        response.writeHead(416, { ...NO_CACHE, "Content-Range": `bytes */${info.size}` }); response.end(); return;
      }
      response.writeHead(206, { ...headers, "Content-Length": end - start + 1, "Content-Range": `bytes ${start}-${end}/${info.size}` });
      log(`${request.method} ${name} bytes ${start}-${end} -> 206`);
      send({ start, end });
      return;
    }
    response.writeHead(200, { ...headers, "Content-Length": info.size });
    log(`${request.method} ${name} -> 200 (${info.size} bytes)`);
    send(undefined);
  };
  // Absolute locations, as GitHub sends them.
  const redirect = (request, response, path) => {
    const location = `http://${request.headers.host ?? "127.0.0.1"}${path}`;
    log(`${request.method} ${request.url} -> 302 ${location}`);
    response.writeHead(302, { ...NO_CACHE, Location: location, "Content-Length": 0 });
    response.end();
  };
  return createServer(async (request, response) => {
    let path;
    try {
      path = decodeURIComponent(new URL(request.url ?? "/", "http://feed").pathname);
    } catch {
      response.writeHead(400, NO_CACHE); response.end(); return;
    }
    // Flat layout: any directory prefix maps onto the served directory, so a
    // feed URL such as http://127.0.0.1:8890/feed/ works as well as the root.
    if (github === null) { await serveFile(request, response, basename(path)); return; }
    const latest = LATEST.exec(path);
    if (latest) { redirect(request, response, `${latest[1] ?? ""}/releases/download/${github}/${latest[2]}`); return; }
    const tagged = TAGGED.exec(path);
    if (tagged && tagged[2] === github) {
      redirect(request, response, `/release-assets/${tagged[3]}?sig=${randomBytes(8).toString("hex")}`);
      return;
    }
    const asset = ASSET.exec(path);
    if (asset) { await serveFile(request, response, asset[1]); return; }
    log(`${request.method} ${request.url} -> 404`);
    response.writeHead(404, NO_CACHE); response.end();
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let options;
  try { options = parseFeedArguments(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exit(2); }
  const server = createFeedServer(options.directory, (line) => console.log(`${new Date().toISOString()} ${line}`), options);
  server.listen(options.port, options.host, () => {
    const base = `http://${options.host}:${options.port}/`;
    console.log(`update feed ${resolve(options.directory)} at ${options.github === null ? base
      : `${base}<owner>/<repo>/releases/latest/download/ (GitHub layout, tag ${options.github})`}${options.rate === null ? "" : `, ${options.rate} bytes/s`}`);
  });
}
