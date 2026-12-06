import { useEffect, useRef, useState, type ReactNode } from "react";
import type { GoalRunStatus } from "../../../shared/types.js";
import { goalCostText } from "../../../shared/goalCostDisplay.js";
import type { GoalApplyTarget } from "../sessionProjection.js";
import { readPendingGoalContinuation, type GoalContinuationDraft, type PendingGoalContinuation } from "../goalContinuation.js";
import "./permission-request.css";

export type ContinueGoal = (target: GoalApplyTarget, draft: GoalContinuationDraft) => Promise<void>;

export function GoalContinue({ target, onContinue }: {
  readonly target: GoalApplyTarget;
  readonly onContinue: ContinueGoal;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<GoalRunStatus | null>(null);
  const [pending, setPending] = useState<PendingGoalContinuation | null>(null);
  const [draft, setDraft] = useState<GoalContinuationDraft>({ goal: "", maxCostUsd: "", maxHours: "" });
  const [busy, setBusy] = useState(false);
  const [started, setStarted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setSource(null);
    setError(null);
    try { setPending(readPendingGoalContinuation(target.runId, window.localStorage)); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "The saved request is unavailable."); }
    void window.agenc.goalStatus(target.runId).then(status => {
      if (!live) return;
      if (status.runId !== target.runId || !status.terminal || status.status !== "completed" || status.completedResult === undefined) {
        setError("Only a completed Goal with a retained result can be continued.");
        return;
      }
      setSource(status);
    }).catch(() => { if (live) setError("The completed result could not be checked. Reconnect and reopen Continue Goal."); });
    return () => { live = false; };
  }, [open, target.runId]);

  const submit = async (): Promise<void> => {
    if (busy || source?.completedResult === undefined) return;
    setBusy(true);
    setError(null);
    try {
      await onContinue({ ...target, commit: source.completedResult.headCommit }, draft);
      setStarted(true);
      setOpen(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The continuation could not be confirmed. Retry the same request.");
      try { setPending(readPendingGoalContinuation(target.runId, window.localStorage)); } catch { /* Keep the existing recovery warning. */ }
    } finally { setBusy(false); }
  };
  if (started) return <div className="goal-apply"><span className="goal-apply-note">Continuation started. Follow-ups go to chat.</span></div>;
  if (!open) return <div className="goal-apply"><button type="button" className="goal-apply-btn" onClick={() => setOpen(true)}>Continue Goal</button></div>;
  return <GoalContinueForm source={source} pending={pending} draft={draft} busy={busy} error={error}
    onDraft={setDraft} onSubmit={() => { void submit(); }} onClose={() => setOpen(false)} />;
}

export function GoalContinueForm({ source, pending, draft, busy, error, onDraft, onSubmit, onClose }: {
  readonly source: GoalRunStatus | null;
  readonly pending: PendingGoalContinuation | null;
  readonly draft: GoalContinuationDraft;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onDraft: (draft: GoalContinuationDraft) => void;
  readonly onSubmit: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const formRef = useRef<HTMLElement>(null);
  const eligible = source?.terminal === true && source.status === "completed" && source.completedResult !== undefined;
  // Source inspection expands this card after its initial render. Keep its
  // action row inside the transcript viewport above the fixed composer.
  useEffect(() => {
    formRef.current?.scrollIntoView({ block: "nearest" });
  }, [eligible]);
  return <section ref={formRef} className="goal-continuation" aria-label="Continue Goal">
    <strong>Continue Goal</strong>
    {eligible && source.completedResult !== undefined ? <>
      <p>Start from completed commit <code>{source.completedResult.headCommit}</code>.</p>
      <p>Previous run: {goalCostText(source)} Series so far: {goalCostText({ costUsd: source.completedResult.cumulativeCostUsd ?? undefined, costEstimated: source.completedResult.cumulativeCostEstimated })}</p>
      <p>This starts a new run with an additional budget. Its cost is unavailable until usage is reported.</p>
      {pending !== null && <p>Retry uses the same request and limits. Deadline: {new Date(pending.request.deadlineAt).toLocaleString()}.</p>}
      <label>New objective<textarea maxLength={10000} rows={3} disabled={busy || pending !== null} value={pending?.request.goal ?? draft.goal} onChange={event => onDraft({ ...draft, goal: event.target.value })} /></label>
      <div className="goal-continuation-bounds">
        <label>Additional cost limit (USD)<input type="number" min="0.000001" step="any" disabled={busy || pending !== null} value={pending?.request.maxCostUsd ?? draft.maxCostUsd} onChange={event => onDraft({ ...draft, maxCostUsd: event.target.value })} /></label>
        {pending === null && <label>Time limit (hours)<input type="number" min="0.000001" step="any" disabled={busy} value={draft.maxHours} onChange={event => onDraft({ ...draft, maxHours: event.target.value })} /></label>}
      </div>
    </> : <p>Checking the completed result.</p>}
    {error !== null && <p className="goal-apply-error" role="alert">{error}</p>}
    <div className="goal-apply">
      {eligible && <button className="goal-apply-btn" type="button" disabled={busy} onClick={onSubmit}>{busy ? "Starting" : pending !== null ? "Retry same continuation" : "Start continuation"}</button>}
      <button className="goal-apply-btn" type="button" disabled={busy} onClick={onClose}>Close</button>
    </div>
  </section>;
}
