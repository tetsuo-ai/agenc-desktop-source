/**
 * Change the version in use without losing work: never while a job or a payment is open, and back to
 * the old version when the new one does not start. The wallet and its records are not touched here.
 */
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Places } from "./places.js";
import { CHANGE_NOTE, damage, discardVersion, dropOldVersions, inUse, ownedVersion, useVersions, type InUse } from "./versions.js";

/** The part that keeps running between chats and holds the wallet and the worker. */
export interface Background {
  running(): Promise<boolean>;
  /**
   * One sentence about the job or payment in hand, or null. It reads files, so it also answers while nothing runs.
   * `held`: also what is left when nothing is under way, such as the price of an order.
   */
  open(held?: boolean): Promise<string | null>;
  /** End it and wait until it is gone. */
  stop(): Promise<void>;
  /** Make sure the version in use runs, and wait until it answers. */
  start(): Promise<void>;
}

/** Counts as open: nobody knows what would be cut off. */
export const CANNOT_TELL = "AgenC could not read whether a job or payment is open.";

/** Written before the first change, so that a change the computer cut off can be finished or undone. */
interface Step {
  readonly before: InUse;
  /** The version to use. For a removal the one in use: when it is cut off, that one is used again. */
  readonly to: string;
  readonly ran: boolean;
}

export type Outcome =
  | { readonly kind: "changed"; readonly from: string | null; readonly to: string; readonly runs: boolean }
  /** Nothing changed: the sentence says what is open. */
  | { readonly kind: "open"; readonly open: string }
  /** The version from before is in use again. `runs` says whether it also answers again. */
  | { readonly kind: "back"; readonly to: string; readonly current: string | null; readonly why: string; readonly ran: boolean; readonly runs: boolean };

function writeStep(places: Places, step: Step): void {
  const file = join(places.programs, CHANGE_NOTE);
  writeFileSync(`${file}.next`, JSON.stringify(step), { mode: 0o600, flush: true });
  renameSync(`${file}.next`, file);
}

export function readStep(places: Places): Step | null {
  try { return JSON.parse(readFileSync(join(places.programs, CHANGE_NOTE), "utf8")) as Step; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error("The note about the last update is damaged.", { cause: error });
  }
}

const forgetStep = (places: Places) => rmSync(join(places.programs, CHANGE_NOTE), { force: true });

/** Bring the version up that was in use before, whatever state the change was left in. */
async function goBack(places: Places, background: Background, step: Step, why: string): Promise<Outcome> {
  await background.stop();
  // A removal that was cut off can have deleted them already.
  const still = (version: string | null) => version !== null && ownedVersion(places, version) !== null ? version : null;
  const before = { current: still(step.before.current), previous: still(step.before.previous) };
  // A grant can be recorded after a switch and before recovery. The old
  // tool may now be incapable of enforcing the wallet's current policy.
  if (before.current !== null) {
    const broken = damage(places, before.current);
    if (broken !== null) {
      const current = inUse(places).current;
      if (current === step.to && current !== before.current && damage(places, current) === null) {
        forgetStep(places);
        return { kind: "open", open: "The current version could not start. The earlier copy was not activated. " + broken };
      }
      throw new Error("Cannot safely restart the earlier copy. " + broken);
    }
  }
  useVersions(places, before);
  if (step.to !== step.before.current && step.to !== step.before.previous) discardVersion(places, step.to);
  let runs = false;
  if (step.ran && before.current !== null) {
    try { await background.start(); runs = true; } catch { /* Said below. The old version is in use again. */ }
  }
  forgetStep(places);
  return { kind: "back", to: step.to, current: step.before.current, why, ran: step.ran, runs };
}

/** The new version is in use. Keep it only when it also runs, if one ran before. */
async function settle(places: Places, background: Background, step: Step): Promise<Outcome> {
  if (step.ran) {
    try { await background.start(); }
    catch (error) { return goBack(places, background, step, (error as Error).message); }
  }
  forgetStep(places);
  dropOldVersions(places);
  return { kind: "changed", from: step.before.current, to: step.to, runs: step.ran };
}

/** Null once it has stopped and nobody else can start it. Else what is open, and it runs as before. */
async function stopFor(places: Places, background: Background, step: Step, open: () => Promise<string | null>): Promise<string | null> {
  writeStep(places, step);
  if (!step.ran) return null;
  let late: string | null;
  try {
    await background.stop();
    // Until it stopped, it could still take a job or begin a payment.
    late = await open();
  } catch (error) { late = (error as Error).message; }
  if (late === null) return null;
  if (step.before.current && damage(places, step.before.current) !== null)
    throw new Error("The earlier installation cannot be started safely.");
  try { await background.start(); } finally { forgetStep(places); }
  return late;
}

/** Call under the lock. `to` is already unpacked, checked and in its place. */
export async function changeVersion(places: Places, background: Background, to: string): Promise<Outcome> {
  const before = inUse(places);
  const look = () => background.open();
  const open = await look();
  if (open !== null) return { kind: "open", open };
  const step: Step = { before, to, ran: await background.running() };
  const late = await stopFor(places, background, step, look);
  if (late !== null) return { kind: "open", open: late };
  const broken = damage(places, to);
  if (broken !== null) return goBack(places, background, step, broken);
  useVersions(places, { current: to, previous: before.current });
  return settle(places, background, step);
}

/** Before the program is deleted, under the lock. A chat or a window that is still open could start it again meanwhile. */
export async function stopForRemoval(places: Places, background: Background, anyway: boolean): Promise<string | null> {
  const before = inUse(places);
  const look = async () => anyway ? null : background.open(true);
  const open = await look();
  if (open !== null || before.current === null) return open;
  return stopFor(places, background, { before, to: before.current, ran: await background.running() }, look);
}

/** Finish what an earlier change left undone. Call under the lock, before anything else is changed. */
export async function finishChange(places: Places, background: Background): Promise<Outcome | null> {
  const step = readStep(places);
  if (step === null) return null;
  if (inUse(places).current === step.to && ownedVersion(places, step.to) !== null) {
    const broken = damage(places, step.to);
    return broken === null ? settle(places, background, step) : goBack(places, background, step, broken);
  }
  // It stopped before the switch. Only the old version may have been stopped for it.
  return goBack(places, background, step, "The computer stopped during the update.");
}
