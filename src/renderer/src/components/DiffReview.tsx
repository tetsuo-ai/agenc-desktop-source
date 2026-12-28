import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";

export interface ReviewComment {
  readonly reference: string;
  readonly label?: string;
  readonly lines?: readonly string[];
  readonly scope: string;
  readonly excerpt: string;
  readonly text: string;
}

export const CONCEALED_COMMENT_PLACEHOLDER = "Comment hidden while privacy view is on.";

export function formatCoveredCommentMeta(comment: ReviewComment, index: number): {
  readonly numberLabel: string;
  readonly position: string;
} {
  return {
    numberLabel: `Comment #${index + 1}`,
    position: comment.label ?? comment.reference,
  };
}

export function canOpenDraftCommentEditor(concealed: boolean): boolean {
  return !concealed;
}

const drafts = new Map<string, readonly ReviewComment[]>();
const listeners = new Set<() => void>();
const empty: readonly ReviewComment[] = [];
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

const Review = createContext<{
  sessionId: string;
  add: (comment: ReviewComment) => void;
  edit: (index: number, text: string) => boolean;
  remove: (index: number) => void;
  send: () => boolean;
  comments: readonly ReviewComment[];
} | null>(null);

export const useDiffReview = () => useContext(Review);

export function reviewMessage(comments: readonly ReviewComment[]): string {
  return "Diff review\n\n" + comments.map(({ reference, scope, excerpt, text }) =>
    `${reference} (${scope})\n${excerpt.split("\n").map(line => "> " + line).join("\n")}\n${text}`
  ).join("\n\n");
}

export function DiffReviewProvider({ sessionId, onSend, onReview, children }: {
  sessionId?: string; onSend: (message: string) => boolean; onReview: () => void; children: ReactNode;
}) {
  const read = () => sessionId ? drafts.get(sessionId) ?? empty : empty;
  const comments = useSyncExternalStore(subscribe, read, read);
  function save(next: readonly ReviewComment[]) {
    if (!sessionId) return;
    if (next.length) drafts.set(sessionId, next);
    else drafts.delete(sessionId);
    listeners.forEach(listener => listener());
  }
  return <Review.Provider value={sessionId ? {
    sessionId,
    comments,
    add(comment) { save([...read(), comment]); onReview(); },
    edit(index, text) {
      const next = text.trim();
      const active = read();
      const current = active[index];
      if (!current || !next) return false;
      if (current.text !== next) save(active.map((comment, i) => i === index ? { ...comment, text: next } : comment));
      return true;
    },
    remove(index) { save(read().filter((_, i) => i !== index)); },
    send() {
      const active = read();
      if (!active.length || !onSend(reviewMessage(active))) return false;
      save([]);
      return true;
    },
  } : null}>{children}</Review.Provider>;
}

/** Test-only helper to clear in-memory draft store between isolated renderer tests. */
export function clearReviewDraftsForTest(): void {
  drafts.clear();
  listeners.forEach(listener => listener());
}

/** Test-only helper to seed in-memory draft store for isolated renderer tests. */
export function seedReviewDraftsForTest(sessionId: string, comments: readonly ReviewComment[]): void {
  if (comments.length) drafts.set(sessionId, comments);
  else drafts.delete(sessionId);
  listeners.forEach(listener => listener());
}

