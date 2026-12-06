/**
 * Applies a finished Goal run's change to the user's files.
 *
 * Core never touches the user's checkout: a completed run leaves its change
 * as a commit under `refs/agenc/runs/<run>`, outside every branch. The chat's
 * Apply button brings that commit into the branch the folder has checked out,
 * and only when doing so cannot lose or tangle the user's own work:
 *
 * - uncommitted changes to tracked files stop it, with the files named;
 * - a branch that did not move since the run started fast-forwards;
 * - a branch that moved gets a merge commit, and a conflict is aborted so
 *   the folder is left exactly as it was, with the conflicting files named;
 * - a change that is already in the branch is reported as applied.
 *
 * A merge commit is the person's when their git settings name them, and
 * AgenC's otherwise, as a Goal's first commit is (goalGit.ts). The app runs
 * this git with none of its own GIT_* variables (`gitIn`).
 */
import { AGENC_IDENTITY, CONFIGURED_IDENTITY_ONLY } from "./goalGit.js";

export type GoalGit = (args: readonly string[]) => Promise<{ readonly stdout: string }>;

export type GoalApplyResult =
  | {
      readonly ok: true;
      readonly outcome: "fast-forward" | "merged" | "already-applied";
      readonly commit: string;
      readonly head: string;
    }
  | {
      readonly ok: false;
      readonly reason:
        | "invalid-run"
        | "not-a-repository"
        | "change-missing"
        | "uncommitted-changes"
        | "conflict"
        | "failed";
      readonly message: string;
      readonly files?: readonly string[];
    };

/** The run ids Core mints for Goal runs (`wf-<uuid>`). */
const RUN_ID = /^wf-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FULL_COMMIT = /^[0-9a-f]{40}$/;
const FILES_NAMED = 8;

function errorText(error: unknown): string {
  if (error !== null && typeof error === "object") {
    const stderr = (error as { stderr?: unknown }).stderr;
    if (typeof stderr === "string" && stderr.trim().length > 0) return stderr.trim();
  }
  return error instanceof Error ? error.message : String(error);
}

function lines(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);
}

function listFiles(files: readonly string[]): string {
  const shown = files.slice(0, FILES_NAMED).join(", ");
  return files.length > FILES_NAMED ? `${shown} and ${files.length - FILES_NAMED} more` : shown;
}

export async function applyGoalRun(
  input: { readonly runId: string; readonly commit?: string | null },
  git: GoalGit,
): Promise<GoalApplyResult> {
  if (!RUN_ID.test(input.runId)) {
    return { ok: false, reason: "invalid-run", message: "This is not a Goal run the app can apply." };
  }
  try {
    await git(["rev-parse", "--show-toplevel"]);
  } catch {
    return {
      ok: false,
      reason: "not-a-repository",
      message: "The project folder is no longer a git repository, so the change cannot be applied here.",
    };
  }

  // The run's ref is the authority; the commit named in the chat is the
  // fallback for a repository whose refs were pruned.
  const candidates = [`refs/agenc/runs/${input.runId}`];
  if (typeof input.commit === "string" && FULL_COMMIT.test(input.commit)) candidates.push(input.commit);
  let commit: string | null = null;
  for (const candidate of candidates) {
    try {
      const { stdout } = await git(["rev-parse", "--verify", "--quiet", `${candidate}^{commit}`]);
      const resolved = stdout.trim();
      if (FULL_COMMIT.test(resolved)) {
        commit = resolved;
        break;
      }
    } catch {
      // Not in this repository; try the next one.
    }
  }
  if (commit === null) {
    return {
      ok: false,
      reason: "change-missing",
      message: `The run's change is no longer in this repository (refs/agenc/runs/${input.runId} is gone).`,
    };
  }

  try {
    await git(["merge-base", "--is-ancestor", commit, "HEAD"]);
    const { stdout } = await git(["rev-parse", "HEAD"]);
    return { ok: true, outcome: "already-applied", commit, head: stdout.trim() };
  } catch {
    // Not in the branch yet.
  }

  // Porcelain lines are "XY path": two status columns (either may be a
  // space) and a space, so the path starts at column 3. Never trim first.
  const status = await git(["status", "--porcelain", "--untracked-files=no"]);
  const changed = status.stdout
    .split(/\r?\n/)
    .filter((line) => line.length > 3)
    .map((line) => line.slice(3));
  if (changed.length > 0) {
    return {
      ok: false,
      reason: "uncommitted-changes",
      message: `Commit or stash your changes first, then apply. Changed: ${listFiles(changed)}.`,
      files: changed,
    };
  }

  try {
    await git(["merge", "--ff-only", commit]);
    const { stdout } = await git(["rev-parse", "HEAD"]);
    return { ok: true, outcome: "fast-forward", commit, head: stdout.trim() };
  } catch {
    // The branch moved since the run started: merge instead.
  }

  // Both the author and the committer must come from the person's settings,
  // or AgenC signs: an email alone would leave git to make up the name.
  let identity: readonly string[] = CONFIGURED_IDENTITY_ONLY;
  try {
    await git([...CONFIGURED_IDENTITY_ONLY, "var", "GIT_AUTHOR_IDENT"]);
    await git([...CONFIGURED_IDENTITY_ONLY, "var", "GIT_COMMITTER_IDENT"]);
  } catch {
    identity = [...CONFIGURED_IDENTITY_ONLY, ...AGENC_IDENTITY];
  }
  try {
    await git([...identity, "merge", "--no-ff", "--no-edit", "-m", `Apply AgenC Goal ${input.runId}`, commit]);
    const { stdout } = await git(["rev-parse", "HEAD"]);
    return { ok: true, outcome: "merged", commit, head: stdout.trim() };
  } catch (error) {
    let conflicted: string[] = [];
    try {
      conflicted = lines((await git(["diff", "--name-only", "--diff-filter=U"])).stdout);
    } catch {
      // Nothing to list.
    }
    try {
      await git(["merge", "--abort"]);
    } catch {
      // No merge in progress: git refused before starting one.
    }
    if (conflicted.length > 0) {
      return {
        ok: false,
        reason: "conflict",
        message: `The change conflicts with your branch in ${listFiles(conflicted)}. Nothing was changed. Merge it yourself with git merge ${commit.slice(0, 12)}.`,
        files: conflicted,
      };
    }
    return {
      ok: false,
      reason: "failed",
      message: `git could not apply the change, and nothing was changed: ${errorText(error)}`,
    };
  }
}

/**
 * Whether a run's change is already in the checked-out branch, without
 * changing anything. The button asks on every mount, so after a restart or
 * an apply done by hand in a terminal it reads the repository, not a
 * remembered flag.
 */
export async function goalRunApplyState(
  input: { readonly runId: string; readonly commit?: string | null },
  git: GoalGit,
): Promise<"applied" | "not-applied" | "unavailable"> {
  if (!RUN_ID.test(input.runId)) return "unavailable";
  const candidates = [`refs/agenc/runs/${input.runId}`];
  if (typeof input.commit === "string" && FULL_COMMIT.test(input.commit)) candidates.push(input.commit);
  for (const candidate of candidates) {
    let commit: string;
    try {
      commit = (await git(["rev-parse", "--verify", "--quiet", `${candidate}^{commit}`])).stdout.trim();
    } catch {
      continue;
    }
    if (!FULL_COMMIT.test(commit)) continue;
    try {
      await git(["merge-base", "--is-ancestor", commit, "HEAD"]);
      return "applied";
    } catch {
      return "not-applied";
    }
  }
  return "unavailable";
}
