/**
 * The job room's real system files, downloaded from a server on this computer
 * the way the app downloads them from the release: with a cancel part way,
 * a resume, every byte checked, and the folder then opened by the room itself.
 *
 *   AGENC_JOB_ROOM_FILES_LIVE=<folder from scripts/build-job-room-image.sh> \
 *     npx vitest run src/main/market/jobRoomFiles.live.test.ts
 *
 * When the folder holds the build this app pins (packaging/job-room/<arch>/manifest.json),
 * the app's own pin is used, pointed at that server with AGENC_JOB_ROOM_FILES_URL;
 * otherwise the folder's manifest stands in for the pin. Skipped without the variable.
 */
import { createReadStream, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import { loadRoomAssets } from "./jobRoom/room.js";
import {
  downloadRoomFiles,
  MIN_ROOM_FILES_VERSION,
  PINNED_ROOM_MANIFESTS,
  pinnedRoomFiles,
  readRoomFilesPin,
  roomAssetName,
  roomFilesOnDisk,
  roomFilesPlaces,
  RoomFilesError,
  roomFilesSize,
  type RoomArch,
  type RoomFilesProgress,
} from "./jobRoomFiles.js";

/**
 * The room's own check of a folder of system files (`loadRoomAssets`). Since the Mac room's change it
 * takes the kind of computer and the pin the program trusts; before that, the folder only, and the
 * rest is ignored. Either way the folder must be the pinned files.
 */
const roomOpens = (dir: string, arch: RoomArch, manifest: unknown): Promise<unknown> =>
  (loadRoomAssets as unknown as (dir: string, arch: RoomArch, pin: unknown) => Promise<unknown>)(dir, arch, manifest);

const folder = process.env.AGENC_JOB_ROOM_FILES_LIVE?.trim();

describe.skipIf(folder === undefined || folder.length === 0)("the job room's real files, from a server on this computer", () => {
  it("downloads them with a cancel and a resume, checked, into a folder the room opens", async () => {
    const dir = folder!;
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as { arch: RoomArch; version: number };
    // Serve each file under its release name, whole or from a byte on, like GitHub's release store.
    const served = new Map<string, string>();
    const ranges: string[] = [];
    for (const part of ["kernel", "rootfs"] as const) {
      const file = (manifest as unknown as Record<string, { file: string }>)[part]!.file;
      served.set(`/${roomAssetName(manifest.arch, file)}`, join(dir, file));
    }
    const server = createServer((request, response) => {
      const path = served.get(request.url ?? "");
      if (path === undefined) {
        response.writeHead(404);
        response.end();
        return;
      }
      const size = statSync(path).size;
      const range = /^bytes=(\d+)-$/.exec(request.headers.range ?? "");
      const start = range === null ? 0 : Number(range[1]);
      if (range !== null) ranges.push(`${request.url} ${request.headers.range}`);
      response.writeHead(range === null ? 200 : 206, {
        "content-length": String(size - start),
        ...(range === null ? {} : { "content-range": `bytes ${start}-${size - 1}/${size}` }),
      });
      createReadStream(path, { start }).pipe(response);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const profile = mkdtempSync(join(tmpdir(), "agenc-room-files-live-"));
    try {
      const pinned = isDeepStrictEqual(PINNED_ROOM_MANIFESTS[manifest.arch], manifest);
      const pin = pinned
        ? pinnedRoomFiles(manifest.arch === "x86_64" ? "x64" : "arm64", { AGENC_JOB_ROOM_FILES_URL: base })
        : readRoomFilesPin(manifest.arch, manifest, base, "job-room-live");
      if (manifest.version < MIN_ROOM_FILES_VERSION) {
        // The app refuses to offer files the room would refuse.
        expect(pin).toBeNull();
        return;
      }
      expect(pin).not.toBeNull();
      const fetchNode = (url: string, init: Parameters<typeof fetch>[1]) => fetch(url, init);
      // Cancel once about 40% has come.
      const controller = new AbortController();
      const started = Date.now();
      const cancelled = await downloadRoomFiles({
        pin: pin!,
        userDataPath: profile,
        fetch: fetchNode,
        signal: controller.signal,
        onProgress: (step: RoomFilesProgress) => {
          if (step.received > pin!.bytes * 0.4) controller.abort();
        },
      }).then(() => null, (error: unknown) => error);
      expect(cancelled).toBeInstanceOf(RoomFilesError);
      expect((cancelled as RoomFilesError).failure).toBe("cancelled");
      const progress: RoomFilesProgress[] = [];
      await downloadRoomFiles({ pin: pin!, userDataPath: profile, fetch: fetchNode, onProgress: (step) => progress.push(step) });
      const seconds = (Date.now() - started) / 1000;
      const { target } = roomFilesPlaces(profile);
      expect(ranges.length).toBeGreaterThan(0);
      expect(progress.at(-1)).toEqual({ phase: "checking", received: pin!.bytes, total: pin!.bytes });
      expect(roomFilesOnDisk(target, pin!)).toBe("current");
      if (manifest.arch === "x86_64") {
        // The room's own check before every job.
        await expect(roomOpens(target, manifest.arch, manifest)).resolves.toMatchObject({ dir: target, version: manifest.version });
      }
      console.log(
        `job room files: ${roomFilesSize(pin!.bytes)} for ${manifest.arch}${pinned ? " (this app's pin)" : ""} in ${seconds.toFixed(1)} s with one cancel and resume (${ranges.join(", ")})`,
      );
    } finally {
      server.close();
      rmSync(profile, { recursive: true, force: true });
    }
  }, 600_000);
});
