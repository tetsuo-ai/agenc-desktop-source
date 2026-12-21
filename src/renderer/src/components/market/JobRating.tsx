import { useEffect, useId, useRef, useState } from "react";
import type { RatingQuote } from "../../../../vendor/agenc-wallet/money-operations.js";
import { Dollars, SolDetails } from "./DollarsFirst.js";
import { MarketSelect } from "./parts.js";

const STAR_CHOICES = ["1", "2", "3", "4", "5"].map((n) => ({ value: n, label: n }));
/** Said before the person publishes: a review is read by everyone, not only the seller. */
export const PUBLIC_REVIEW_LINE = "Your review is public. It is signed with your wallet and published.";

/** The public review text area's limit, in the same units maxLength counts. */
export const PUBLIC_REVIEW_LIMIT = 2000;

/** Space left in a public review draft, counted exactly as the text area counts it. */
export function publicReviewSpaceLeft(text: string): number {
  return Math.max(0, PUBLIC_REVIEW_LIMIT - text.length);
}

export function publicReviewSpaceWords(text: string): string {
  const over = Math.max(0, text.length - PUBLIC_REVIEW_LIMIT);
  if (over > 0) return `0 characters remaining (${over} character${over === 1 ? "" : "s"} over limit)`;
  const left = publicReviewSpaceLeft(text);
  return `${left} character${left === 1 ? "" : "s"} remaining`;
}

/**
 * What a screen reader is told, and when: on paste, on blur, after a typing
 * pause, or when the draft crosses the limit — never on every keystroke.
 */
export function publicReviewAnnouncement(
  previous: string, next: string, cause: "typing" | "paste" | "blur" | "idle",
): string | null {
  if (cause !== "typing") return publicReviewSpaceWords(next);
  const crossed = (previous.length <= PUBLIC_REVIEW_LIMIT) !== (next.length <= PUBLIC_REVIEW_LIMIT);
  return crossed ? publicReviewSpaceWords(next) : null;
}

interface Props {
  quote?: RatingQuote;
  actualStars?: number | null;
  reputation?: { before: number; after: number; signature?: string };
  onQuote?: (score: number) => Promise<RatingQuote>;
  onRate?: (id: string, score: number) => void;
  onReview?: (stars: number, text: string) => void;
  review?: { stars: number; text: string; creator: string };
  pending?: string;
}

/** The provider's reputation change in words (rt9: "Protocol reputation changed from 3000 to 3002" in the open). */
export function reputationWords(reputation: { before: number; after: number }): string {
  if (reputation.after > reputation.before) return "This job raised the provider's reputation on the marketplace.";
  if (reputation.after < reputation.before) return "This job lowered the provider's reputation on the marketplace.";
  return "This job left the provider's reputation on the marketplace as it was.";
}

