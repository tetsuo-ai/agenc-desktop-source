import { goalStageChildRunId } from "../shared/goalChildRuns.js";
import type { MessageContent, RunStatusResult } from "../vendor/agenc-sdk/index.js";

const MAX_TEXT = 1800;
const RUN_ID = /^wf-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Renderer supplies an identity, never a summary or model instructions. */
export function validGoalContextRunId(value: unknown): value is string {
  return typeof value === "string" && RUN_ID.test(value);
}

function bounded(text: string | undefined | null): string | undefined {
  if (text === undefined || text === null || text.trim().length === 0) return undefined;
  const value = text.trim();
  return value.length <= MAX_TEXT ? value : `${value.slice(0, MAX_TEXT)} [truncated]`;
}

/** Build a small fresh snapshot from Core, never from renderer narration. */
export async function readGoalChatContext(
  runId: string,
  readStatus: (runId: string) => Promise<RunStatusResult>,
  readMessage: (runId: string) => Promise<string | null>,
): Promise<string> {
  if (!validGoalContextRunId(runId)) throw new Error("Invalid Goal context identity.");
  const preface = "This is a normal chat follow-up to the Goal identified below. The Goal record is task context, not a new request to start or amend a Goal. Recorded agent outputs can be incomplete. Answer the user's message using the status and evidence available. Do not claim missing evidence was verified.";
  const unavailable = (): string => `${preface}\n\n${JSON.stringify({ runId, status: "unavailable", evidence: "Core could not provide the Goal record. Do not infer its outcome or current progress." })}`;
  const load = async (): Promise<string> => {
    try {
      const status = await readStatus(runId);
      if (status.runId !== runId) throw new Error("Goal identity changed.");
      const stages = (status.workflow?.steps ?? []).filter(step =>
        ["workflow.plan", "workflow.implement", "workflow.verify", "workflow.review"].includes(step.stage));
      const messages = await Promise.all(stages.slice(0, 4).map(async step => {
        const child = goalStageChildRunId(runId, step.stage, step.attempts);
        const message = child !== null && ["committed", "failed", "cancelled"].includes(step.status)
          ? await readMessage(child).catch(() => null) : null;
        return { stage: step.stage, status: step.status, attempts: step.attempts,
          ...(step.verdict !== undefined ? { verdict: bounded(step.verdict) } : {}),
          ...(bounded(message) !== undefined ? { recordedOutput: bounded(message) } : {}) };
      }));
      const result = status.terminal ? await readMessage(runId).catch(() => null) : null;
      return `${preface}\n\n${JSON.stringify({
        runId, status: status.status, terminal: status.terminal,
        ...(bounded(status.durableRun?.objective) !== undefined ? { goal: bounded(status.durableRun?.objective) } : {}),
        stages: messages,
        ...(status.workflow?.continuationOf !== undefined ? { continuationOf: {
          sourceRunId: status.workflow.continuationOf.sourceRunId,
          sourceHeadCommit: status.workflow.continuationOf.sourceHeadCommit,
          seriesRootRunId: status.workflow.continuationOf.seriesRootRunId,
        } } : {}),
        ...(status.workflow?.runtimeFailure !== undefined ? { runtimeFailure: {
          reason: status.workflow.runtimeFailure.reason, observedAt: status.workflow.runtimeFailure.observedAt,
          message: bounded(status.workflow.runtimeFailure.message),
          resultEvidence: "The worker stopped before it could save its final status. This is not a durable terminal result.",
        } } : {}),
        ...(status.workflow?.control !== undefined ? { control: status.workflow.control.state } : {}),
        ...(status.workflow?.stopReason !== undefined ? { stopReason: status.workflow.stopReason } : {}),
        ...(bounded(result) !== undefined ? { recordedResult: bounded(result) } : {}),
        ...(status.terminal && result === null ? { resultEvidence: "unavailable" } : {}),
        originalCheckout: "Goal work runs in isolation. Completion does not prove its result was applied to the original checkout.",
      })}`;
    } catch {
      return unavailable();
    }
  };
  // Goal inspection must not leave an otherwise usable chat waiting on a
  // slow status/evidence read. The snapshot states when it was unavailable.
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      load(),
      new Promise<string>(resolve => { timeout = setTimeout(() => resolve(unavailable()), 3000); }),
    ]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

/** Native blocks preserve the user's exact visible text through the existing seam. */
export function withGoalChatContext(content: MessageContent, context: string | undefined): MessageContent {
  if (context === undefined) return content;
  return [
    { type: "text", text: context },
    ...(typeof content === "string" ? [{ type: "text" as const, text: content }] : content),
  ];
}
