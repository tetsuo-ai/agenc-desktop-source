/**
 * A chat's agent can write the project's own git config (.git/config and a
 * worktree's config.worktree). Settings there that make git start a program,
 * or send a push somewhere that runs code, must never take effect on the
 * person's click. Used by the git panel and by the chat-worktree start.
 */

/** Keys that name a program or a place git would run code from. */
const PROGRAM_KEY = new RegExp("^(" + [
  "gpg\\..*(program|command)",
  "core\\.(sshcommand|askpass|gitproxy|alternaterefscommand)",
  "credential\\..*helper",
  "filter\\..+\\.(clean|smudge|process)",
  "include\\.path", "includeif\\..+\\.path",
  "diff\\..+\\.(textconv|command)",
  "merge\\..+\\.driver",
  "remote\\..+\\.(receivepack|uploadpack|proxy|vcs)",
  "http\\.(.+\\.)?proxy",
  "uploadpack\\..*",
  "ssh\\.variant",
  "protocol\\.(.+\\.)?allow",
  "url\\..+\\.(insteadof|pushinsteadof)",
].join("|") + ")$");

/**
 * The first local or worktree setting in `git config --list --show-scope -z`
 * output that would run a program, or null. Git LFS's standard filter and
 * the built-in fsmonitor (true or false) are fine.
 */
export function projectProgramSetting(listing: string): string | null {
  const entries = listing.split("\0");
  for (let i = 0; i + 1 < entries.length; i += 2) {
    const scope = entries[i];
    if (scope !== "local" && scope !== "worktree") continue;
    const newline = entries[i + 1].indexOf("\n");
    const key = (newline < 0 ? entries[i + 1] : entries[i + 1].slice(0, newline)).toLowerCase();
    const value = newline < 0 ? "" : entries[i + 1].slice(newline + 1);
    if (/^filter\.lfs\.(clean|smudge|process)$/.test(key) && /^git-lfs (clean|smudge|filter-process)( -- %f)?$/.test(value)) continue;
    if (key === "filter.lfs.required") continue;
    if (key === "core.fsmonitor" && !/^(true|false|yes|no|on|off|1|0)?$/i.test(value.trim())) return key;
    if (PROGRAM_KEY.test(key)) return key;
  }
  return null;
}

/** Push only to a network remote: https, ssh, git, or user@host:path. Never a local folder or ext::. */
export function isNetworkRemote(url: string): boolean {
  const value = url.trim();
  if (/^(https|ssh|git):\/\/[^/\s]/i.test(value)) return true;
  // scp-like user@host:path; a drive letter or a path never has "@host:".
  return /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:(?!\/\/)\S+$/.test(value);
}

/** -c options for every git the panel or a worktree start runs: no hooks, no fsmonitor, no submodule walk. */
export function guardedGitOptions(disabledHooks: string): string[] {
  return ["-c", "core.fsmonitor=false", "-c", `core.hooksPath=${disabledHooks}`, "-c", "submodule.recurse=false",
    "-c", "diff.ignoreSubmodules=all", "-c", "status.submoduleSummary=false"];
}
