/**
 * Each delegated job works in a git worktree of its own, on a branch of its
 * own, made from the parent chat's project at its current commit. When the
 * job ends, its changes are read back as a diff; they reach the person's
 * project only when the person presses "Bring in", which applies the diff to
 * the project's working tree, uncommitted. Nothing is merged or committed by
 * itself.
 *
 * Git runs with argument arrays, no hooks, no fsmonitor and no submodule
 * walks, and a project whose own config names a program is refused, as in
 * the git panel (gitConfigGuard.ts).
 */

import { execFile } from "node:child_process";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { guardedGitOptions, projectProgramSetting } from "../gitConfigGuard.js";
import type { DelegationChangedFile } from "../../shared/delegation.js";

export const MAX_DIFF_CHARS = 256 * 1024;

export interface JobWorktree {
  readonly path: string;
  readonly branch: string;
  /** The commit it started from. */
  readonly base: string;
  /** The project it came from. */
  readonly sourceRoot: string;
}

export interface JobChanges {
  readonly files: readonly DelegationChangedFile[];
  readonly diff: string;
  readonly cut: boolean;
}

export class WorktreeError extends Error {}

export interface JobWorktreesOptions {
  /** Where worktrees and the disabled hooks folder live. */
  readonly storageDirectory: string;
  readonly env?: NodeJS.ProcessEnv;
}

export class JobWorktrees {
  readonly #storage: string;
  readonly #env: NodeJS.ProcessEnv;

  constructor(options: JobWorktreesOptions) {
    this.#storage = options.storageDirectory;
    this.#env = { ...(options.env ?? process.env), GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };
  }

  #git(cwd: string, args: readonly string[], input?: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = execFile("git", ["--no-pager", ...guardedGitOptions(join(this.#storage, "disabled-hooks")), ...args], {
        cwd, env: this.#env, timeout: 30_000, maxBuffer: 8 * 1024 * 1024, encoding: "utf8", windowsHide: true,
      }, (error, stdout) => {
        // Git's own words can hold private config: they stay out of the message.
        if (error) reject(new WorktreeError(`git ${args[0]} failed`));
        else resolve(stdout);
      });
      if (input !== undefined) child.stdin?.end(input);
    });
  }

  /** A new worktree for a job, from the project's current commit. */
  async create(sourceCwd: string, jobId: string): Promise<JobWorktree> {
    let root: string;
    try {
      root = realpathSync((await this.#git(sourceCwd, ["rev-parse", "--show-toplevel"])).trim());
    } catch {
      throw new WorktreeError("This chat's folder is not a git project, so the job cannot get a worktree of its own.");
    }
    const listing = await this.#git(root, ["config", "--list", "--show-scope", "-z"]).catch(() => "");
    const program = projectProgramSetting(listing);
    if (program !== null) throw new WorktreeError(`This project's own git settings name a program for git to run (${program}), so AgenC did not make a worktree.`);
    let base: string;
    try { base = (await this.#git(root, ["rev-parse", "--verify", "HEAD^{commit}"])).trim(); }
    catch { throw new WorktreeError("This project has no commit yet, so a job cannot get a worktree. Make a first commit first."); }
    mkdirSync(join(this.#storage, "worktrees"), { recursive: true, mode: 0o700 });
    mkdirSync(join(this.#storage, "disabled-hooks"), { recursive: true, mode: 0o700 });
    const slug = jobId.replace(/^job_/, "").replace(/[^a-z0-9]/gi, "").slice(0, 12).toLowerCase();
    const branch = `agenc/job-${slug}`;
    const path = join(this.#storage, "worktrees", `job-${slug}`);
    try { await this.#git(root, ["worktree", "add", "-b", branch, "--", path, base]); }
    catch { throw new WorktreeError("Could not make the job's worktree."); }
    return { path: realpathSync(path), branch, base, sourceRoot: root };
  }

  /** What the job changed since it started: committed, staged, unstaged and new files. */
  async changes(worktree: JobWorktree): Promise<JobChanges> {
    // New files count too: mark them as intended, in the worktree's own index only.
    await this.#git(worktree.path, ["add", "--intent-to-add", "--all"]).catch(() => "");
    const numstat = await this.#git(worktree.path, ["diff", "--numstat", "-z", "--no-renames", worktree.base]).catch(() => "");
    const status = await this.#git(worktree.path, ["diff", "--name-status", "-z", "--no-renames", worktree.base]).catch(() => "");
    const ops = new Map<string, DelegationChangedFile["op"]>();
    const statusParts = status.split("\0");
    for (let i = 0; i + 1 < statusParts.length; i += 2) {
      const code = statusParts[i]!;
      ops.set(statusParts[i + 1]!, code.startsWith("A") ? "add" : code.startsWith("D") ? "delete" : "update");
    }
    const files: DelegationChangedFile[] = [];
    for (const record of numstat.split("\0")) {
      const match = /^(\d+|-)\t(\d+|-)\t(.+)$/s.exec(record);
      if (match === null) continue;
      const path = match[3]!;
      files.push({ path, added: match[1] === "-" ? 0 : Number(match[1]), removed: match[2] === "-" ? 0 : Number(match[2]), op: ops.get(path) ?? "update" });
    }
    let diff = await this.#git(worktree.path, ["diff", "--no-color", "--no-renames", "--binary", worktree.base]).catch(() => "");
    const cut = diff.length > MAX_DIFF_CHARS;
    if (cut) diff = diff.slice(0, MAX_DIFF_CHARS);
    return { files, diff, cut };
  }

  /**
   * Bring the job's changes into the project's working tree, uncommitted. The
   * whole diff applies or nothing does.
   */
  async bringIn(worktree: JobWorktree, targetCwd: string): Promise<void> {
    const { diff, cut } = await this.changes(worktree);
    if (cut) throw new WorktreeError("These changes are too big to bring in from here. Open the job's folder to look at them.");
    if (diff.trim().length === 0) throw new WorktreeError("The job changed no files.");
    let root: string;
    try { root = realpathSync((await this.#git(targetCwd, ["rev-parse", "--show-toplevel"])).trim()); }
    catch { throw new WorktreeError("The chat's folder is no longer a git project."); }
    try { await this.#git(root, ["apply", "--check", "--whitespace=nowarn", "-"], diff); }
    catch { throw new WorktreeError("These changes do not apply cleanly to your project any more. Open the job's folder to look at them."); }
    await this.#git(root, ["apply", "--whitespace=nowarn", "-"], diff);
  }

  /**
   * Remove a job's worktree (the person discarded the changes). Its branch goes
   * too only when nothing on it is unmerged (-d); otherwise it stays.
   */
  async remove(worktree: JobWorktree): Promise<void> {
    await this.#git(worktree.sourceRoot, ["worktree", "remove", "--force", "--", worktree.path]).catch(() => "");
    await this.#git(worktree.sourceRoot, ["branch", "-d", "--", worktree.branch]).catch(() => "");
  }
}
