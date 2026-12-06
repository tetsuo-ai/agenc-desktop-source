import type { GoalRunStatus } from "../shared/types.js";
import type { RunResultResult, RunStatusResult, RunUsageTotals } from "../vendor/agenc-sdk/index.js";

function nonnegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** Never turn missing accounting or unsettled reservations into zero spend. */
export function goalCostProjection(
  status: RunStatusResult,
  result: RunResultResult | null,
): Pick<GoalRunStatus, "costUsd" | "costEstimated" | "costUnknown" | "tokens"> {
  const admission = status.admission;
  const usage: RunUsageTotals | null | undefined = status.workflow?.runtimeFailure?.usage
    ?? (result?.runId === status.runId && result?.output?.available === true ? result.output.usage : null);
  const tokens = nonnegative(usage?.totalTokens) ? usage.totalTokens
    : nonnegative(admission?.actualTokens) ? admission.actualTokens
    : nonnegative(admission?.usedTokens) ? admission.usedTokens : 0;
  if ((admission?.unpricedActualReservationCount ?? 0) > 0) return { tokens, costUnknown: "unpriced" };
  if (admission?.currentStatus === "held_unknown" || (admission?.reservationStatusCounts?.held_unknown ?? 0) > 0
    || (status.terminal && (admission?.openReservationCount ?? 0) > 0)) return { tokens, costUnknown: "unresolved" };
  if (usage !== null && usage !== undefined) {
    if (usage.costKnown === false || !nonnegative(usage.costUsd)) return { tokens, costUnknown: "unavailable" };
    return { tokens, costUsd: usage.costUsd, ...(usage.costEstimated === true ? { costEstimated: true } : {}) };
  }
  if (admission?.present !== false && admission?.sources?.reservations !== false && nonnegative(admission?.actualCostUsd)) {
    return { tokens, costUsd: admission.actualCostUsd, ...(admission.costEstimated === true ? { costEstimated: true } : {}) };
  }
  return { tokens, costUnknown: "unavailable" };
}
