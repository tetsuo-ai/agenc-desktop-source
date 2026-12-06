import { useState } from "react";
import type { JobTerms } from "../../../../vendor/agenc-wallet/types.js";
import { durationWords, requiredAbilityWords, whenWords } from "./plainWords.js";
import { MarketSelect } from "./parts.js";

export function useBriefFields() {
  const [criteria, setCriteria] = useState("");
  const [date, setDate] = useState("");
  const [review, setReview] = useState("86400");
  const acceptance = criteria.split("\n").map(line => line.trim()).filter(Boolean);
  const deadline = date ? Date.parse(date + "Z") / 1000 : undefined;
  const valid = (deadline === undefined || Number.isSafeInteger(deadline) && deadline > Date.now() / 1000)
    && Number.isInteger(Number(review)) && Number(review) >= 1 && Number(review) <= 604800
    && acceptance.length <= 8 && acceptance.every(line => line.length <= 300);
  const problem = valid ? null : briefProblem(deadline, acceptance);
  return {
    criteria, setCriteria, date, setDate, review, setReview, valid, problem,
    params: { acceptance, ...(deadline !== undefined && { deadline }), reviewWindowSecs: Number(review) },
  };
}

/** rt12-a 4: why a brief cannot be quoted, said under the fields, never only a disabled button. */
export function briefProblem(deadline: number | undefined, acceptance: readonly string[], nowSecs: number = Date.now() / 1000): string {
  if (deadline !== undefined && !Number.isSafeInteger(deadline)) return "The deadline is not a date. Pick one again.";
  if (deadline !== undefined && deadline <= nowSecs) return "The deadline has passed. Pick a later one.";
  if (acceptance.length > 8) return "Give at most 8 checks.";
  if (acceptance.some(line => line.length > 300)) return "Keep each check under 300 characters.";
  return "Pick a time to review of up to 7 days.";
}

const REVIEW_UNITS = [{ value: "3600", label: "hours" }, { value: "86400", label: "days" }] as const;
/** The units as the number in the field reads with them: "1 day", "1 hour", "2 days" (w11 4). */
const REVIEW_UNITS_ONE = [{ value: "3600", label: "hour" }, { value: "86400", label: "day" }] as const;

/** The unit a number of seconds reads best in: days when it is whole days, else hours. */
export function reviewUnit(seconds: string): "3600" | "86400" {
  const n = Number(seconds);
  return Number.isFinite(n) && n > 0 && n % 86400 === 0 ? "86400" : "3600";
}

/**
 * The review window in hours or days (rt9: "Review window in seconds (1 to 604800)"). It still sends the
 * same seconds: the field holds them, this only reads and writes them in the unit picked.
 */
export function ReviewWindowField({ label, seconds, busy, onSeconds }: {
  label: string; seconds: string; busy: boolean; onSeconds: (seconds: string) => void;
}) {
  const [unit, setUnit] = useState<string>(() => reviewUnit(seconds));
  const [text, setText] = useState(() => inUnit(seconds, reviewUnit(seconds)));
  // A change from outside (a reset, a deadline that sets it) shows in the field.
  const current = toSeconds(text, unit);
  const shown = current === seconds ? text : inUnit(seconds, unit);
  return <span className="market-field market-field-row">
    <label htmlFor="market-review-window" style={{ whiteSpace: "nowrap" }}>{label}</label>
    <input id="market-review-window" className="market-input" style={{ maxWidth: "7em" }} type="number" min="0" step="any" value={shown} disabled={busy}
      onChange={event => { setText(event.target.value); onSeconds(toSeconds(event.target.value, unit)); }} />
    <span style={{ minWidth: "6.5em" }}><MarketSelect ariaLabel="Unit" value={unit} disabled={busy} onChange={next => { setUnit(next); onSeconds(toSeconds(shown, next)); setText(shown); }} options={Number(shown) === 1 ? REVIEW_UNITS_ONE : REVIEW_UNITS} /></span>
  </span>;
}

function inUnit(seconds: string, unit: string): string {
  const n = Number(seconds);
  return seconds.trim() === "" || !Number.isFinite(n) ? seconds : String(Math.round((n / Number(unit)) * 100) / 100);
}

