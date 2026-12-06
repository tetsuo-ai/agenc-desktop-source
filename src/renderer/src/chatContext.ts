import type { ChatContextUsage } from "../../shared/chatUsage.js";
import type { UsageInfo } from "../../shared/types.js";
import { inspectContext, sessionContextWindow } from "./contextInspection.js";
import type { SessionTurnState } from "./sessionProjection.js";
import { measuredContextTokens, type LiveContextMeasurement } from "./sessionUsage.js";

export function coreChatContext(model: string | null, provider: string | null, snapshot: UsageInfo | null,
  call?: LiveContextMeasurement, turn?: SessionTurnState): ChatContextUsage | null {
  const explicit = model !== null && provider !== null && provider !== "daemon";
  const turnId = turn?.turnId ?? turn?.lastOutcome?.turnId;
  if (call && (!turnId || !call.turnId || call.turnId === turnId) && (!explicit || ((!call.model || call.model === model) && (!call.provider || call.provider === provider)))) {
    const window = sessionContextWindow(call.model ?? model, snapshot, call.provider ?? provider);
    return { tokens: measuredContextTokens(call), mark: call.estimated ? "estimated" : "reported", ...(window ? { window } : {}) };
  }
  const result = inspectContext({ model, provider, snapshot, reportedTokens: null });
  return result.used === null ? null : { tokens: result.used, mark: "estimated", ...(result.window ? { window: result.window } : {}) };
}
