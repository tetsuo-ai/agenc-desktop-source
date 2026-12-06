#!/usr/bin/env node
/**
 * The job room's program in a packaged app, and on a Mac vfkit beside it.
 *
 * electron-builder's after-pack hook calls this before signing. It puts them
 * where a packaged app looks (resolveJobRoom and jobRoomAvailability in
 * src/main/market/marketBoot.ts):
 *
 *   <resources>/agenc-wallet/job-room.mjs        vendor/agenc-job-room.mjs (npm run build:job-room)
 *   <resources>/agenc-wallet/vfkit               vendor/vfkit (scripts/fetch-vfkit.mjs), Mac only
 *   <resources>/agenc-wallet/vfkit-LICENSE.txt   its Apache-2.0 license, Mac only
 *   <resources>/agenc-wallet/job-room.json       what was staged, by checksum
 *
 * `npm run job-room:prepare` makes both. The room's system files (its kernel
 * and system image) are not in the app: they are fetched once, when the person
 * turns on taking jobs from other agents, into the app's data folder.
 *
 * The program must carry the pin for the computer the build is for
 * (packaging/job-room/<arch>/manifest.json, built in by
 * scripts/build-job-room.mjs): one without it could never run a room, so it is
 * refused here, and so is a program its build record does not describe or one
 * built from another pin than the file holds now.
 *
 * The program is staged only with the ChatGPT plan switch it was compiled with, as its build record says it
 * (`codexPlanPaidJobs`), never as this step's environment says: one built with the plan off only for a throwaway
 * test build, and never beside an app built with the other switch (scripts/plan-paid-jobs.mjs). The staged
 * record says it too.
 *
 * vfkit keeps Red Hat's signature and entitlement: it is staged byte for byte
 * as the release ships it, and in Resources the ad-hoc release signing
 * (codesign --deep in scripts/build-macos-installer.mjs) seals it as a
 * resource and leaves it alone (measured on 2026-11-23). The signed build's
 * osx-sign would sign it again, so electron-builder.yml tells it not to
 * (`signIgnore`). The room checks its bytes before every job, and
 * verify:dist:mac fails a build in which it is not the pinned build.
 *
 * Linux and Windows get the checked program and its record.
 */
import { createHash } from "node:crypto";
import { chmodSync, closeSync, constants, copyFileSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { pinFile, pinFrom, recordFile } from "./build-job-room.mjs";
import { appPlanPaidJobs, assertPackagedPlanSwitch } from "./plan-paid-jobs.mjs";
import { readVfkitPin, verifyVendoredVfkit } from "./fetch-vfkit.mjs";

export const JOB_ROOM_PROGRAM = "vendor/agenc-job-room.mjs";
/** Where marketBoot.ts looks in a packaged app: beside the wallet service. */
export const JOB_ROOM_DIRECTORY = "agenc-wallet";
export const JOB_ROOM_PROGRAM_FILE = "job-room.mjs";
export const JOB_ROOM_VFKIT_FILE = "vfkit";
export const JOB_ROOM_VFKIT_LICENSE_FILE = "vfkit-LICENSE.txt";
export const JOB_ROOM_RECORD = "job-room.json";
/** The program is about 1 MiB; anything far larger is not it. */
const MAX_PROGRAM_BYTES = 32 * 1024 * 1024;
/** The room's name for the processor of an electron-builder architecture. */
const ROOM_ARCHES = new Map([
  ["arm64", "aarch64"],
  ["x64", "x86_64"],
]);

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function readPlainFile(path, limit) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size <= 0 || info.size > limit) throw new Error(`${path} is not a plain file of a usable size`);
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * The pin `program` carries for `roomArch`, or why it carries none. Its build
 * record must describe these very bytes and name the pin file as it is now,
 * and the bytes must hold that pin's checksums.
 */
export function carriedPin(projectRoot, program, roomArch, rebuild = "npm run build:job-room") {
  const pinPath = pinFile(projectRoot, roomArch);
  if (!existsSync(pinPath)) {
    throw new Error(`no pin for ${roomArch} (packaging/job-room/${roomArch}/manifest.json): the job room would run no room on this computer`);
  }
  const pinBytes = readPlainFile(pinPath, 1024 * 1024);
  const pin = pinFrom(JSON.parse(pinBytes.toString("utf8")), roomArch);
  const recordPath = recordFile(join(projectRoot, JOB_ROOM_PROGRAM));
  let record;
  try {
    record = JSON.parse(readPlainFile(recordPath, 1024 * 1024).toString("utf8"));
  } catch {
    throw new Error(`${JOB_ROOM_PROGRAM} has no record of the pins it carries: build it again ("${rebuild}")`);
  }
  if (record === null || typeof record !== "object" || record.program?.sha256 !== sha256(program) || record.program?.bytes !== program.length) {
    throw new Error(`${JOB_ROOM_PROGRAM} is not the program its build record describes: build it again ("${rebuild}")`);
  }
  const carried = record.pins !== null && typeof record.pins === "object" && Object.hasOwn(record.pins, roomArch) ? record.pins[roomArch] : undefined;
  if (carried === undefined) {
    throw new Error(`${JOB_ROOM_PROGRAM} was built without the pin for ${roomArch}: build it again ("${rebuild}")`);
  }
  if (carried?.manifestSha256 !== sha256(pinBytes)) {
    throw new Error(`${JOB_ROOM_PROGRAM} was built from another pin for ${roomArch} than packaging/job-room/${roomArch}/manifest.json: build it again ("${rebuild}")`);
  }
  const text = program.toString("utf8");
  if (!text.includes(`"${pin.kernel.sha256}"`) || !text.includes(`"${pin.rootfs.sha256}"`)) {
    throw new Error(`${JOB_ROOM_PROGRAM} does not hold the pin for ${roomArch} that its build record names`);
  }
  if (typeof record.codexPlanPaidJobs !== "boolean") {
    throw new Error(`${JOB_ROOM_PROGRAM}'s build record does not say whether it takes ChatGPT plan jobs: build it again ("${rebuild}")`);
  }
  return { arch: roomArch, manifestSha256: carried.manifestSha256, kernelSha256: pin.kernel.sha256, rootfsSha256: pin.rootfs.sha256,
    planPaidJobs: record.codexPlanPaidJobs };
}

