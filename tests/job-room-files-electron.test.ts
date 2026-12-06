import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

/**
 * The job room's download on Electron's real network stack, the way the app
 * runs it (manualRedirectFetch over net.request): a redirect hop like GitHub's
 * release store, a connection that breaks off, a resume with a range request,
 * a cancel, and the files checked into place.
 */
it("downloads the job room's files through Electron's network stack, with a resume and a cancel", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-room-files-net-"));
  const modulePath = join(directory, "room-files.cjs");
  const mainPath = join(directory, "main.cjs");
  try {
    await writeFile(join(directory, "entry.ts"), [
      `export { downloadRoomFiles, readRoomFilesPin, ROOM_FILES_WORDS, roomAssetName, roomFilePartial, roomFilesPlaces } from ${JSON.stringify(join(repoRoot, "src/main/market/jobRoomFiles.ts"))};`,
      `export { manualRedirectFetch } from ${JSON.stringify(join(repoRoot, "src/main/image-download.ts"))};`,
    ].join("\n"));
    await build({ entryPoints: [join(directory, "entry.ts")], bundle: true, platform: "node", format: "cjs", external: ["electron"],
      outfile: modulePath, logLevel: "silent" });
    await writeFile(mainPath, String.raw`
      const { app, net } = require("electron");
      const crypto = require("node:crypto"); const fs = require("node:fs"); const http = require("node:http"); const path = require("node:path");
      const room = require(process.env.ROOM_FILES_MODULE);
      const root = process.env.ROOM_FILES_ROOT;
      app.setPath("userData", path.join(root, "electron-profile"));
      const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
      const kernel = crypto.randomBytes(200 * 1024), rootfs = crypto.randomBytes(3 * 1024 * 1024);
      const manifest = { version: 3, arch: "x86_64",
        kernel: { file: "vmlinuz", bytes: kernel.length, sha256: sha(kernel) },
        rootfs: { file: "rootfs.squashfs", bytes: rootfs.length, sha256: sha(rootfs) } };
      const requests = [];
      let mode = "cut";
      const server = http.createServer((request, response) => {
        const url = request.url;
        requests.push({ url, range: request.headers.range || null, encoding: request.headers["accept-encoding"] || null });
        // Like GitHub: the release's address sends the download elsewhere.
        if (url.startsWith("/releases/")) { response.writeHead(302, { location: "/store" + url.slice("/releases".length) }); response.end(); return; }
        const body = url.endsWith("vmlinuz") ? kernel : url.endsWith("rootfs.squashfs") ? rootfs : null;
        if (body === null) { response.writeHead(404); response.end(); return; }
        const range = /^bytes=(\d+)-$/.exec(request.headers.range || "");
        const start = range ? Number(range[1]) : 0;
        response.writeHead(range ? 206 : 200, { "content-length": String(body.length - start),
          ...(range ? { "content-range": "bytes " + start + "-" + (body.length - 1) + "/" + body.length } : {}) });
        if (body === rootfs && (mode === "cut" || mode === "cutOnce")) {
          if (mode === "cutOnce") mode = "whole";
          // Dropped once the app has read what came: a drop discards what it had not read yet, so sooner keeps nothing.
          response.write(body.subarray(start, start + 1024 * 1024), () => setTimeout(() => response.socket.destroy(), 300));
          return;
        }
        // An answer, then nothing, the connection left open.
        if (body === rootfs && mode === "silent") { response.flushHeaders(); return; }
        // Slow and steady, for longer than the silence limit the download is given.
        if (body === rootfs && mode === "steady") {
          let at = start;
          const next = () => { if (response.destroyed) return; if (at >= body.length) { response.end(); return; }
            response.write(body.subarray(at, at + 64 * 1024)); at += 64 * 1024; setTimeout(next, 40); };
          next();
          return;
        }
        if (body === rootfs && mode === "slow") {
          let at = start;
          const next = () => { if (response.destroyed) return; if (at >= body.length) { response.end(); return; }
            response.write(body.subarray(at, at + 64 * 1024)); at += 64 * 1024; setTimeout(next, 10); };
          next();
          return;
        }
        response.end(body.subarray(start));
      });
      const outcome = (promise) => promise.then(() => "done", (error) => error.failure || String(error));
      app.whenReady().then(async () => {
        try {
          await new Promise((listening) => server.listen(0, "127.0.0.1", listening));
          const base = "http://127.0.0.1:" + server.address().port + "/releases/";
          const pin = room.readRoomFilesPin("x86_64", manifest, base, "job-room-test");
          const fetch = room.manualRedirectFetch((options) => net.request(options));
          const first = path.join(root, "first");
          const result = { cut: await outcome(room.downloadRoomFiles({ pin, userDataPath: first, fetch, resumeDelaysMs: [] })) };
          result.kept = fs.statSync(room.roomFilePartial(room.roomFilesPlaces(first).target, "rootfs.squashfs")).size;
          mode = "whole";
          const resumeFrom = requests.length;
          result.resumed = await outcome(room.downloadRoomFiles({ pin, userDataPath: first, fetch }));
          result.resumeRequests = requests.slice(resumeFrom);
          const placed = room.roomFilesPlaces(first).target;
          result.sameKernel = fs.readFileSync(path.join(placed, "vmlinuz")).equals(kernel);
          result.sameRootfs = fs.readFileSync(path.join(placed, "rootfs.squashfs")).equals(rootfs);
          // A cancel in the middle of the system image.
          mode = "slow";
          const second = path.join(root, "second");
          const controller = new AbortController();
          let clock = 0;
          result.cancel = await outcome(room.downloadRoomFiles({ pin, userDataPath: second, fetch, signal: controller.signal,
            now: () => (clock += 1000), onProgress: (step) => { if (step.received > kernel.length + 512 * 1024) controller.abort(); } }));
          result.keptAfterCancel = fs.statSync(room.roomFilePartial(room.roomFilesPlaces(second).target, "rootfs.squashfs")).size;
          mode = "whole";
          result.afterCancel = await outcome(room.downloadRoomFiles({ pin, userDataPath: second, fetch }));
          // A connection that drops in the system image goes on by itself, from where it stopped.
          mode = "cutOnce";
          const third = path.join(root, "third");
          const droppedFrom = requests.length;
          const resumes = [];
          result.dropped = await outcome(room.downloadRoomFiles({ pin, userDataPath: third, fetch, resumeDelaysMs: [50],
            onResume: (resume) => resumes.push(resume) }));
          result.droppedRequests = requests.slice(droppedFrom).filter((entry) => entry.url.endsWith("rootfs.squashfs"));
          result.droppedResumes = resumes;
          result.droppedSame = fs.readFileSync(path.join(room.roomFilesPlaces(third).target, "rootfs.squashfs")).equals(rootfs);
          // A slow, steady file that takes about four times the silence limit, with no try again allowed.
          mode = "steady";
          const fourth = path.join(root, "fourth");
          const steadyFrom = requests.length;
          const steadyStarted = Date.now();
          result.steady = await outcome(room.downloadRoomFiles({ pin, userDataPath: fourth, fetch, idleMs: 500, resumeDelaysMs: [] }));
          result.steadyMs = Date.now() - steadyStarted;
          result.steadyRequests = requests.slice(steadyFrom).filter((entry) => entry.url.endsWith("rootfs.squashfs")).length;
          // Nothing at all for the whole limit: the words, and no try again.
          mode = "silent";
          const fifth = path.join(root, "fifth");
          const silentFrom = requests.length;
          const silentStarted = Date.now();
          result.silent = await room.downloadRoomFiles({ pin, userDataPath: fifth, fetch, idleMs: 500, resumeDelaysMs: [50, 50] })
            .then(() => "done", (error) => ({ failure: error.failure, message: error.message, detail: error.detail }));
          result.silentMs = Date.now() - silentStarted;
          result.silentRequests = requests.slice(silentFrom).filter((entry) => entry.url.endsWith("rootfs.squashfs")).length;
          result.stoppedWords = room.ROOM_FILES_WORDS.stopped;
          result.total = rootfs.length;
          result.encodings = [...new Set(requests.map((entry) => entry.encoding))];
          server.close();
          process.stdout.write("RESULT:" + JSON.stringify(result) + "\n", () => app.quit());
        } catch (error) {
          process.stderr.write(String(error && error.stack || error));
          app.exit(1);
        }
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electronPath, [mainPath], { cwd: repoRoot, env: { ...process.env, ELECTRON_RUN_AS_NODE: "",
        ROOM_FILES_MODULE: modulePath, ROOM_FILES_ROOT: directory }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Job room download harness timed out\n${stderr}`)); }, 60_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveRun(stdout) : reject(new Error(`Job room download harness exited ${code}\n${stderr}`)); });
    });
    const marker = output.indexOf("RESULT:");
    if (marker < 0) throw new Error(`No job room download result\n${output}`);
    const result = JSON.parse(output.slice(marker + 7).split("\n")[0]!);
    // The connection broke off in the system image: its first part was kept.
    expect(result.cut).toBe("stopped");
    expect(result.kept).toBeGreaterThan(0);
    expect(result.kept).toBeLessThan(result.total);
    // The next try asked only for the rest, through the same redirect, and every byte was checked.
    expect(result.resumed).toBe("done");
    expect(result.resumeRequests).toEqual([
      { url: "/releases/job-room-x86_64-rootfs.squashfs", range: `bytes=${result.kept}-`, encoding: "identity" },
      { url: "/store/job-room-x86_64-rootfs.squashfs", range: `bytes=${result.kept}-`, encoding: "identity" },
    ]);
    expect(result.sameKernel).toBe(true);
    expect(result.sameRootfs).toBe(true);
    // A cancel kept what came, and the next try finished it.
    expect(result.cancel).toBe("cancelled");
    expect(result.keptAfterCancel).toBeGreaterThan(512 * 1024);
    expect(result.afterCancel).toBe("done");
    // A dropped connection went on by itself, through the same redirect, asking only for the rest.
    expect(result.dropped).toBe("done");
    expect(result.droppedSame).toBe(true);
    expect(result.droppedResumes).toHaveLength(1);
    const from = result.droppedResumes[0].from;
    expect(from).toBeGreaterThan(0);
    expect(from).toBeLessThan(result.total);
    expect(result.droppedRequests).toEqual([
      { url: "/releases/job-room-x86_64-rootfs.squashfs", range: null, encoding: "identity" },
      { url: "/store/job-room-x86_64-rootfs.squashfs", range: null, encoding: "identity" },
      { url: "/releases/job-room-x86_64-rootfs.squashfs", range: `bytes=${from}-`, encoding: "identity" },
      { url: "/store/job-room-x86_64-rootfs.squashfs", range: `bytes=${from}-`, encoding: "identity" },
    ]);
    // Bytes that keep coming keep the download going, however long it takes: one try, no stop.
    expect(result.steady).toBe("done");
    expect(result.steadyMs).toBeGreaterThan(3 * 500);
    expect(result.steadyRequests).toBe(2);
    // True silence for the whole limit ends it with the words, and is not tried again. (Chromium hands over
    // an answer only with its first bytes, so here the silence reads as no answer.)
    expect(result.silent).toMatchObject({ failure: "stopped", message: result.stoppedWords });
    expect(result.silent.detail).toMatch(/(no answer from .+|nothing) for 500 ms/);
    expect(result.silentMs).toBeLessThan(10_000);
    expect(result.silentRequests).toBe(2);
    // Asked unpacked every time: the bytes are counted and hashed as they come.
    expect(result.encodings).toEqual(["identity"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 90_000);
