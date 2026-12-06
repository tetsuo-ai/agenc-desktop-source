import { servicePidFile } from "../../vendor/agenc-wallet/service-lock.js";
import { randomUUID } from "node:crypto";
import { linkSync, lstatSync, mkdirSync, readdirSync, renameSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const HANDOVER_WORDS = {
  restoreConsent: "Open Market to review the restored work and approve this device.",
  checking: "Checking Market for paid jobs.",
  working: "Waiting for a paid job to finish.",
  decision: "A paid job needs your decision. Open Market to submit it or give it back.",
  submitting: "Submitting the paid job.",
  releasing: "Giving back the paid job.",
  correcting: "The agent is correcting the paid job.",
  sending: "Waiting for the network to confirm a paid job.",
  refund: "Waiting for a job claim to be given back.",
  unknown: "Market could not confirm whether a paid job is open.",
  offlineJob: "Open Market on mainnet to finish the saved job. Then try the update again.",
  offline: "Open Market on mainnet to check saved jobs. Then try the update again.",
  older: "Waiting for the previous wallet to finish its paid jobs.",
  probing: "The wallet check did not finish. Desktop will retry.",
  unsupported: "The bundled wallet lacks update-status. Install a Desktop build with an updated wallet.",
  stopping: "Waiting for the wallet to stop.",
} as const;

export type ClaimStatus = "restoreConsent" | "idle" | "older" | "working" | "decision" | "sending" | "refund" | "submitting" | "releasing" | "correcting" | "unknown";

/** The wallet publishes each new claim before checking for this file. It clears a
 * claim only after the terminal journal write. A crashed Desktop's PID stops holding it. */
export function holdNewClaims(data: string): () => void {
  const dir = join(data, "update-handover");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `hold-${process.pid}-${randomUUID()}`);
  writeFileSync(file, "", { mode: 0o600 });
  return () => rmSync(file, { force: true });
}

/** The first Desktop to acquire this profile's single-instance lock owns all future holds. */
export function clearPreviousHolds(data: string): void {
  const dir = join(data, "update-handover");
  const names = readdirSyncOrMissing(dir);
  for (const name of names) {
    if (/^hold-[1-9]\d*-[a-zA-Z0-9-]+$/.test(name)) rmSync(join(dir, name), { force: true });
  }
}