/** Whole seconds, as the field always sent them. */
export function toSeconds(text: string, unit: string): string {
  const n = Number(text);
  return text.trim() === "" || !Number.isFinite(n) ? text : String(Math.round(n * Number(unit)));
}

export function BriefFields({ fields, busy, hire, contest }: {
  fields: ReturnType<typeof useBriefFields>; busy: boolean; hire?: boolean; contest?: boolean;
}) {
  return <>
    <label className="market-field">Acceptance criteria (one check per line)
      <textarea className="market-textarea" rows={2} value={fields.criteria} disabled={busy}
        onChange={event => fields.setCriteria(event.target.value)} />
    </label>
    <label className="market-field">Exact delivery deadline (UTC)
      <input className="market-input" type="datetime-local" step="1" value={fields.date} disabled={busy}
        onChange={event => fields.setDate(event.target.value)} />
    </label>
    {hire && <p className="market-muted">Leave the deadline blank to use the service's delivery period.</p>}
    {fields.problem !== null && <p role="alert" className="market-warn">{fields.problem}</p>}
    <ReviewWindowField label={contest ? "Recorded time to review" : "Time to review a delivery"} seconds={fields.review} busy={busy} onSeconds={fields.setReview} />
    {!contest && <p className="market-muted">Up to 7 days. Left unreviewed that long, the provider can be paid.</p>}
    {contest && <p className="market-muted">Winner selection ends 48 hours after delivery is due, regardless of the review setting. After that, anyone can release shares to the remaining submitters.</p>}
  </>;
}

export function TermsSummary({ terms, marketplaceDeadline, reviewClosesAt }: {
  terms: JobTerms; marketplaceDeadline?: number; reviewClosesAt?: number | null;
}) {
  return <dl className="market-job-terms">
    <div><dt>Delivery deadline</dt><dd>{whenWords(terms.deadline * 1000)}</dd></div>
    {marketplaceDeadline !== undefined && marketplaceDeadline !== terms.deadline
      ? <div><dt>Marketplace deadline</dt><dd>{whenWords(marketplaceDeadline * 1000)}. {marketplaceDeadlineWords(terms.deadline, marketplaceDeadline)}</dd></div>
      : marketplaceDeadline === undefined && terms.listingDurationSecs !== null &&
        <div><dt>Marketplace deadline</dt><dd>{durationWords(terms.listingDurationSecs)} after the hire lands</dd></div>}
    {reviewClosesAt != null && <div><dt>Review closes</dt><dd>{whenWords(reviewClosesAt)}</dd></div>}
    {terms.contest && <>
      <div><dt>Contest entry slots</dt><dd>{terms.contest.maxEntries}</dd></div>
      <div><dt>Winner selection closes</dt><dd>{whenWords(terms.contest.releaseAt * 1000)}</dd></div>
    </>}
    <div><dt>{terms.contest ? "Posted review setting" : "Review after delivery"}</dt><dd>{durationWords(terms.reviewWindowSecs)}</dd></div>
    {terms.eligibility && <>
      {(terms.eligibility.minReputation ?? 0) > 0 && <div><dt>Minimum reputation</dt><dd>{terms.eligibility.minReputation}</dd></div>}
      <div><dt>What the worker must be able to do</dt><dd>{requiredAbilityWords(terms.eligibility.requiredCapabilities)}
        <details><summary>Details</summary>Mask {terms.eligibility.requiredCapabilities}</details></dd></div>
    </>}
  </dl>;
}

/** Kept here for the panels that read it from this file; it lives in `plainWords.ts`, which a chat card can import. */
export { whenWords };

/**
 * Why a job shows two deadlines (rt5 A 5: "Delivery deadline 10:49 PM" beside
 * "Marketplace deadline 10:52 PM"): the brief's deadline was set when the hire
 * was asked for, the marketplace's clock started when it landed.
 */
export function marketplaceDeadlineWords(deliveryDeadline: number, marketplaceDeadline: number): string {
  return marketplaceDeadline > deliveryDeadline
    ? "Its clock started when the hire was approved. The delivery is still due by the delivery deadline."
    : "The marketplace stops taking the delivery at this time, before the delivery deadline.";
}
