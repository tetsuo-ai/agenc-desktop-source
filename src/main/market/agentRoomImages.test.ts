import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { agentRoomHave, installAgentRoom, readAgentRoomPin, removeAgentRoom } from "./agentRoomImages.js";
import { RoomFilesError, ROOM_FILES_WORDS, type RoomFilesResume } from "./jobRoomFiles.js";

const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const kernel = Buffer.from("linux kernel");
const base = Buffer.from("HEADshared bytesold tail");
const target = Buffer.concat([Buffer.from("NEW!shared bytes"), Buffer.alloc(256 * 1024, 23)]);
const delta = Buffer.concat([target.subarray(0, 4), target.subarray(16)]);
const file = (name: string, data: Buffer) => ({ file: name, bytes: data.length, sha256: sha(data) });
const manifest = (version: number, root: Buffer) => ({
  version,
  arch: "x86_64" as const,
  kernel: file("vmlinuz", kernel),
  rootfs: file("rootfs.squashfs", root),
});
const tag = "agent-rooms-v1";
const asset = "job-room-codex-x86_64.delta";
const release = {
  agent: "codex",
  name: "Codex",
  image: "codex",
  arch: "x86_64",
  tag,
  url: `https://github.com/tetsuo-ai/agenc-desktop-releases/releases/download/${tag}/${asset}`,
  bytes: delta.length,
  sha256: sha(delta),
  baseSha256: sha(base),
  rootSha256: sha(target),
  shared: { offset: 4, bytes: 12 },
};
let assets: string, url: string;
// `cut` breaks off every answer after its first 32 KB, `cutNext` only that many answers; `paceMs` sends
// 8 KB at a time, slowly and steadily; `silent` answers and then sends nothing.
let body: Buffer, cut: boolean, cutNext: number, paceMs: number, silent: boolean;
const ranges: (string | undefined)[] = [];
const server = createServer((req, res) => {
  if (req.url !== "/" + asset) return void res.writeHead(404).end();
  const range = req.headers.range;
  ranges.push(range);
  const start = range ? Number(range.match(/^bytes=(\d+)-$/)?.[1]) : 0;
  const headers = { "content-length": body.length - start };
  res.writeHead(
    range ? 206 : 200,
    range ? { ...headers, "content-range": `bytes ${start}-${body.length - 1}/${body.length}` } : headers,
  );
  if (silent) return void res.flushHeaders();
  if (paceMs > 0) {
    let at = start;
    const next = () => {
      if (res.destroyed) return;
      if (at >= body.length) return void res.end();
      res.write(body.subarray(at, at + 8192));
      at += 8192;
      setTimeout(next, paceMs);
    };
    return next();
  }
  const cutThis = cut || cutNext > 0;
  if (cutNext > 0) cutNext -= 1;
  res.write(body.subarray(start, start + 32768));
  setTimeout(() => (cutThis ? res.destroy() : res.end(body.subarray(start + 32768))), 30);
});
/** An install that does not go on by itself after a try that broke off: what Resume finds after the words. */
const NO_RESUME = { resumeDelaysMs: [] };
const pin = (data: unknown = release) =>
  readAgentRoomPin("codex", "x86_64", data, manifest(4, base), manifest(5, target), {
    AGENC_AGENT_ROOM_FILES_URL: url,
  });
const install = (options = {}) => installAgentRoom({ assetsDir: assets, pin: pin(), fetch, ...options });
beforeEach(async () => {
  assets = await mkdtemp(join(tmpdir(), "room-images-"));
  await writeFile(join(assets, "rootfs.squashfs"), base);
  await writeFile(join(assets, "vmlinuz"), kernel);
  body = Buffer.from(delta);
  cut = false;
  cutNext = 0;
  paceMs = 0;
  silent = false;
  ranges.length = 0;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing port.");
  url = "http://127.0.0.1:" + address.port;
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(assets, { recursive: true, force: true });
});

