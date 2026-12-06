/**
 * The system files this build of the job room trusts, one list for each kind
 * of computer: packaging/job-room/<arch>/manifest.json, written by whoever
 * builds the images, read here and nowhere else. scripts/build-job-room.mjs
 * puts them into the program when it is built (`__JOB_ROOM_PINS__`), so the
 * program trusts only what it was built with: the manifest.json that sits in
 * a folder of system files on the person's disk only says what is there.
 *
 * A program built without a pin for this computer runs no room
 * (`loadRoomAssets` refuses), and neither does one run from the sources
 * (tests hand their own pins in).
 */

import type { PinnedManifest } from "./room.js";

export type RoomPins = Readonly<Partial<Record<"aarch64" | "x86_64", PinnedManifest>>>;

declare const __JOB_ROOM_PINS__: RoomPins | undefined;

/** The pins the program was built with; none when it was not built (`npm run build:job-room`). */
export function builtPins(): RoomPins {
  return typeof __JOB_ROOM_PINS__ === "undefined" ? {} : __JOB_ROOM_PINS__;
}
