import { useState } from "react";
import type { RatingQuote } from "../../../../vendor/agenc-wallet/money-operations.js";
import { Dollars, SolDetails } from "./DollarsFirst.js";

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
  const approved = quote ?? prepared;
  const choices = [1, 2, 3, 4, 5].map(n => <option key={n}>{n}</option>);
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
    {actualStars == null && onQuote && <div>
      <label>Listing stars <select disabled={loading} value={score} onChange={e => {
        setScore(Number(e.target.value)); setPrepared(undefined);
      }}>{choices}</select></label>
      <button disabled={loading} onClick={prepare}>Review rating cost</button>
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
      <button disabled={loading || Date.now() >= approved.expiresAt} onClick={() => onRate(approved.id, approved.score)}>Confirm rating</button>
    </>}
    {review ? <p>Verified creator review by {review.creator}: {review.stars} of 5. {review.text}</p> : onReview &&
      <form onSubmit={e => { e.preventDefault(); onReview(stars, text.trim()); }}>
        <label>Review stars <select value={stars} onChange={e => setStars(Number(e.target.value))}>{choices}</select></label>
        <label>Public review <textarea maxLength={2000} value={text} onChange={e => setText(e.target.value)}/></label>
        <button disabled={!text.trim()}>Sign and publish creator review</button>
      </form>}
  </section>;
}
