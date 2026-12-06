import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { Writable } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DEFAULT_FEED_PORT, createFeedServer, parseFeedArguments } from "./serve-update-feed.mjs";
import { generateSigningKey, signManifest, verifyManifest } from "./desktop-update-signing.mjs";

async function feed(context, options = {}) {
  const root = await mkdtemp(join(tmpdir(), "agenc-update-feed-"));
  const manifest = Buffer.from("version: 0.1.1\n");
  const key = generateSigningKey();
  await writeFile(join(root, "latest-arm64-mac.yml"), manifest);
  await writeFile(join(root, "latest-arm64-mac.yml.sig"), `${signManifest("latest-arm64-mac.yml", manifest, key.privateKeyPem)}\n`);
  await writeFile(join(root, "AgenC-0.1.1-mac-arm64.zip"), Buffer.alloc(64 * 1024, 7));
  await writeFile(join(root, ".hidden"), "no");
  const lines = [];
  const server = createFeedServer(root, (line) => lines.push(line), options);
  context.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const get = (path, headers = {}, method = "GET") => new Promise((resolve, reject) => {
    const chunks = [];
    const response = new Writable({ write(chunk, _encoding, done) { chunks.push(Buffer.from(chunk)); done(); } });
    response.writeHead = (status, fields) => {
      response.status = status;
      response.headers = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key.toLowerCase(), value]));
    };
    response.on("finish", () => resolve({ status: response.status, headers: response.headers, body: Buffer.concat(chunks) }));
    response.on("error", reject);
    server.emit("request", { method, url: path, headers: { host: "127.0.0.1:8890", ...Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value])) } }, response);
  });
  return { get, lines, origin: "http://127.0.0.1:8890", publicKey: key.publicKeyBase64 };
}

test("defaults to port 8890, never the 8790 another local service owns", () => {
  assert.equal(DEFAULT_FEED_PORT, 8890);
  assert.deepEqual(parseFeedArguments(["/feed"]), { directory: "/feed", port: 8890, host: "127.0.0.1", github: null, rate: null });
  assert.deepEqual(parseFeedArguments(["/feed", "9000", "0.0.0.0", "--github", "v0.1.5-test.2", "--rate", "2000000"]),
    { directory: "/feed", port: 9000, host: "0.0.0.0", github: "v0.1.5-test.2", rate: 2_000_000 });
  for (const args of [[], ["/feed", "--rate", "0"], ["/feed", "--github"], ["/feed", "--bogus"], ["/feed", "70000"]]) {
    assert.throws(() => parseFeedArguments(args));
  }
});

test("serves exact files without caching, one byte range per request, and nothing else", async (context) => {
  const { get, publicKey } = await feed(context);
  const manifest = await get("/latest-arm64-mac.yml?nocache=abc");
  assert.equal(manifest.status, 200);
  assert.equal(manifest.body.toString(), "version: 0.1.1\n");
  const signature = (await get("/latest-arm64-mac.yml.sig")).body.toString();
  assert.equal(verifyManifest("latest-arm64-mac.yml", manifest.body, signature, publicKey), true);
  assert.equal(verifyManifest("latest-x64-mac.yml", manifest.body, signature, publicKey), false);
  assert.match(manifest.headers["cache-control"], /no-store/);
  assert.match(manifest.headers["cache-control"], /no-cache/);
  assert.equal(manifest.headers.pragma, "no-cache");
  const range = await get("/AgenC-0.1.1-mac-arm64.zip", { Range: "bytes=10-19" });
  assert.equal(range.status, 206);
  assert.equal(range.headers["content-range"], `bytes 10-19/${64 * 1024}`);
  assert.equal(range.body.length, 10);
  // Like an object store, a multi-range request gets the whole file.
  const multi = await get("/AgenC-0.1.1-mac-arm64.zip", { Range: "bytes=0-1,5-6" });
  assert.equal(multi.status, 200);
  assert.equal(multi.body.length, 64 * 1024);
  assert.equal((await get("/AgenC-0.1.1-mac-arm64.zip", { Range: "bytes=99999999-" })).status, 416);
  for (const path of ["/missing.yml", "/.hidden", "/..%2F..%2Fetc%2Fpasswd", "/"]) assert.equal((await get(path)).status, 404, path);
  assert.equal((await get("/feed/latest-arm64-mac.yml")).status, 200);
  const head = await get("/latest-arm64-mac.yml", {}, "HEAD");
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
});

test("can answer through GitHub's release redirects so clients must follow them", async (context) => {
  const { get, origin } = await feed(context, { github: "v0.1.1" });
  const first = await get("/tetsuo-ai/agenc-desktop-releases/releases/latest/download/latest-arm64-mac.yml?nocache=1");
  assert.equal(first.status, 302);
  assert.equal(first.headers.location, `${origin}/tetsuo-ai/agenc-desktop-releases/releases/download/v0.1.1/latest-arm64-mac.yml`);
  const second = await get(new URL(first.headers.location).pathname);
  assert.equal(second.status, 302);
  assert.match(second.headers.location, /^http:\/\/127\.0\.0\.1:\d+\/release-assets\/latest-arm64-mac\.yml\?sig=[0-9a-f]{16}$/);
  const assetUrl = new URL(second.headers.location);
  const asset = await get(`${assetUrl.pathname}${assetUrl.search}`, { Range: "bytes=0-6" });
  assert.equal(asset.status, 206);
  assert.equal(asset.body.toString(), "version");
  assert.equal((await get("/tetsuo-ai/agenc-desktop-releases/releases/latest/download/missing.yml")).status, 302);
  assert.equal((await get("/release-assets/missing.yml?sig=0")).status, 404);
  // A flat request is not part of the GitHub layout.
  assert.equal((await get("/latest-arm64-mac.yml")).status, 404);
});

test("throttles bodies so download progress can be watched", async (context) => {
  const { get } = await feed(context, { rate: 256 * 1024 });
  const started = Date.now();
  const response = await get("/AgenC-0.1.1-mac-arm64.zip");
  assert.equal(response.body.length, 64 * 1024);
  assert.ok(Date.now() - started >= 150, `took ${Date.now() - started} ms`);
});
