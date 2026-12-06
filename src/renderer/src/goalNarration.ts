import { goalCostText, type GoalCostUnknown } from "../../shared/goalCostDisplay.js";
import type { GoalRunRecovery } from "../../shared/types.js";
import { goalFailureReason, isGoalProviderConnectionFailure } from "./goalFailure.js";
import { ownValue } from "../../shared/ownValue.js";
import { providerMeta } from "./providerCatalog.js";

/**
 * What a Goal run says in the chat it was sent from: one message per stage
 * as the stage settles, then a closing message that says where the change
 * is. The run itself lives in Core; these messages are the only place the
 * user reads what each stage did.
 */

/** The run's own record of its reviewer: the review, not prose. */
const REVIEW_TERMINAL_KIND = "agenc.workflow.review-terminal.v1";

export { goalStageChildRunId } from "../../shared/goalChildRuns.js";

/**
 * A stage's final message is written for the machine as much as the user:
 * an agent can append a raw JSON record after its prose. The chat gets the
 * prose; a message that is nothing but JSON gets nothing at all.
 */
export function cleanGoalStageMessage(message: string): string | null {
  const trimmed = message.trim();
  if (/^[[{]/.test(trimmed)) {
    try {
      JSON.parse(trimmed);
      return null;
    } catch {
      // Not a pure JSON payload: keep going.
    }
  }
  let cut = trimmed.length;
  for (const match of trimmed.matchAll(/\n\s*\{/g)) {
    const rest = trimmed.slice((match.index ?? 0) + 1);
    try {
      JSON.parse(rest);
      cut = match.index ?? trimmed.length;
      break;
    } catch {
      // That brace opened prose or a code sample, not a payload.
    }
  }
  const prose = trimmed.slice(0, cut).trim();
  return prose.length > 0 ? prose : null;
}

interface ReviewRecord {
  readonly overallCorrectness?: unknown;
  readonly overallExplanation?: unknown;
  readonly findings?: unknown;
}

/**
 * The review record's text is plain prose, not Markdown. A reviewer quoting
 * a regex such as /^-+|-+$/ put two dollar signs in one paragraph, and the
 * chat rendered everything between them as a math formula.
 */
function plainText(text: string): string {
  return text.replace(/\$/g, "\\$");
}

/**
 * The reviewer's final message is Core's review record, JSON only, so the
 * prose cleaner dropped it whole and the review stage said nothing. Read the
 * verdict, the reviewer's explanation and the finding titles out of it.
 */
function reviewNarration(message: string, verdict: string | undefined): string | null {
  let record: { kind?: unknown; review?: ReviewRecord } | null = null;
  try {
    record = JSON.parse(message.trim()) as { kind?: unknown; review?: ReviewRecord };
  } catch {
    return null;
  }
  if (record === null || typeof record !== "object" || record.kind !== REVIEW_TERMINAL_KIND) return null;
  const review = record.review;
  if (review === undefined || review === null || typeof review !== "object") return null;
  const outcome = verdict === "approved" ? "approved the change"
    : verdict === "rejected" ? "rejected the change"
      : typeof review.overallCorrectness === "string" && review.overallCorrectness.length > 0
        ? `found the change ${review.overallCorrectness}` : "finished";
  const lines = [`Independent review: the reviewer ${outcome}.`];
  if (typeof review.overallExplanation === "string" && review.overallExplanation.trim().length > 0) {
    lines.push("", plainText(review.overallExplanation.trim()));
  }
  const titles = Array.isArray(review.findings)
    ? review.findings
      .map((finding) => (finding !== null && typeof finding === "object" ? (finding as { title?: unknown }).title : undefined))
      .filter((title): title is string => typeof title === "string" && title.trim().length > 0)
    : [];
  if (titles.length > 0) {
    lines.push("", "Findings:", ...titles.map((title) => `- ${plainText(title.trim())}`));
  }
  return lines.join("\n");
}

/** The chat message for one settled stage, or null when it has nothing to say. */
export function goalStageNarration(
  stage: string,
  message: string,
  verdict?: string,
): string | null {
  if (stage.replace(/^workflow\./, "") === "review") {
    const review = reviewNarration(message, verdict);
    if (review !== null) return review;
  }
  if (stage.replace(/^workflow\./, "") === "plan") {
    message = message.replace(/^```agenc-verification\s*\n([\s\S]*?)^```\s*$/gm, (block, body: string) => {
      try {
        const checks: unknown = JSON.parse(body);
        if (!Array.isArray(checks) || checks.length === 0 || !checks.every(check => typeof check === "string")) return block;
        return "### Planned verification\n\n" + checks.map(check => {
          const fence = "`".repeat(Math.max(0, ...(check.match(/`+/g) ?? []).map((run: string) => run.length)) + 1);
          return `- ${fence} ${check} ${fence}`;
        }).join("\n");
      } catch { return block; }
    });
  }
  return cleanGoalStageMessage(message);
}

/** The delivered commit, from Core's final message for a completed run. */
export function goalDeliveredCommit(finalMessage: string | null | undefined): string | null {
  const match = /verified change completed at ([0-9a-f]{40})\b/.exec(finalMessage ?? "");
  return match?.[1] ?? null;
}

/**
 * The notice when a Goal run ends. A run the user stopped ended the way they
 * asked, so it is not an error: it read "Goal run cancelled." in red.
 *
 * Only the app knows the user stopped it. Core ends a user's cancel as
 * `cancelled` with no stop reason, and it ends a run whose deadline passed
 * the same way (admission cancels it: "workflow cancelled at <step>:
 * deadline_expired"). A spend cap ends a run `failed` with
 * `budget_exhausted`. Both of those stay errors.
 */
export function goalRunEndNotice(input: {
  readonly status: string;
  readonly finalMessage?: string | null | undefined;
  readonly stopReason?: string | undefined;
  /** The user pressed stop on this run. */
  readonly cancelledByUser?: boolean;
  /** Core's words for the failed step, from the run's journal. */
  readonly detail?: string | null | undefined;
}): { readonly tone: "info" | "error"; readonly text: string } {
  if (input.status === "completed") {
    return { tone: "info", text: "Goal run finished: the change is saved as a commit for you to apply." };
  }
  if (input.status === "cancelled" && input.cancelledByUser === true) {
    return { tone: "info", text: "Goal run cancelled." };
  }
  return { tone: "error", text: goalStoppedSentence(input) };
}

/**
 * Why a run stopped, in words. Core's stop reasons (WORKFLOW_STOP_REASONS)
 * are codes; the app never shows them.
 */
const GOAL_STOP_REASONS: Readonly<Record<string, string>> = {
  verification_failed: "verification did not establish that the goal was complete",
  review_rejected: "the review did not approve the change",
  base_moved_conflict: "the project changed while it worked, so its change no longer fits",
  budget_exhausted: "it reached a run limit",
  policy_denied: "a permission rule blocked one of its steps",
  approval_required: "one of its steps needed an approval it could not ask for",
  unknown_outcome_effect: "it could not tell whether one of its actions finished",
  evidence_invalid: "it could not confirm its own results",
  step_retries_exhausted: "one of its steps kept failing",
  requirement_conflict: "the planner found conflicting requirements",
};

/**
 * Core's words for a stopped Goal's failed step (the main process reads
 * them from the run's journal), as a plain reason. Core's step reason is
 * only "its steps kept failing"; the child's message says why: no credits,
 * an unpriced model under the spending limit, or a provider that rejected
 * the request. Null when it names nothing a person can act on.
 */
export function goalStopDetailReason(detail: string | null | undefined): string | null {
  if (typeof detail !== "string") return null;
  const text = detail.replace(/\s+/g, " ").trim();
  const classified = goalFailureReason(text);
  if (classified !== null && !classified.includes("no credits")) return classified;
  if (isGoalProviderConnectionFailure(text) && classified === null)
    return "it could not connect to the selected provider. Check its sign-in or API key in Settings, then try again";
  const source = /child errored: ([a-z0-9][a-z0-9-]*) (error:|authentication failed)/i.exec(text);
  // Core also records funds failures directly as turn_failed or LLMFundsError.
  // Recognize those wrappers for billing without changing other fallbacks.
  const billingSource = source ?? /(?:^|child errored: |turn_failed: )(?:LLMFundsError: )?([a-z0-9][a-z0-9-]*) (?:error:|authentication failed)/i.exec(text);
  if (billingSource === null) return classified;
  const id = billingSource[1]!.toLowerCase();
  const provider = providerMeta(id)?.name ?? "the provider";
  if (/insufficient (?:balance|credits?|funds|quota)|no credits|out of credits|credit balance|balance is too low|exceeded your current quota|payment required|\bHTTP 402\b/i.test(text)
    || /\bLLMFundsError\b|\b(?:provider credits or billing quota|credits?|billing quota) exhausted\b|refuses the request for the account's plan or quota/i.test(text)) {
    return `${provider} says the account has no credits left`;
  }
  if (source === null) return null;
  if (source[2]!.toLowerCase() === "authentication failed") {
    const status = /\bHTTP (\d{3})\b/.exec(text)?.[1];
    return `${provider} refused access${status !== undefined ? ` (HTTP ${status})` : ""}. Check the API key and credits`;
  }
  // Provider errors are diagnostic data, not UI copy. Even apparently plain
  // excerpts can contain field names, request ids, markup or internal codes.
  return "the provider rejected a request";
}

/**
 * A run whose own setup failed before any agent ran says so: Core names the
 * step in its final message ("workflow.worktree failed terminally after 2
 * attempt(s). git worktree add failed: ..."). Its git words stay in the run
 * evidence; the person learns that the Goal never got a copy to work in.
 */
export function goalFailedSetupReason(finalMessage: string | null | undefined): string | null {
  if (typeof finalMessage !== "string") return null;
  return /^\s*workflow\.worktree failed\b/u.test(finalMessage)
    ? "it could not set up its own copy of the project to work in"
    : null;
}

/** A run the user stopped is said elsewhere. */
export function goalStoppedSentence(input: {
  readonly status: string;
  readonly finalMessage?: string | null | undefined;
  readonly stopReason?: string | undefined;
  /** Core's words for the failed step, from the run's journal. */
  readonly detail?: string | null | undefined;
}): string {
  const budgetDetail = /^The Goal stopped because (?:the next action could not fit within the remaining (?:(?:token|cost) )?budget|its deadline was reached)\./.exec(input.finalMessage?.trim() ?? "");
  if (budgetDetail !== null && (input.stopReason === "budget_exhausted" || input.status === "cancelled")) return budgetDetail[0];
  if (input.stopReason === "requirement_conflict" && input.finalMessage?.trim().startsWith("The planner found conflicting requirements: ")) {
    return input.finalMessage.trim();
  }
  // Core ends a run whose deadline passed as cancelled, with no reason.
  if (input.status === "cancelled" && input.stopReason === undefined) {
    return "The Goal stopped before it finished.";
  }
  if (input.stopReason === "verification_failed" && input.finalMessage?.trim()) {
    return `The Goal stopped. ${input.finalMessage.trim()}`;
  }
  const specific = input.stopReason === "step_retries_exhausted"
    ? goalStopDetailReason(input.detail) ?? goalFailedSetupReason(input.finalMessage)
    : null;
  if (specific !== null) return `The Goal stopped: ${specific}.`;
  const reason = input.stopReason === undefined ? undefined : ownValue(GOAL_STOP_REASONS, input.stopReason) ?? goalFailureReason(input.stopReason);
  return `The Goal stopped: ${reason ?? "it could not finish"}.`;
}

/**
 * How a run ends in its chat. Core never touches the user's checkout: a
 * completed run leaves its change as a commit under `refs/agenc/runs/<run>`,
 * outside every branch. The closing message used to say only "Done", so the
 * user looked for the change in their files and did not find it. It now
 * names the commit and how to take it, in words that stay true after the
 * change is applied.
 */
function codeSpan(text: string): string {
  const fence = "`".repeat(Math.max(0, ...(text.match(/`+/g) ?? []).map(run => run.length)) + 1);
  return `${fence} ${text.replace(/\r?\n/g, " ")} ${fence}`;
}

function goalRecoveryMessage(recovery: GoalRunRecovery | undefined): string {
  if (recovery === undefined) return "";
  const worktree = recovery.worktreePath === undefined ? ""
    : ` Work is preserved in ${codeSpan(recovery.worktreePath)}${recovery.branch === undefined ? "" : ` on branch ${codeSpan(recovery.branch)}`}. Review those files before applying any changes.`;
  const evidence = recovery.evidencePath === undefined ? ""
    : ` Run evidence is saved in ${codeSpan(recovery.evidencePath)}.`;
  return worktree + evidence;
}

export function goalClosingMessage(input: {
  readonly runId: string;
  readonly costUsd?: number;
  readonly costEstimated?: boolean;
  readonly costUnknown?: GoalCostUnknown;
  readonly recovery?: GoalRunRecovery;
  readonly status: string;
  readonly stopReason?: string | undefined;
  readonly check?: string | undefined;
  readonly finalMessage?: string | null | undefined;
  /** The message carries the "Apply to my files" button. */
  readonly applyButton?: boolean;
  /** The user pressed stop on this run. */
  readonly cancelledByUser?: boolean;
  /** Core's words for the failed step, from the run's journal. */
  readonly detail?: string | null | undefined;
}): string {
  const estimate = input.costUsd !== undefined || input.costUnknown !== undefined ? ` ${goalCostText(input)}` : "";
  const recovery = goalRecoveryMessage(input.recovery);
  if (input.status !== "completed") {
    // Core never touches the checkout, so a stopped run changed nothing there.
    const stopped = input.status === "cancelled" && input.cancelledByUser === true
      ? "You stopped the Goal."
      : goalStoppedSentence(input);
    return `${stopped} Your files are unchanged.${recovery}${estimate}`;
  }
  const check = input.check?.trim();
  const proof = check === undefined || check.length === 0
    ? "The change passed its planned verification commands, a verification agent and an independent review."
    : check === "true"
      ? "This project has no test command, so a verification agent and an independent review judged the change."
      : `The change passed \`${check}\`, a verification agent and an independent review.`;
  const commit = goalDeliveredCommit(input.finalMessage);
  const target = commit !== null ? commit.slice(0, 12) : `refs/agenc/runs/${input.runId}`;
  const saved = commit !== null
    ? `It is saved as commit \`${target}\`.`
    : `It is saved under the git ref \`${target}\`.`;
  // True before and after the change is applied: the message stays in the
  // chat, and the button under it says when the change is in the files.
  const how = input.applyButton === true
    ? `Your files change only when you apply it: with Apply to my files below, or with \`git merge ${target}\` in the project folder.`
    : `Your files change only when you apply it: run \`git merge ${target}\` in the project folder.`;
  return `Done. ${proof} ${saved} ${how}${recovery}${estimate}`;
}

/** Hide only the app's recorded cost suffix, including messages saved before
 * this preference existed. Keep stored text intact so opting in restores it. */
export function goalNarrationDisplayText(text: string, showCostInGoals: boolean): string {
  return showCostInGoals ? text : text.replace(/ (?:Estimated cost|Cost): <?\$[0-9]+\.[0-9]{2}\.$/, "")
    .replace(/ Cost unavailable(?:: some (?:usage is unpriced|charges are unresolved))?\.$/, "");
}