export function ReviewDraft({ initialConcealed = false }: { readonly initialConcealed?: boolean }) {
  const review = useDiffReview();
  const [refused, setRefused] = useState(false);
  const [concealed, setConcealed] = useState(initialConcealed);
  const [editing, setEditing] = useState<{
    readonly sessionId: string;
    readonly comment: ReviewComment; readonly text: string;
  } | null>(null);
  const sessionId = review?.sessionId;
  // An edit belongs to the session and comment it started on. It follows that comment when another
  // one is removed. Switching sessions or removing its own comment drops it instead of touching another row.
  const at = editing && editing.sessionId === sessionId ? review?.comments.indexOf(editing.comment) ?? -1 : -1;
  const active = !concealed && editing && at >= 0 ? { ...editing, index: at } : null;
  useEffect(() => { if (editing && (at < 0 || concealed)) setEditing(null); }, [editing, at, concealed]);
  if (!review?.comments.length) return null;
  const toggleConcealed = () => {
    setConcealed(current => {
      const next = !current;
      if (next) setEditing(null);
      return next;
    });
  };
  const begin = (index: number) => {
    if (!canOpenDraftCommentEditor(concealed)) return;
    const comment = review.comments[index];
    if (comment) setEditing({ sessionId: review.sessionId, comment, text: comment.text });
  };
  const cancel = () => setEditing(null);
  const save = () => {
    if (!active) return true;
    const saved = review.edit(active.index, active.text);
    if (saved) setEditing(null);
    return saved;
  };
  // The words on screen are the ones to send, so an open edit goes with them. A blank one stays open.
  const send = () => { if (save()) setRefused(!review.send()); };
  return <section className="gitp-section review-draft" aria-label="Draft comments">
    <div className="gitp-section-head">
      <span>Draft comments</span>
      <span className="gitp-count">{review.comments.length}</span>
      <button
        type="button"
        className="gitp-btn"
        aria-pressed={concealed}
        aria-label={concealed ? "Reveal draft comments" : "Hide draft comments"}
        onClick={toggleConcealed}
      >
        {concealed ? "Reveal comments" : "Hide comments"}
      </button>
    </div>
    {review.comments.map((comment, index) => {
      const meta = formatCoveredCommentMeta(comment, index);
      if (active !== null && active.index === index) {
        return <div key={index} className="review-note">
          <div>
            <code title={comment.reference + " (" + comment.scope + ")"}>{comment.label ?? comment.reference}</code>
            <form className="review-form" onSubmit={event => { event.preventDefault(); save(); }}
              onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); cancel(); } }}>
              <textarea className="gitp-message" autoFocus aria-label={`Edit comment ${index + 1}`} value={active.text}
                onFocus={event => event.target.setSelectionRange(event.target.value.length, event.target.value.length)}
                onChange={event => setEditing({ sessionId: active.sessionId, comment: active.comment, text: event.target.value })} />
              <div className="gitp-actions">
                <button type="submit" className="gitp-btn" disabled={!active.text.trim()}>Save</button>
                <button type="button" className="gitp-btn" onClick={cancel}>Cancel</button>
              </div>
            </form>
          </div>
        </div>;
      }
      return <div key={index} className="review-note">
        <div>
          <span className="review-note-number">{meta.numberLabel}</span>{" "}
          <code title={comment.reference + " (" + comment.scope + ")"}>{meta.position}</code>
          <p className={concealed ? "review-note-hidden" : undefined}>
            {concealed ? CONCEALED_COMMENT_PLACEHOLDER : comment.text}
          </p>
        </div>
        <span className="review-note-actions">
          <button
            type="button"
            className="gitp-icon-btn"
            aria-label={concealed ? `Reveal comments to edit comment ${index + 1}` : `Edit comment ${index + 1}`}
            title={concealed ? "Reveal comments to edit" : "Edit comment"}
            disabled={concealed}
            onClick={() => begin(index)}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M11.2 2.8l2 2L5.6 12.4l-2.7.7.7-2.7 7.6-7.6z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /></svg>
          </button>
          <button type="button" className="gitp-icon-btn" aria-label={`Remove comment ${index + 1}`} onClick={() => review.remove(index)}>×</button>
        </span>
      </div>;
    })}
    <button type="button" className="gitp-btn" disabled={active !== null && !active.text.trim()} onClick={send}>Send comments</button>
    {refused && <p className="gitp-note" role="status">This chat could not accept the review.</p>}
  </section>;
}
