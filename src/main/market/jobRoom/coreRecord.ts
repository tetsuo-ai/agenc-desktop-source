/**
 * What the person's Core keeps of a paid job, and its removal.
 *
 * Core keeps everything about a session in the project folder it makes for
 * the session's project root, `<AGENC_HOME>/projects/<key>`: the
 * conversation (`sessions/<agent>/rollout-*.jsonl`), the databases that
 * mirror and log it, and its file history. It has no request that deletes
 * one session, and keeps a session for 30 days by default.
 *
 * A job's folder is made for that one job and holds the marker its settings
 * name as the only project root marker (`JOB_ROOT_MARKER`). Core looks for
 * markers from the session's folder up and takes the first it finds, so the
 * job's folder is its own project root whatever lies above it. Its key is
 * Core's own (`projectStorageKey`: the readable start of the folder's real
 * path and the SHA-256 of the whole path).
 *
 * That key is written down before Core hears of the job (`noteJob`), with
 * the agent and session as soon as Core names them (`noteAgent`). The job is
 * refused unless Core says it keeps the session there (`keptInOwnFolder`).
 * Only that exact folder is ever removed, after its key is checked again
 * against the whole path, and only once Core says every agent of the job is
 * gone (`settle`). A job whose program was cut off is settled the same way,
 * by its agents, when a later job starts (`settleEarlierJobs`).
 */

import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

/** The marker that makes a job's folder its own project root, named alone in the job's settings. */
export const JOB_ROOT_MARKER = ".agenc-job-root";

/** A job's folder by its real path: mkdtemp's six characters after the prefix, under /tmp (on a Mac /private/tmp). */
const JOB_FOLDER = /^\/(?:private\/)?tmp\/agenc-market-job-[A-Za-z0-9]{6}$/;
/** An agent's name as Core gives it (`conv-` and a base-36 number), and nothing that walks a path. */
const AGENT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
/** How often Core is asked whether an agent is gone after it was told to stop. */
const CONFIRM_TRIES = 10;

/** Core's key for a project folder (`projectStorageKey` in Core's runtime/src/utils/project-storage-key.ts). */
export function projectStorageKey(canonical: string): string {
  const digest = createHash("sha256").update(`posix\0${canonical}`).digest("hex");
  return `v2-${canonical.replace(/[^a-zA-Z0-9_-]/gu, "-").slice(0, 64)}-${digest}`;
}

export interface JobRecord {
  readonly version: 1;
  /** Core's home, by its real path. */
  readonly agencHome: string;
  /** The job's folder by its real path. */
  readonly folder: string;
  /** Core's key for that path: the only project folder this record may remove. */
  readonly key: string;
  /** The job program, while it runs. */
  readonly pid: number;
  readonly startedAt: string;
  /** Core's agent once made. Core names the session's folder after it. */
  readonly agentId?: string;
  /** Core's session of that agent. */
  readonly sessionId?: string;
}

/** Where job programs keep their records: beside the agents' job rooms, which the worker empties. */
export function recordsFolder(roomDir: string): string {
  return join(dirname(roomDir), ".core-records");
}

