import type { AgencPromptEvent } from "../vendor/agenc-sdk/index.js";
import type { SubAgentIdentity } from "../shared/types.js";
import type { InspectedTurnNotification } from "./turn-notification.js";

/**
 * Core forwards a spawned sub-agent's approval to its owner's clients on the
 * owner's session, stamped with the child's session id and the child's own
 * turn id. No turn this app drives ever carries that turn id, so the request
 * must be recognised before turn ownership is checked, or it is dropped and
 * the child (and its parent's wait_agent) blocks until Stop.
 */
export function subAgentOfPermissionRequest(
  sessionId: string,
  event: AgencPromptEvent | null,
): SubAgentIdentity | null {
  if (event?.type !== "permission_request") return null;
  const source = event.sourceConversationId;
  if (source === undefined || source === sessionId) return null;
  return {
    sessionId: source,
    ...(event.sourceAgentNickname !== undefined
      ? { nickname: event.sourceAgentNickname }
      : {}),
    ...(event.sourceAgentPath !== undefined
      ? { agentPath: event.sourceAgentPath }
      : {}),
  };
}

/**
 * The permission occurrence a `permission_decision` settles. Core records one
 * for every outcome, including a Stop, a timeout and another client's answer,
 * and forwards a child's under the same occurrence id as its request.
 */
export function settledPermissionRequestId(
  raw: InspectedTurnNotification,
): string | null {
  if (raw.eventType !== "permission_decision" || raw.payload === null) return null;
  const id = raw.payload.requestId ?? raw.payload.requestEventId;
  return typeof id === "string" && id.length > 0 ? id : null;
}
