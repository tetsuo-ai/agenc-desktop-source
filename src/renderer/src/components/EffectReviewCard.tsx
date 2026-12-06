import { useEffect, useId, useRef, useState } from "react";
import type { EffectRecordRefusal, EffectReview } from "../../../shared/types.js";
import type { ResolveToolCallCommand } from "../resolveCommand.js";
import { effectEvidenceLine, effectReviewKey } from "../effectReviewCommand.js";
import { toolDisplayName } from "../../../shared/toolNames.js";
import {
  EFFECT_REVIEWS_CHANGED,
  EMPTY_EFFECT_REVIEW_STATE,
  EffectReviewController,
  type EffectReviewState,
} from "../effectReviewController.js";
import { timelineEnabled } from "../timeline.js";
import "./permission-request.css";

const stroke = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.4,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

const CHOICES: readonly {
  readonly disposition: ResolveToolCallCommand["disposition"];
  readonly label: string;
  readonly hint: string;
}[] = [
  { disposition: "confirmed_no_effect", label: "It had no effect", hint: "Nothing changed. The agent may try it again." },
  { disposition: "confirmed_committed", label: "It did take effect", hint: "It finished. The agent will not repeat it." },
  { disposition: "remains_unknown", label: "I cannot tell", hint: "Abandons this action without claiming it succeeded." },
];

/**
 * A record Core refuses to read (RUN_ID_AMBIGUOUS), in the words of the reason
 * Core gave (agenc-core #3616). Older Core gives none, and a reason this app
 * does not know reads the same. No read can work, so the card has no Refresh.
 */
const REFUSED_RECORD: Readonly<Record<EffectRecordRefusal | "none", { readonly heading: string; readonly lead: string }>> = {
  project_split: {
    heading: "An earlier restart split this chat's action record",
    lead: "This version of AgenC cannot read a split record, so it cannot check whether an action in this chat is waiting for your answer.",
  },
  duplicate_run_id: {
    heading: "Another chat's actions carry this chat's id",
    lead: "AgenC found two records under one id, so it cannot tell which one is this chat's.",
  },
  admission_owner_unproved: {
    heading: "AgenC could not confirm where an action in this chat came from",
    lead: "Its record names an action AgenC has no proof it started, so AgenC does not read the record.",
  },
  admission_record_limit: {
    heading: "This chat's action record is too long to check",
    lead: "It holds more entries than AgenC checks in one read.",
  },
  none: {
    heading: "This chat's action record cannot be read",
    lead: "AgenC refused to read it, so it cannot check whether an action in this chat is waiting for your answer.",
  },
};

function ShieldIcon() {
  return <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
    <path d="M8 1.7 13 3.6v4.1c0 3.1-2.4 5.3-5 6.6-2.6-1.3-5-3.5-5-6.6V3.6L8 1.7Z" {...stroke} />
    <path d="M8 5v3.2M8 10.4v.1" {...stroke} />
  </svg>;
}

function CopyIcon() {
  return <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" {...stroke} />
    <path d="M10.5 3.5v-1a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h1" {...stroke} />
  </svg>;
}

function RecordedDetails({ review, id, open }: { review: EffectReview; id: string; open: boolean }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1200);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return <div id={id} className={`perm-sheet-drawer ${open ? "open" : ""}`} aria-hidden={!open} inert={!open}>
    <div className="effect-review-details">
      <div className="perm-sheet-file-preview">
        <div className="perm-sheet-file-preview-label">Tool call</div>
        <pre className="perm-sheet-input">{`${review.toolName}\n${review.toolCallId}`}</pre>
      </div>
      <div className="perm-sheet-file-preview">
        <div className="perm-sheet-file-preview-label">Arguments</div>
        <pre className="perm-sheet-input">{review.arguments}</pre>
      </div>
      <div className="perm-sheet-file-preview">
        <div className="perm-sheet-file-preview-label">Output</div>
        <pre className="perm-sheet-input">{review.output}</pre>
      </div>
      <div className="effect-review-evidence">
        <span>{effectEvidenceLine(review)}</span>
        {/* The full record, exactly as its fingerprint was computed. */}
        <button type="button" className="permission-request-details effect-review-copy" title="Copy the full evidence record"
          onClick={() => { setCopied(true); void window.agenc.clipboardWrite(review.evidence).catch(() => {}); }}>
          <CopyIcon />
          {copied ? "Copied" : "Copy record"}
        </button>
      </div>
      <p className="permission-request-reason effect-review-note">“I cannot tell” abandons this action without claiming it succeeded. Check its state before asking to repeat it.</p>
    </div>
  </div>;
}

