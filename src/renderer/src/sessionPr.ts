/**
 * The pull request a session's sidebar row stands for.
 *
 * A session works on one branch, in its own worktree when the git workflow
 * isolated it. That branch is what ties it to a pull request, so the row can
 * say what happened to the work without the user opening the session: still
 * open, merged and waiting to be cleaned up, or conflicting and in need of a
 * rebase.
 */

export interface SessionPrRow {
  readonly number: number;
  readonly title: string;
  readonly repo: string;
  readonly branch: string;
  readonly state: "open" | "draft" | "merged" | "closed";
  readonly updatedAt: string;
  readonly url: string;
  readonly ci: {
    readonly passed: number;
    readonly failed: number;
    readonly pending: number;
  } | null;
  readonly mergeable: "clean" | "conflicting" | "unknown";
}

/**
 * What the row shows, in the order a reader cares about.
 *
 * `conflicting` outranks the rest because it is the only one asking for work
 * right now. `failing` comes next for the same reason. `merged` is not an
 * ending: the branch is still checked out and the worktree still there, so
 * the row keeps saying so until the session is cleaned up.
 */
export type SessionPrIndicator =
  | "conflicting"
  | "failing"
  | "merged"
  | "checking"
  | "open"
  | "draft"
  | "closed";

/** Newest first; `updatedAt` is ISO 8601, so lexical order is chronological. */
function newestFirst(a: SessionPrRow, b: SessionPrRow): number {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? 1 : -1;
  return b.number - a.number;
}

/**
 * The PR this session's branch belongs to, or null.
 *
 * A branch can carry more than one pull request over its life (one merged,
 * one reopened, one superseded). The most recently updated is the one the
 * session is living in, which is also the one whose state the user is
 * waiting on.
 */
export function sessionPr(
  prs: readonly SessionPrRow[],
  branch: string | undefined,
): SessionPrRow | null {
  if (branch === undefined || branch.length === 0) return null;
  const mine = prs.filter((pr) => pr.branch === branch);
  if (mine.length === 0) return null;
  return [...mine].sort(newestFirst)[0] ?? null;
}

export function sessionPrIndicator(pr: SessionPrRow): SessionPrIndicator {
  if (pr.state === "merged") return "merged";
  if (pr.state === "closed") return "closed";
  // A closed or merged PR cannot conflict with anything, so the merge and CI
  // verdicts only speak for a PR that is still live.
  if (pr.mergeable === "conflicting") return "conflicting";
  if (pr.ci !== null && pr.ci.failed > 0) return "failing";
  if (pr.ci !== null && pr.ci.pending > 0) return "checking";
  return pr.state === "draft" ? "draft" : "open";
}

/** One line of hover text, and the row's accessible name. */
export function sessionPrLabel(
  pr: SessionPrRow,
  indicator: SessionPrIndicator,
): string {
  const what =
    indicator === "conflicting"
      ? "has conflicts"
      : indicator === "failing"
        ? "checks failing"
        : indicator === "merged"
          ? "merged"
          : indicator === "checking"
            ? "checks running"
            : indicator === "draft"
              ? "draft"
              : indicator === "closed"
                ? "closed"
                : "open";
  return `${pr.repo}#${pr.number} ${what}`;
}
