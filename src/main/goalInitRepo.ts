/**
 * A Goal on a folder that is not a git repository: make it one whose first
 * commit holds the folder's project files.
 *
 * Core builds a Goal's change in a worktree of the base commit and never
 * reads the working tree (checkout protection), so the base commit must hold
 * the project: an empty base gave the run an empty worktree. But the folder
 * was never a repository, so nothing says what belongs in one. Secrets,
 * installed dependencies and build output are left out through the new
 * repository's own `.git/info/exclude`, which is local and never one of the
 * user's files, and a folder too large to be one project is refused before
 * anything is written.
 */

import { lstat, mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AGENC_IDENTITY, CONFIGURED_IDENTITY_ONLY, gitEnvironment, type RunCommand } from "./goalGit.js";

/** What a first commit made on the user's behalf leaves out. */
export const GOAL_INIT_EXCLUDES: readonly string[] = [
  // Secrets: a later push must not carry them.
  ".env",
  ".env.*",
  "!.env.example",
  "*.pem",
  "*.key",
  "id_rsa*",
  // System noise.
  ".DS_Store",
  // Installed dependencies, caches and build output.
  "node_modules/",
  ".venv/",
  "venv/",
  "__pycache__/",
  ".next/",
  ".turbo/",
  "target/",
  "dist/",
  "build/",
  // The run's own worktrees live in this folder.
  ".agenc-worktrees/",
];

export const GOAL_INIT_LIMITS = { maxFiles: 20_000, maxBytes: 1024 ** 3 } as const;

export interface GoalInitResult {
  readonly ok: boolean;
  /** Why the folder was not initialized, in words for the user. */
  readonly error?: string;
  /** Top-level entries the first commit left out. */
  readonly leftOut?: readonly string[];
  readonly files?: number;
  readonly bytes?: number;
}

function excludeText(existing: string): string {
  const lines = existing.split(/\r?\n/);
  const wanted = GOAL_INIT_EXCLUDES.filter((entry) => !lines.includes(entry));
  if (wanted.length === 0) return existing;
  const head = existing.length > 0 && !existing.endsWith("\n") ? `${existing}\n` : existing;
  return `${head}# Left out of the first commit AgenC made for a Goal run.\n${wanted.join("\n")}\n`;
}

function splitNul(text: string): string[] {
  return text.split("\0").filter((entry) => entry.length > 0);
}

/**
 * What `git add -A` would take from the folder under these excludes, counted
 * with a throwaway git directory outside it, so nothing is written into the
 * folder before the answer is known.
 */
async function measure(
  dir: string,
  run: RunCommand,
  limits: { readonly maxFiles: number; readonly maxBytes: number },
  env: NodeJS.ProcessEnv,
): Promise<{ files: number; bytes: number; overLimit: boolean; leftOut: string[] }> {
  const gitDir = await mkdtemp(join(tmpdir(), "agenc-goal-init-"));
  try {
    await run("git", ["init", "--quiet", "--bare", gitDir], { env });
    await mkdir(join(gitDir, "info"), { recursive: true });
    await writeFile(join(gitDir, "info", "exclude"), excludeText(""));
    const git = ["--git-dir", gitDir, "--work-tree", dir];
    const listed = splitNul((await run("git", [...git, "ls-files", "-z", "--others", "--exclude-standard"], { env })).stdout);
    let bytes = 0;
    let files = 0;
    for (const path of listed) {
      files += 1;
      try {
        bytes += (await lstat(join(dir, path))).size;
      } catch {
        // Gone since listed: nothing to commit.
      }
      if (files > limits.maxFiles || bytes > limits.maxBytes) {
        return { files: listed.length, bytes, overLimit: true, leftOut: [] };
      }
    }
    const ignored = splitNul((await run("git", [
      ...git, "ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory",
    ], { env })).stdout);
    return { files, bytes, overLimit: false, leftOut: ignored };
  } finally {
    await rm(gitDir, { recursive: true, force: true });
  }
}

function sizeText(bytes: number): string {
  return bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
    : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}

export async function initializeGoalRepository(
  dir: string,
  run: RunCommand,
  limits: { readonly maxFiles: number; readonly maxBytes: number } = GOAL_INIT_LIMITS,
  baseEnv: NodeJS.ProcessEnv = process.env,
): Promise<GoalInitResult> {
  const env = gitEnvironment(baseEnv);
  const measured = await measure(dir, run, limits, env);
  if (measured.overLimit) {
    const what = measured.files > limits.maxFiles
      ? `${measured.files.toLocaleString("en-US")} files`
      : `more than ${sizeText(limits.maxBytes)} of files`;
    return {
      ok: false,
      files: measured.files,
      bytes: measured.bytes,
      error: `${dir} holds ${what} after leaving out secrets, dependencies and build output, too much to commit as one project. ` +
        "Pick the project's own folder, or make this folder a git repository yourself.",
    };
  }
  await run("git", ["-C", dir, "init", "-b", "main"], { env });
  const exclude = join(dir, ".git", "info", "exclude");
  await mkdir(dirname(exclude), { recursive: true });
  await writeFile(exclude, excludeText(await readFile(exclude, "utf8").catch(() => "")));
  await run("git", ["-C", dir, "add", "-A"], { env });
  const commit = ["commit", "--allow-empty", "-m", "Initial commit"];
  // The person's name when their git settings give one, and AgenC's otherwise
  // (goalGit.ts), never one git makes up.
  try {
    await run("git", ["-C", dir, ...CONFIGURED_IDENTITY_ONLY, ...commit], { env });
  } catch {
    await run("git", ["-C", dir, ...CONFIGURED_IDENTITY_ONLY, ...AGENC_IDENTITY, ...commit], { env });
  }
  return { ok: true, leftOut: measured.leftOut, files: measured.files, bytes: measured.bytes };
}
