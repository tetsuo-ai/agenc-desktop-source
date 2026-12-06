/**
 * A Goal run's children ask for approval through the run, not through a
 * chat. Core holds each request on the workflow's own session, lists it on
 * `run.status` as `pendingRequests`, and takes the answer as `tool.approve`
 * or `tool.deny` with the run id as the session. Nothing else carries it:
 * no event reaches any chat, so an app that ignores the listing leaves the
 * child waiting until the run's deadline.
 */

import { ownValue } from "../shared/ownValue.js";

import {
  fileWritePreviewFromValue,
  type AgencPermissionRequest,
  type JsonObject,
} from "../vendor/agenc-sdk/index.js";
import type { GoalRunApprovalSource, SubAgentIdentity } from "../shared/types.js";

/** One request a Goal run's child is waiting on, as `run.status` lists it. */
export interface GoalApprovalRequest {
  readonly requestId: string;
  /** The child's own session. */
  readonly sessionId: string;
  readonly toolName: string;
  readonly turnId?: string;
  readonly input?: JsonObject;
  readonly reason?: string;
  readonly planContent?: string;
  readonly planFilePath?: string;
  readonly fileWritePreview?: unknown;
  readonly sourceAgentNickname?: string;
  readonly sourceAgentPath?: string;
}

function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * The requests in a `run.status` listing that belong to `runId`, once each.
 * A cross-provider consent is never among them (Core refuses one for a
 * workflow before it is asked), and one that claims it is dropped rather
 * than shown without its disclosure.
 */
export function goalApprovalRequests(
  runId: string,
  listing: unknown,
): readonly GoalApprovalRequest[] {
  if (!Array.isArray(listing)) return [];
  const seen = new Set<string>();
  const requests: GoalApprovalRequest[] = [];
  for (const item of listing) {
    if (!isJsonObject(item) || item.ownerRunId !== runId) continue;
    if (item.kind === "cross_provider_spawn") continue;
    const requestId = nonEmpty(item.requestId);
    const sessionId = nonEmpty(item.sessionId);
    const toolName = nonEmpty(item.toolName);
    if (requestId === undefined || sessionId === undefined || toolName === undefined) continue;
    if (seen.has(requestId)) continue;
    seen.add(requestId);
    requests.push({
      requestId,
      sessionId,
      toolName,
      ...(nonEmpty(item.turnId) !== undefined ? { turnId: item.turnId as string } : {}),
      ...(isJsonObject(item.input) ? { input: item.input } : {}),
      ...(nonEmpty(item.reason) !== undefined ? { reason: item.reason as string } : {}),
      ...(typeof item.planContent === "string" ? { planContent: item.planContent } : {}),
      ...(typeof item.planFilePath === "string" ? { planFilePath: item.planFilePath } : {}),
      ...(item.fileWritePreview !== undefined ? { fileWritePreview: item.fileWritePreview } : {}),
      ...(nonEmpty(item.sourceAgentNickname) !== undefined
        ? { sourceAgentNickname: item.sourceAgentNickname as string } : {}),
      ...(nonEmpty(item.sourceAgentPath) !== undefined
        ? { sourceAgentPath: item.sourceAgentPath as string } : {}),
    });
  }
  return requests;
}

/** How a workflow step is named on a card. */
const STEP_WORDS: Readonly<Record<string, string>> = {
  plan: "plan",
  implement: "implement",
  verify_agent: "verify",
  verify: "verify",
  review: "review",
};

/**
 * The step a child belongs to. Core names each child after its run and step
 * (`wf-…:implement#1` folded to `wf_…_implement_1`) and spawns it under
 * `/root`, so the agent path names the step; a nested child carries its
 * step's segment further up the path. When the path says nothing, the step
 * the run is on is the one asking: a run's steps never overlap.
 */
export function goalChildStep(
  runId: string,
  agentPath: string | undefined,
  runningStage: string | undefined,
): string | undefined {
  const prefix = `${runId.toLowerCase().replace(/[^a-z0-9_]+/g, "_")}_`;
  for (const segment of agentPath?.split("/") ?? []) {
    if (!segment.startsWith(prefix)) continue;
    const match = /^([a-z_]+?)_\d+$/.exec(segment.slice(prefix.length));
    const word = match === null ? undefined : ownValue(STEP_WORDS, match[1]!);
    if (word !== undefined) return word;
  }
  const stage = runningStage?.replace(/^workflow\./, "");
  return stage === undefined ? undefined : ownValue(STEP_WORDS, stage);
}

/**
 * The card for a Goal run's request. It shows in the chat the run narrates
 * into (`chatSessionId`) under the child's own turn id, which no turn of
 * that chat owns, so it never reads as the chat's turn asking.
 */
export function goalApprovalCard(
  runId: string,
  chatSessionId: string,
  request: GoalApprovalRequest,
  runningStage: string | undefined,
): {
  readonly request: AgencPermissionRequest;
  readonly subAgent: SubAgentIdentity;
  readonly goalRun: GoalRunApprovalSource;
} {
  const fileWritePreview = fileWritePreviewFromValue(request.fileWritePreview);
  const step = goalChildStep(runId, request.sourceAgentPath, runningStage);
  return {
    request: {
      type: "permission_request",
      sessionId: chatSessionId,
      requestId: request.requestId,
      permissions: [],
      turnId: request.turnId ?? `goal-run:${runId}`,
      toolName: request.toolName,
      ...(request.input !== undefined ? { input: request.input } : {}),
      ...(request.reason !== undefined ? { reason: request.reason } : {}),
      ...(request.planContent !== undefined ? { planContent: request.planContent } : {}),
      ...(request.planFilePath !== undefined ? { planFilePath: request.planFilePath } : {}),
      ...(fileWritePreview !== undefined ? { fileWritePreview } : {}),
    },
    subAgent: {
      sessionId: request.sessionId,
      ...(request.sourceAgentNickname !== undefined ? { nickname: request.sourceAgentNickname } : {}),
      ...(request.sourceAgentPath !== undefined ? { agentPath: request.sourceAgentPath } : {}),
    },
    goalRun: { runId, ...(step !== undefined ? { step } : {}) },
  };
}
