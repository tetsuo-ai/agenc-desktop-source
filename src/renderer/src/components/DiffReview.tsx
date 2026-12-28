import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";

export interface ReviewComment {
  readonly reference: string;
  readonly label?: string;
  readonly lines?: readonly string[];
  readonly scope: string;
  readonly excerpt: string;
  readonly text: string;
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

export function ReviewDraft() {
  const review = useDiffReview();
  const [refused, setRefused] = useState(false);
  const [editing, setEditing] = useState<{
    readonly sessionId: string;
    readonly comment: ReviewComment; readonly text: string;
  } | null>(null);
  // Holds the exact text that went to the clipboard, so the result goes away once the draft reads differently.
  const [copy, setCopy] = useState<{ readonly message: string; readonly ok: boolean } | null>(null);
  const sessionId = review?.sessionId;
  useEffect(() => { setCopy(null); }, [sessionId]);
  // An edit belongs to the session and comment it started on. It follows that comment when another
  // one is removed. Switching sessions or removing its own comment drops it instead of touching another row.
  const at = editing && editing.sessionId === sessionId ? review?.comments.indexOf(editing.comment) ?? -1 : -1;
  const active = editing && at >= 0 ? { ...editing, index: at } : null;
  useEffect(() => { if (editing && at < 0) setEditing(null); }, [editing, at]);
  if (!review?.comments.length) return null;
  const begin = (index: number) => {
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
  // Copy what Send comments would send now, open edit included, without saving or sending anything.
  const blank = active !== null && !active.text.trim();
  const message = reviewMessage(active
    ? review.comments.map((comment, index) => index === active.index ? { ...comment, text: active.text.trim() } : comment)
    : review.comments);
  const copyReview = async () => {
    setCopy(null);
    try {
      await window.agenc.clipboardWrite(message);
      setCopy({ message, ok: true });
    } catch {
      setCopy({ message, ok: false });
    }
  };
  return <section className="gitp-section review-draft" aria-label="Draft comments">
    <div className="gitp-section-head"><span>Draft comments</span><span className="gitp-count">{review.comments.length}</span></div>
    {review.comments.map((comment, index) => active !== null && active.index === index
      ? <div key={index} className="review-note">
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
      </div>
      : <div key={index} className="review-note">
        <div><code title={comment.reference + " (" + comment.scope + ")"}>{comment.label ?? comment.reference}</code><p>{comment.text}</p></div>
        <span className="review-note-actions">
          <button type="button" className="gitp-icon-btn" aria-label={`Edit comment ${index + 1}`} title="Edit comment" onClick={() => begin(index)}>
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M11.2 2.8l2 2L5.6 12.4l-2.7.7.7-2.7 7.6-7.6z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /></svg>
          </button>
          <button type="button" className="gitp-icon-btn" aria-label={`Remove comment ${index + 1}`} onClick={() => review.remove(index)}>×</button>
        </span>
      </div>
    )}
    <button type="button" className="gitp-btn" disabled={blank} onClick={send}>Send comments</button>
    <div className="gitp-actions">
      <button type="button" className="gitp-btn" disabled={blank} onClick={() => void copyReview()}>Copy review</button>
      <span className="gitp-note" style={{ alignSelf: "center" }} role="status">{copy?.message === message && (copy.ok ? "Review copied." : "Could not copy the review.")}</span>
    </div>
    {refused && <p className="gitp-note" role="status">This chat could not accept the review.</p>}
  </section>;
}
