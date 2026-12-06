/**
 * Installers may only be built from origin/main.
 *
 * This exists because it already went wrong: a release build was once started
 * from a long-lived local branch that was 270 commits behind main, and nothing
 * in the pipeline objected. A shipped artifact records no commit of its own, so
 * afterwards there is no way to tell which source produced it. The rule has to
 * be enforced at build time or it is not a rule.
 *
 * Refuses unless the checkout is exactly origin/main with nothing uncommitted,
 * then prints the commit so the build log carries the provenance the artifact
 * does not. A release also refuses the ChatGPT plan's test-build switch
 * (AGENC_CODEX_PLAN_PAID_JOBS=0, scripts/plan-paid-jobs.mjs), which builds the
 * plan off for paid jobs: every release has it on from 0.1.25, so that is for
 * a throwaway build only, and the build log says when one carries it.
 */
import { spawnSync } from "node:child_process";
import { PLAN_PAID_JOBS_ENV, planPaidJobsOn } from "./plan-paid-jobs.mjs";

const ALLOW = "AGENC_ALLOW_NON_MAIN_BUILD";

function git(cwd, args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${(result.stderr || "").trim()}`);
  }
  return result.stdout.trim();
}

function fail(reason, remedy) {
  throw new Error(`\nRelease source check failed: ${reason}\n${remedy}\n\n` +
    `This guard protects users: the installers pin exact artifacts by checksum, so a\n` +
      `build from the wrong source ships silently and cannot be identified later.\n` +
      `Set ${ALLOW}=1 only for a throwaway build you will never publish.\n\n`,
  );
}

export function assertReleaseSource({ cwd = process.cwd(), allow = process.env[ALLOW] === "1", planOn = planPaidJobsOn() } = {}) {
  const head = git(cwd, ["rev-parse", "HEAD"]);
  const branch = git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);

  if (allow) {
    process.stdout.write(`Release source check bypassed. Building ${branch} at ${head}. Do not publish this.\n`);
    if (!planOn) process.stdout.write(`The ChatGPT plan takes no paid jobs in this build (${PLAN_PAID_JOBS_ENV}=0).\n`);
    return { head, branch, bypassed: true };
  }

  if (!planOn) {
    fail(
      `${PLAN_PAID_JOBS_ENV}=0 would keep the ChatGPT plan from taking paid jobs, which a release keeps on.`,
      `Unset ${PLAN_PAID_JOBS_ENV} for a release. It is for a test build, with ${ALLOW}=1.`,
    );
  }

  try {
    git(cwd, ["fetch", "origin", "main", "--quiet"]);
  } catch (error) {
    fail(
      `could not reach origin to confirm main (${error.message})`,
      "Connect to the network, or fetch origin/main by hand, then build again.",
    );
  }

  const main = git(cwd, ["rev-parse", "origin/main"]);
  if (head !== main) {
    const behind = git(cwd, ["rev-list", "--count", `${head}..${main}`]);
    const ahead = git(cwd, ["rev-list", "--count", `${main}..${head}`]);
    fail(
      `the checkout is not origin/main. On ${branch} at ${head.slice(0, 9)}, ` +
        `${behind} behind and ${ahead} ahead of origin/main at ${main.slice(0, 9)}.`,
      "Run: git fetch origin main && git switch --detach origin/main",
    );
  }

  const dirty = git(cwd, ["status", "--porcelain"]);
  if (dirty !== "") {
    const files = dirty.split("\n").length;
    fail(
      `the working tree has ${files} uncommitted change${files === 1 ? "" : "s"}, so the build would not match ${main.slice(0, 9)}.`,
      "Commit them, or build from a clean checkout of origin/main.",
    );
  }

  process.stdout.write(`Release source: origin/main at ${main}\n`);
  return { head: main, branch: "origin/main", bypassed: false };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    assertReleaseSource();
  } catch (error) {
    process.stderr.write(error.message);
    process.exitCode = 1;
  }
}