it("accepts only this agent, CPU, release asset, size and original pins", () => {
  expect(pin().delta.url).toBe(url + "/" + asset);
  for (const malformed of [
    { agent: "other" },
    { arch: "aarch64" },
    { image: "../codex" },
    { url: "https://example.org/root" },
    { tag: "latest" },
    { bytes: 0 },
    { bytes: delta.length + 1 },
    { sha256: "no" },
    { baseSha256: sha(kernel) },
    { rootSha256: sha(base) },
    { shared: { offset: -1, bytes: 12 } },
    { shared: { offset: 64, bytes: 12 } },
  ])
    expect(() => pin({ ...release, ...malformed })).toThrow();
});
it("installs the exact kernel and system image from the base and one release asset", async () => {
  await install();
  expect(ranges).toEqual([undefined]);
  expect(await readFile(join(assets, "codex", "rootfs.squashfs"))).toEqual(target);
  expect(await readFile(join(assets, "codex", "vmlinuz"))).toEqual(kernel);
  expect(JSON.parse(await readFile(join(assets, "codex", "manifest.json"), "utf8"))).toEqual(
    manifest(5, target),
  );
});
it("resumes a cut transfer with a byte range and rechecks the partial", async () => {
  cut = true;
  await expect(install(NO_RESUME)).rejects.toThrow();
  const have = agentRoomHave(assets, pin());
  expect(have).toBe(32768);
  expect(existsSync(join(assets, "codex", "manifest.json"))).toBe(false);
  cut = false;
  await install();
  expect(ranges).toEqual([undefined, "bytes=32768-"]);
});
it("goes on by itself after a dropped connection, asking only for the rest and checking what was kept", async () => {
  cutNext = 1;
  const resumes: RoomFilesResume[] = [];
  const phases: string[] = [];
  await install({
    resumeDelaysMs: [20],
    onResume: (resume: RoomFilesResume) => resumes.push(resume),
    onProgress: (p: { phase: string }) => phases.push(p.phase),
  });
  expect(ranges).toEqual([undefined, "bytes=32768-"]);
  expect(resumes).toEqual([{ file: asset, from: 32768, afterMs: 20, detail: expect.stringContaining(asset) }]);
  // The kept part is checked again before the rest comes.
  expect(phases.indexOf("checking", phases.indexOf("downloading"))).toBeGreaterThan(phases.indexOf("downloading"));
  expect(await readFile(join(assets, "codex", "rootfs.squashfs"))).toEqual(target);
  expect(agentRoomHave(assets, pin())).toBe(0);
});
it("keeps a slow, steady download coming for longer than the silence limit", async () => {
  // 8 KB every 20 ms: about two thirds of a second, four times the limit, with no try again allowed.
  paceMs = 20;
  const started = Date.now();
  await install({ idleMs: 150, ...NO_RESUME });
  expect(Date.now() - started).toBeGreaterThan(3 * 150);
  expect(ranges).toEqual([undefined]);
  expect(await readFile(join(assets, "codex", "rootfs.squashfs"))).toEqual(target);
});
it("stops with the words when the server sends nothing for the whole silence limit", async () => {
  silent = true;
  const started = Date.now();
  const error = await install({ idleMs: 200 }).then(() => null, (failure: unknown) => failure);
  expect(error).toBeInstanceOf(RoomFilesError);
  expect(error).toMatchObject({ failure: "stopped", message: ROOM_FILES_WORDS.stopped });
  expect((error as RoomFilesError).detail).toContain("nothing for 200 ms");
  expect(Date.now() - started).toBeLessThan(5_000);
  expect(ranges).toEqual([undefined]);
  expect(existsSync(join(assets, "codex", "manifest.json"))).toBe(false);
});
it("installs an agent's room whose connection dropped, by itself, and says why in the log", async () => {
  const { AgentRoomDownloads } = await import("./agentRoomDownloads.js");
  const log: string[] = [];
  const rooms = new AgentRoomDownloads({
    pins: [pin()],
    place: () => ({ assetsDir: assets, baseBytes: 0, baseHave: 0 }),
    choice: () => "core",
    fetch,
    log: (line) => log.push(line),
  });
  cutNext = 1;
  await new Promise<void>((resolve) =>
    rooms.action("download", "codex", async () => undefined, () => {
      if (!rooms.views()[0]?.progress) resolve();
    }),
  );
  expect(rooms.views()[0]).toMatchObject({ installed: true, have: 0 });
  expect(rooms.views()[0]?.error).toBeUndefined();
  expect(ranges).toEqual([undefined, "bytes=32768-"]);
  expect(log).toEqual([
    expect.stringMatching(/^market: Codex's room download broke off at 32768 bytes \(.+\); it goes on by itself in 1000 ms$/),
  ]);
});
it("cancels a download and can resume it after the settings close", async () => {
  const controller = new AbortController();
  await expect(
    install({
      signal: controller.signal,
      onProgress: (p: { phase: string; received: number }) => {
        if (p.phase === "downloading" && p.received > 0) controller.abort();
      },
    }),
  ).rejects.toThrow();
  const have = agentRoomHave(assets, pin());
  expect(have).toBeGreaterThan(0);
  expect(existsSync(join(assets, "codex", "manifest.json"))).toBe(false);
  await install();
  expect(await readFile(join(assets, "codex", "rootfs.squashfs"))).toEqual(target);
});
it("refuses a wrong downloaded byte and discards the bad partial", async () => {
  body[0] ^= 1;
  await expect(install()).rejects.toThrow();
  expect(agentRoomHave(assets, pin())).toBe(0);
  expect(existsSync(join(assets, "codex", "manifest.json"))).toBe(false);
});
it.each(["rootfs.squashfs", "vmlinuz"])("refuses a damaged base %s even at the right size", async (name) => {
  const bytes = await readFile(join(assets, name));
  bytes[0] ^= 1;
  await writeFile(join(assets, name), bytes);
  await expect(install()).rejects.toThrow();
  expect(existsSync(join(assets, "codex", "manifest.json"))).toBe(false);
});
it("checks the whole rebuilt root even when the delta matches its own pin", async () => {
  body[0] ^= 1;
  await expect(install({ pin: pin({ ...release, sha256: sha(body) }) })).rejects.toThrow();
  expect(existsSync(join(assets, "codex", "manifest.json"))).toBe(false);
});
it("removes the chosen image and its partials while keeping the base, other rooms and user files", async () => {
  await install();
  await mkdir(join(assets, "acp"));
  await writeFile(join(assets, "acp", "manifest.json"), "other");
  await writeFile(join(assets, "codex", "notes"), "keep");
  await removeAgentRoom(assets, pin());
  expect(existsSync(join(assets, "codex", "manifest.json"))).toBe(false);
  expect(existsSync(join(assets, "codex", "rootfs.squashfs"))).toBe(false);
  expect(await readFile(join(assets, "codex", "notes"), "utf8")).toBe("keep");
  expect(await readFile(join(assets, "acp", "manifest.json"), "utf8")).toBe("other");
  expect(await readFile(join(assets, "rootfs.squashfs"))).toEqual(base);
  cut = true;
  await expect(install(NO_RESUME)).rejects.toThrow();
  await removeAgentRoom(assets, pin());
  expect(agentRoomHave(assets, pin())).toBe(0);
});
it("refuses to install or remove through a linked image folder", async () => {
  await symlink(assets, join(assets, "codex"));
  await expect(install()).rejects.toThrow();
  await expect(removeAgentRoom(assets, pin())).rejects.toThrow();
  expect(await readFile(join(assets, "vmlinuz"))).toEqual(kernel);
});

it("rechecks an existing image and spends no network bytes on a repeat install", async () => {
  await install();
  await install();
  expect(ranges).toEqual([undefined]);
  await writeFile(join(assets, "codex", "rootfs.squashfs"), Buffer.alloc(target.length));
  await install();
  expect(ranges).toEqual([undefined, undefined]);
  expect(await readFile(join(assets, "codex", "rootfs.squashfs"))).toEqual(target);
});

it("keeps one download for all logins that share a room and protects the active image", async () => {
  const get = (id: "grok" | "opencode", name: string) =>
    readAgentRoomPin(
      id,
      "x86_64",
      {
        ...release,
        agent: id,
        image: "acp",
        name,
        url: release.url.replace("room-codex-", "room-acp-"),
      },
      manifest(4, base),
      manifest(5, target),
      { AGENC_AGENT_ROOM_FILES_URL: url },
    );
  const { AgentRoomDownloads } = await import("./agentRoomDownloads.js");
  let choice: "core" | "opencode-go" = "core";
  let starts = 0;
  const rooms = new AgentRoomDownloads({
    pins: [get("grok", "Grok Build"), get("opencode", "OpenCode")],
    place: () => ({ assetsDir: assets, baseBytes: 0, baseHave: 0 }),
    choice: () => choice,
    fetch: async (_url, init) => {
      starts++;
      return fetch(url + "/" + asset, init);
    },
  });
  const ensure = async () => {
    throw new Error("Base already present.");
  };
  const done = () =>
    new Promise<void>((resolve) => {
      const changed = () => {
        if (!rooms.views()[0]?.progress) resolve();
      };
      rooms.action("download", "grok", ensure, changed);
      rooms.action("download", "opencode", ensure, changed);
      expect(rooms.views().every((row) => row.progress)).toBe(true);
      expect(() => rooms.action("remove", "opencode", ensure, changed)).toThrow(/finish/);
    });
  await done();
  expect(starts).toBe(1);
  expect(rooms.views().every((row) => row.installed)).toBe(true);
  choice = "opencode-go";
  expect(() => rooms.action("remove", "grok", ensure, () => {})).toThrow(/another room/);
  choice = "core";
  await new Promise<void>((resolve) =>
    rooms.action("remove", "opencode", ensure, () => {
      if (!rooms.views()[0]?.progress) resolve();
    }),
  );
  expect(rooms.views().every((row) => !row.installed)).toBe(true);
});

it("loads all fourteen seller manifests and keeps release locations out of renderer input", async () => {
  const { agentRoomCatalog } = await import("./agentRoomCatalog.js");
  const { imageId } = await import("../../shared/agentRoomImage.js");
  for (const cpu of ["x64", "arm64"]) {
    const releases = agentRoomCatalog(cpu, {});
    expect(releases.map((r) => r.id)).toEqual([
      "claude-code",
      "codex",
      "grok",
      "opencode",
      "hermes",
      "antigravity",
      "pi",
    ]);
    expect(new Set(releases.map((r) => r.delta.url)).size).toBe(4);
    for (const pin of releases) expect(pin.delta.bytes + pin.shared.bytes).toBe(pin.target.rootfs.bytes);
    expect(agentRoomCatalog(cpu, { AGENC_AGENT_ROOM_FILES_URL: "http://example.org/" })).toEqual([]);
  }
  expect(imageId("codex-plan")).toBe("codex");
  expect(imageId("antigravity-business")).toBe("antigravity");
  expect(imageId("opencode-go")).toBe("opencode");
  for (const id of ["pi-openai", "pi-anthropic", "pi-opencode", "pi-opencode-go"] as const) expect(imageId(id)).toBe("pi");
  expect(agentRoomCatalog("ia32", {})).toEqual([]);
});

it("refuses a damaged saved prefix even when the remaining bytes match", async () => {
  cut = true;
  await expect(install(NO_RESUME)).rejects.toThrow();
  const saved = join(assets, "codex", ".download-" + release.sha256 + ".partial");
  const bytes = await readFile(saved);
  bytes[0] ^= 1;
  await writeFile(saved, bytes);
  cut = false;
  await expect(install()).rejects.toThrow(/checksum/);
  expect(ranges).toEqual([undefined, "bytes=32768-"]);
  expect(existsSync(saved)).toBe(false);
  expect(existsSync(join(assets, "codex", "manifest.json"))).toBe(false);
});

it("offers removal for an older image and base setup for an installed agent whose base is gone", async () => {
  const { AgentRoomDownloads } = await import("./agentRoomDownloads.js");
  const place = { assetsDir: assets, baseBytes: 0, baseHave: 0 };
  const rooms = new AgentRoomDownloads({ pins: [pin()], place: () => place, choice: () => "core", fetch });
  await install();
  place.baseBytes = base.length;
  expect(rooms.views()[0]).toMatchObject({ installed: false, hasFiles: true, bytes: base.length });
  place.baseBytes = 0;
  await writeFile(join(assets, "codex", "manifest.json"), "{}");
  expect(rooms.views()[0]).toMatchObject({ installed: false, hasFiles: true });
  await removeAgentRoom(assets, pin());
  expect(rooms.views()[0]).toMatchObject({ installed: false, hasFiles: false });
  place.baseBytes = base.length;
  place.baseHave = 4;
  expect(rooms.views()[0]).toMatchObject({
    partialBase: true, bytes: base.length - 4 + delta.length, have: 0, hasFiles: false,
  });
});

it("reads the Pi release manifest for both CPUs against the pinned Pi image", async () => {
  const { readAgentRoomPin } = await import("./agentRoomImages.js");
  const { agentRoomReleases } = await import("../../shared/agentRoomReleases.js");
  const { PINNED_ROOM_MANIFESTS } = await import("./jobRoomFiles.js");
  const { piPins } = await import("./jobRoom/pi/images.js");
  for (const arch of ["x86_64", "aarch64"] as const) {
    const pin = readAgentRoomPin("pi", arch, agentRoomReleases.pi[arch], PINNED_ROOM_MANIFESTS[arch], piPins[arch]);
    expect(pin.group).toBe("pi");
    expect(pin.delta.name).toBe(`job-room-pi-${arch}.delta`);
    expect(pin.delta.bytes + pin.shared.bytes).toBe(pin.target.rootfs.bytes);
    // A manifest that names another agent or another image is refused.
    expect(() => readAgentRoomPin("pi", arch, { ...agentRoomReleases.pi[arch], agent: "codex" }, PINNED_ROOM_MANIFESTS[arch], piPins[arch])).toThrow();
    expect(() => readAgentRoomPin("pi", arch, { ...agentRoomReleases.pi[arch], rootSha256: "0".repeat(64) }, PINNED_ROOM_MANIFESTS[arch], piPins[arch])).toThrow();
  }
});
