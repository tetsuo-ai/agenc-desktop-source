import { toolRequestPhrase } from "./toolNames.js";
import type { PendingPermission, SubAgentIdentity } from "./types.js";

/**
 * The name a sub-agent is shown under: the nickname it was spawned with, else
 * the last segment of its agent path, else a short form of its session id.
 */
export function subAgentLabel(subAgent: SubAgentIdentity): string {
  const nickname = subAgent.nickname?.trim();
  if (nickname) return nickname;
  const segment = subAgent.agentPath?.split("/").filter(Boolean).at(-1);
  if (segment) return segment.replace(/_/g, " ");
  return subAgent.sessionId.slice(0, 8);
}


/**
 * "Sub-agent Braindance wants to run a command", or null for the session's
 * own request. A Goal run's child is named by its step instead: its agent
 * name is the run id with the step folded in, which reads as noise.
 */
export function subAgentRequestTitle(
  permission: Pick<PendingPermission, "subAgent" | "toolName" | "goalRun">,
): string | null {
  const action = toolRequestPhrase(permission.toolName);
  if (permission.goalRun !== undefined) {
    const step = permission.goalRun.step;
    return step !== undefined
      ? `The goal's ${step} step wants to ${action}`
      : `The goal run wants to ${action}`;
  }
  if (permission.subAgent === undefined) return null;
  return `Sub-agent ${subAgentLabel(permission.subAgent)} wants to ${action}`;
}

/** Whether a pending request belongs to the spawned agent behind this lane. */
export function isRequestFromSubAgent(
  permission: Pick<PendingPermission, "subAgent">,
  lane: { readonly threadId?: string },
): boolean {
  return (
    permission.subAgent !== undefined &&
    lane.threadId !== undefined &&
    permission.subAgent.sessionId === lane.threadId
  );
}
