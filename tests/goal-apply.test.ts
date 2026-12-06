import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import { applyGoalRun, goalRunApplyState, type GoalGit } from "../src/main/goalApply.js";

const run = promisify(execFile);
const RUN_ID = "wf-1420ce58-8cf6-4ab3-a06d-5bbbd07934f9";
// The user's own git config must not decide these tests: no global or
// system config, so a repository without an identity has none.
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_DATE: "2026-09-25T12:00:00Z",
  GIT_COMMITTER_DATE: "2026-09-25T12:00:00Z",
};
const who = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function sh(dir: string, args: readonly string[]): Promise<string> {
  return (await run("git", ["-C", dir, ...args], { env })).stdout.trim();
}

function gitIn(dir: string): GoalGit {
  return (args) => run("git", ["-C", dir, ...args], { env });
}

/**
 * A project on main, and a Goal run's change committed on top of main's
 * first commit and kept only under refs/agenc/runs/<run>, as Core leaves it.
 */
async function project(): Promise<{ dir: string; base: string; change: string }> {
  const dir = mkdtempSync(join(tmpdir(), "goal-apply-"));
  dirs.push(dir);
  await sh(dir, ["init", "-q", "-b", "main"]);
  writeFileSync(join(dir, "app.js"), "export const name = 'app';\n");
  writeFileSync(join(dir, "notes.txt"), "one\n");
  await sh(dir, ["add", "-A"]);
  await sh(dir, [...who, "commit", "-q", "-m", "base"]);
  const base = await sh(dir, ["rev-parse", "HEAD"]);
  await sh(dir, ["checkout", "-q", "--detach"]);
  writeFileSync(join(dir, "slug.js"), "export const slug = (text) => text.toLowerCase();\n");
  writeFileSync(join(dir, "app.js"), "export const name = 'goal';\n");
  await sh(dir, ["add", "-A"]);
  await sh(dir, [...who, "commit", "-q", "-m", "goal change"]);
  const change = await sh(dir, ["rev-parse", "HEAD"]);
  await sh(dir, ["update-ref", `refs/agenc/runs/${RUN_ID}`, change]);
  await sh(dir, ["checkout", "-q", "main"]);
  return { dir, base, change };
}

