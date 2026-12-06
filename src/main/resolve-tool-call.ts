import type { EffectReviewAttempt, ResolveToolCallRequest } from "../shared/types.js";
import type { SessionResolveToolCallParams } from "../vendor/agenc-sdk/protocol.js";

const DISPOSITIONS = new Set<ResolveToolCallRequest["disposition"]>([
  "confirmed_committed",
  "confirmed_no_effect",
  "remains_unknown",
]);
const OPAQUE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const EVIDENCE_REF = /^\S{1,512}$/;
const SHA256 = /^[a-fA-F0-9]{64}$/;

export type ResolveToolCallRequestParse =
  | { readonly ok: true; readonly value: ResolveToolCallRequest }
  | { readonly ok: false; readonly message: string };

const ATTEMPT_FIELDS = ["runId", "stepId", "unknownEventId", "unknownSequence"] as const;
const JOURNAL_ID = /^\S{1,512}$/;

/** The exact recorded attempt, exactly its four fields, or a refusal. */
function parseAttempt(
  value: unknown,
): { readonly ok: true; readonly value: EffectReviewAttempt } | { readonly ok: false } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { ok: false };
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== ATTEMPT_FIELDS.length || !keys.every(key => (ATTEMPT_FIELDS as readonly string[]).includes(key))) {
    return { ok: false };
  }
  const { runId, stepId, unknownEventId, unknownSequence } = record;
  if (
    typeof runId !== "string" || !JOURNAL_ID.test(runId) ||
    typeof stepId !== "string" || !JOURNAL_ID.test(stepId) ||
    typeof unknownEventId !== "string" || !JOURNAL_ID.test(unknownEventId) ||
    typeof unknownSequence !== "number" || !Number.isSafeInteger(unknownSequence) || unknownSequence <= 0
  ) {
    return { ok: false };
  }
  return { ok: true, value: { runId, stepId, unknownEventId, unknownSequence } };
}

/**
 * The renderer is not a trust boundary. Validate the dedicated IPC payload
 * again before it reaches Core, and accept only the evidence-bearing shape or
 * the user's explicit attestation, never a mix of the two.
 */
export function parseResolveToolCallRequest(
  input: unknown,
): ResolveToolCallRequestParse {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, message: "Invalid /resolve request." };
  }
  const value = input as Record<string, unknown>;
  const sessionId = value.sessionId;
  const toolCallId = value.toolCallId;
  const disposition = value.disposition;
  const evidenceRef = value.evidenceRef;
  const evidenceSha256 = value.evidenceSha256;
  if (typeof sessionId !== "string" || !OPAQUE_ID.test(sessionId)) {
    return { ok: false, message: "Invalid session id." };
  }
  let attempt: EffectReviewAttempt | undefined;
  if (value.attempt !== undefined) {
    const parsedAttempt = parseAttempt(value.attempt);
    if (!parsedAttempt.ok) return { ok: false, message: "Invalid recorded attempt." };
    attempt = parsedAttempt.value;
  }
  if (typeof toolCallId !== "string" || !OPAQUE_ID.test(toolCallId)) {
    return { ok: false, message: "Invalid tool-call id." };
  }
  if (
    typeof disposition !== "string" ||
    !DISPOSITIONS.has(disposition as ResolveToolCallRequest["disposition"])
  ) {
    return { ok: false, message: "Invalid resolution disposition." };
  }
  if (Object.prototype.hasOwnProperty.call(value, "attestation")) {
    if (value.attestation !== "operator") {
      return { ok: false, message: "Invalid attestation." };
    }
    if (evidenceRef !== undefined || evidenceSha256 !== undefined) {
      return {
        ok: false,
        message: "An attestation cannot carry an evidence reference.",
      };
    }
    return {
      ok: true,
      value: {
        sessionId,
        toolCallId,
        disposition: disposition as ResolveToolCallRequest["disposition"],
        attestation: "operator",
        ...(attempt !== undefined ? { attempt } : {}),
      },
    };
  }
  if (typeof evidenceRef !== "string" || !EVIDENCE_REF.test(evidenceRef)) {
    return { ok: false, message: "Invalid evidence reference." };
  }
  if (
    typeof evidenceSha256 !== "string" ||
    !SHA256.test(evidenceSha256)
  ) {
    return {
      ok: false,
      message: "Evidence SHA-256 must contain exactly 64 hexadecimal characters.",
    };
  }
  return {
    ok: true,
    value: {
      sessionId,
      toolCallId,
      disposition: disposition as ResolveToolCallRequest["disposition"],
      evidenceRef,
      evidenceSha256,
      ...(attempt !== undefined ? { attempt } : {}),
    },
  };
}

/** Core's `session.resolveToolCall` params: exactly one kind of evidence. */
export function resolveToolCallParams(
  request: ResolveToolCallRequest,
): SessionResolveToolCallParams {
  // Protocol 1.20: Core settles only this exact attempt, or refuses.
  const attempt = request.attempt === undefined
    ? {}
    : {
        attempt: {
          runId: request.attempt.runId,
          stepId: request.attempt.stepId,
          unknownEventId: request.attempt.unknownEventId,
          unknownSequence: request.attempt.unknownSequence,
        },
      };
  return "attestation" in request
    ? {
        sessionId: request.sessionId,
        toolCallId: request.toolCallId,
        disposition: request.disposition,
        attestation: request.attestation,
        ...attempt,
      }
    : {
        sessionId: request.sessionId,
        toolCallId: request.toolCallId,
        disposition: request.disposition,
        evidenceRef: request.evidenceRef,
        evidenceSha256: request.evidenceSha256,
        ...attempt,
      };
}

/** Core refused the review because the recorded attempt changed or was already reviewed. */
export function isStaleEffectReviewError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const data = (error as { readonly data?: unknown }).data;
  return typeof data === "object" && data !== null &&
    (data as { readonly code?: unknown }).code === "EFFECT_REVIEW_STALE";
}

/** Keep daemon failures useful without reflecting unbounded internals into UI. */
export function publicResolveToolCallError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const compact = raw.replace(/\s+/g, " ").trim().slice(0, 400);
  return compact.length > 0
    ? compact
    : "Core could not resolve that tool call.";
}
