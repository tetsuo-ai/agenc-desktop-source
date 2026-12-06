/**
 * The check the wallet runs before it claims a paid job (agenc-protocol
 * #359, `earn.executor.readiness`).
 *
 * The wallet runs it before every fresh claim, before the claim is written
 * down or sent. A job program in "sandboxed" mode without one takes no job at
 * all, and one that fails or runs out of time leaves the job unclaimed, to be
 * looked at again later. So a computer that cannot do the work right now
 * never claims it, and never puts the claim deposit at risk.
 *
 * With a job room it is the room's own self-test (`self-test` in
 * jobRoom/main.ts, `roomSelfTest` in jobRoom/probe.ts), the same one every job
 * runs before it starts. It checks the room's system files against their
 * fingerprints, boots the room, and proves that a command in it cannot reach
 * anything outside. It exits 0 only when every check passed, and the room
 * used for the test is removed after it.
 *
 * Without one (practice money, and this wallet's own agents' jobs) it checks
 * what that way of running needs: Core's program, and the folder each job is
 * done in.
 *
 * Only this computer's own paths go in. The wallet runs exactly these
 * arguments: it adds no prompt, and nothing a buyer or a job wrote ever
 * reaches them. It fills in its placeholders (`{agent}` and the like), and
 * refuses to start at all when one names the prompt, so a path that holds one
 * gets no check: the agent then takes no job, and the wallet still starts.
 */

import { abandonedJobRoom } from "./jobRoom/jobOwner.js";
import { PAID_AGENT_FILE, ROOM_AGENT_ONLY } from "./paidAgent.js";
import { lstatSync, readdirSync, rmSync } from "node:fs";
import { isAbsolute, join } from "node:path";

/** The private folder the check without a room makes and removes in the jobs' folder. */
const READY_PROBE_PREFIX = ".ready-";

export interface EarnReadiness {
  readonly argv: readonly string[];
  readonly timeoutMs: number;
}

/**
 * How long the check may take: the most the wallet allows (120 seconds).
 * The room's self-test reads its whole system image to check it, then boots
 * the room for two rounds of checks, each allowed 30 seconds plus 20 for the
 * machine to start and stop. On a cold first boot, with nothing of the image
 * in memory yet, that is slow, and a check cut short is a job not taken.
 */
export const EARN_READINESS_TIMEOUT_MS = 120_000;

/** What the wallet fills in, or refuses, wherever it finds it in the check. */
const WALLET_PLACEHOLDER = /\{(?:agent|outbox|files|pay|prompt)\}/;

/**
 * The check without a job room, run with plain Node: Core's program is a file
 * this user may run, and a private folder for a job can really be made in the
 * jobs' folder and removed again, as each job's own is. Its arguments are
 * that folder and Core's program, both absolute.
 */
export const NO_ROOM_READY_SCRIPT = [
  '"use strict";',
  'const fs = require("node:fs");',
  'const path = require("node:path");',
  "const [rooms, agenc] = process.argv.slice(1);",
  "if (process.argv.length !== 3 || !rooms || !path.isAbsolute(rooms) || !agenc || !path.isAbsolute(agenc)) process.exit(70);",
  `if (fs.existsSync(path.join(rooms, ${JSON.stringify(PAID_AGENT_FILE)}))) process.exit(78);`,
  "try {",
  "  fs.accessSync(agenc, fs.constants.X_OK);",
  "  if (!fs.statSync(agenc).isFile()) process.exit(1);",
  "  fs.mkdirSync(rooms, { recursive: true, mode: 0o700 });",
  `  const probe = fs.mkdtempSync(path.join(rooms, "${READY_PROBE_PREFIX}"));`,
  "  fs.rmSync(probe, { recursive: true, force: true });",
  "} catch {",
  "  process.exit(1);",
  "}",
  "process.exit(0);",
].join("\n");

/**
 * What a check that was stopped part way can leave in the jobs' folder: the
 * room's self-test makes `selftest-<hex>` there (with the work disk of its
 * room), the check without a room `.ready-<random>`. The wallet's worker
 * kills a check that runs out of time, so neither can clean up after itself.
 */
const LEFT_BY_A_CHECK = new RegExp(`^(?:selftest-[0-9a-f]{12}|\\${READY_PROBE_PREFIX}[A-Za-z0-9]{6})$`);

/** A check runs for two minutes at most; what one left is reclaimed once it is this old. */
export const ABANDONED_CHECK_MS = 15 * 60_000;

/**
 * Remove what checks stopped part way left in the jobs' folder, as earning
 * starts. Only what a check makes, by its name, and only once no check could
 * still be using it. Never throws.
 */
export function reclaimAbandonedChecks(roomsDir: string, now: number = Date.now()): string[] {
  const reclaimed: string[] = [];
  if (!isAbsolute(roomsDir)) return reclaimed;
  let names: string[];
  try {
    names = readdirSync(roomsDir);
  } catch {
    return reclaimed;
  }
  for (const name of names) {
    if (!name.includes("-run-") && !LEFT_BY_A_CHECK.test(name)) continue;
    const path = join(roomsDir, name);
    try {
      const info = lstatSync(path);
      if (!info.isDirectory()) continue;
      if (!abandonedJobRoom(name, info.mtimeMs, now, path) &&
          (!LEFT_BY_A_CHECK.test(name) || now - info.mtimeMs < ABANDONED_CHECK_MS)) continue;
      rmSync(path, { recursive: true, force: true });
      reclaimed.push(name);
    } catch {
      // Gone already, or not ours to remove.
    }
  }
  return reclaimed;
}

/**
 * The check for one way of running jobs, or null when there can be none.
 * `roomsDir` is where each agent's job folder is made (`marketJobRoomsDir`);
 * the room's self-test makes its own throwaway folder in it, as a job does.
 */
export function earnReadiness(options: {
  /** The Node that runs the job program. */
  readonly node: string;
  readonly roomsDir: string;
  /** The job room, when jobs run in one. */
  readonly room: { readonly program: string; readonly assetsDir: string } | null;
  /** Core's program, which does a job without a room. */
  readonly agencCommand: string;
}): EarnReadiness | null {
  const { node, roomsDir, room, agencCommand } = options;
  const argv = room !== null
    ? [node, room.program, "self-test", room.assetsDir, roomsDir, agencCommand]
    : [node, "-e", NO_ROOM_READY_SCRIPT, roomsDir, agencCommand];
  const paths = room !== null ? [node, room.program, room.assetsDir, roomsDir] : [node, roomsDir, agencCommand];
  if (room && agencCommand !== ROOM_AGENT_ONLY && !isAbsolute(agencCommand)) return null;
  if (!paths.every((path) => path.length > 0 && isAbsolute(path))) return null;
  if (argv.some((part) => WALLET_PLACEHOLDER.test(part))) return null;
  return { argv, timeoutMs: EARN_READINESS_TIMEOUT_MS };
}
