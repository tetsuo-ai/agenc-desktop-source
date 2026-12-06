import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from "react";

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
  add: (comment: ReviewComment) => void;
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
    comments,
    add(comment) { save([...read(), comment]); onReview(); },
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
  if (!review?.comments.length) return null;
  return <section className="gitp-section review-draft" aria-label="Draft comments">
    <div className="gitp-section-head"><span>Draft comments</span><span className="gitp-count">{review.comments.length}</span></div>
    {review.comments.map((comment, index) => <div key={index} className="review-note">
      <div><code title={comment.reference + " (" + comment.scope + ")"}>{comment.label ?? comment.reference}</code><p>{comment.text}</p></div>
      <button type="button" className="gitp-icon-btn" aria-label={`Remove comment ${index + 1}`} onClick={() => review.remove(index)}>×</button>
    </div>)}
    <button type="button" className="gitp-btn" onClick={() => setRefused(!review.send())}>Send comments</button>
    {refused && <p className="gitp-note" role="status">This chat could not accept the review.</p>}
  </section>;
}
