/**
 * What Core kept of a job, and its removal: only the job's own project
 * folder, by its exact key checked against the whole path, and only once
 * Core says every agent of the job is gone.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { JOB_PROJECT_PREFIX } from "../marketRooms.js";
import {
  keptInOwnFolder,
  noteAgent,
  noteJob,
  projectStorageKey,
  recordsFolder,
  rolloutPathsOf,
  settle,
  settleEarlierJobs,
  type AgentCheck,
  type JobRecord,
} from "./coreRecord.js";

const made: string[] = [];
function folder(prefix: string): string {
  const dir = realpathSync(mkdtempSync(prefix));
  made.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A Core home with a project folder for a path, holding a session the way Core lays one out. */
function project(home: string, path: string, agent = "conv-test1"): string {
  const dir = join(home, "projects", projectStorageKey(path));
  mkdirSync(join(dir, "sessions", agent), { recursive: true });
  writeFileSync(join(dir, "sessions", agent, `rollout-2026-11-23T00-00-00-000Z-${agent}.jsonl`), "{}\n");
  writeFileSync(join(dir, "agenc-state_1.sqlite"), "");
  return dir;
}

/** Core as a job program sees it: which agents still run, and what was stopped. */
function fakeCore(runningAgents: Iterable<string>, options: { readonly stops?: boolean; readonly says?: boolean } = {}) {
  const runningNow = new Set(runningAgents);
  const stops: string[] = [];
  const core: AgentCheck = {
    async state(agentId) {
      if (options.says === false) return null;
      return runningNow.has(agentId) ? "running" : "gone";
    },
    async stop(agentId) {
      stops.push(agentId);
      if (options.stops !== false) runningNow.delete(agentId);
    },
  };
  return { core, stops };
}

/** A process that has ended, so its id names no running job program. */
function endedPid(): number {
  const run = spawnSync(process.execPath, ["-e", ""]);
  return run.pid!;
}

describe("Core's key for a project folder", () => {
  it("is Core's own, as Core 0.19.38 named two folders", () => {
    const base = "/private/var/folders/gd/mvb492r97z1bw8c0nzrwhj_m0000gp/T/agenc-probe-A423Rb";
    expect(projectStorageKey(`${base}/outer`)).toBe(
      "v2--private-var-folders-gd-mvb492r97z1bw8c0nzrwhj_m0000gp-T-agenc-p-2cbbf9248e91cf822d8b17b9ae596ea5a107a167b5f4e592b6dc4b254ecfda18",
    );
    expect(projectStorageKey(`${base}/outer/job2`)).toBe(
      "v2--private-var-folders-gd-mvb492r97z1bw8c0nzrwhj_m0000gp-T-agenc-p-d294f7b607ed843562e63e6385b65cda88cb9ea431d21e435c8d1f1a42b539e5",
    );
  });

  it("tells apart folders whose readable part is the same", () => {
    expect(projectStorageKey("/tmp/agenc-market-job-AbC123").slice(0, 32)).toBe(projectStorageKey("/tmp/agenc.market.job.AbC123").slice(0, 32));
    expect(projectStorageKey("/tmp/agenc-market-job-AbC123")).not.toBe(projectStorageKey("/tmp/agenc.market.job.AbC123"));
  });
});

