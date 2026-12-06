/**
 * For the tests that start real virtual computers: this computer's room, or
 * why there is none, in words that go into the skipped test's name.
 *
 *   AGENC_JOB_ROOM_ASSETS=<system files>   (scripts/build-job-room-image.sh)
 *   AGENC_JOB_ROOM_VFKIT=<vfkit>           (a Mac; default vendor/vfkit, from npm run fetch:vfkit)
 *
 * Used by tests only; nothing in the app imports it.
 */

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findRoomHost, readPin, roomArch, RoomUnavailable, type PinnedManifest, type RoomHost } from "./room.js";

/**
 * A room for the tests. Its pin is the test image's own list: a test pin,
 * standing for the one a build carries (pins.ts).
 */
export type TestRoom =
  | { readonly host: RoomHost; readonly assetsDir: string; readonly pin: PinnedManifest; readonly skip: null }
  | { readonly host: null; readonly assetsDir: null; readonly pin: null; readonly skip: string };

const REPO = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../../..");

/** Where the tests find vfkit on a Mac. */
export function testVfkit(env: NodeJS.ProcessEnv = process.env): string {
  return env.AGENC_JOB_ROOM_VFKIT?.trim() || join(REPO, "vendor", "vfkit");
}

export function testRoom(env: NodeJS.ProcessEnv = process.env): TestRoom {
  const skip = (reason: string): TestRoom => ({ host: null, assetsDir: null, pin: null, skip: reason });
  const assetsDir = env.AGENC_JOB_ROOM_ASSETS?.trim();
  if (!assetsDir) return skip("set AGENC_JOB_ROOM_ASSETS to a room's system files");
  let host: RoomHost;
  try {
    host = process.platform === "darwin"
      ? findRoomHost("darwin", process.arch, { vfkit: testVfkit(env) })
      : findRoomHost();
  } catch (error) {
    return skip(error instanceof RoomUnavailable ? error.reason : String(error));
  }
  let listed: { arch?: unknown };
  try {
    listed = JSON.parse(readFileSync(join(assetsDir, "manifest.json"), "utf8")) as { arch?: unknown };
  } catch {
    return skip(`no system files in ${assetsDir}`);
  }
  if (listed.arch !== roomArch(host)) return skip(`the system files are for ${String(listed.arch)}, this computer's room is ${roomArch(host)}`);
  try {
    return { host, assetsDir, pin: readPin(listed, roomArch(host)), skip: null };
  } catch (error) {
    return skip(error instanceof RoomUnavailable ? error.reason : String(error));
  }
}