export function EffectReviewCard({ sessionId, running, onResolve }: {
  sessionId: string; running: boolean;
  onResolve?: (command: ResolveToolCallCommand) => Promise<boolean>;
}) {
  const [state, setState] = useState<EffectReviewState>(EMPTY_EFFECT_REVIEW_STATE);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const controllerRef = useRef<EffectReviewController | null>(null);
  const onResolveRef = useRef(onResolve);
  onResolveRef.current = onResolve;
  const runningRef = useRef(running);
  runningRef.current = running;
  const headingId = useId();
  const detailsId = useId();
  const available = onResolve !== undefined && window.agenc.effectReviews !== undefined;

  useEffect(() => {
    // The chat look's read also says whether Core read the chat's whole action
    // record. With the switch off the card reads and draws as before.
    const read = timelineEnabled() && window.agenc.effectReviewRecord !== undefined
      ? window.agenc.effectReviewRecord
      : window.agenc.effectReviews;
    if (!available || read === undefined) return;
    const controller = new EffectReviewController(sessionId, {
      read: (id) => read(id),
      resolve: (command) => onResolveRef.current?.(command) ?? Promise.resolve(false),
    }, setState, runningRef.current);
    controllerRef.current = controller;
    // Another client can settle a review; read Core again when the window
    // returns, and after any resolution in this session, such as a typed /resolve.
    const onFocus = () => void controller.refresh();
    const onResolved = (event: Event) => {
      if ((event as CustomEvent<{ sessionId?: string }>).detail?.sessionId === sessionId) void controller.refresh();
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener(EFFECT_REVIEWS_CHANGED, onResolved);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener(EFFECT_REVIEWS_CHANGED, onResolved);
      controller.dispose();
      if (controllerRef.current === controller) controllerRef.current = null;
      setState(EMPTY_EFFECT_REVIEW_STATE);
    };
  }, [sessionId, available]);

  useEffect(() => {
    controllerRef.current?.setRunning(running);
  }, [running]);

  const review = state.reviews[0];
  const reviewKey = review === undefined ? null : effectReviewKey(review);
  // Each review opens with its details closed.
  useEffect(() => setDetailsOpen(false), [reviewKey]);

  if (!available) return null;
  if (state.record === "split" && !running) {
    // Core refuses the record: no read can work, so no Refresh. Its reason says why.
    const reason = state.reason !== null && Object.hasOwn(REFUSED_RECORD, state.reason) ? state.reason : "none";
    const refused = REFUSED_RECORD[reason];
    return <section className="permission-request effect-review-card" aria-labelledby={headingId} data-effect-record="split"
      data-effect-reason={reason}>
      <div className="permission-request-header">
        <ShieldIcon />
        <h2 id={headingId}>{refused.heading}</h2>
      </div>
      <p className="effect-review-lead">{refused.lead} If an error names a call id, type /resolve with it.</p>
    </section>;
  }
  if (state.readFailed && !running) {
    return <section className="permission-request effect-review-card" aria-labelledby={headingId}>
      <div className="permission-request-header">
        <ShieldIcon />
        <h2 id={headingId}>Could not read this session's actions</h2>
      </div>
      {/* A failed read says nothing about whether an action paused, and there may be no error naming a call. */}
      <p className="effect-review-lead">AgenC could not check whether an action in this session is waiting for your answer. Refresh to try again, or if an error names a call id, type /resolve with it.</p>
      <div className="permission-request-footer">
        <div className="permission-request-actions">
          <button type="button" className="permission-decision" onClick={() => void controllerRef.current?.refresh()}>Refresh</button>
        </div>
      </div>
    </section>;
  }
  // Core read a record an earlier restart split, and said it left records out.
  const partialNote = state.record === "partial" && !running
    ? <p className="effect-review-partial" role="note">This chat's action record is partial: an earlier restart split it.</p>
    : null;
  if (review === undefined || reviewKey === null) return partialNote;
  const sending = state.sendingKey !== null;
  const name = toolDisplayName(review.toolName);
  return <>{partialNote}<section key={reviewKey} className="permission-request effect-review-card"
    aria-labelledby={headingId} data-effect-call={review.toolCallId}>
    <div className="permission-request-header">
      <ShieldIcon />
      <h2 id={headingId}>Did this action take effect?</h2>
      <span className="permission-request-tool" title={review.toolName}>{name}</span>
    </div>
    <p className="effect-review-lead">AgenC cannot tell whether this action finished, so this session is paused. Say what happened to continue.</p>
    <RecordedDetails review={review} id={detailsId} open={detailsOpen} />
    {sending && <p className="effect-review-status" role="status">Sending your answer…</p>}
    {state.sendFailed && <p className="effect-review-status error" role="alert">Core did not record that answer. This card now shows what Core has.</p>}
    <div className="permission-request-footer">
      <button
        type="button"
        className="permission-request-details effect-review-toggle"
        aria-expanded={detailsOpen}
        aria-controls={detailsId}
        onClick={() => setDetailsOpen((value) => !value)}
      >
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
          <path d={detailsOpen ? "M4 9.8 8 5.8l4 4" : "M4 6.2 8 10.2l4-4"} {...stroke} />
        </svg>
        Details
      </button>
      {state.reviews.length > 1 && <span className="effect-review-count">1 of {state.reviews.length}</span>}
      <div className="permission-request-actions">
        {CHOICES.map((choice) => (
          <button key={choice.disposition} type="button" className="permission-decision"
            disabled={sending || running} title={choice.hint} aria-description={choice.hint}
            onClick={() => void controllerRef.current?.answer(review, choice.disposition)}>
            {choice.label}
          </button>
        ))}
      </div>
    </div>
  </section></>;
}