describe("a job's record", () => {
  it("is written before Core hears of the job, privately, and names the job's folder by its real path", async () => {
    const base = folder(join(tmpdir(), "agenc-records-"));
    const home = join(base, "home");
    mkdirSync(home);
    const job = folder(JOB_PROJECT_PREFIX);
    const records = recordsFolder(join(base, "market-jobs", "agent_1"));
    expect(records).toBe(join(base, "market-jobs", ".core-records"));
    const { file, record } = await noteJob(records, home, job);
    expect(record).toMatchObject({ version: 1, agencHome: realpathSync(home), folder: job, key: projectStorageKey(job), pid: process.pid });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(record);
    if (process.platform !== "win32") {
      expect(statSync(records).mode & 0o777).toBe(0o700);
      expect(statSync(file).mode & 0o777).toBe(0o600);
    }
    const named = await noteAgent(file, record, "conv-abc", "session_1");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ ...record, agentId: "conv-abc", sessionId: "session_1" });
    expect(named.agentId).toBe("conv-abc");
  });

  it("lets a job run only where Core says it keeps the session: the job's own project folder", async () => {
    const base = folder(join(tmpdir(), "agenc-records-"));
    const home = join(base, "home");
    const job = folder(JOB_PROJECT_PREFIX);
    const own = project(home, job, "conv-abc");
    const above = project(home, "/private/tmp", "conv-abc");
    const { file, record } = await noteJob(join(base, "records"), home, job);
    const named = await noteAgent(file, record, "conv-abc");
    const rollout = (dir: string, agent = "conv-abc") => join(dir, "sessions", agent, `rollout-2026-11-23T00-00-00-000Z-${agent}.jsonl`);
    expect(keptInOwnFolder(named, [rollout(own)])).toBe(true);
    expect(keptInOwnFolder(named, rolloutPathsOf({ agentId: "conv-abc", sessions: [{ sessionId: "conv-abc", rolloutPath: rollout(own) }] }))).toBe(true);
    // A root marker above the folder would have made Core keep it under the folder above.
    expect(keptInOwnFolder(named, [rollout(above)])).toBe(false);
    expect(keptInOwnFolder(named, [rollout(own), rollout(above)])).toBe(false);
    // Another agent's session, a path that walks out, none at all, or an answer with no paths.
    expect(keptInOwnFolder(named, [rollout(own, "conv-other")])).toBe(false);
    expect(keptInOwnFolder(named, [join(own, "sessions", "conv-abc", "..", "..", "x.jsonl")])).toBe(false);
    expect(keptInOwnFolder(named, [])).toBe(false);
    expect(keptInOwnFolder(named, rolloutPathsOf({ sessions: [{ sessionId: "conv-abc" }] }))).toBe(false);
    expect(keptInOwnFolder(named, rolloutPathsOf(null))).toBe(false);
    // Before Core named the agent, and for a record whose key no longer matches its folder.
    expect(keptInOwnFolder(record, [rollout(own)])).toBe(false);
    expect(keptInOwnFolder({ ...named, key: projectStorageKey("/private/tmp") }, [rollout(above)])).toBe(false);
    // A folder that is not a job's.
    const other = join(base, "work");
    mkdirSync(other);
    const elsewhere = project(home, realpathSync(other), "conv-abc");
    expect(keptInOwnFolder({ ...named, folder: realpathSync(other), key: projectStorageKey(realpathSync(other)) }, [rollout(elsewhere)])).toBe(false);
  });
});

