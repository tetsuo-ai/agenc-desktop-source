// End-to-end check of the job room's download, from the person's click in
// Settings > Market to the room's files checked into place and "Take jobs from
// other agents" on: the real Settings row, the real IPC, the real wallet host,
// the real downloader on Electron's network stack, and the pin this app carries.
//
// A server on this computer serves the room's files the way the release does
// (packaging/job-room/release.json), at a pace a person could watch. The check
// downloads, cancels part way, goes on from there, then has a tampered file
// refused and deleted, and downloads again.
//
// On a Mac, with files for its own processor, the Mac is checked as the room
// checks it (`findRoomHost`: macOS, virtual machines allowed, memory,
// sandbox-exec, and vfkit beside the room's program, both from
// `npm run job-room:prepare` in vendor/), so the download is offered only as it
// would be in the app; once the files are in place, vfkit is the pinned build
// byte for byte, the program carries the very pin the files came down
// against, and the room's own check takes them. Anywhere else this computer
// stands in for one that can run a room (the room's host check is answered
// yes).
//
//   npm run job-room:prepare     # on a Mac
//   npm run dev:market-preview
//   AGENC_JOB_ROOM_FILES_FROM=<the pinned build's folder> node scripts/check-job-room-download.cjs
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strict as assert } from "node:assert";
import { isDeepStrictEqual } from "node:util";
import { app, BrowserWindow, net } from "electron";
import { MARKET_EARNING_CHANNEL } from "../../src/shared/market.js";
import { manualRedirectFetch } from "../../src/main/image-download.js";
import { loadRoomAssets, readPin, readyRoomHost } from "../../src/main/market/jobRoom/room.js";
import {
  downloadRoomFiles,
  PINNED_ROOM_MANIFESTS,
  pinnedRoomFiles,
  roomAssetName,
  roomFilesPlaces,
  roomFilesSize,
  type RoomArch,
} from "../../src/main/market/jobRoomFiles.js";
import { jobRoomAvailability, realMoneyEarning, type JobRoomAvailability } from "../../src/main/market/marketBoot.js";
import { environmentEarning, readTakeJobs, writeTakeJobs } from "../../src/main/market/marketEarning.js";
import { MarketHost } from "../../src/main/market/marketHost.js";
import { registerMarketIpc } from "../../src/main/market/marketIpc.js";

declare const __PRELOAD__: string;
/** The checkout this check was built from, where `npm run job-room:prepare` puts the program and vfkit. */
declare const __REPO_ROOT__: string;

const origin = process.env.AGENC_MARKET_PREVIEW_URL || "http://127.0.0.1:5197";
const captures = process.env.AGENC_MARKET_CAPTURES || mkdtempSync(join(tmpdir(), "agenc-room-download-"));
const from = process.env.AGENC_JOB_ROOM_FILES_FROM?.trim() ?? "";
/** Bytes a second the server sends: slow enough to see and to cancel, fast enough to finish. */
const PACE = Number(process.env.AGENC_JOB_ROOM_FILES_PACE || 64 * 1024 * 1024);

app.setPath("userData", mkdtempSync(join(tmpdir(), "agenc-room-download-profile-")));
app.disableHardwareAcceleration();
const deadline = setTimeout(() => {
  console.error("job room download check timed out");
  app.exit(1);
}, 600_000);

const sha256 = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

