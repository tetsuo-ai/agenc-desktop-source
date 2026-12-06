/**
 * The Apply button on a finished Goal's closing message.
 *
 * A completed run leaves its change as a commit outside every branch; this
 * brings it into the project's checked-out branch (src/main/goalApply.ts
 * decides when that is safe). The button reads the repository on mount, so
 * after a restart, or after the change was merged by hand, it says so.
 */

import { useCallback, useEffect, useState, type ReactNode } from "react";

import type { GoalApplyTarget } from "../sessionProjection.js";
// The Apply button is the permission card's button.
import "./permission-request.css";

type ApplyView =
  | { readonly state: "checking" }
  | { readonly state: "ready" }
  | { readonly state: "applying" }
  | { readonly state: "applied"; readonly note: string }
  | { readonly state: "unavailable" }
  | { readonly state: "failed"; readonly message: string };

/** What the message says once the change is in the user's branch. */
export function goalAppliedNote(outcome: "fast-forward" | "merged" | "already-applied"): string {
  if (outcome === "merged") return "Applied to your files with a merge commit.";
  if (outcome === "already-applied") return "Already in your files.";
  return "Applied to your files.";
}

/** The composer's workspace check (Composer.tsx), in the note's ink. */
function AppliedMark(): ReactNode {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path
        d="m2.7 8.4 3.2 3.1 7.4-7.7"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function GoalApply({ target }: { readonly target: GoalApplyTarget }): ReactNode {
  const api = typeof window === "undefined" ? undefined : window.agenc;
  const available = typeof api?.goalApply === "function" && typeof api.goalApplyState === "function";
  const [view, setView] = useState<ApplyView>({ state: "checking" });

  useEffect(() => {
    if (!available) return;
    let live = true;
    void api!
      .goalApplyState(target)
      .then((state) => {
        if (!live) return;
        setView(
          state === "applied"
            ? { state: "applied", note: goalAppliedNote("already-applied") }
            : state === "not-applied"
              ? { state: "ready" }
              : { state: "unavailable" },
        );
      })
      .catch(() => {
        if (live) setView({ state: "ready" });
      });
    return () => {
      live = false;
    };
    // The target's fields, not its object identity, name what to check.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [available, target.runId, target.cwd, target.commit]);

  const apply = useCallback(() => {
    if (!available) return;
    setView({ state: "applying" });
    void api!
      .goalApply(target)
      .then((result) => {
        setView(
          result.ok
            ? { state: "applied", note: goalAppliedNote(result.outcome) }
            : { state: "failed", message: result.message },
        );
      })
      .catch((error: unknown) => {
        setView({ state: "failed", message: error instanceof Error ? error.message : String(error) });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [available, target.runId, target.cwd, target.commit]);

  if (!available || view.state === "checking") return null;
  return (
    <div className="goal-apply">
      {view.state === "ready" && (
        <button type="button" className="goal-apply-btn" onClick={apply}>
          Apply to my files
        </button>
      )}
      {view.state === "applying" && (
        <button type="button" className="goal-apply-btn" disabled>
          Applying
        </button>
      )}
      {view.state === "applied" && (
        <span className="goal-apply-note">
          <AppliedMark />
          {view.note}
        </span>
      )}
      {view.state === "unavailable" && (
        <span className="goal-apply-note">This change is no longer in the repository.</span>
      )}
      {view.state === "failed" && (
        <>
          <span className="goal-apply-error" role="alert">
            {view.message}
          </span>
          <button type="button" className="goal-apply-btn" onClick={apply}>
            Try again
          </button>
        </>
      )}
    </div>
  );
}
