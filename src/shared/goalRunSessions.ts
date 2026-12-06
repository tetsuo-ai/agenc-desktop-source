/**
 * Sessions Core keeps for a Goal run (the verified-change workflow).
 *
 * A Goal run is narrated into the chat it was sent from. Core also keeps
 * sessions of its own for the run, and `session.list` returns them next to
 * the user's chats:
 *
 * - the run's own session, whose id is the run id (`wf-<uuid>`, minted by
 *   Core's VerifiedChangeWorkflowController);
 * - the plan, implement and verify steps, which run in the run's worktree
 *   `<repo>/.agenc-worktrees/m5-<run>` (workflowWorktreeSlug);
 * - the independent reviewer, a review delegate (`review-<sha256>`, from
 *   deriveReviewChildSessionId) whose admission owner is the run. Other
 *   review delegates share that id shape: a chat's /review, the guardian
 *   reviewer and the session /goal feature. Only the owner tells them apart.
 *
 * None of them is a chat. Shown as one, each appeared in the sidebar under
 * the folder's name, and opening the run's own row failed with "could not
 * verify its agent after a resume attempt".
 */
const RUN_SESSION_ID = /^wf-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REVIEW_DELEGATE_ID = /^review-[0-9a-f]{64}$/;
const RUN_WORKTREE = /(^|\/)\.agenc-worktrees\/m5-[a-z0-9]+(\/|$)/;

export function isReviewDelegateSession(sessionId: string): boolean {
  return REVIEW_DELEGATE_ID.test(sessionId);
}

export function isGoalRunSession(session: {
  readonly sessionId: string;
  readonly cwd?: string | undefined;
  /** The admission owner Core recorded for the session, when known. */
  readonly parentRunId?: string | undefined;
}): boolean {
  if (RUN_SESSION_ID.test(session.sessionId)) return true;
  if (RUN_WORKTREE.test((session.cwd ?? "").replace(/\\/g, "/"))) return true;
  return isReviewDelegateSession(session.sessionId) &&
    session.parentRunId !== undefined && RUN_SESSION_ID.test(session.parentRunId);
}