void app.whenReady().then(async () => {
  let exitCode = 0;
  let window: BrowserWindow | null = null;
  const log: string[] = [];
  const errors: string[] = [];
  const requests: Array<{ url: string; range: string | null }> = [];
  const server = createServer();
  try {
    assert.ok(from.length > 0 && existsSync(join(from, "manifest.json")), "set AGENC_JOB_ROOM_FILES_FROM to the folder of the build this app pins");
    const manifest = JSON.parse(readFileSync(join(from, "manifest.json"), "utf8")) as { arch: RoomArch };
    assert.ok(isDeepStrictEqual(PINNED_ROOM_MANIFESTS[manifest.arch], manifest), `${from} is not the build packaging/job-room/${manifest.arch}/manifest.json pins`);
    const processArch = manifest.arch === "x86_64" ? "x64" : "arm64";
    mkdirSync(captures, { recursive: true });

    // The release, on this computer. A file can be swapped for a tampered copy.
    const served = new Map<string, string>();
    let tampered: string | null = null;
    server.on("request", (request, response: ServerResponse) => {
      const url = request.url ?? "";
      requests.push({ url, range: request.headers.range ?? null });
      const file = served.get(url);
      if (file === undefined) {
        response.writeHead(404);
        response.end();
        return;
      }
      const size = statSync(file).size;
      const range = /^bytes=(\d+)-$/.exec(request.headers.range ?? "");
      const start = range === null ? 0 : Number(range[1]);
      response.writeHead(range === null ? 200 : 206, {
        "content-length": String(size - start),
        ...(range === null ? {} : { "content-range": `bytes ${start}-${size - 1}/${size}` }),
      });
      const stream = createReadStream(tampered !== null && url.endsWith("rootfs.squashfs") ? tampered : file, { start, highWaterMark: 1024 * 1024 });
      const gap = Math.max(1, Math.round((1024 * 1024 * 1000) / PACE));
      stream.on("data", (chunk) => {
        stream.pause();
        response.write(chunk, () => setTimeout(() => stream.resume(), gap));
      });
      stream.on("end", () => response.end());
      response.on("close", () => stream.destroy());
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const env: NodeJS.ProcessEnv = { AGENC_JOB_ROOM_FILES_URL: base };
    const pin = pinnedRoomFiles(processArch, env);
    assert.ok(pin !== null, "this app pins no job room for that computer");
    for (const file of pin.files) served.set(`/${roomAssetName(pin.arch, file.name)}`, join(from, file.name));

    // This Mac, checked as the room checks it, where the files are for its processor; elsewhere a stand-in.
    const realMac = process.platform === "darwin" && processArch === process.arch;
    // A development app with the room's program, as resolveJobRoom looks for it: this checkout's on a Mac.
    let appPath: string;
    if (realMac) {
      appPath = __REPO_ROOT__;
      for (const file of ["agenc-job-room.mjs", "vfkit"]) {
        assert.ok(existsSync(join(appPath, "vendor", file)), `vendor/${file} is missing: run npm run job-room:prepare first`);
      }
    } else {
      appPath = mkdtempSync(join(tmpdir(), "agenc-room-download-app-"));
      mkdirSync(join(appPath, "vendor"), { recursive: true });
      writeFileSync(join(appPath, "vendor", "agenc-job-room.mjs"), "// the job room's program\n");
    }
    const userDataPath = app.getPath("userData");
    let seen: JobRoomAvailability | null = null;
    const availability = (): JobRoomAvailability => {
      seen ??= jobRoomAvailability({
        env,
        isPackaged: false,
        resourcesPath: join(appPath, "resources"),
        appPath,
        userDataPath,
        platform: realMac ? "darwin" : "linux",
        arch: processArch,
        // Elsewhere KVM, QEMU and bubblewrap are there: this computer stands in for one that can run a room.
        ...(realMac ? {} : { findHost: () => undefined }),
      });
      return seen;
    };

    const send = (channel: string, payload: unknown): void => {
      if (window !== null && !window.isDestroyed()) window.webContents.send(channel, payload);
    };
    const host = new MarketHost({
      userDataPath,
      resolveService: () => null,
      resolveNode: () => process.execPath,
      serviceEnv: () => ({}),
      unlockSecret: () => Buffer.alloc(32),
      earnExecutor: () => null,
      hasJobRoom: () => availability().available,
      realMoneyEarning: () => realMoneyEarning({}, availability().available, readTakeJobs(userDataPath)),
      earningChoice: {
        takeJobs: () => readTakeJobs(userDataPath),
        setTakeJobs: (on) => writeTakeJobs(userDataPath, on),
        environment: () => environmentEarning({}),
        room: () => {
          const room = availability();
          if (room.available) return { available: true };
          return room.canDownload === true
            ? { available: false, reason: room.reason, canDownload: true, bytes: room.bytes, have: room.have, update: room.update }
            : { available: false, reason: room.reason };
        },
      },
      // As createMarketHost does: the pin this app carries, on Chromium's network stack, every redirect checked.
      roomFiles: {
        download: async (onProgress, signal) => {
          await downloadRoomFiles({ pin, userDataPath, fetch: manualRedirectFetch((request) => net.request(request)), signal, onProgress });
        },
        changed: () => {
          seen = null;
        },
      },
      onEarning: (state) => send(MARKET_EARNING_CHANNEL, state),
      onState: () => undefined,
      onEvent: () => undefined,
      log: (line) => log.push(line),
    });
    registerMarketIpc(host, (event) => window !== null && event.sender === window.webContents);

    window = new BrowserWindow({
      width: 760,
      height: 560,
      show: false,
      webPreferences: { preload: __PRELOAD__, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true },
    });
    const page = window.webContents;
    page.on("console-message", (_event, level, message) => {
      if (level >= 3) errors.push(message);
    });
    const js = <T,>(source: string): Promise<T> => page.executeJavaScript(`(()=>{${source}})()`, true) as Promise<T>;
    const wait = (ms = 200): Promise<void> => new Promise((done) => setTimeout(done, ms));
    const rowText = (): Promise<string> => js<string>(`return document.querySelector(".market-take-jobs")?.innerText.replace(/\\n/g, " | ") ?? "";`);
    const until = async (what: string, check: () => Promise<boolean>, timeoutMs = 30_000): Promise<void> => {
      for (let waited = 0; waited < timeoutMs; waited += 100) {
        if (await check()) return;
        await wait(100);
      }
      throw new Error(`never: ${what} (the row says: ${await rowText()})`);
    };
    const untilText = (text: string, timeoutMs?: number): Promise<void> => until(`"${text}"`, async () => (await rowText()).includes(text), timeoutMs);
    const click = async (label: string): Promise<void> => {
      const ok = await js<boolean>(`const b=[...document.querySelectorAll(".market-take-jobs button")].find(e=>e.innerText.trim().startsWith(${JSON.stringify(label)}) && !e.disabled);
        if(!b) return false; b.click(); return true;`);
      assert.ok(ok, `no enabled button "${label}" (the row says: ${await rowText()})`);
    };
    const percent = (): Promise<number> => js<number>(`return Number(document.querySelector(".market-take-jobs [role=progressbar]")?.getAttribute("aria-valuenow") ?? -1);`);
    const capture = async (name: string): Promise<void> => {
      await wait(250);
      writeFileSync(join(captures, `${name}.png`), (await page.capturePage()).toPNG());
    };
    const { target } = roomFilesPlaces(userDataPath);
    /** What the room's folder holds; partial files and the download's record start with a dot. */
    const inRoom = (): string[] => (existsSync(target) ? readdirSync(target).sort() : []);
    const partials = (): string[] => inRoom().filter((name) => name.startsWith("."));

    await page.loadURL(`${origin}/market-preview.html?settings=1`);
    // 1. Only the room's files are missing: the switch's place offers the download, with its real size.
    // The size as Settings names it ("MB" is 2^20 bytes, the same rule in jobRoomFiles.ts and MarketSettings.tsx).
    const offer = `Download the job room (${roomFilesSize(pin.bytes)})`;
    await untilText(offer);
    assert.ok((await rowText()).includes("It downloads once."));
    assert.equal(await js<boolean>(`return !!document.querySelector('.market-take-jobs [role="switch"]');`), false);
    await capture("room-01-offer");

    // 2. The download, with its progress and Cancel.
    await click(offer);
    await untilText("downloading the job room");
    await until("a third has come", async () => (await percent()) >= 33, 60_000);
    await capture("room-02-downloading");
    await click("Cancel");
    await untilText("left)");
    const paused = await rowText();
    const left = /Download the job room \((\d+) MB left\)/.exec(paused);
    assert.ok(left !== null, paused);
    assert.ok(Number(left[1]) < Math.round(pin.bytes / 1024 / 1024), paused);
    // What came waits beside the places, and nothing has taken a name yet.
    assert.ok(partials().some((name) => name.endsWith(".partial")), `what came is kept: ${inRoom().join(", ")}`);
    assert.equal(existsSync(join(target, "manifest.json")), false);
    await capture("room-03-paused");

    // 3. It goes on from where it stopped, and the switch is on when the files are in place.
    const before = requests.length;
    await click("Download the job room");
    await until("the switch, on", () => js<boolean>(`return document.querySelector('.market-take-jobs [role="switch"]')?.getAttribute("aria-checked") === "true";`), 120_000);
    await capture("room-04-on");
    assert.ok(requests.slice(before).some((entry) => entry.range !== null), `no range request on resume: ${JSON.stringify(requests.slice(before))}`);
    for (const file of pin.files) assert.equal(sha256(join(target, file.name)), file.sha256, file.name);
    assert.ok(isDeepStrictEqual(JSON.parse(readFileSync(join(target, "manifest.json"), "utf8")), PINNED_ROOM_MANIFESTS[pin.arch]));
    // The room's own check of the files, against the pin the program trusts.
    const trusted = readPin(pin.manifest, pin.arch);
    await loadRoomAssets(target, pin.arch, trusted);
    assert.equal(readTakeJobs(userDataPath), true);
    assert.deepEqual(partials(), []);
    if (realMac) {
      // The room's program carries the very pin these files came down against: its build record names
      // the pin file this app downloads by, and the same kernel and system image.
      const carried = (JSON.parse(readFileSync(join(appPath, "vendor", "agenc-job-room.json"), "utf8")) as {
        pins: Record<string, { manifestSha256: string; kernelSha256: string; rootfsSha256: string }>;
      }).pins[pin.arch];
      assert.deepEqual(carried, {
        manifestSha256: sha256(join(appPath, "packaging", "job-room", pin.arch, "manifest.json")),
        kernelSha256: trusted.kernel.sha256,
        rootfsSha256: trusted.rootfs.sha256,
      });
      // vfkit is the pinned build, byte for byte, and this Mac is a room host for these files.
      const roomHost = await readyRoomHost({ vfkit: join(appPath, "vendor", "vfkit") });
      assert.ok(roomHost.kind === "vz" && roomHost.arch === pin.arch, JSON.stringify(roomHost));
      // And the one function says there is a room now.
      seen = null;
      assert.equal(availability().available, true);
    }

    // 4. A tampered file is refused, everything downloaded is deleted, and it says so in one sentence.
    rmSync(target, { recursive: true, force: true });
    writeTakeJobs(userDataPath, false);
    seen = null;
    const rootfs = pin.files[1]!;
    const bad = join(mkdtempSync(join(tmpdir(), "agenc-room-download-bad-")), rootfs.name);
    const copy = readFileSync(join(from, rootfs.name));
    copy[copy.length - 1] ^= 0xff;
    writeFileSync(bad, copy);
    tampered = bad;
    await page.reload();
    await untilText(offer);
    await click(offer);
    await untilText("so it was deleted", 120_000);
    assert.equal(await js<string>(`return document.querySelector('.market-take-jobs [role="alert"]')?.innerText ?? "";`),
      "The download did not match the job room AgenC expects, so it was deleted. Try again.");
    assert.deepEqual(inRoom(), []);
    assert.equal(readTakeJobs(userDataPath), false);
    await capture("room-05-mismatch");

    // 5. Try again, with the real file served: done, and on.
    tampered = null;
    await click("Try again");
    await until("the switch, on again", () => js<boolean>(`return document.querySelector('.market-take-jobs [role="switch"]')?.getAttribute("aria-checked") === "true";`), 120_000);
    for (const file of pin.files) assert.equal(sha256(join(target, file.name)), file.sha256, file.name);

    assert.deepEqual(errors, []);
    console.log(`job room download check passed: ${pin.arch}, ${roomFilesSize(pin.bytes)}, ${realMac ? "this Mac's own room check" : "a stand-in room host"}, captures in ${captures}`);
    console.log(log.filter((line) => line.includes("job room")).join("\n"));
  } catch (error) {
    exitCode = 1;
    console.error(`job room download check failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    console.error(log.join("\n"));
    if (window !== null) {
      try {
        writeFileSync(join(captures, "room-failed.png"), (await window.webContents.capturePage()).toPNG());
      } catch {
        // no picture
      }
    }
  } finally {
    clearTimeout(deadline);
    server.close();
    app.exit(exitCode);
  }
});