describe("settling a job", () => {
  async function setUp() {
    const base = folder(join(tmpdir(), "agenc-records-"));
    const home = join(base, "home");
    mkdirSync(home);
    const job = folder(JOB_PROJECT_PREFIX);
    const records = join(base, "records");
    const noted = await noteJob(records, home, job);
    const record = await noteAgent(noted.file, noted.record, "conv-abc", "session_1");
    const own = project(home, job, "conv-abc");
    return { base, home, job, records, file: noted.file, record, own };
  }

  it("stops the job's agent, and once Core says it is gone removes exactly what Core kept of the job", async () => {
    const { home, job, file, record, own } = await setUp();
    // Projects that look like the job's: the person's folder above, and a folder whose readable part is the same.
    const twin = project(home, job.replace(/agenc-market-job-/, "agenc.market.job."));
    const above = project(home, "/private/tmp");
    const person = project(home, "/Users/someone/code/app");
    const readable = (dir: string) => dir.split("/").pop()!.slice(0, -64);
    expect(readable(twin)).toBe(readable(own));
    const { core, stops } = fakeCore(["conv-abc"]);
    expect(await settle(file, record, core, 0)).toBe(true);
    expect(stops).toEqual(["conv-abc"]);
    expect(existsSync(own)).toBe(false);
    expect(existsSync(job)).toBe(false);
    expect(existsSync(file)).toBe(false);
    expect(readdirSync(join(home, "projects")).sort()).toEqual([twin, above, person].map((dir) => dir.split("/").pop()).sort());
  });

  it("keeps everything while Core cannot say the agent is gone", async () => {
    for (const options of [{ says: false }, { stops: false }]) {
      const { job, file, record, own } = await setUp();
      const { core } = fakeCore(["conv-abc"], options);
      expect(await settle(file, record, core, 0)).toBe(false);
      expect(existsSync(own)).toBe(true);
      expect(existsSync(job)).toBe(true);
      expect(existsSync(file)).toBe(true);
    }
  });

  it("finds the agents of a job cut off before Core named them by their sessions in the job's folder", async () => {
    const base = folder(join(tmpdir(), "agenc-records-"));
    const home = join(base, "home");
    mkdirSync(home);
    const job = folder(JOB_PROJECT_PREFIX);
    const { file, record } = await noteJob(join(base, "records"), home, job);
    const own = project(home, job, "conv-late");
    const { core, stops } = fakeCore(["conv-late"]);
    expect(await settle(file, record, core, 0)).toBe(true);
    expect(stops).toEqual(["conv-late"]);
    expect(existsSync(own)).toBe(false);
  });

  it("never removes a project folder its record's key does not match", async () => {
    const { home, file, record, own } = await setUp();
    const person = project(home, "/Users/someone/code/app");
    const edited: JobRecord = { ...record, key: projectStorageKey("/Users/someone/code/app") };
    const { core } = fakeCore([]);
    expect(await settle(file, edited, core, 0)).toBe(true);
    expect(existsSync(person)).toBe(true);
    // Its own folder is not named by that record either, so it stays for the person to see.
    expect(existsSync(own)).toBe(true);
  });

  it("at a later start, settles only the jobs whose program ended, of this Core home", async () => {
    const base = folder(join(tmpdir(), "agenc-records-"));
    const home = join(base, "home");
    const otherHome = join(base, "other-home");
    mkdirSync(home);
    mkdirSync(otherHome);
    const records = join(base, "records");
    const cutOff = folder(JOB_PROJECT_PREFIX);
    const runningJob = folder(JOB_PROJECT_PREFIX);
    const otherJob = folder(JOB_PROJECT_PREFIX);
    const ended = endedPid();
    const write = async (job: string, at: string, pid: number, agent: string) => {
      const noted = await noteJob(records, at, job);
      const record = { ...(await noteAgent(noted.file, noted.record, agent)), pid };
      writeFileSync(noted.file, JSON.stringify(record));
      project(at, job, agent);
      return noted.file;
    };
    const cutOffFile = await write(cutOff, home, ended, "conv-cut");
    const runningFile = await write(runningJob, home, process.pid, "conv-run");
    const otherFile = await write(otherJob, otherHome, ended, "conv-other");
    writeFileSync(join(records, "unreadable.json"), "{");
    const { core, stops } = fakeCore(["conv-cut", "conv-run", "conv-other"]);
    expect(await settleEarlierJobs(records, home, core, 0)).toEqual([cutOff.split("/").pop()]);
    expect(stops).toEqual(["conv-cut"]);
    expect(existsSync(cutOffFile)).toBe(false);
    expect(existsSync(cutOff)).toBe(false);
    for (const kept of [runningFile, otherFile, runningJob, otherJob, join(records, "unreadable.json")]) expect(existsSync(kept), kept).toBe(true);
    // No records yet is no failure.
    expect(await settleEarlierJobs(join(base, "none"), home, core, 0)).toEqual([]);
  });
});
