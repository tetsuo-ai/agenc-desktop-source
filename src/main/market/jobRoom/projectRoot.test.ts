// A `.git` above a job's folder must not become the job's project in Core.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { JOB_ROOT_MARKER } from "./coreRecord.js";
import { CORE_ROOT_MARKER, jobSettings, markJobProjectRoot } from "./job.js";
import { NO_DOORS } from "./doors.js";

/** Core's default `project_root_markers` (runtime/src/config/schema.ts) and its walk (findProjectRootSync). */
const CORE_DEFAULT_MARKERS = [".git", "package.json", "Cargo.toml", "pyproject.toml"];
function coreProjectRoot(cwd: string, markers = CORE_DEFAULT_MARKERS): string | null {
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (markers.some((marker) => existsSync(join(dir, marker)))) return dir;
    if (dirname(dir) === dir) return null;
  }
}

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it("names the job's folder as Core's project root even with an empty .git in the parent", async () => {
  const parent = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "agenc-room-root-"));
  made.push(parent);
  mkdirSync(join(parent, ".git"));
  const job = join(parent, "agenc-market-job-abcdef");
  mkdirSync(job, { mode: 0o700 });
  // Before: Core's walk lands on the parent, and the room refused to start.
  expect(coreProjectRoot(job)).toBe(parent);
  await markJobProjectRoot(job);
  expect(coreProjectRoot(job)).toBe(job);
  expect(coreProjectRoot(job, [JOB_ROOT_MARKER])).toBe(job);
  // The marker is an empty folder: nothing in it to read as a repository.
  expect(statSync(join(job, CORE_ROOT_MARKER)).isDirectory()).toBe(true);
  expect(readdirSync(join(job, CORE_ROOT_MARKER))).toEqual([]);
  expect(statSync(join(job, CORE_ROOT_MARKER)).mode & 0o777).toBe(0o700);
  // The job's own settings still name only the job's marker.
  expect(jobSettings(NO_DOORS, { roomEndpoint: "http://127.0.0.1:1/mcp", folder: job })).toContain(
    `project_root_markers = [${JSON.stringify(JOB_ROOT_MARKER)}]`,
  );
});
