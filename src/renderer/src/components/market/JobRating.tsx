import { shownWords } from "../../../../shared/strangersWords.js";
import { useId, useRef, useState } from "react";
import type { RatingQuote } from "../../../../vendor/agenc-wallet/money-operations.js";
import { Dollars, SolDetails } from "./DollarsFirst.js";
import { MarketSelect, focusOnLoss, plural, useFocusBack } from "./parts.js";

const STAR_CHOICES = ["1", "2", "3", "4", "5"].map((n) => ({ value: n, label: n }));
const REVIEW_MAX = 2000;
/** Said before the person publishes: a review is read by everyone, not only the seller. */
export const PUBLIC_REVIEW_LINE = "Your review is public. Market signs it with the address that paid and publishes it.";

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
  const space = useId();
  const [stars, setStars] = useState(5);
  const [score, setScore] = useState(5);
  const [prepared, setPrepared] = useState<RatingQuote>();
  const [loading, setLoading] = useState(false);
  const keep = useFocusBack(loading);
  const heading = useRef<HTMLElement>(null);
  const [error, setError] = useState("");
  // Most buyers leave no review, so the form stays folded until they ask for it.
  const [writing, setWriting] = useState(false);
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
  return <section ref={heading} tabIndex={-1} aria-label="Job review">
    {reputation && <p>{reputationWords(reputation)}</p>}
    {reputation && <details className="market-details"><summary>Details</summary>
      <p>Protocol reputation {reputation.before} to {reputation.after} at settlement.</p>
      {reputation.signature && <p className="market-delivery-address">Receipt {reputation.signature}</p>}</details>}
    {actualStars != null && <p>Listing rating: {actualStars} of 5 stars.</p>}
    <p className={pending ? undefined : "market-sr"} role="status">{pending}</p>
    {actualStars == null && onQuote && <div className="market-actions">
      <label className="market-field market-field-row">Listing stars <MarketSelect ariaLabel="Listing stars" disabled={loading} value={String(score)}
        options={STAR_CHOICES} onChange={value => { setScore(Number(value)); setPrepared(undefined); }} /></label>
      <button type="button" className="market-button" disabled={loading} onClick={event => { keep(event); void prepare(); }}>Review rating cost</button>
      {error && <p role="alert">{error}</p>}
    </div>}
    {actualStars == null && approved && onRate && <p>{approved.score} of 5 stars for this service.</p>}
    <p className={actualStars == null && approved && onRate ? undefined : "market-sr"} role="status">
      {actualStars == null && approved && onRate && <>Permanent rating rent <Dollars amount={approved.rent}/> · Fee <Dollars amount={approved.fee}/>
        {" · "}In all, at most <Dollars amount={approved.maximumDebit}/></>}
    </p>
    {actualStars == null && approved && onRate && <>
      <SolDetails rows={[["Permanent rating rent", approved.rent], ["Fee", approved.fee], ["In all, at most", approved.maximumDebit]]}>
        <p>Listing <code style={{ overflowWrap: "anywhere" }}>{approved.listing}</code></p>
        <p>Payer <code style={{ overflowWrap: "anywhere" }}>{approved.payer}</code></p>
      </SolDetails>
      <p>Quote expires {new Date(approved.expiresAt).toLocaleString()}.</p>
      <button type="button" className="market-button market-button-primary" ref={focusOnLoss(heading)} disabled={loading || Date.now() >= approved.expiresAt} onClick={() => onRate(approved.id, approved.score)}>Confirm rating</button>
    </>}
    {review ? <p>Verified creator review by {review.creator}: {review.stars} of 5. {shownWords(review.text)}</p> : onReview && (!writing
      ? <button type="button" className="market-button" onClick={() => setWriting(true)}>Leave a review</button>
      : <form className="market-inquiry-form" onSubmit={e => { e.preventDefault(); onReview(stars, text.trim()); }}>
        <label className="market-field market-field-row">Review stars <MarketSelect ariaLabel="Review stars" value={String(stars)}
          options={STAR_CHOICES} onChange={value => setStars(Number(value))} /></label>
        <label className="market-field">Public review <textarea className="market-textarea" maxLength={REVIEW_MAX} aria-describedby={space} value={text} onChange={e => setText(e.target.value)}/></label>
        {/* A string's length has the units that maxLength counts: an emoji is two or more. */}
        <p id={space} className="market-muted">{plural(REVIEW_MAX - text.length, "character", "characters")} left</p>
        <p className="market-muted">{PUBLIC_REVIEW_LINE}</p>
        <div className="market-actions">
          <button type="submit" ref={focusOnLoss(heading)} className="market-button market-button-primary" disabled={!text.trim()}>Sign and publish creator review</button>
          <button type="button" className="market-button" onClick={() => setWriting(false)}>Cancel</button>
        </div>
      </form>)}
  </section>;
}
