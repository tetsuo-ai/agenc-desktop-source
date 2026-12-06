/**
 * The job room's system files come down once, from a place pinned in this app,
 * and every byte is checked against the manifest this app carries before the
 * files are used. These tests run the download against a real HTTP server on
 * this computer: a good download, a file that is not the pinned one, a
 * connection that breaks off, a cancel, a resume, and a server that does not
 * do ranges. The folder they leave is then opened by the room itself.
 */
import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadRoomAssets } from "./jobRoom/room.js";
import {
  downloadRoomFiles,
  MIN_ROOM_FILES_VERSION,
  PINNED_ROOM_MANIFESTS,
  pinnedRoomFiles,
  readRoomFilesPin,
  ROOM_FILES_RECORD,
  ROOM_FILES_RELEASE,
  ROOM_FILES_WORDS,
  roomArch,
  roomAssetName,
  ROOM_FILES_DOWNLOADING,
  roomFilePartial,
  roomFilesBaseUrl,
  roomFilesHave,
  roomFilesOnDisk,
  roomFilesPlaces,
  RoomFilesError,
  roomFilesSize,
  type RoomArch,
  type RoomFetch,
  type RoomFilesPin,
  type RoomFilesProgress,
  type RoomFilesResume,
} from "./jobRoomFiles.js";

/**
 * The room's own check of a folder of system files (`loadRoomAssets`). Since the Mac room's change it
 * takes the kind of computer and the pin the program trusts; before that, the folder only, and the
 * rest is ignored. Either way the folder must be the pinned files.
 */
const roomOpens = (dir: string, arch: RoomArch, manifest: unknown): Promise<unknown> =>
  (loadRoomAssets as unknown as (dir: string, arch: RoomArch, pin: unknown) => Promise<unknown>)(dir, arch, manifest);

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

/** A kernel and a system image of the room, small enough for a test, and the manifest a build would write. */
function roomImage(kernelBytes = 96 * 1024, rootfsBytes = 1536 * 1024): { kernel: Buffer; rootfs: Buffer; manifest: Record<string, unknown> } {
  const kernel = randomBytes(kernelBytes);
  const rootfs = randomBytes(rootfsBytes);
  return {
    kernel,
    rootfs,
    manifest: {
      version: 3,
      arch: "x86_64",
      kernel: { file: "vmlinuz", bytes: kernel.length, sha256: sha256(kernel), package: "linux-image-test" },
      rootfs: { file: "rootfs.squashfs", bytes: rootfs.length, sha256: sha256(rootfs), packages: 1 },
    },
  };
}

type Handler = (request: IncomingMessage, response: ServerResponse, body: Buffer) => void;

/** Serves a file the way GitHub's release store does: whole, or from a byte on with a range request. */
const served: Handler = (request, response, body) => {
  const range = /^bytes=(\d+)-$/.exec(request.headers.range ?? "");
  if (range !== null) {
    const start = Number(range[1]);
    if (start >= body.length) {
      response.writeHead(416, { "content-range": `bytes */${body.length}` });
      response.end();
      return;
    }
    response.writeHead(206, {
      "content-length": String(body.length - start),
      "content-range": `bytes ${start}-${body.length - 1}/${body.length}`,
      "accept-ranges": "bytes",
    });
    response.end(body.subarray(start));
    return;
  }
  response.writeHead(200, { "content-length": String(body.length), "accept-ranges": "bytes" });
  response.end(body);
};

/** Sends the first `bytes` of the answer, then drops the connection. */
const cutAfter = (bytes: number): Handler => (request, response, body) => {
  const range = /^bytes=(\d+)-$/.exec(request.headers.range ?? "");
  const start = range === null ? 0 : Number(range[1]);
  response.writeHead(range === null ? 200 : 206, {
    "content-length": String(body.length - start),
    ...(range === null ? {} : { "content-range": `bytes ${start}-${body.length - 1}/${body.length}` }),
  });
  response.write(body.subarray(start, start + bytes), () => {
    setTimeout(() => response.socket?.destroy(), 20);
  });
};

/** Sends the answer slowly, a little at a time. */
const slow: Handler = (request, response, body) => {
  const range = /^bytes=(\d+)-$/.exec(request.headers.range ?? "");
  const start = range === null ? 0 : Number(range[1]);
  response.writeHead(range === null ? 200 : 206, {
    "content-length": String(body.length - start),
    ...(range === null ? {} : { "content-range": `bytes ${start}-${body.length - 1}/${body.length}` }),
  });
  let at = start;
  const next = (): void => {
    if (response.destroyed) return;
    if (at >= body.length) {
      response.end();
      return;
    }
    response.write(body.subarray(at, at + 32 * 1024));
    at += 32 * 1024;
    setTimeout(next, 15);
  };
  next();
};

interface TestServer {
  readonly base: string;
  /** Every request: its path and its Range header. */
  readonly requests: Array<{ path: string; range: string | null }>;
  readonly files: Map<string, Buffer>;
  readonly handlers: Map<string, Handler>;
  close(): Promise<void>;
}