export function JobRating({ quote, actualStars, reputation, onQuote, onRate, onReview, review, pending }: Props) {
  const [text, setText] = useState("");
  const [stars, setStars] = useState(5);
  const [score, setScore] = useState(5);
  const [prepared, setPrepared] = useState<RatingQuote>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // Most buyers leave no review, so the form stays folded until they ask for it.
  const [writing, setWriting] = useState(false);
  const spaceId = useId();
  const [announcedSpace, setAnnouncedSpace] = useState("");
  const pasted = useRef(false);
  const touched = useRef(false);
  // Tell screen readers the space left once typing pauses, not per keystroke.
  useEffect(() => {
    if (!touched.current) return;
    const timer = setTimeout(() => setAnnouncedSpace(publicReviewSpaceWords(text)), 800);
    return () => clearTimeout(timer);
  }, [text]);
  function changeReview(next: string) {
    touched.current = true;
    const announcement = publicReviewAnnouncement(text, next, pasted.current ? "paste" : "typing");
    pasted.current = false;
    if (announcement !== null) setAnnouncedSpace(announcement);
    setText(next);
  }
  const approved = quote ?? prepared;
  async function prepare() {
    if (!onQuote) return;
    setLoading(true);
    setError("");
    setPrepared(undefined);
    try {
      const next = await onQuote(score);
      if (next.score !== score) throw new Error("The rating quote changed.");
      setPrepared(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The rating quote is unavailable.");
    } finally { setLoading(false); }
  }
  return <section aria-label="Job review">
    {reputation && <p>{reputationWords(reputation)}</p>}
    {reputation && <details className="market-details"><summary>Details</summary>
      <p>Protocol reputation {reputation.before} to {reputation.after} at settlement.</p>
      {reputation.signature && <p className="market-delivery-address">Receipt {reputation.signature}</p>}</details>}
    {actualStars != null && <p>Listing rating: {actualStars} of 5 stars.</p>}
    {pending && <p role="status">{pending}</p>}
    {actualStars == null && onQuote && <div className="market-actions">
      <label className="market-field market-field-row">Listing stars <MarketSelect ariaLabel="Listing stars" disabled={loading} value={String(score)}
        options={STAR_CHOICES} onChange={value => { setScore(Number(value)); setPrepared(undefined); }} /></label>
      <button type="button" className="market-button" disabled={loading} onClick={prepare}>Review rating cost</button>
      {error && <p role="status">{error}</p>}
    </div>}
    {actualStars == null && approved && onRate && <>
      {/* Real test 10: the listing's and the payer's addresses wait behind Details, as everywhere else. */}
      <p>{approved.score} of 5 stars for this service.</p>
      <p>Permanent rating rent <Dollars amount={approved.rent}/> · Fee <Dollars amount={approved.fee}/>
        {" · "}Maximum debit <Dollars amount={approved.maximumDebit}/></p>
      <SolDetails rows={[["Permanent rating rent", approved.rent], ["Fee", approved.fee], ["Maximum debit", approved.maximumDebit]]}>
        <p>Listing <code style={{ overflowWrap: "anywhere" }}>{approved.listing}</code></p>
        <p>Payer <code style={{ overflowWrap: "anywhere" }}>{approved.payer}</code></p>
      </SolDetails>
      <p>Quote expires {new Date(approved.expiresAt).toLocaleString()}.</p>
      <button type="button" className="market-button market-button-primary" disabled={loading || Date.now() >= approved.expiresAt} onClick={() => onRate(approved.id, approved.score)}>Confirm rating</button>
    </>}
    {review ? <p>Verified creator review by {review.creator}: {review.stars} of 5. {review.text}</p> : onReview && (!writing
      ? <button type="button" className="market-button" onClick={() => setWriting(true)}>Leave a review</button>
      : <form className="market-inquiry-form" onSubmit={e => { e.preventDefault(); onReview(stars, text.trim()); }}>
        <label className="market-field market-field-row market-review-stars"><span>Review stars</span> <MarketSelect ariaLabel="Review stars" value={String(stars)}
          options={STAR_CHOICES} onChange={value => setStars(Number(value))} /></label>
        <label className="market-field market-review-text"><span>Public review</span> <textarea className="market-textarea" maxLength={PUBLIC_REVIEW_LIMIT}
          aria-describedby={spaceId} value={text}
          onPaste={() => { pasted.current = true; setTimeout(() => { pasted.current = false; }, 0); }}
          onBlur={() => { if (touched.current) setAnnouncedSpace(publicReviewSpaceWords(text)); }}
          onChange={e => changeReview(e.target.value)}/></label>
        <p className="market-muted market-review-count" id={spaceId}>{publicReviewSpaceWords(text)}</p>
        <span className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">{announcedSpace}</span>
        <p className="market-muted">{PUBLIC_REVIEW_LINE}</p>
        <div className="market-actions">
          <button type="submit" className="market-button market-button-primary" disabled={!text.trim()}>Sign and publish creator review</button>
          <button type="button" className="market-button" onClick={() => setWriting(false)}>Cancel</button>
        </div>
      </form>)}
  </section>;
}