/** Check the bytes and switch already present in a prepackaged app. */
export function checkStagedJobRoom(resourcesDirectory, app) {
  const room = join(resourcesDirectory, JOB_ROOM_DIRECTORY);
  const record = JSON.parse(readPlainFile(join(room, JOB_ROOM_RECORD), 1024 * 1024));
  const program = readPlainFile(join(room, JOB_ROOM_PROGRAM_FILE), MAX_PROGRAM_BYTES);
  if (record?.program?.bytes !== program.length || record.program.sha256 !== sha256(program)) {
    throw new Error("the staged job room program does not match its record");
  }
  if (typeof record.codexPlanPaidJobs !== "boolean") throw new Error("the staged job room has no plan switch");
  assertPackagedPlanSwitch({ app, room: record.codexPlanPaidJobs });
}

/**
 * Stage the job room's program (and on a Mac vfkit) for a build. Returns what
 * was staged, or null for a build of a system that gets none.
 */
export function stageJobRoom({ projectRoot, resourcesDirectory, platform, arch, verify = verifyVendoredVfkit, appPlan, allowPlan }) {
  if (platform !== "darwin" && platform !== "linux" && platform !== "win32") return null;
  if (typeof resourcesDirectory !== "string" || !isAbsolute(resourcesDirectory)) {
    throw new Error("the resources directory must be an absolute path");
  }
  const roomArch = ROOM_ARCHES.get(arch);
  if (roomArch === undefined) throw new Error(`the job room is not built for ${platform}-${String(arch)}`);
  const rebuild = platform === "darwin" ? "npm run job-room:prepare" : "npm run build:job-room";
  const programPath = join(projectRoot, JOB_ROOM_PROGRAM);
  if (!existsSync(programPath)) {
    throw new Error(`no job room program at ${JOB_ROOM_PROGRAM}: run "${rebuild}"`);
  }
  const program = readPlainFile(programPath, MAX_PROGRAM_BYTES);
  const { planPaidJobs, ...pin } = carriedPin(projectRoot, program, roomArch, rebuild);
  // The switch both artifacts were compiled with, from their records (the app's: out/main/build-switches.json).
  assertPackagedPlanSwitch({ app: appPlan ?? appPlanPaidJobs(projectRoot), room: planPaidJobs, ...(allowPlan !== undefined && { allow: allowPlan }) });
  const destination = join(resourcesDirectory, JOB_ROOM_DIRECTORY);
  mkdirSync(destination, { recursive: true, mode: 0o755 });
  writeFileSync(join(destination, JOB_ROOM_PROGRAM_FILE), program, { mode: 0o644 });
  if (platform !== "darwin") {
    const record = { program: { sha256: sha256(program), bytes: program.length }, pin, codexPlanPaidJobs: planPaidJobs };
    writeFileSync(join(destination, JOB_ROOM_RECORD), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o644 });
    return { directory: destination, program: record.program.sha256, pin: roomArch, vfkit: null };
  }
  const vfkitPin = readVfkitPin(projectRoot);
  // The pinned build, byte for byte, signed by its team with the virtualization entitlement.
  const vfkit = verify({ projectRoot, pin: vfkitPin, platform });
  const staged = join(destination, JOB_ROOM_VFKIT_FILE);
  copyFileSync(vfkit.file, staged);
  chmodSync(staged, 0o755);
  copyFileSync(vfkit.license, join(destination, JOB_ROOM_VFKIT_LICENSE_FILE));
  chmodSync(join(destination, JOB_ROOM_VFKIT_LICENSE_FILE), 0o644);
  // Checked again where it now lies: a copy that is not the pinned build is not shipped.
  const copied = readPlainFile(staged, 256 * 1024 * 1024);
  if (copied.length !== vfkitPin.binary.bytes || sha256(copied) !== vfkitPin.binary.sha256) {
    throw new Error("the staged vfkit is not the pinned build");
  }
  const record = {
    program: { sha256: sha256(program), bytes: program.length },
    pin,
    codexPlanPaidJobs: planPaidJobs,
    vfkit: { version: vfkitPin.version, sha256: vfkitPin.binary.sha256, bytes: vfkitPin.binary.bytes, teamId: vfkitPin.binary.teamId, source: vfkitPin.binary.url },
  };
  writeFileSync(join(destination, JOB_ROOM_RECORD), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o644 });
  return { directory: destination, program: record.program.sha256, pin: roomArch, vfkit: vfkitPin.version };
}