async function write(file: string, record: JobRecord): Promise<void> {
  const draft = `${file}.${process.pid}.tmp`;
  await writeFile(draft, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  await rename(draft, file);
}

/** Write a job down before Core hears of it. Returns its record and where it is kept. */
export async function noteJob(records: string, agencHome: string, folder: string): Promise<{ readonly file: string; readonly record: JobRecord }> {
  await mkdir(records, { recursive: true, mode: 0o700 });
  const canonical = realpathSync.native(folder);
  const record: JobRecord = {
    version: 1,
    agencHome: realpathSync.native(agencHome),
    folder: canonical,
    key: projectStorageKey(canonical),
    pid: process.pid,
    startedAt: new Date().toISOString(),
  };
  const file = join(records, `${basename(canonical)}.json`);
  await write(file, record);
  return { file, record };
}

/** Add Core's agent, and its session once known, to a job's record. */
export async function noteAgent(file: string, record: JobRecord, agentId: string, sessionId?: string): Promise<JobRecord> {
  const next: JobRecord = { ...record, agentId, ...(sessionId !== undefined ? { sessionId } : {}) };
  await write(file, next);
  return next;
}

/** The project folder a record may remove: its key, checked again against the whole path it was made from. */
function projectFolder(record: JobRecord): string | null {
  if (!JOB_FOLDER.test(record.folder) || projectStorageKey(record.folder) !== record.key) return null;
  return join(record.agencHome, "projects", record.key);
}

/** The conversation files Core names for an agent (`agent.logs`). */
export function rolloutPathsOf(logs: unknown): string[] {
  const sessions = (logs as { sessions?: unknown } | null)?.sessions;
  if (!Array.isArray(sessions)) return [];
  return sessions
    .map((session) => (session as { rolloutPath?: unknown } | null)?.rolloutPath)
    .filter((path): path is string => typeof path === "string" && path.length > 0);
}

/**
 * Whether Core keeps the job's session in the job's own project folder: every
 * conversation file it names for the agent is in that folder's
 * `sessions/<agent>`, and it names at least one. Core writes the file when it
 * attaches the session, before any request is sent.
 */
export function keptInOwnFolder(record: JobRecord, rolloutPaths: readonly string[]): boolean {
  const project = projectFolder(record);
  if (project === null || record.agentId === undefined || !AGENT_NAME.test(record.agentId) || rolloutPaths.length === 0) return false;
  let expected: string;
  try {
    expected = realpathSync.native(join(project, "sessions", record.agentId));
  } catch {
    return false;
  }
  return rolloutPaths.every((path) => {
    try {
      return realpathSync.native(dirname(resolve(path))) === expected;
    } catch {
      return false;
    }
  });
}

/** What a job program asks Core about a job's agent. */
export interface AgentCheck {
  /** Whether Core still runs the agent: "gone" once it is stopped or Core does not know it; null when Core could not say. */
  state(agentId: string): Promise<"running" | "gone" | null>;
  stop(agentId: string, sessionId: string | undefined): Promise<void>;
}

/** Stop an agent if Core still runs it, and say whether Core then says it is gone. */
async function stopped(agentId: string, sessionId: string | undefined, core: AgentCheck, gapMs: number): Promise<boolean> {
  let state = await core.state(agentId);
  if (state === "gone") return true;
  if (state === "running") await core.stop(agentId, sessionId).catch(() => {});
  for (let tries = 0; tries < CONFIRM_TRIES; tries += 1) {
    state = await core.state(agentId);
    if (state === "gone") return true;
    await new Promise((done) => setTimeout(done, gapMs));
  }
  return false;
}

/**
 * Settle a job: stop every agent of it that Core still runs (the one the
 * record names, and any with a session in the job's project folder, which
 * Core names after its agent), and once Core says each is gone, remove the
 * job's project folder in Core, the job's folder and the record. Returns
 * whether it was settled; when Core could not say, everything stays for a
 * later job to settle.
 */
export async function settle(file: string, record: JobRecord, core: AgentCheck, gapMs = 250): Promise<boolean> {
  const project = projectFolder(record);
  const agents = new Set<string>();
  if (record.agentId !== undefined && AGENT_NAME.test(record.agentId)) agents.add(record.agentId);
  if (project !== null) {
    for (const name of await readdir(join(project, "sessions")).catch(() => [] as string[])) {
      if (AGENT_NAME.test(name)) agents.add(name);
    }
  }
  for (const agent of agents) {
    if (!(await stopped(agent, agent === record.agentId ? record.sessionId : undefined, core, gapMs))) return false;
  }
  if (project !== null) await rm(project, { recursive: true, force: true });
  if (JOB_FOLDER.test(record.folder)) await rm(record.folder, { recursive: true, force: true });
  await rm(file, { force: true });
  return true;
}

function parse(text: string): JobRecord | null {
  try {
    const value = JSON.parse(text) as Partial<Record<keyof JobRecord, unknown>>;
    const ok = value.version === 1 && typeof value.agencHome === "string" && typeof value.folder === "string" &&
      typeof value.key === "string" && typeof value.pid === "number" && Number.isSafeInteger(value.pid) && value.pid > 0 &&
      typeof value.startedAt === "string" &&
      (value.agentId === undefined || typeof value.agentId === "string") &&
      (value.sessionId === undefined || typeof value.sessionId === "string");
    return ok ? (value as JobRecord) : null;
  } catch {
    return null;
  }
}

function running(pid: number): boolean {
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Settle the records of earlier jobs whose program is gone (`settle`). A job
 * whose program still runs, a record of another Core home and one that
 * cannot be read are left alone. Returns the jobs settled, by their folder.
 */
export async function settleEarlierJobs(records: string, agencHome: string, core: AgentCheck, gapMs = 250): Promise<string[]> {
  let names: string[];
  try {
    names = (await readdir(records)).filter((name) => name.endsWith(".json"));
  } catch {
    return [];
  }
  const home = realpathSync.native(agencHome);
  const settled: string[] = [];
  for (const name of names.sort()) {
    const file = join(records, name);
    const record = parse(await readFile(file, "utf8").catch(() => ""));
    if (record === null || record.agencHome !== home || running(record.pid)) continue;
    if (await settle(file, record, core, gapMs)) settled.push(basename(record.folder));
  }
  return settled;
}
