import type { GoalVerification } from "../../shared/types.js";

/**
 * The required command a goal started from the app carries.
 *
 * The daemon runs `script` and needs it to exit 0; `label` only names it in
 * the run's evidence. The app used to send the label `verify`, and a daemon
 * older than agenc-core #2731 showed its verifier only the label
 * (`- verify: exit 0`). The verifier ran `verify`, got "command not found",
 * and failed goals whose `npm test` had passed. Naming the check by its own
 * command keeps any daemon from offering a model a command that does not
 * exist.
 */
export function goalVerification(check: string): readonly GoalVerification[] {
  if (check.trim().length === 0) return [];
  if (/^(?:(?:true|:|exit\s+0)\s*;?|(?:echo|printf)(?:\s[^;&|`\n$]*)?)$/.test(check.trim())) {
    throw new Error("Goal verification must use a real test, build or smoke command.");
  }
  return [{ label: check, script: check }];
}

/**
 * The check as the daemon must run it for the folder the user picked.
 *
 * The app reads the check from the picked folder (its package.json, its
 * Makefile). Core runs a Goal at the repository root and runs the required
 * command there, with `bash -lc` in the root of the run's worktree. For a
 * folder inside a repository, `npm test` then ran where there is no
 * package.json, verification failed, and the retry added a root
 * package.json to the user's repository to make it pass (Goal E2E runs
 * wf-3b42fe4b and wf-4124b7f7). The command now changes into the picked
 * folder first.
 */
export function goalCheckForFolder(
  check: string,
  root: string | null,
  cwd: string,
): string {
  if (check.trim().length === 0 || root === null) return check;
  const normalize = (path: string): string => path.replace(/\\/g, "/").replace(/\/+$/, "");
  const repository = normalize(root);
  const folder = normalize(cwd);
  if (folder === repository || !folder.startsWith(`${repository}/`)) return check;
  const relative = folder.slice(repository.length + 1);
  const quoted = /^[A-Za-z0-9_./-]+$/.test(relative)
    ? relative
    : `'${relative.replace(/'/g, "'\\''")}'`;
  return `cd ${quoted} && ${check}`;
}
