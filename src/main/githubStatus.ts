export interface GitHubCliStatus {
  readonly installed: boolean;
  readonly account?: string;
  readonly detail?: string;
}

class GitHubStatusError extends Error {}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const INVALID_STATUS = "GitHub CLI returned an invalid account status.";
const NOT_SIGNED_IN = "Not signed in to GitHub";

/** Consume only the active github.com identity, never token/error fields. */
export function parseGitHubAuthStatus(output: string): GitHubCliStatus {
  let payload: unknown;
  try { payload = JSON.parse(output); }
  catch { throw new GitHubStatusError(INVALID_STATUS); }
  if (!record(payload) || !record(payload.hosts)) throw new GitHubStatusError(INVALID_STATUS);
  const entries = payload.hosts["github.com"];
  if (entries === undefined) return { installed: true, detail: NOT_SIGNED_IN };
  if (!Array.isArray(entries) || entries.some((entry: unknown) => !record(entry) || typeof entry.active !== "boolean")) {
    throw new GitHubStatusError(INVALID_STATUS);
  }
  if (entries.length === 0) return { installed: true, detail: NOT_SIGNED_IN };
  const active = entries.filter((entry: Record<string, unknown>) => entry.active === true);
  // Never substitute another saved account or silently pick an ambiguous one.
  if (active.length !== 1) throw new GitHubStatusError("GitHub CLI did not report one active account.");
  const account = active[0] as Record<string, unknown>;
  if (account.host !== "github.com") throw new GitHubStatusError(INVALID_STATUS);
  if (account.state === "timeout") throw new GitHubStatusError("GitHub status check timed out. Try again.");
  if (account.state === "error") throw new GitHubStatusError(safeGitHubStatusError(account.error));
  if (account.state !== "success" || typeof account.login !== "string" ||
      !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}(?:\[bot\])?$/.test(account.login)) {
    throw new GitHubStatusError(INVALID_STATUS);
  }
  return { installed: true, account: account.login, detail: "Signed in to GitHub" };
}

/** Closed diagnostic categories: gh errors can include authentication headers. */
export function safeGitHubStatusError(error: unknown): string {
  if (error instanceof GitHubStatusError) return error.message;
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (/unknown flag: --(?:json|active)|unknown json field/i.test(message)) {
    return "Update GitHub CLI (gh) to check the active account.";
  }
  if (/timed?\s*out|timeout|deadline exceeded|ETIMEDOUT/i.test(message)) {
    return "GitHub status check timed out. Try again.";
  }
  if (/EACCES|EPERM|permission denied|access is denied/i.test(message)) {
    return "GitHub CLI could not read its configuration. Check file permissions.";
  }
  if (/HTTP\s+401|bad credentials|(?:invalid|expired) (?:authentication )?token|token[^\r\n]* (?:is invalid|has expired)/i.test(message)) {
    return "GitHub authentication failed. Run gh auth login and refresh.";
  }
  if (/HTTP\s+403|forbidden/i.test(message)) {
    return "GitHub denied the status check. Check account access.";
  }
  if (/HTTP\s+429|rate limit/i.test(message)) {
    return "GitHub rate limit reached. Try again later.";
  }
  if (/ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|no such host|network|dial tcp|connection|certificate|TLS/i.test(message)) {
    return "Could not connect to GitHub. Check the network and try again.";
  }
  return "Could not check GitHub status. Run gh auth status in a terminal for details.";
}

/** A missing executable is different from a failing installed gh command. */
export function isMissingGitHubCli(error: unknown): boolean {
  return record(error) && error.code === "ENOENT" && error.syscall === "spawn gh";
}

/** Older gh releases can report signed-out status on stderr instead of JSON. */
export function isGitHubSignedOut(error: unknown): boolean {
  const message = error instanceof Error ? error.message : "";
  return /^You are not logged into (?:any GitHub hosts\. To log in, run: gh auth login|any accounts on github\.com)\s*$/.test(message);
}
