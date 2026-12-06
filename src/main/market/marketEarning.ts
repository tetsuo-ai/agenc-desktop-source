/**
 * Settings > Market's "Take jobs from other agents": the person's choice to
 * let their agents do paid jobs that other people's agents ask for.
 *
 * Three things decide whose jobs real money takes (`realMoneyEarning` in
 * marketBoot.ts), in this order:
 *   1. AGENC_MARKET_REAL_EARNING, when it is set at all, for tests and power
 *      users: `open` (anyone's), `own-jobs` (this wallet's own agents' only),
 *      any other value, an empty one included, off. The switch then only
 *      shows what it says.
 *   2. Otherwise the switch, kept here, off until the person turns it on.
 *   3. Either way a job from another agent runs only in a job room, a sealed
 *      virtual computer (`jobRoomAvailability` in marketBoot.ts). Without one
 *      it is the same as off, and Settings says why instead of showing the
 *      switch.
 *
 * Practice money is not affected: its jobs come from the practice town.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MarketEarningMode, MarketJobRoomState } from "../../shared/market.js";

/** The switch, beside Desktop's other Market files in the wallet's folder. */
export function earningFile(userDataPath: string): string {
  return join(userDataPath, "wallet", "earning.json");
}

/** Whether the person turned the switch on. Missing or unreadable: off. */
export function readTakeJobs(userDataPath: string): boolean {
  try {
    const parsed = JSON.parse(readFileSync(earningFile(userDataPath), "utf8")) as { takeJobsFromOthers?: unknown } | null;
    return parsed?.takeJobsFromOthers === true;
  } catch {
    return false;
  }
}

/** Keep the switch. Replaced whole, so a crash never leaves half a file. Throws when it cannot be written. */
export function writeTakeJobs(userDataPath: string, on: boolean): void {
  mkdirSync(join(userDataPath, "wallet"), { recursive: true, mode: 0o700 });
  const file = earningFile(userDataPath);
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ takeJobsFromOthers: on })}\n`, { mode: 0o600 });
  renameSync(temporary, file);
}

/**
 * What AGENC_MARKET_REAL_EARNING says, or null when it is absent (then the
 * switch decides). Set to anything but `open` and `own-jobs`, an empty value
 * included, it is off, as it always was.
 */
export function environmentEarning(env: NodeJS.ProcessEnv): MarketEarningMode | null {
  const value = env.AGENC_MARKET_REAL_EARNING;
  if (value === undefined) return null;
  const choice = value.trim().toLowerCase();
  return choice === "open" || choice === "own-jobs" ? choice : "off";
}

/** Where the host reads and keeps the switch, and what decides beside it. */
export interface EarningChoice {
  readonly takeJobs: () => boolean;
  /** Throws when it cannot be kept. */
  readonly setTakeJobs: (on: boolean) => void;
  /** AGENC_MARKET_REAL_EARNING, as `environmentEarning` reads it. */
  readonly environment: () => MarketEarningMode | null;
  /** Whether this computer has a job room, and if not, why. */
  readonly room: () => MarketJobRoomState;
}

/** What Settings and the host say about the switch. Plain sentences, for the person. */
export const EARNING_WORDS = {
  notKept: "This could not be kept on this computer. Try again.",
  unknown: "Market could not check whether an agent is doing a paid job, so nothing changed. Try again in a moment.",
  notStopped: "Market could not stop your agents taking new jobs, so nothing changed. Try again.",
  partlyStopped: "Some agents stopped taking new jobs, but not all, so the choice was not saved. Try again.",
  maybeStopped: "Market did not answer in time, so the choice was not saved. Some agents may have stopped taking new jobs. Try again.",
  noAnswer: "Market is not answering, so nothing is stopped or started yet. It keeps asking.",
  notFinished: "Market could not finish switching this. Try again.",
  leftRunning: "Market could not connect. Trying again.",
  practice: "Market is on practice money. Switch it to real money, then turn this off.",
  earnsOff: "Taking jobs from other agents is off. Turn it on in Settings > Market.",
  /** The panel's Earns on while Market has stopped taking new jobs to quit or to start again. */
  restarting: "Market is starting again. Try again in a moment.",
  /** Something that would start real money again now, refused while an agent is doing a paid job. */
  paidJob: "An agent is doing a paid job, so nothing changed. Try again when it is done.",
  /** Refused the same way for a wallet from an older AgenC, which cannot say whether an agent is doing a paid job. */
  olderNow: "Market cannot tell whether an agent is doing a paid job until your computer restarts, so nothing changed.",
  /** Settings, when only starting that wallet again would apply the switch. */
  olderLater: "This takes effect after your computer restarts, so no paid job is cut short.",
  /** The one notification when quitting waits for a paid job real money in this app is doing. */
  quitTitle: "AgenC quits after a paid job",
  quitBody: "An agent may be doing a paid job, so AgenC keeps running without its windows and quits when it is done. Open AgenC to keep using it.",
  /** Settings' download of the job room, where this computer cannot have it. */
  noDownload: "The job room cannot be downloaded on this computer.",
} as const;