describe("applying a finished Goal's change", () => {
  it("fast-forwards a branch that did not move, then reports it applied", async () => {
    const { dir, change } = await project();
    expect(await goalRunApplyState({ runId: RUN_ID }, gitIn(dir))).toBe("not-applied");

    const result = await applyGoalRun({ runId: RUN_ID }, gitIn(dir));
    expect(result).toEqual({ ok: true, outcome: "fast-forward", commit: change, head: change });
    expect(readFileSync(join(dir, "slug.js"), "utf8")).toContain("slug");
    expect(await sh(dir, ["symbolic-ref", "--short", "HEAD"])).toBe("main");

    expect(await goalRunApplyState({ runId: RUN_ID }, gitIn(dir))).toBe("applied");
    expect(await applyGoalRun({ runId: RUN_ID }, gitIn(dir))).toMatchObject({ ok: true, outcome: "already-applied" });
  });

  it("stops on uncommitted changes, names them, and changes nothing", async () => {
    const { dir, base } = await project();
    writeFileSync(join(dir, "notes.txt"), "one\ntwo\n");

    const result = await applyGoalRun({ runId: RUN_ID }, gitIn(dir));
    expect(result).toMatchObject({ ok: false, reason: "uncommitted-changes", files: ["notes.txt"] });
    expect(!result.ok && result.message).toContain("notes.txt");
    expect(await sh(dir, ["rev-parse", "HEAD"])).toBe(base);
    expect(readFileSync(join(dir, "notes.txt"), "utf8")).toBe("one\ntwo\n");
    expect(existsSync(join(dir, "slug.js"))).toBe(false);
  });

  it("merges into a branch that moved, with a fallback identity when git has none", async () => {
    const { dir, base, change } = await project();
    writeFileSync(join(dir, "notes.txt"), "one\nlater\n");
    await sh(dir, [...who, "commit", "-q", "-am", "user kept working"]);
    const moved = await sh(dir, ["rev-parse", "HEAD"]);
    expect(moved).not.toBe(base);

    const result = await applyGoalRun({ runId: RUN_ID }, gitIn(dir));
    expect(result).toMatchObject({ ok: true, outcome: "merged", commit: change });
    const parents = (await sh(dir, ["rev-list", "--parents", "-n", "1", "HEAD"])).split(" ");
    expect(parents.slice(1)).toEqual([moved, change]);
    expect(await sh(dir, ["log", "-1", "--format=%an <%ae> %s"])).toBe(`AgenC <agenc@localhost> Apply AgenC Goal ${RUN_ID}`);
    expect(readFileSync(join(dir, "notes.txt"), "utf8")).toBe("one\nlater\n");
    expect(readFileSync(join(dir, "slug.js"), "utf8")).toContain("slug");
  });

  it("merges as the person when their git settings name them", async () => {
    const { dir, change } = await project();
    writeFileSync(join(dir, "notes.txt"), "one\nlater\n");
    await sh(dir, [...who, "commit", "-q", "-am", "user kept working"]);
    await sh(dir, ["config", "user.name", "Ada Person"]);
    await sh(dir, ["config", "user.email", "ada@example.com"]);

    expect(await applyGoalRun({ runId: RUN_ID }, gitIn(dir))).toMatchObject({ ok: true, outcome: "merged", commit: change });
    expect(await sh(dir, ["log", "-1", "--format=%an <%ae> %cn <%ce>"])).toBe("Ada Person <ada@example.com> Ada Person <ada@example.com>");
  });

  it("merges as AgenC when the person's git settings name no one, never under a name git makes up", async () => {
    const { dir, change } = await project();
    writeFileSync(join(dir, "notes.txt"), "one\nlater\n");
    await sh(dir, [...who, "commit", "-q", "-am", "user kept working"]);
    // An email alone names no one: git would take the name from the login.
    await sh(dir, ["config", "user.email", "ada@example.com"]);

    expect(await applyGoalRun({ runId: RUN_ID }, gitIn(dir))).toMatchObject({ ok: true, outcome: "merged", commit: change });
    expect(await sh(dir, ["log", "-1", "--format=%an <%ae> %cn <%ce>"])).toBe("AgenC <agenc@localhost> AgenC <agenc@localhost>");
  });

  it("aborts a conflicting merge, names the files, and leaves the folder as it was", async () => {
    const { dir } = await project();
    writeFileSync(join(dir, "app.js"), "export const name = 'mine';\n");
    await sh(dir, [...who, "commit", "-q", "-am", "user changed the same line"]);
    const before = await sh(dir, ["rev-parse", "HEAD"]);

    const result = await applyGoalRun({ runId: RUN_ID }, gitIn(dir));
    expect(result).toMatchObject({ ok: false, reason: "conflict", files: ["app.js"] });
    expect(!result.ok && result.message).toContain("Nothing was changed");
    expect(await sh(dir, ["rev-parse", "HEAD"])).toBe(before);
    expect(await sh(dir, ["status", "--porcelain"])).toBe("");
    expect(existsSync(join(dir, ".git", "MERGE_HEAD"))).toBe(false);
    expect(readFileSync(join(dir, "app.js"), "utf8")).toBe("export const name = 'mine';\n");
  });

  it("falls back to the commit the chat named when the run's ref is gone", async () => {
    const { dir, change } = await project();
    await sh(dir, ["update-ref", "-d", `refs/agenc/runs/${RUN_ID}`]);
    expect(await goalRunApplyState({ runId: RUN_ID }, gitIn(dir))).toBe("unavailable");
    expect(await applyGoalRun({ runId: RUN_ID }, gitIn(dir))).toMatchObject({ ok: false, reason: "change-missing" });

    expect(await goalRunApplyState({ runId: RUN_ID, commit: change }, gitIn(dir))).toBe("not-applied");
    expect(await applyGoalRun({ runId: RUN_ID, commit: change }, gitIn(dir))).toMatchObject({ ok: true, outcome: "fast-forward" });
  });

  it("refuses what is not a Goal run or not a repository without running a command there", async () => {
    const calls: string[][] = [];
    const recording: GoalGit = async (args) => {
      calls.push([...args]);
      throw new Error("unreachable");
    };
    expect(await applyGoalRun({ runId: "main; rm -rf ~" }, recording)).toMatchObject({ ok: false, reason: "invalid-run" });
    expect(await goalRunApplyState({ runId: "../../etc" }, recording)).toBe("unavailable");
    expect(calls).toEqual([]);

    const plain = mkdtempSync(join(tmpdir(), "goal-apply-plain-"));
    dirs.push(plain);
    expect(await applyGoalRun({ runId: RUN_ID }, gitIn(plain))).toMatchObject({ ok: false, reason: "not-a-repository" });
  });
});