function readdirSyncOrMissing(dir: string): string[] {
  try { return readdirSync(dir); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function jobStatus(dir: string): ClaimStatus {
  const jobs = join(dir, "jobs");
  const states: string[] = [];
  for (const file of readdirSync(jobs)) {
    try { states.push(readFileSync(join(jobs, file), "utf8")); }
    catch (error) {
      // A claim finished between the directory read and the file read.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  if (states.length === 0) return "idle";
  for (const status of ["restoreConsent", "decision", "submitting", "releasing", "correcting", "sending", "refund", "working"] as const) {
    if (states.includes(status)) return status;
  }
  return "unknown";
}

export function onlySavedDecisions(data: string): boolean {
  const jobs = join(data, "update-handover", "jobs");
  return readdirSync(jobs).every(file => ["decision", "restoreConsent"].includes(readFileSync(join(jobs, file), "ascii")));
}

/** The service releases its lock only after its workers have stopped. */
export function liveService(data: string): number | null {
  try {
    const pid = Number(readFileSync(servicePidFile(data), "ascii"));
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("Unreadable wallet process.");
    process.kill(pid, 0);
    return pid;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return null;
    // A lock directory without its PID may still be acquiring ownership.
    if (code === "ENOENT" && !lstatSync(join(data, "service.lock"), { throwIfNoEntry: false })) return null;
    throw error;
  }
}

/** A stopped process can still owe a delivery on its next start. */
export function inactiveClaims(data: string): ClaimStatus | "offline" {
  try {
    if (liveService(data) !== null) return "unknown";
  } catch { return "unknown"; }
  try {
    // A previous wallet or a backup may have replaced a journal since the last run.
    // Only the wallet's offline reader interprets worker journals.
    if (readdirSyncOrMissing(join(data, "earn")).some(name => name.startsWith("agent_"))) return "offline";
    // Only trust a fully seeded generation. An interrupted migration can leave an empty jobs directory.
    lstatSync(join(data, "update-handover", "owner"));
    return jobStatus(join(data, "update-handover"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return "unknown";
    return "idle";
  }
}

/** Keep an already dispatched stop fenced even if its Desktop dies. A new service gets a new inode. */
export function retireWallet(data: string, generation: string): () => void {
  const dir = join(data, "update-handover");
  const file = join(dir, "retiring-" + generation);
  let created = false;
  try { linkSync(join(dir, "owner"), file); created = true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const undo = () => { if (created) rmSync(file, { force: true }); };
  try {
    const target = lstatSync(file, { bigint: true });
    const final = paidClaims(data);
    if (target.dev + "-" + target.ino !== generation || final.generation !== generation || final.status !== "idle") {
      throw new Error("Wallet changed before stop.");
    }
  } catch (error) { undo(); throw error; }
  return undo;
}

export function paidClaims(data: string): { status: ClaimStatus; pid?: number; generation?: string; retiring?: boolean } {
  const dir = join(data, "update-handover");
  try {
    const owner = lstatSync(join(dir, "owner"), { bigint: true });
    const current = () => {
      const service = lstatSync(servicePidFile(data), { bigint: true });
      return owner.isFile() && service.isFile() && service.ino !== 0n && service.ino === owner.ino && service.dev === owner.dev;
    };
    if (!current()) return { status: "older" };
    const pid = Number(readFileSync(join(dir, "owner"), "ascii"));
    if (!Number.isSafeInteger(pid) || pid <= 0) return { status: "unknown" };
    let status: ClaimStatus;
    try { status = jobStatus(dir); } catch { status = "unknown"; }
    const generation = owner.dev + "-" + owner.ino;
    const retiring = lstatSync(join(dir, "retiring-" + generation), { throwIfNoEntry: false }) !== undefined;
    return current() ? { status, pid, generation, retiring } : { status: "unknown" };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "older" };
  }
  return { status: "unknown" };
}

export function serviceGeneration(data: string): { pid: number; generation: string } | null {
  const pid = liveService(data);
  if (!pid) return null;
  const st = lstatSync(servicePidFile(data), { bigint: true });
  return { pid, generation: st.dev + "-" + st.ino };
}

interface Registration {
  suffix: string;
  retiring?: { pid: number; generation: string; next: string };
  abandoned?: string;
}

export function registration(data: string): Registration {
  try {
    const row: Registration = JSON.parse(readFileSync(join(data, "update-handover", "registration.json"), "utf8"));
    const suffix = (s: unknown) => s === "" || (typeof s === "string" && /^-[a-f0-9-]{36}$/.test(s));
    if (!suffix(row.suffix) || (row.abandoned !== undefined && !suffix(row.abandoned)) ||
        (row.retiring && (!suffix(row.retiring.next) || !row.retiring.next || !/^\d+-\d+$/.test(row.retiring.generation) ||
        !Number.isSafeInteger(row.retiring.pid) || row.retiring.pid < 1))) throw new Error("Unreadable wallet registration.");
    return row;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { suffix: "" };
    throw error;
  }
}

function saveRegistration(data: string, row: Registration): void {
  const file = join(data, "update-handover", "registration.json");
  writeFileSync(file + ".next", JSON.stringify(row), { mode: 0o600, flush: true });
  renameSync(file + ".next", file);
}

export function retiringRegistration(data: string, pid: number, generation: string): void {
  const row = registration(data);
  if (row.retiring?.generation === generation && row.retiring.pid === pid) return;
  saveRegistration(data, { suffix: row.suffix, retiring: { pid, generation, next: "-" + randomUUID() } });
}

/** Leave the exited registration alone. Even a later stop by name could reach a successor. */
export function rotateEmptyRegistration(data: string, expectedSuffix: string): void {
  const prior = registration(data);
  if (prior.retiring || prior.suffix !== expectedSuffix) throw new Error("The wallet registration changed.");
  mkdirSync(join(data, "update-handover"), { recursive: true, mode: 0o700 });
  saveRegistration(data, { suffix: "-" + randomUUID(), abandoned: prior.suffix });
}

/** Only collect a manager registration after its paid process exited. Its name is never reused. */
export function rotateRegistration(data: string): void {
  const row = registration(data);
  if (row.retiring && liveService(data) === null)
    saveRegistration(data, { suffix: row.retiring.next, abandoned: row.suffix });
}

export function collectedRegistration(data: string, suffix: string): void {
  const row = registration(data);
  if (row.abandoned === suffix) { delete row.abandoned; saveRegistration(data, row); }
}

export function cancelRegistration(data: string, generation: string): void {
  const row = registration(data);
  if (row.retiring?.generation === generation) saveRegistration(data, { suffix: row.suffix });
}
