import type { EffectReview } from "../../shared/types.js";
import type { ResolveToolCallCommand } from "./resolveCommand.js";

/** The answer names the exact recorded attempt, so Core refuses it once that record changes. */
export function effectReviewCommand(review: EffectReview, disposition: ResolveToolCallCommand["disposition"]): ResolveToolCallCommand {
  return {
    toolCallId: review.toolCallId,
    disposition,
    evidenceRef: review.evidenceRef,
    evidenceSha256: review.evidenceSha256,
    attempt: review.attempt,
  };
}

/** One recorded attempt with the exact evidence the user saw. */
export function effectReviewKey(review: EffectReview): string {
  const { runId, stepId, unknownEventId, unknownSequence } = review.attempt;
  return [runId, stepId, unknownEventId, String(unknownSequence), review.evidenceSha256].join("\u0000");
}

/** "Recorded 15:44:57, fingerprint f287de05…": one line instead of the raw record. */
export function effectEvidenceLine(review: Pick<EffectReview, "recordedAt" | "evidenceSha256">): string {
  const fingerprint = `fingerprint ${review.evidenceSha256.slice(0, 8)}…`;
  const at = review.recordedAt === undefined ? Number.NaN : Date.parse(review.recordedAt);
  if (Number.isNaN(at)) return `Recorded, ${fingerprint}`;
  const time = new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  return `Recorded ${time}, ${fingerprint}`;
}
