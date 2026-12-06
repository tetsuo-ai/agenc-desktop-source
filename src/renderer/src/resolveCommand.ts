import type { ResolveToolCallRequest } from "../../shared/types.js";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;

export type ResolveToolCallCommand = DistributiveOmit<
  ResolveToolCallRequest,
  "sessionId"
>;

export type ComposerSubmission =
  | { readonly kind: "message"; readonly text: string }
  | { readonly kind: "resolve"; readonly command: ResolveToolCallCommand }
  | { readonly kind: "invalid-resolve"; readonly message: string };

const VALID_DISPOSITIONS = new Set<ResolveToolCallRequest["disposition"]>([
  "confirmed_committed",
  "confirmed_no_effect",
  "remains_unknown",
]);
const OPAQUE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const EVIDENCE_REF = /^\S{1,512}$/;
const SHA256 = /^[a-fA-F0-9]{64}$/;

const USAGE =
  "Usage: /resolve <tool-call-id> <confirmed_committed|confirmed_no_effect|remains_unknown> [<evidence-ref> <evidence-sha256>]";

/**
 * Route only a standalone `/resolve` invocation away from normal chat. The
 * values are user evidence; Desktop validates and forwards them verbatim,
 * never inferring a disposition or manufacturing a digest. With only a
 * tool-call id and a disposition, the user attests the outcome and Core
 * records that attestation as the evidence.
 */
export function routeComposerSubmission(draft: string): ComposerSubmission {
  const text = draft.trim();
  if (!/^\/resolve(?:\s|$)/.test(text)) {
    return { kind: "message", text };
  }
  if (/\r|\n/.test(text)) {
    return {
      kind: "invalid-resolve",
      message: "/resolve must be a standalone, single-line command.",
    };
  }
  const fields = text.split(/\s+/);
  if (fields.length !== 3 && fields.length !== 5) {
    return { kind: "invalid-resolve", message: USAGE };
  }
  const [, toolCallId = "", disposition = "", evidenceRef = "", evidenceSha256 = ""] =
    fields;
  if (!OPAQUE_ID.test(toolCallId)) {
    return { kind: "invalid-resolve", message: "Invalid tool-call id." };
  }
  if (
    !VALID_DISPOSITIONS.has(
      disposition as ResolveToolCallRequest["disposition"],
    )
  ) {
    return {
      kind: "invalid-resolve",
      message:
        "Disposition must be confirmed_committed, confirmed_no_effect, or remains_unknown.",
    };
  }
  if (fields.length === 3) {
    return {
      kind: "resolve",
      command: {
        toolCallId,
        disposition: disposition as ResolveToolCallRequest["disposition"],
        attestation: "operator",
      },
    };
  }
  if (!EVIDENCE_REF.test(evidenceRef)) {
    return { kind: "invalid-resolve", message: "Invalid evidence reference." };
  }
  if (!SHA256.test(evidenceSha256)) {
    return {
      kind: "invalid-resolve",
      message: "Evidence SHA-256 must contain exactly 64 hexadecimal characters.",
    };
  }
  return {
    kind: "resolve",
    command: {
      toolCallId,
      disposition: disposition as ResolveToolCallRequest["disposition"],
      evidenceRef,
      evidenceSha256,
    },
  };
}
