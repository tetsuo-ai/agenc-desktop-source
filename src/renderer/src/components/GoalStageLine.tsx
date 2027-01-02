/**
 * The stage a verified-change run is on, as one line above the input.
 *
 * A run moves through seven stages and only ever occupies one of them, so
 * the line is replaced rather than added to: a transcript full of "Planning
 * the change." / "Making the change." is a log of what is already over. The
 * chat above keeps the agent's own working indicator; this says which part
 * of the run is under way.
 */

import { goalCostText, type GoalCostUnknown } from "../../../shared/goalCostDisplay.js";
import { ownValue } from "../../../shared/ownValue.js";

import type { GoalRunControl, GoalRunRecovery, GoalRunRuntimeFailure } from "../../../shared/types.js";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

import { useComposerSheetBox } from "./composerSheet.js";

/** What each workflow stage is called where the user can read it. */
const STAGE_WORDS: Readonly<Record<string, string>> = {
  intake: "reading the goal",
  worktree: "taking a worktree",
  plan: "planning the change",
  implement: "making the change",
  verify: "proving it",
  review: "independent review",
  finalize: "recording the result",
};

/** One clause on what that stage actually does, set beside the name. */
const STAGE_DESCRIPTIONS: Readonly<Record<string, string>> = {
  intake: "the goal is frozen into a spec",
  worktree: "an isolated checkout, your tree untouched",
  plan: "a fresh agent reads the repo and writes the plan",
  implement: "editing files in the worktree",
  verify: "running the verification command",
  review: "an independent reviewer reads the patch",
  finalize: "committing and sealing the evidence",
};

/**
 * The run's mark: the sidebar's running-session dot, the same size and the
 * same pulse. It sits in a slot set in the row's own type, so it centres on
 * the first line's lowercase letters whatever the font.
 */
function StageMark(): ReactNode {
  return (
    <span className="goal-stage-lead" aria-hidden="true">
      <span className="goal-stage-mark" />
    </span>
  );
}

export function goalStageLabel(stage: string | undefined): string {
  const bare = (stage ?? "").trim().replace(/^workflow\.\s*/, "");
  // Keep prototype keys literal, including the underscores in __proto__.
  if (Object.hasOwn(Object.prototype, bare)) return bare;
  return ownValue(STAGE_WORDS, bare) ?? (bare.replace(/[_\s]+/g, " ").trim() || "starting the run");
}

export function GoalStageLine({
  stage,
  statusMessage,
  control,
  runtimeFailure,
  recovery,
  controlBusy = false,
  cancelPending = false,
  onPause,
  onResume,
  onCancel,
  costUsd,
  costEstimated,
  costUnknown,
  showCostInGoals = false,
}: {
  readonly stage: string | undefined;
  readonly statusMessage?: string | null;
  readonly control?: GoalRunControl;
  readonly runtimeFailure?: GoalRunRuntimeFailure;
  readonly recovery?: GoalRunRecovery;
  readonly controlBusy?: boolean;
  readonly cancelPending?: boolean;
  readonly onPause?: () => void;
  readonly onResume?: () => void;
  readonly onCancel?: () => void;
  readonly costUsd?: number;
  readonly costEstimated?: boolean;
  readonly costUnknown?: GoalCostUnknown;
  readonly showCostInGoals?: boolean;
}): ReactNode {
  const stopped = runtimeFailure !== undefined;
  const paused = control?.state === "paused";
  const pausing = control?.state === "pause_requested";
  const label = stopped ? "Goal stopped" : statusMessage != null ? "checking Goal status"
    : paused ? "Goal paused" : pausing ? "Goal pausing" : goalStageLabel(stage);
  const description = stopped
    ? "Check storage, then restart the daemon."
    : statusMessage ?? (paused
    ? "Resume keeps its limits."
    : pausing ? "Finishes this stage first."
    : (
    stage === undefined
      ? "the daemon is opening the run"
      : ownValue(STAGE_DESCRIPTIONS, stage.replace(/^workflow\./, "")) ?? ""));
  const costText = showCostInGoals ? goalCostText({ costUsd, costEstimated, costUnknown }) : "";
  const fullDescription = stopped
    ? "Its final status could not be saved. Check disk space and storage access, then restart the daemon to recover."
    : paused ? "Resume keeps this run and its original limits. The time limit keeps counting while paused."
    : description;
  const title = [
    label,
    fullDescription,
    ...(stopped && statusMessage != null ? [statusMessage] : []),
    ...(stopped && recovery?.worktreePath !== undefined ? [`Retained work: ${recovery.worktreePath}`] : []),
    ...(stopped && recovery?.evidencePath !== undefined ? [`Evidence: ${recovery.evidencePath}`] : []),
    costText,
  ].filter(Boolean).join("\n");
  const box = useComposerSheetBox(label);

  return createPortal(
    <div
      className={`goal-stage-line${paused || stopped ? " goal-stage-paused" : ""}`}
      style={box === null ? undefined : { ...box, position: "fixed" }}
    >
      <StageMark />
      <span className="goal-stage-text" title={title}>
        <span className="goal-stage-name">{label}</span>
        {description.length > 0 && (
          <span className="goal-stage-desc">{description}</span>
        )}
        {costText.length > 0 && <span className="goal-stage-desc">{costText}</span>}
      </span>
      {!stopped && (onPause !== undefined || onResume !== undefined || onCancel !== undefined) && (
        <span className="goal-stage-actions">
          {paused && onResume !== undefined
            ? <button disabled={controlBusy || cancelPending || control?.suspensionId === undefined} onClick={onResume} aria-label="Resume Goal with original limits">{controlBusy ? "resuming" : "resume"}</button>
            : onPause !== undefined && <button disabled={controlBusy || cancelPending || pausing} onClick={onPause} aria-label="Pause Goal">{pausing || controlBusy ? "pausing" : "pause"}</button>}
          {onCancel !== undefined && <button disabled={controlBusy || cancelPending} onClick={onCancel} aria-label="Cancel Goal">{cancelPending ? "cancelling" : "cancel"}</button>}
        </span>
      )}
    </div>,
    document.body,
  );
}