async function startServer(): Promise<TestServer> {
  const requests: Array<{ path: string; range: string | null }> = [];
  const files = new Map<string, Buffer>();
  const handlers = new Map<string, Handler>();
  const server: Server = createServer((request, response) => {
    const path = decodeURIComponent((request.url ?? "/").split("?")[0]!);
    requests.push({ path, range: request.headers.range ?? null });
    const handler = handlers.get(path);
    const body = files.get(path);
    if (handler !== undefined) return handler(request, response, body ?? Buffer.alloc(0));
    if (body === undefined) {
      response.writeHead(404);
      response.end();
      return;
    }
    served(request, response, body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}/files/`,
    requests,
    files,
    handlers,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** Node's own fetch: like the app's, it does not follow a redirect by itself when told not to. */
const nodeFetch: RoomFetch = (url, init) => fetch(url, init);

/** A download that does not go on by itself after a try that broke off: what Resume finds after the words. */
const NO_RESUME = { resumeDelaysMs: [] } as const;

let server: TestServer;
let profile: string;

beforeEach(async () => {
  server = await startServer();
  profile = mkdtempSync(join(tmpdir(), "agenc-room-files-"));
});

afterEach(async () => {
  await server.close();
});

/** Serve this image's files and pin them, as a release would. */
function publish(image = roomImage()): { image: ReturnType<typeof roomImage>; pin: RoomFilesPin } {
  server.files.set(`/files/${roomAssetName("x86_64", "vmlinuz")}`, image.kernel);
  server.files.set(`/files/${roomAssetName("x86_64", "rootfs.squashfs")}`, image.rootfs);
  const pin = readRoomFilesPin("x86_64", image.manifest, server.base, "job-room-test");
  if (pin === null) throw new Error("the test image is not a pin");
  return { image, pin };
}

/** What a folder holds, by name; nothing when it is not there. */
const leftIn = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).sort() : []);

async function failure(promise: Promise<unknown>): Promise<RoomFilesError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof RoomFilesError) return error;
    throw error;
  }
  throw new Error("the download did not fail");
}

describe("what this app may download", () => {
  it("reads a pin from the manifest an image build wrote, served from the release", () => {
    const { manifest, kernel, rootfs } = roomImage();
    const pin = readRoomFilesPin("x86_64", manifest, "https://github.com/tetsuo-ai/agenc-desktop-releases/releases/download/job-room-v3/");
    expect(pin).toMatchObject({ arch: "x86_64", version: 3, bytes: kernel.length + rootfs.length });
    expect(pin?.files).toEqual([
      {
        name: "vmlinuz",
        bytes: kernel.length,
        sha256: sha256(kernel),
        url: "https://github.com/tetsuo-ai/agenc-desktop-releases/releases/download/job-room-v3/job-room-x86_64-vmlinuz",
      },
      {
        name: "rootfs.squashfs",
        bytes: rootfs.length,
        sha256: sha256(rootfs),
        url: "https://github.com/tetsuo-ai/agenc-desktop-releases/releases/download/job-room-v3/job-room-x86_64-rootfs.squashfs",
      },
    ]);
  });

  it("refuses a placeholder, another computer's manifest, an old version and anything the room would refuse", () => {
    const { manifest } = roomImage();
    const base = "https://example.org/";
    expect(readRoomFilesPin("x86_64", { placeholder: "copy the manifest here" }, base)).toBeNull();
    expect(readRoomFilesPin("aarch64", manifest, base)).toBeNull();
    expect(readRoomFilesPin("x86_64", { ...manifest, version: MIN_ROOM_FILES_VERSION - 1 }, base)).toBeNull();
    expect(readRoomFilesPin("x86_64", { ...manifest, version: "3" }, base)).toBeNull();
    const kernel = manifest.kernel as Record<string, unknown>;
    for (const bad of [
      { ...kernel, file: "../vmlinuz" },
      { ...kernel, file: "manifest.json" },
      { ...kernel, file: "downloaded.json" },
      { ...kernel, file: "vmlinuz.partial" },
      { ...kernel, sha256: "ABC" },
      { ...kernel, bytes: 0 },
      { ...kernel, bytes: 1.5 },
      { ...kernel, file: (manifest.rootfs as Record<string, unknown>).file },
    ]) {
      expect(readRoomFilesPin("x86_64", { ...manifest, kernel: bad }, base), JSON.stringify(bad)).toBeNull();
    }
    expect(readRoomFilesPin("x86_64", manifest, null)).toBeNull();
    expect(readRoomFilesPin("x86_64", null, base)).toBeNull();
    expect(readRoomFilesPin("x86_64", [manifest], base)).toBeNull();
  });

  it("ships each pin as a placeholder or as a manifest the room runs, for its own kind of computer", () => {
    // packaging/job-room/<arch>/manifest.json: a copy of what the image build wrote, or until then a
    // placeholder in the same shape that nothing accepts (version 0, no bytes, no fingerprint).
    for (const arch of ["x86_64", "aarch64"] as const) {
      const pinned = PINNED_ROOM_MANIFESTS[arch] as Record<string, unknown>;
      expect(pinned.arch, arch).toBe(arch);
      if (typeof pinned.placeholder === "string") {
        expect(pinned.version, arch).toBe(0);
        expect(readRoomFilesPin(arch, pinned, "https://example.org/"), arch).toBeNull();
        continue;
      }
      expect(readRoomFilesPin(arch, pinned, "https://example.org/"), arch).not.toBeNull();
    }
    expect(ROOM_FILES_RELEASE.repository).toBe("tetsuo-ai/agenc-desktop-releases");
    expect(ROOM_FILES_RELEASE.tag).toMatch(/^job-room-[a-z0-9.-]+$/);
  });

  it("accepts the least version the room accepts", () => {
    // room.ts names its own least version (MIN_ASSET_VERSION) once the Linux room's hardening is in;
    // the two must say the same, or the app would download files its room refuses.
    const room = readFileSync(join(import.meta.dirname, "jobRoom", "room.ts"), "utf8");
    const least = /\bMIN_ASSET_VERSION\s*=\s*(\d+)/.exec(room);
    if (least !== null) expect(MIN_ROOM_FILES_VERSION).toBe(Number(least[1]));
    expect(MIN_ROOM_FILES_VERSION).toBeGreaterThanOrEqual(3);
  });

  it("picks the pin for this computer's processor", () => {
    const { manifest } = roomImage();
    const manifests = { x86_64: manifest, aarch64: { placeholder: "not yet" } };
    expect(roomArch("x64")).toBe("x86_64");
    expect(roomArch("arm64")).toBe("aarch64");
    expect(roomArch("ia32")).toBeNull();
    expect(pinnedRoomFiles("x64", {}, manifests)?.arch).toBe("x86_64");
    expect(pinnedRoomFiles("arm64", {}, manifests)).toBeNull();
    expect(pinnedRoomFiles("ppc64", {}, manifests)).toBeNull();
  });

  it("downloads from the release, or from AGENC_JOB_ROOM_FILES_URL: https anywhere, http only on this computer", () => {
    expect(roomFilesBaseUrl({}, { repository: "tetsuo-ai/agenc-desktop-releases", tag: "job-room-v3" })).toBe(
      "https://github.com/tetsuo-ai/agenc-desktop-releases/releases/download/job-room-v3/",
    );
    expect(roomFilesBaseUrl({ AGENC_JOB_ROOM_FILES_URL: "https://mirror.example.org/room" })).toBe("https://mirror.example.org/room/");
    expect(roomFilesBaseUrl({ AGENC_JOB_ROOM_FILES_URL: "http://127.0.0.1:8899/" })).toBe("http://127.0.0.1:8899/");
    expect(roomFilesBaseUrl({ AGENC_JOB_ROOM_FILES_URL: "http://localhost:8899" })).toBe("http://localhost:8899/");
    for (const refused of ["http://mirror.example.org/", "file:///tmp/room/", "ftp://example.org/", "not a url", "https://user:pw@example.org/", "https://example.org/?a=1"]) {
      expect(roomFilesBaseUrl({ AGENC_JOB_ROOM_FILES_URL: refused }), refused).toBeNull();
    }
  });

  it("names sizes the way the app names every download's size", () => {
    expect(roomFilesSize(345_947_000)).toBe("330 MB");
    expect(roomFilesSize(1)).toBe("1 MB");
    expect(ROOM_FILES_WORDS.space(345_947_000)).toBe("There is not enough free disk space for the job room. It needs 330 MB.");
    for (const sentence of [
      ROOM_FILES_WORDS.mismatch,
      ROOM_FILES_WORDS.stopped,
      ROOM_FILES_WORDS.offline,
      ROOM_FILES_WORDS.unavailable,
      ROOM_FILES_WORDS.disk,
      ROOM_FILES_WORDS.space(1),
    ]) {
      expect(sentence).toMatch(/^[A-Z][^–—]*\.$/);
    }
  });
});

describe("downloading the job room", () => {
  it("brings every file in, checked, and leaves a folder the room itself opens", async () => {
    const { image, pin } = publish();
    const progress: RoomFilesProgress[] = [];
    let clock = 0;
    await downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch, onProgress: (step) => progress.push(step), now: () => (clock += 1000) });
    const { target } = roomFilesPlaces(profile);
    expect(readFileSync(join(target, "vmlinuz")).equals(image.kernel)).toBe(true);
    expect(readFileSync(join(target, "rootfs.squashfs")).equals(image.rootfs)).toBe(true);
    expect(JSON.parse(readFileSync(join(target, "manifest.json"), "utf8"))).toEqual(image.manifest);
    expect(JSON.parse(readFileSync(join(target, ROOM_FILES_RECORD), "utf8"))).toEqual({
      release: "job-room-test",
      arch: "x86_64",
      version: 3,
      files: pin.files.map(({ name, bytes, sha256: hash }) => ({ name, bytes, sha256: hash })),
    });
    // No partial file and no download record are left.
    expect(leftIn(target)).toEqual([ROOM_FILES_RECORD, "manifest.json", "rootfs.squashfs", "vmlinuz"]);
    // Bytes on this computer only grow, up to all of them.
    const received = progress.map((step) => step.received);
    expect(received).toEqual([...received].sort((a, b) => a - b));
    expect(progress.at(-1)).toEqual({ phase: "checking", received: pin.bytes, total: pin.bytes });
    expect(progress.every((step) => step.total === pin.bytes)).toBe(true);
    // One plain request per file, no ranges.
    expect(server.requests).toEqual([
      { path: `/files/${roomAssetName("x86_64", "vmlinuz")}`, range: null },
      { path: `/files/${roomAssetName("x86_64", "rootfs.squashfs")}`, range: null },
    ]);
    // The room's own check before every job takes the folder as it is.
    const assets = await roomOpens(target, "x86_64", image.manifest);
    expect(assets).toMatchObject({ dir: target, kernel: "vmlinuz", rootfs: "rootfs.squashfs", version: 3 });
    expect(roomFilesOnDisk(target, pin)).toBe("current");
  });

  it("deletes everything when a file is not the pinned one, and says so in one sentence", async () => {
    const { image, pin } = publish();
    // The same size, other bytes: only the fingerprint can tell.
    const tampered = Buffer.from(image.rootfs);
    tampered[tampered.length - 1] ^= 0xff;
    server.files.set(`/files/${roomAssetName("x86_64", "rootfs.squashfs")}`, tampered);
    const error = await failure(downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch }));
    expect(error.failure).toBe("mismatch");
    expect(error.message).toBe(ROOM_FILES_WORDS.mismatch);
    // Everything it downloaded is gone: the kernel that matched too.
    expect(leftIn(roomFilesPlaces(profile).target)).toEqual([]);
    expect(roomFilesHave(profile, pin)).toBe(0);
  });

  it("deletes everything when the server's copy is shorter, or longer, than the pinned file", async () => {
    const { image, pin } = publish();
    const rootfs = `/files/${roomAssetName("x86_64", "rootfs.squashfs")}`;
    // A whole answer of the wrong length is refused as soon as its length is known.
    server.files.set(rootfs, image.rootfs.subarray(0, image.rootfs.length - 10));
    expect((await failure(downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch }))).failure).toBe("mismatch");
    expect(leftIn(roomFilesPlaces(profile).target)).toEqual([]);
    // An answer that says nothing of its length and goes on past the file's end.
    server.handlers.set(rootfs, (_request, response) => {
      response.writeHead(200);
      response.end(Buffer.concat([image.rootfs, Buffer.from("more")]));
    });
    expect((await failure(downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch }))).failure).toBe("mismatch");
    expect(leftIn(roomFilesPlaces(profile).target)).toEqual([]);
  });

  it("keeps what came when the connection breaks off, and goes on from there with a range request", async () => {
    const { image, pin } = publish();
    const rootfs = `/files/${roomAssetName("x86_64", "rootfs.squashfs")}`;
    server.handlers.set(rootfs, cutAfter(700 * 1024));
    const error = await failure(downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch, ...NO_RESUME }));
    expect(error.failure).toBe("stopped");
    expect(error.message).toBe(ROOM_FILES_WORDS.stopped);
    const { target } = roomFilesPlaces(profile);
    // Nothing has taken a name: the kernel is done and the system image's first part is kept, both beside their places.
    expect(roomFilesOnDisk(target, pin)).toBe("none");
    expect(leftIn(target)).toEqual([ROOM_FILES_DOWNLOADING, ".rootfs.squashfs.partial", ".vmlinuz.partial"].sort());
    const kept = statSync(roomFilePartial(target, "rootfs.squashfs")).size;
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(image.rootfs.length);
    expect(roomFilesHave(profile, pin)).toBe(image.kernel.length + kept);

    // The next try asks only for the rest, and the whole file is checked from its first byte.
    server.handlers.delete(rootfs);
    server.requests.length = 0;
    const progress: RoomFilesProgress[] = [];
    await downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch, onProgress: (step) => progress.push(step) });
    expect(server.requests).toEqual([{ path: rootfs, range: `bytes=${kept}-` }]);
    expect(progress[0]).toEqual({ phase: "downloading", received: image.kernel.length + kept, total: pin.bytes });
    expect(readFileSync(join(target, "rootfs.squashfs")).equals(image.rootfs)).toBe(true);
    await expect(roomOpens(target, "x86_64", image.manifest)).resolves.toMatchObject({ version: 3 });
  });

  it("checks a resumed file from its first byte: a wrong beginning deletes everything", async () => {
    const { image, pin } = publish();
    const rootfs = `/files/${roomAssetName("x86_64", "rootfs.squashfs")}`;
    server.handlers.set(rootfs, cutAfter(400 * 1024));
    await failure(downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch, ...NO_RESUME }));
    // Someone changed the first part while it waited.
    const partial = roomFilePartial(roomFilesPlaces(profile).target, "rootfs.squashfs");
    const bytes = readFileSync(partial);
    bytes[0] ^= 0xff;
    writeFileSync(partial, bytes);
    server.handlers.delete(rootfs);
    expect(image.rootfs.length).toBeGreaterThan(bytes.length);
    const error = await failure(downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch }));
    expect(error.failure).toBe("mismatch");
    expect(leftIn(roomFilesPlaces(profile).target)).toEqual([]);
  });

  it("stops when cancelled, keeps what came, and the next try goes on from there", async () => {
    const { image, pin } = publish();
    const rootfs = `/files/${roomAssetName("x86_64", "rootfs.squashfs")}`;
    server.handlers.set(rootfs, slow);
    const controller = new AbortController();
    let clock = 0;
    const error = await failure(
      downloadRoomFiles({
        pin,
        userDataPath: profile,
        fetch: nodeFetch,
        signal: controller.signal,
        now: () => (clock += 1000),
        onProgress: (step) => {
          if (step.received > image.kernel.length + 200 * 1024) controller.abort();
        },
      }),
    );
    expect(error.failure).toBe("cancelled");
    const { target } = roomFilesPlaces(profile);
    expect(roomFilesOnDisk(target, pin)).toBe("none");
    const kept = statSync(roomFilePartial(target, "rootfs.squashfs")).size;
    expect(kept).toBeGreaterThan(200 * 1024);
    expect(kept).toBeLessThan(image.rootfs.length);

    server.handlers.delete(rootfs);
    server.requests.length = 0;
    await downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch });
    expect(server.requests).toEqual([{ path: rootfs, range: `bytes=${kept}-` }]);
    expect(readFileSync(join(target, "rootfs.squashfs")).equals(image.rootfs)).toBe(true);
  });

  it("ends a download whose server goes silent as one that stopped, keeps what came, and goes on from there", async () => {
    const { image, pin } = publish();
    const rootfs = `/files/${roomAssetName("x86_64", "rootfs.squashfs")}`;
    // Some bytes, then nothing, and the connection left open.
    server.handlers.set(rootfs, (_request, response, body) => {
      response.writeHead(200, { "content-length": String(body.length) });
      response.write(body.subarray(0, 256 * 1024));
    });
    const started = Date.now();
    const error = await failure(downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch, idleMs: 300, ...NO_RESUME }));
    expect(error.failure).toBe("stopped");
    expect(error.message).toBe(ROOM_FILES_WORDS.stopped);
    expect(error.detail).toContain("nothing for 300 ms");
    expect(Date.now() - started).toBeLessThan(5_000);
    const kept = statSync(roomFilePartial(roomFilesPlaces(profile).target, "rootfs.squashfs")).size;
    expect(kept).toBe(256 * 1024);
    server.handlers.delete(rootfs);
    server.requests.length = 0;
    await downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch, idleMs: 300 });
    expect(server.requests).toEqual([{ path: rootfs, range: `bytes=${kept}-` }]);
    expect(readFileSync(join(roomFilesPlaces(profile).target, "rootfs.squashfs")).equals(image.rootfs)).toBe(true);
  });

  it("ends a download whose server never answers as one that stopped", async () => {
    const { pin } = publish();
    server.handlers.set(`/files/${roomAssetName("x86_64", "vmlinuz")}`, () => undefined);
    const error = await failure(downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch, idleMs: 300 }));
    expect(error.failure).toBe("stopped");
    expect(error.detail).toContain("for 300 ms");
  });

  it("stops before any file takes its name when cancelled once every file is checked, and the next try only names them", async () => {
    const { image, pin } = publish();
    const controller = new AbortController();
    const error = await failure(
      downloadRoomFiles({
        pin,
        userDataPath: profile,
        fetch: nodeFetch,
        signal: controller.signal,
        onProgress: (step) => {
          if (step.phase === "checking" && step.received === step.total) controller.abort();
        },
      }),
    );
    expect(error.failure).toBe("cancelled");
    const { target } = roomFilesPlaces(profile);
    expect(roomFilesOnDisk(target, pin)).toBe("none");
    expect(leftIn(target)).toEqual([ROOM_FILES_DOWNLOADING, ".rootfs.squashfs.partial", ".vmlinuz.partial"].sort());
    server.requests.length = 0;
    await downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch });
    expect(server.requests).toEqual([]);
    expect(readFileSync(join(target, "rootfs.squashfs")).equals(image.rootfs)).toBe(true);
    expect(roomFilesOnDisk(target, pin)).toBe("current");
  });

  it("does not start when already cancelled", async () => {
    const { pin } = publish();
    const controller = new AbortController();
    controller.abort();
    expect((await failure(downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch, signal: controller.signal }))).failure).toBe("cancelled");
    expect(server.requests).toEqual([]);
  });

  it("starts a file again from its first byte where the server does not do ranges", async () => {
    const { image, pin } = publish();
    const rootfs = `/files/${roomAssetName("x86_64", "rootfs.squashfs")}`;
    server.handlers.set(rootfs, cutAfter(500 * 1024));
    await failure(downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch, ...NO_RESUME }));
    // A server that answers every request with the whole file.
    server.handlers.set(rootfs, (_request, response, body) => {
      response.writeHead(200, { "content-length": String(body.length) });
      response.end(body);
    });
    server.files.set(rootfs, image.rootfs);
    const progress: RoomFilesProgress[] = [];
    let clock = 0;
    await downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch, now: () => (clock += 1000), onProgress: (step) => progress.push(step) });
    expect(server.requests.at(-1)?.range).toMatch(/^bytes=\d+-$/);
    expect(readFileSync(join(roomFilesPlaces(profile).target, "rootfs.squashfs")).equals(image.rootfs)).toBe(true);
    // The count went back to what was really on this computer, then up to all of it.
    expect(progress.some((step) => step.received === image.kernel.length)).toBe(true);
    expect(progress.at(-1)?.received).toBe(pin.bytes);
  });

  it("refuses a range answer for another range than the one asked for", async () => {
    const { image, pin } = publish();
    const rootfs = `/files/${roomAssetName("x86_64", "rootfs.squashfs")}`;
    server.handlers.set(rootfs, cutAfter(300 * 1024));
    await failure(downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch, ...NO_RESUME }));
    server.handlers.set(rootfs, (_request, response, body) => {
      response.writeHead(206, { "content-range": `bytes 0-${body.length - 1}/${body.length}`, "content-length": String(body.length) });
      response.end(body);
    });
    server.files.set(rootfs, image.rootfs);
    expect((await failure(downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch }))).failure).toBe("mismatch");
    expect(leftIn(roomFilesPlaces(profile).target)).toEqual([]);
  });

  it("refuses a server whose copy is shorter than what already came", async () => {
    const { image, pin } = publish();
    const rootfs = `/files/${roomAssetName("x86_64", "rootfs.squashfs")}`;
    server.handlers.set(rootfs, cutAfter(900 * 1024));
    await failure(downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch, ...NO_RESUME }));
    server.handlers.delete(rootfs);
    server.files.set(rootfs, image.rootfs.subarray(0, 800 * 1024));
    const error = await failure(downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch }));
    expect(error.failure).toBe("mismatch");
    expect(leftIn(roomFilesPlaces(profile).target)).toEqual([]);
  });

  it("says when the files are not there to download, and keeps what came", async () => {
    const { pin } = publish();
    server.files.delete(`/files/${roomAssetName("x86_64", "rootfs.squashfs")}`);
    const error = await failure(downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch }));
    expect(error.failure).toBe("unavailable");
    expect(error.message).toBe(ROOM_FILES_WORDS.unavailable);
    expect(error.detail).toContain("404");
    expect(existsSync(roomFilePartial(roomFilesPlaces(profile).target, "vmlinuz"))).toBe(true);
  });

  it("says when nothing answers", async () => {
    const { pin } = publish();
    await server.close();
    const error = await failure(downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch, ...NO_RESUME }));
    expect(error.failure).toBe("offline");
    expect(error.message).toBe(ROOM_FILES_WORDS.offline);
  });

  it("follows redirects one checked hop at a time, never to a file or off this computer over http", async () => {
    const { image, pin } = publish();
    const kernel = `/files/${roomAssetName("x86_64", "vmlinuz")}`;
    server.files.set("/store/kernel", image.kernel);
    server.handlers.set(kernel, (_request, response) => {
      response.writeHead(302, { location: "/store/kernel" });
      response.end();
    });
    await downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch });
    expect(server.requests.map((entry) => entry.path)).toEqual([kernel, "/store/kernel", `/files/${roomAssetName("x86_64", "rootfs.squashfs")}`]);

    for (const location of ["file:///etc/passwd", "http://example.org/kernel", "ftp://example.org/kernel"]) {
      const other = mkdtempSync(join(tmpdir(), "agenc-room-files-"));
      server.handlers.set(kernel, (_request, response) => {
        response.writeHead(302, { location });
        response.end();
      });
      const error = await failure(downloadRoomFiles({ pin, userDataPath: other, fetch: nodeFetch }));
      expect(error.failure, location).toBe("unavailable");
    }
    // A loop ends.
    server.handlers.set(kernel, (_request, response) => {
      response.writeHead(302, { location: kernel });
      response.end();
    });
    expect((await failure(downloadRoomFiles({ pin, userDataPath: mkdtempSync(join(tmpdir(), "agenc-room-files-")), fetch: nodeFetch }))).failure).toBe("unavailable");
  });

  it("does not start without the free disk space it needs", async () => {
    const { pin } = publish();
    const error = await failure(downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch, freeBytes: () => pin.bytes }));
    expect(error.failure).toBe("space");
    expect(error.message).toBe(ROOM_FILES_WORDS.space(pin.bytes));
    expect(server.requests).toEqual([]);
  });

  it("replaces files it downloaded for an earlier pin, and leaves files built on this computer alone", async () => {
    const { image, pin } = publish();
    const { target } = roomFilesPlaces(profile);
    expect(roomFilesOnDisk(target, pin)).toBe("none");
    // Built on this computer: a manifest of its own, no note that this app downloaded it.
    mkdirSync(target, { recursive: true });
    const old = roomImage(1024, 2048);
    writeFileSync(join(target, "manifest.json"), JSON.stringify(old.manifest));
    expect(roomFilesOnDisk(target, pin)).toBe("other");
    // Downloaded by this app for another pin, whose kernel had another name.
    writeFileSync(join(target, "manifest.json"), JSON.stringify({ ...old.manifest, kernel: { ...(old.manifest.kernel as object), file: "bzImage" } }));
    writeFileSync(join(target, ROOM_FILES_RECORD), "{}");
    writeFileSync(join(target, "bzImage"), old.kernel);
    writeFileSync(join(target, "rootfs.squashfs"), old.rootfs);
    expect(roomFilesOnDisk(target, pin)).toBe("outdated");
    await downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch });
    expect(roomFilesOnDisk(target, pin)).toBe("current");
    expect(readFileSync(join(target, "vmlinuz")).equals(image.kernel)).toBe(true);
    expect(readFileSync(join(target, "rootfs.squashfs")).equals(image.rootfs)).toBe(true);
    // The old kernel's file goes; nothing else is left beside the room.
    expect(leftIn(target)).toEqual([ROOM_FILES_RECORD, "manifest.json", "rootfs.squashfs", "vmlinuz"]);
    expect(readdirSync(profile).filter((entry) => entry.startsWith("market-job-room"))).toEqual(["market-job-room"]);
  });

  /** A room this app downloaded for an earlier pin, in place: its files, its manifest and the note. */
  function earlierRoom(): { readonly old: ReturnType<typeof roomImage>; readonly target: string } {
    const old = roomImage(64 * 1024, 768 * 1024);
    const { target } = roomFilesPlaces(profile);
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "vmlinuz"), old.kernel);
    writeFileSync(join(target, "rootfs.squashfs"), old.rootfs);
    writeFileSync(join(target, "manifest.json"), JSON.stringify(old.manifest));
    writeFileSync(join(target, ROOM_FILES_RECORD), "{}");
    return { old, target };
  }

  it("leaves the files that were there as they were when a download does not finish", async () => {
    const { old, target } = earlierRoom();
    const before = Object.fromEntries(leftIn(target).map((name) => [name, readFileSync(join(target, name))]));
    const { image, pin } = publish();
    const rootfs = `/files/${roomAssetName("x86_64", "rootfs.squashfs")}`;
    // Broken off: the earlier files are untouched, and what came waits beside them.
    server.handlers.set(rootfs, cutAfter(300 * 1024));
    expect((await failure(downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch, ...NO_RESUME }))).failure).toBe("stopped");
    for (const [name, bytes] of Object.entries(before)) expect(readFileSync(join(target, name)).equals(bytes), name).toBe(true);
    expect(roomFilesOnDisk(target, pin)).toBe("outdated");
    // Not the pinned file: the earlier files are untouched, and what this download wrote is gone.
    server.handlers.delete(rootfs);
    // (its last byte: the resumed download asks only for what it does not have yet)
    const tampered = Buffer.from(image.rootfs);
    tampered[tampered.length - 1] ^= 0xff;
    server.files.set(rootfs, tampered);
    expect((await failure(downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch }))).failure).toBe("mismatch");
    expect(leftIn(target)).toEqual(Object.keys(before).sort());
    for (const [name, bytes] of Object.entries(before)) expect(readFileSync(join(target, name)).equals(bytes), name).toBe(true);
    expect(readFileSync(join(target, "rootfs.squashfs")).equals(old.rootfs)).toBe(true);
  });

  it("never writes over a file in place: a room that holds the earlier file open goes on reading it", async () => {
    const { old, target } = earlierRoom();
    const held = openSync(join(target, "rootfs.squashfs"), "r");
    try {
      const heldInode = fstatSync(held).ino;
      const { image, pin } = publish();
      await downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch });
      // The new file took the name; the one held open is still the earlier one, whole.
      expect(readFileSync(join(target, "rootfs.squashfs")).equals(image.rootfs)).toBe(true);
      expect(statSync(join(target, "rootfs.squashfs")).ino).not.toBe(heldInode);
      const again = Buffer.alloc(old.rootfs.length);
      expect(readSync(held, again, 0, again.length, 0)).toBe(old.rootfs.length);
      expect(again.equals(old.rootfs)).toBe(true);
    } finally {
      closeSync(held);
    }
  });

  it("keeps a file already in its place when it is the pinned one, without downloading it again", async () => {
    const { target } = earlierRoom();
    // The new pin keeps the same kernel and has a new system image.
    const image = roomImage();
    const kernel = readFileSync(join(target, "vmlinuz"));
    const same = { ...image, kernel, manifest: { ...image.manifest, kernel: { file: "vmlinuz", bytes: kernel.length, sha256: sha256(kernel) } } };
    const { pin } = publish(same);
    await downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch });
    expect(server.requests.map((entry) => entry.path)).toEqual([`/files/${roomAssetName("x86_64", "rootfs.squashfs")}`]);
    expect(roomFilesOnDisk(target, pin)).toBe("current");
  });

  it("counts nothing left by a download for another pin, and starts that one afresh", async () => {
    const first = publish();
    server.handlers.set(`/files/${roomAssetName("x86_64", "rootfs.squashfs")}`, cutAfter(600 * 1024));
    await failure(downloadRoomFiles({ pin: first.pin, userDataPath: profile, fetch: nodeFetch, ...NO_RESUME }));
    expect(roomFilesHave(profile, first.pin)).toBeGreaterThan(first.image.kernel.length);
    server.handlers.clear();
    const second = publish(roomImage(64 * 1024, 1024 * 1024));
    expect(roomFilesHave(profile, second.pin)).toBe(0);
    server.requests.length = 0;
    await downloadRoomFiles({ pin: second.pin, userDataPath: profile, fetch: nodeFetch });
    expect(server.requests.every((entry) => entry.range === null)).toBe(true);
    expect(readFileSync(join(roomFilesPlaces(profile).target, "rootfs.squashfs")).equals(second.image.rootfs)).toBe(true);
  });
});

describe("a download that breaks off goes on by itself", () => {
  /** Short pauses before each resume in a row, so these tests do not wait seconds. */
  const QUICK = { resumeDelaysMs: [20, 40, 80, 160] } as const;
  const rootfs = `/files/${roomAssetName("x86_64", "rootfs.squashfs")}`;
  const asked = (): Array<{ path: string; range: string | null }> => server.requests.filter((entry) => entry.path === rootfs);
  /** Breaks off after `bytes` of every answer, the last part of the file excepted. */
  const cutEvery = (bytes: number): Handler => (request, response, body) => {
    const range = /^bytes=(\d+)-$/.exec(request.headers.range ?? "");
    if ((range === null ? 0 : Number(range[1])) + bytes >= body.length) served(request, response, body);
    else cutAfter(bytes)(request, response, body);
  };

  it("keeps a slow, steady file coming for longer than the silence limit: every byte starts the silence again", async () => {
    const { image, pin } = publish(roomImage(96 * 1024, 3 * 1024 * 1024));
    // 32 KB every 15 ms: about one and a half seconds, five times the limit.
    server.handlers.set(rootfs, slow);
    const resumes: RoomFilesResume[] = [];
    const started = Date.now();
    await downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch, idleMs: 300, onResume: (resume) => resumes.push(resume) });
    expect(Date.now() - started).toBeGreaterThan(3 * 300);
    expect(resumes).toEqual([]);
    expect(asked()).toEqual([{ path: rootfs, range: null }]);
    expect(readFileSync(join(roomFilesPlaces(profile).target, "rootfs.squashfs")).equals(image.rootfs)).toBe(true);
  });

  it("stops with the words when the server sends nothing at all for the whole limit, and does not ask again", async () => {
    const { pin } = publish();
    // An answer, then not one byte, and the connection left open.
    server.handlers.set(rootfs, (_request, response, body) => {
      response.writeHead(200, { "content-length": String(body.length) });
      response.flushHeaders();
    });
    const resumes: RoomFilesResume[] = [];
    const started = Date.now();
    const error = await failure(downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch, idleMs: 300, ...QUICK, onResume: (resume) => resumes.push(resume) }));
    expect(error.failure).toBe("stopped");
    expect(error.message).toBe(ROOM_FILES_WORDS.stopped);
    expect(error.detail).toContain("nothing for 300 ms");
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(resumes).toEqual([]);
    expect(asked()).toHaveLength(1);
  });

  it("goes on by itself from where a dropped connection stopped, asking only for the rest and checking it from its first byte", async () => {
    const { image, pin } = publish();
    // The first answer breaks off; the next ones are whole.
    let first = true;
    server.handlers.set(rootfs, (request, response, body) => {
      const handle = first ? cutAfter(700 * 1024) : served;
      first = false;
      handle(request, response, body);
    });
    const progress: RoomFilesProgress[] = [];
    const resumes: RoomFilesResume[] = [];
    await downloadRoomFiles({
      pin, userDataPath: profile, fetch: nodeFetch, ...QUICK,
      onProgress: (step) => progress.push(step), onResume: (resume) => resumes.push(resume),
    });
    const [whole, rest] = asked();
    expect(whole?.range).toBeNull();
    const kept = Number(/^bytes=(\d+)-$/.exec(rest?.range ?? "")?.[1]);
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(image.rootfs.length);
    expect(asked()).toHaveLength(2);
    expect(resumes).toEqual([{ file: "rootfs.squashfs", from: kept, afterMs: 20, detail: expect.stringContaining("rootfs.squashfs") }]);
    // What was kept was checked again before the rest came, and the count only went up, to all of it.
    expect(progress).toContainEqual({ phase: "checking", received: image.kernel.length + kept, total: pin.bytes });
    expect(progress.every((step, index) => index === 0 || step.received >= progress[index - 1]!.received)).toBe(true);
    expect(progress.at(-1)?.received).toBe(pin.bytes);
    const { target } = roomFilesPlaces(profile);
    expect(readFileSync(join(target, "rootfs.squashfs")).equals(image.rootfs)).toBe(true);
    await expect(roomOpens(target, "x86_64", image.manifest)).resolves.toMatchObject({ version: 3 });
  });

  it("keeps going while the connection keeps breaking off, as long as each try brings the file further", async () => {
    const { image, pin } = publish(roomImage(64 * 1024, 7 * 1024 * 1024 + 123 * 1024));
    // Every answer breaks off after 1.25 MB: more tries than the pauses in a row allow.
    server.handlers.set(rootfs, cutEvery(1280 * 1024));
    const resumes: RoomFilesResume[] = [];
    await downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch, ...QUICK, onResume: (resume) => resumes.push(resume) });
    expect(resumes.length).toBeGreaterThan(QUICK.resumeDelaysMs.length);
    expect(resumes.every((resume, index) => index === 0 || resume.from > resumes[index - 1]!.from)).toBe(true);
    // A try that brought the file further starts the pauses again.
    expect(resumes.every((resume) => resume.afterMs === 20)).toBe(true);
    expect(readFileSync(join(roomFilesPlaces(profile).target, "rootfs.squashfs")).equals(image.rootfs)).toBe(true);
  });

  it("says the words once the pauses in a row brought next to nothing, keeps what came, and Resume goes on from there", async () => {
    const { image, pin } = publish();
    server.handlers.set(rootfs, cutAfter(64 * 1024));
    const resumes: RoomFilesResume[] = [];
    const error = await failure(downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch, ...QUICK, onResume: (resume) => resumes.push(resume) }));
    expect(error.failure).toBe("stopped");
    expect(error.message).toBe(ROOM_FILES_WORDS.stopped);
    expect(resumes.map((resume) => resume.afterMs)).toEqual([20, 40, 80, 160]);
    expect(asked()).toHaveLength(5);
    const kept = statSync(roomFilePartial(roomFilesPlaces(profile).target, "rootfs.squashfs")).size;
    expect(kept).toBeGreaterThanOrEqual(resumes.at(-1)!.from);
    expect(roomFilesHave(profile, pin)).toBe(image.kernel.length + kept);
    server.handlers.delete(rootfs);
    await downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch });
    expect(asked().at(-1)?.range).toBe(`bytes=${kept}-`);
    expect(readFileSync(join(roomFilesPlaces(profile).target, "rootfs.squashfs")).equals(image.rootfs)).toBe(true);
  });

  it("asks again a few times when nothing answers, then says so", async () => {
    const { pin } = publish();
    await server.close();
    let tries = 0;
    const counted: RoomFetch = (url, init) => {
      tries += 1;
      return nodeFetch(url, init);
    };
    const error = await failure(downloadRoomFiles({ pin, userDataPath: profile, fetch: counted, ...QUICK }));
    expect(error.failure).toBe("offline");
    expect(error.message).toBe(ROOM_FILES_WORDS.offline);
    expect(tries).toBe(1 + QUICK.resumeDelaysMs.length);
  });

  it("stops at once when cancelled while it waits to go on, and keeps what came", async () => {
    const { pin } = publish();
    server.handlers.set(rootfs, cutAfter(300 * 1024));
    const controller = new AbortController();
    const started = Date.now();
    const error = await failure(downloadRoomFiles({
      pin, userDataPath: profile, fetch: nodeFetch, signal: controller.signal, resumeDelaysMs: [60_000],
      onResume: () => controller.abort(),
    }));
    expect(error.failure).toBe("cancelled");
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(asked()).toHaveLength(1);
    expect(statSync(roomFilePartial(roomFilesPlaces(profile).target, "rootfs.squashfs")).size).toBeGreaterThan(0);
  });

  it("never goes round in circles on a server that does not do ranges and keeps breaking off", async () => {
    const { image, pin } = publish(roomImage(64 * 1024, 4 * 1024 * 1024));
    // Every answer is the whole file from its first byte, and breaks off after 1.25 MB.
    server.handlers.set(rootfs, (_request, response, body) => {
      response.writeHead(200, { "content-length": String(body.length) });
      response.write(body.subarray(0, 1280 * 1024), () => {
        setTimeout(() => response.socket?.destroy(), 20);
      });
    });
    const progress: RoomFilesProgress[] = [];
    const resumes: RoomFilesResume[] = [];
    const error = await failure(downloadRoomFiles({
      pin, userDataPath: profile, fetch: nodeFetch, ...QUICK,
      onProgress: (step) => progress.push(step), onResume: (resume) => resumes.push(resume),
    }));
    expect(error.failure).toBe("stopped");
    // Each try after the first starts over and brings the file no further: the pauses run out.
    expect(resumes.length).toBeLessThanOrEqual(1 + QUICK.resumeDelaysMs.length);
    expect(asked().length).toBe(resumes.length + 1);
    // Starting over took back what it had counted: never more than one try's worth.
    expect(Math.max(...progress.map((step) => step.received))).toBeLessThanOrEqual(image.kernel.length + 1280 * 1024);
    const kept = statSync(roomFilePartial(roomFilesPlaces(profile).target, "rootfs.squashfs")).size;
    expect(roomFilesHave(profile, pin)).toBe(image.kernel.length + kept);
  });
});

describe("what the download asks for", () => {
  it("asks for the bytes as they are kept, with no second copy in a cache", async () => {
    const { pin } = publish();
    const asked: Array<Parameters<RoomFetch>[1]> = [];
    await downloadRoomFiles({ pin, userDataPath: profile, fetch: (url, init) => {
      asked.push(init);
      return nodeFetch(url, init);
    } });
    expect(asked.map((init) => ({ ...init, signal: undefined }))).toEqual(pin.files.map(() => ({
      redirect: "manual",
      credentials: "omit",
      cache: "no-store",
      headers: { "Accept-Encoding": "identity" },
      signal: undefined,
    })));
  });

  it("never writes through a link left where a file goes, and is not stopped by one", async () => {
    const { image, pin } = publish();
    const { target } = roomFilesPlaces(profile);
    // A download that stopped, then a link where the system image's first part was, and one where its name is.
    const outside = join(profile, "outside.txt");
    writeFileSync(outside, "keep me");
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, ROOM_FILES_DOWNLOADING), JSON.stringify({ arch: "x86_64", files: pin.files.map((file) => `${file.name} ${file.bytes} ${file.sha256}`) }));
    symlinkSync(outside, roomFilePartial(target, "rootfs.squashfs"));
    symlinkSync(outside, join(target, "vmlinuz"));
    await downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch });
    expect(readFileSync(outside, "utf8")).toBe("keep me");
    expect(lstatSync(join(target, "rootfs.squashfs")).isFile()).toBe(true);
    expect(lstatSync(join(target, "vmlinuz")).isFile()).toBe(true);
    expect(readFileSync(join(target, "rootfs.squashfs")).equals(image.rootfs)).toBe(true);
    expect(roomFilesOnDisk(target, pin)).toBe("current");
  });

  it("takes away an empty folder where a file goes, and never empties one that holds something", async () => {
    const { pin } = publish();
    const { target } = roomFilesPlaces(profile);
    mkdirSync(roomFilePartial(target, "vmlinuz"), { recursive: true });
    await downloadRoomFiles({ pin, userDataPath: profile, fetch: nodeFetch });
    expect(roomFilesOnDisk(target, pin)).toBe("current");
    // Again, for a new pin, with something inside the folder in the way: it stays, whole, and the download says it could not save.
    const other = mkdtempSync(join(tmpdir(), "agenc-room-files-"));
    const blocked = roomFilePartial(roomFilesPlaces(other).target, "vmlinuz");
    mkdirSync(blocked, { recursive: true });
    writeFileSync(join(blocked, "keep.txt"), "keep me");
    const error = await failure(downloadRoomFiles({ pin, userDataPath: other, fetch: nodeFetch }));
    expect(error.failure).toBe("disk");
    expect(readFileSync(join(blocked, "keep.txt"), "utf8")).toBe("keep me");
  });
});
