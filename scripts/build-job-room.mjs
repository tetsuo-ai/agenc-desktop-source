// Builds the job room program into one file, vendor/agenc-job-room.mjs.
//
// The wallet service starts it with plain Node for every paid job (see
// src/main/market/marketBoot.ts). Like vendor/agenc-wallet-service.mjs it is
// a build product: the app's own process never loads it.
//
// It carries the system files it trusts from the build: the pins in
// packaging/job-room/<arch>/manifest.json (src/main/market/jobRoom/pins.ts),
// one for each kind of computer it is built for. A pin that is missing stops
// the build, naming it: a program without its pin could never run a room.
// Beside the program it writes what it carries (vendor/agenc-job-room.json),
// which packaging checks before it ships the program (scripts/stage-job-room.mjs).
//
//   node scripts/build-job-room.mjs [--arch aarch64|x86_64]... [--out <file>]
//       --arch   the kinds of computer to build for (default: both)
//       --out    where to write the program (default vendor/agenc-job-room.mjs)

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { planDefine, planPaidJobsOn } from "./plan-paid-jobs.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The kinds of computer a job room is built for, as the system files' lists name them. */
export const ROOM_ARCHES = Object.freeze(["aarch64", "x86_64"]);
export const PROGRAM = "vendor/agenc-job-room.mjs";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Where a kind of computer's pin is kept. */
export function pinFile(projectRoot, arch) {
  return path.join(projectRoot, "packaging", "job-room", arch, "manifest.json");
}

/** What the program carries beside it: `<program without .mjs>.json`. */
export function recordFile(program) {
  return program.replace(/\.mjs$/, "") + ".json";
}

/** The trust fields of one pin, or why it is not one. Only these are embedded. */
export function pinFrom(value, arch) {
  const file = (entry, what) => {
    if (
      entry === null || typeof entry !== "object" ||
      typeof entry.file !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(entry.file) ||
      !Number.isSafeInteger(entry.bytes) || entry.bytes <= 0 ||
      typeof entry.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(entry.sha256)
    ) {
      throw new Error(`packaging/job-room/${arch}/manifest.json does not describe the ${what}`);
    }
    return { file: entry.file, bytes: entry.bytes, sha256: entry.sha256 };
  };
  if (value === null || typeof value !== "object" || value.arch !== arch || !Number.isSafeInteger(value.version)) {
    throw new Error(`packaging/job-room/${arch}/manifest.json is not a list of system files for ${arch}`);
  }
  return { version: value.version, arch, kernel: file(value.kernel, "kernel"), rootfs: file(value.rootfs, "system image") };
}

/**
 * The pins for `arches`, each with the checksum of the file it came from.
 * Every one that is missing is named before anything is built.
 */
export function readPins(projectRoot = root, arches = ROOM_ARCHES) {
  const missing = arches.filter((arch) => !existsSync(pinFile(projectRoot, arch)));
  if (missing.length > 0) {
    throw new Error(`no pin for ${missing.map((arch) => `${arch} (packaging/job-room/${arch}/manifest.json)`).join(" and ")}: the program would trust no system files there`);
  }
  const pins = {};
  const sources = {};
  for (const arch of arches) {
    const bytes = readFileSync(pinFile(projectRoot, arch));
    pins[arch] = pinFrom(JSON.parse(bytes.toString("utf8")), arch);
    sources[arch] = sha256(bytes);
  }
  return { pins, sources };
}

/**
 * What a built program carries, as its record says it: its bytes, for each pin the file it came from, and whether it
 * was compiled with the ChatGPT plan on for paid jobs (`codexPlanPaidJobs`), which packaging checks
 * (scripts/stage-job-room.mjs, scripts/plan-paid-jobs.mjs) instead of the environment it runs in. Only `true` records
 * the plan on: a record that was not told says off, which a release refuses.
 */
export function programRecord(program, pins, sources, planPaidJobs) {
  return {
    schemaVersion: 1,
    codexPlanPaidJobs: planPaidJobs === true,
    program: { sha256: sha256(program), bytes: program.length },
    pins: Object.fromEntries(
      Object.keys(pins).map((arch) => [arch, { manifestSha256: sources[arch], kernelSha256: pins[arch].kernel.sha256, rootfsSha256: pins[arch].rootfs.sha256 }]),
    ),
  };
}

/**
 * Build the program with its pins, and write what it carries beside it. The record describes the bytes this build made,
 * as esbuild hands them back, and those same bytes are what it writes: never a file another build wrote meanwhile.
 * `build` is esbuild's (tests give their own).
 */
export async function buildJobRoom({ projectRoot = root, arches = ROOM_ARCHES, outfile = path.join(projectRoot, PROGRAM), build = null } = {}) {
  for (const arch of arches) {
    if (!ROOM_ARCHES.includes(arch)) throw new Error(`${arch} is not a kind of computer the job room is built for`);
  }
  const { pins, sources } = readPins(projectRoot, arches);
  // One reading of the switch for both what the program compiles in and what its record says.
  const planPaidJobs = planPaidJobsOn();
  const esbuild = build ?? (await import("esbuild")).build;
  const result = await esbuild({
    entryPoints: [path.join(projectRoot, "src", "main", "market", "jobRoom", "main.ts")],
    outfile,
    write: false,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    legalComments: "none",
    logLevel: "warning",
    // The ChatGPT plan's switch (scripts/plan-paid-jobs.mjs): on, unless a throwaway test build sets AGENC_CODEX_PLAN_PAID_JOBS=0.
    define: { __JOB_ROOM_PINS__: JSON.stringify(pins), ...planDefine(planPaidJobs) },
    // Bundled CommonJS dependencies expect `require` to exist.
    banner: { js: 'import { createRequire as __jobRoomRequire } from "node:module"; const require = __jobRoomRequire(import.meta.url);' },
  });
  const outputs = result.outputFiles ?? [];
  if (outputs.length !== 1) throw new Error(`esbuild made ${outputs.length} files for the job room program, not one`);
  const program = Buffer.from(outputs[0].contents);
  const record = programRecord(program, pins, sources, planPaidJobs);
  // esbuild writes nothing itself (write: false), so it no longer makes the folder: a fresh checkout has no vendor/.
  mkdirSync(path.dirname(outfile), { recursive: true });
  writeFileSync(outfile, program);
  mkdirSync(path.dirname(recordFile(outfile)), { recursive: true });
  writeFileSync(recordFile(outfile), `${JSON.stringify(record, null, 2)}\n`);
  return { outfile, record };
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const arches = args.flatMap((arg, index) => (arg === "--arch" && args[index + 1] !== undefined ? [args[index + 1]] : []));
  const out = args.indexOf("--out");
  try {
    const { outfile, record } = await buildJobRoom({
      arches: arches.length > 0 ? arches : ROOM_ARCHES,
      ...(out !== -1 && args[out + 1] !== undefined ? { outfile: path.resolve(args[out + 1]) } : {}),
    });
    process.stdout.write(
      `build-job-room: wrote ${path.relative(root, outfile) || outfile} (${(statSync(outfile).size / 1024).toFixed(0)} KiB), ` +
        `trusting the system files pinned for ${Object.keys(record.pins).join(" and ")}\n`,
    );
  } catch (error) {
    process.stderr.write(`build-job-room: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
