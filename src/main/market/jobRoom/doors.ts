/**
 * What an agent may use while it works for pay, beyond the room.
 *
 * The room alone lets an agent write, compute and send files back. Anything
 * more is a door the person opens for that agent, and each door does one
 * thing:
 *
 * - pictures: the agent may ask Core's picture tool for a picture, up to a
 *   number per job. The tool uses the person's AI account; the key stays in
 *   Core and never reaches the agent or the room. The picture is put in the
 *   room, where the agent can caption or crop it, and leaves with the
 *   delivery like any other file. Not offered for now (`PICTURES_OFFERED`).
 * - search: the agent may search the web, and only where the AI provider
 *   does the searching on its own servers. No request then leaves from this
 *   computer's address for anything a stranger asked for.
 *
 * There is no door to this computer's own network connection, and none to
 * the person's files, accounts or other tools.
 *
 * The app writes an agent's choice beside the agent's room; the job program
 * reads it when a job starts. A missing or odd file means every door shut.
 */

import { readFile } from "node:fs/promises";

export interface JobDoors {
  /** How many pictures a job may ask for. 0: the picture tool is not offered. */
  readonly pictures: number;
  /** Whether a job may search the web through the AI provider. */
  readonly search: boolean;
}

export const NO_DOORS: JobDoors = Object.freeze({ pictures: 0, search: false });
/** The most pictures a saved choice may name for one job. */
export const MAX_PICTURES_PER_JOB = 4;
/**
 * The most pictures a job may make for now: none. Core reads the person's
 * always-allow rules from each of their own settings files, and a session's
 * settings cannot take them away. A person who once told Core to always
 * allow its picture tool would let a job's pictures run without the count and
 * the checks the job program keeps (`mayRun` in job.ts), on the person's AI
 * account. So the tool is in no job's list (`jobTools`), whatever was chosen,
 * and the panel does not offer pictures, until Core keeps a job session's
 * permission rules apart from the person's.
 */
export const PICTURES_OFFERED = 0;
const MAX_DOORS_FILE_BYTES = 1024;

/** Where an agent's doors are kept: beside its room, not in it. */
export function doorsFile(roomDir: string): string {
  return `${roomDir}.doors.json`;
}

/** The doors a saved choice opens. Anything that is not exactly a choice opens none. */
export function parseDoors(text: string): JobDoors {
  if (text.length > MAX_DOORS_FILE_BYTES) return NO_DOORS;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return NO_DOORS;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return NO_DOORS;
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== "version" && key !== "pictures" && key !== "search") return NO_DOORS;
  }
  const { version, pictures, search } = record;
  if (version !== 1 || typeof search !== "boolean") return NO_DOORS;
  if (typeof pictures !== "number" || !Number.isInteger(pictures) || pictures < 0 || pictures > MAX_PICTURES_PER_JOB) {
    return NO_DOORS;
  }
  return { pictures, search };
}

export function doorsText(doors: JobDoors): string {
  const pictures = Number.isInteger(doors.pictures) ? Math.min(MAX_PICTURES_PER_JOB, Math.max(0, doors.pictures)) : 0;
  return `${JSON.stringify({ version: 1, pictures, search: doors.search === true })}\n`;
}

export async function readDoors(roomDir: string): Promise<JobDoors> {
  try {
    return parseDoors(await readFile(doorsFile(roomDir), "utf8"));
  } catch {
    return NO_DOORS;
  }
}
