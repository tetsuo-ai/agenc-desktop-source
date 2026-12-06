import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobWorktrees, WorktreeError } from "./jobWorktree.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8",
  env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null" } });

function project() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "dlg-wt-"))); dirs.push(root);
  const repo = join(root, "repo"); mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "math.js"), "export const add = (a, b) => a - b;\n");
  git(repo, "add", "."); git(repo, "commit", "-q", "-m", "first");
  return { root, repo, worktrees: new JobWorktrees({ storageDirectory: join(root, "store") }) };
}

describe("job worktrees", () => {
  it("makes a worktree on a branch of its own, reads its changes and brings them in uncommitted", async () => {
    const { repo, worktrees } = project();
    const tree = await worktrees.create(repo, "job_abc123");
    expect(tree.branch).toBe("agenc/job-abc123");
    expect(readFileSync(join(tree.path, "math.js"), "utf8")).toContain("a - b");
    writeFileSync(join(tree.path, "math.js"), "export const add = (a, b) => a + b;\n");
    writeFileSync(join(tree.path, "math.test.js"), "test\n");
    const changes = await worktrees.changes(tree);
    expect(changes.files).toEqual([
      { path: "math.js", added: 1, removed: 1, op: "update" },
      { path: "math.test.js", added: 1, removed: 0, op: "add" },
    ]);
    expect(changes.diff).toContain("+export const add = (a, b) => a + b;");
    // The project is untouched until the person brings the changes in.
    expect(readFileSync(join(repo, "math.js"), "utf8")).toContain("a - b");
    await worktrees.bringIn(tree, repo);
    expect(readFileSync(join(repo, "math.js"), "utf8")).toContain("a + b");
    expect(readFileSync(join(repo, "math.test.js"), "utf8")).toBe("test\n");
    expect(git(repo, "log", "--oneline").trim().split("\n")).toHaveLength(1);
    // A second time does not apply.
    await expect(worktrees.bringIn(tree, repo)).rejects.toThrow(/do not apply cleanly/);
    await worktrees.remove(tree);
    expect(existsSync(tree.path)).toBe(false);
  });

  it("refuses a folder that is not a git project, one with no commit, and one whose config names a program", async () => {
    const { root, repo, worktrees } = project();
    const plain = join(root, "plain"); mkdirSync(plain);
    await expect(worktrees.create(plain, "job_1")).rejects.toBeInstanceOf(WorktreeError);
    const empty = join(root, "empty"); mkdirSync(empty); git(empty, "init", "-q");
    await expect(worktrees.create(empty, "job_2")).rejects.toThrow(/no commit/);
    git(repo, "config", "core.sshCommand", "touch /tmp/pwned");
    await expect(worktrees.create(repo, "job_3")).rejects.toThrow(/core.sshcommand/);
  });

  it("no changes: nothing to bring in", async () => {
    const { repo, worktrees } = project();
    const tree = await worktrees.create(repo, "job_none");
    expect((await worktrees.changes(tree)).files).toEqual([]);
    await expect(worktrees.bringIn(tree, repo)).rejects.toThrow(/changed no files/);
  });
});
