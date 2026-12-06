/**
 * Confirmation for a bare `/resolve <tool-call-id> <disposition>`. Core
 * records the user's own word as the review evidence, so the user must see
 * what they are attesting, that nothing independent backs it, and what the
 * chosen disposition makes Core do next, before anything is sent.
 */

import { useEffect, useId, useRef, type ReactNode } from "react";

import type { ResolveToolCallDisposition } from "../../../shared/types.js";
import { ModalOverlay } from "./ModalOverlay.js";

const CONSEQUENCE: Record<ResolveToolCallDisposition, string> = {
  confirmed_no_effect:
    "You are saying it did nothing. AgenC will treat the call as having changed nothing and allow a new attempt, so the agent may run it again. If it did change something, that change may happen twice.",
  confirmed_committed:
    "You are saying it completed. AgenC will treat its effect as done and will not repeat it.",
  remains_unknown:
    "You are saying you do not know. AgenC will keep the outcome marked unknown, abandon this item without retrying it, and let the session continue.",
};

export function ResolveAttestationDialog({
  toolCallId,
  disposition,
  onConfirm,
  onCancel,
}: {
  readonly toolCallId: string;
  readonly disposition: ResolveToolCallDisposition;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}): ReactNode {
  const titleId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  // The safe choice takes focus, so a stray Enter never records an answer.
  useEffect(() => {
    cancelRef.current?.focus();
  }, []);
  return (
    <ModalOverlay className="overlay" onClick={onCancel}>
      <div
        className="dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") onCancel();
        }}
      >
        <h2 id={titleId}>Record your own answer?</h2>
        <p className="dialog-sub">
          AgenC could not tell what tool call{" "}
          <span style={{ fontFamily: "var(--mono)" }}>{toolCallId}</span> did,
          so the session is paused. You are about to record what happened from
          your own knowledge. There is no receipt or other independent evidence:
          your answer is saved as the review record, and the session continues.
        </p>
        <p className="dialog-sub">{CONSEQUENCE[disposition]}</p>
        <div className="dialog-actions">
          <button ref={cancelRef} className="btn-secondary" onClick={onCancel}>
            Cancel
          </button>
          <button className="btn-primary" onClick={onConfirm}>
            Record my answer
          </button>
        </div>
      </div>
    </ModalOverlay>
  );
}
