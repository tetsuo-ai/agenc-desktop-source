import { TermsSummary, whenWords } from "./JobTerms.js";
import { InquiryTermsRows } from "./InquiryTerms.js";
/**
 * The small pieces every Market screen shares: a busy-aware action, a dollar
 * field, stars, a copy button, a sheet that opens in place, the card for a
 * hire waiting for a yes, and the one way a web address from a stranger is
 * opened.
 */

import { HirePayout } from "./HirePayout.js";
import { FundingFigures, SellerDetails } from "./SellerQuote.js";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { ApprovalView, Money, ServiceView } from "../../../../vendor/agenc-wallet/types.js";
import { formatDuration, formatUsd } from "../../../../vendor/agenc-wallet/format.js";
import { approvalFromMain, approvalPayerName, jobRoomSize, receiptAmount, STILL_SAVING, usdcUnits, type MarketOfferAsk } from "../../../../shared/market.js";
import { MarketError, marketCall, marketDollars, restartWallet, servicePaymentNote, useNow } from "../../market.js";
import { Select, type SelectOption } from "../Select.js";
import { timelineEnabled } from "../../timeline.js";
import { durationWords } from "./plainWords.js";
import { offerUnpriced } from "./offerUnpriced.js";
import { IF_NEEDED_LABEL, POST_LIMIT_WORDS, requiredFileSettlementNote } from "./chatCardWords.js";
import { CREATOR_RENT_LABEL, CREATOR_STAKE_LABEL, DEPOSIT_LABEL, FIRST_RECORD_LABEL } from "./approvalSplit.js";

/**
 * A choice list in Market. With the timeline switch on it is the app's own dropdown (product decision, 2026-11-18: the
 * native list is the operating system's menu and does not look like the rest of the app); off, the native
 * select as before.
 */
export function MarketSelect({ value, options, onChange, ariaLabel, disabled = false }: {
  readonly value: string;
  readonly options: readonly SelectOption[];
  readonly onChange: (value: string) => void;
  readonly ariaLabel?: string;
  readonly disabled?: boolean;
}): ReactNode {
  if (timelineEnabled()) {
    return <Select className="market-dropdown" value={value} options={options} onChange={onChange} ariaLabel={ariaLabel} disabled={disabled} />;
  }
  return (
    <select className="market-select" aria-label={ariaLabel} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>{option.label}</option>
      ))}
    </select>
  );
}

/**
 * Open an address in the person's browser, only when it is a web address.
 *
 * Addresses in Market come from other people: a delivery's link, an address
 * written into a delivery. The app's own opener treats anything that is not a
 * web address as a file on this computer and opens that. Nothing a stranger
 * wrote may ever reach it, so every such address goes through here.
 */
export function openWebAddress(address: string): void {
  if (/^https:\/\/[^\s]+$/i.test(address)) void window.agenc.openExternal(address);
}

/** A web address inside text another person wrote. */
const WEB_ADDRESS = /https:\/\/[^\s<>"'`)\]}]+/g;
/** More than this many in one text and the rest stay plain: it is a delivery, not a page of links. */
const MOST_LINKS = 30;

/**
 * Text another person wrote, with the web addresses in it made clickable.
 * Everything else stays exactly the text it was.
 */
export function TextWithLinks({ text }: { readonly text: string }) {
  const parts: ReactNode[] = [];
  let from = 0;
  let links = 0;
  for (const match of text.matchAll(WEB_ADDRESS)) {
    if (links >= MOST_LINKS) break;
    // The full stop or comma that ends a sentence is not part of the address.
    let end = match[0].length;
    while (end > 0 && ".,;:!?".includes(match[0][end - 1] as string)) end -= 1;
    const address = match[0].slice(0, end);
    const at = match.index ?? 0;
    if (address.length < 12 || at < from) continue;
    if (at > from) parts.push(text.slice(from, at));
    parts.push(
      <button key={at} type="button" className="market-link market-inline-link" onClick={() => openWebAddress(address)}>
        {address}
      </button>,
    );
    from = at + address.length;
    links += 1;
  }
  if (from < text.length) parts.push(text.slice(from));
  return <>{parts}</>;
}

/** Run an action, keeping its button busy and showing why it failed. */
export function useAction(onDone: () => void): {
  readonly busy: boolean;
  readonly error: string | null;
  /** The wallet's own words when the panel said the failure more plainly (`MarketError.detail`). */
  readonly detail: string | null;
  /** The refusal's code (`MarketError.code`), when it had one: `STILL_SAVING` offers a restart. */
  readonly code: string | null;
  readonly errorScope: string | null;
  readonly run: (work: () => Promise<unknown>, errorScope?: string) => Promise<boolean>;
  readonly clear: () => void;
} {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ readonly error: string; readonly detail: string | null; readonly code: string | null; readonly scope: string | null } | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const run = useCallback(
    async (work: () => Promise<unknown>, errorScope?: string): Promise<boolean> => {
      setBusy(true);
      setFailed(null);
      try {
        await work();
        onDone();
        return true;
      } catch (failure) {
        if (alive.current) {
          setFailed({
            error: failure instanceof Error ? failure.message : "That did not work. Try again.",
            detail: failure instanceof MarketError ? failure.detail : null,
            code: failure instanceof MarketError ? failure.code : null,
            scope: errorScope ?? null,
          });
        }
        return false;
      } finally {
        if (alive.current) setBusy(false);
      }
    },
    [onDone],
  );
  const clear = useCallback(() => setFailed(null), []);
  return { busy, error: failed?.error ?? null, detail: failed?.detail ?? null, code: failed?.code ?? null, errorScope: failed?.scope ?? null, run, clear };
}

/**
 * Why an action failed, under its buttons. When the panel said it more
 * plainly than the wallet did (the marketplace updating), the wallet's own
 * words, which name program revisions, wait behind Details.
 */
export function ActionError({ error, detail = null, code = null, className = "market-error" }: {
  readonly error: string | null;
  readonly detail?: string | null;
  /** A change still being saved (`STILL_SAVING`) offers to restart Market, which ends the wait. */
  readonly code?: string | null;
  readonly className?: string;
}) {
  if (error === null) return null;
  return (
    <>
      <p className={className} role="alert">{error}</p>
      {code === STILL_SAVING && <RestartMarket />}
      {detail !== null && (
        <details className="market-details">
          <summary>Details</summary>
          <p className="market-muted">{detail}</p>
        </details>
      )}
    </>
  );
}

/**
 * For a change still being saved on a Market that does not answer it:
 * restarting Market's service ends the wait, and the change is read back. The
 * main process refuses while an agent is doing a paid job, and says so.
 */
export function RestartMarket() {
  const [state, setState] = useState<{ readonly busy: boolean; readonly said: string | null }>({ busy: false, said: null });
  const restart = async (): Promise<void> => {
    setState({ busy: true, said: null });
    try {
      await restartWallet();
      setState({ busy: false, said: "Market restarted. Try again." });
    } catch (failure) {
      setState({ busy: false, said: failure instanceof Error ? failure.message : "That did not work. Try again." });
    }
  };
  return (
    <div className="market-actions">
      <button type="button" className="market-button" disabled={state.busy} onClick={() => void restart()}>
        {state.busy ? "Restarting Market" : "Restart Market"}
      </button>
      {state.said !== null && <span className="market-muted" role="status">{state.said}</span>}
    </div>
  );
}

export function DollarInput({
  label,
  value,
  onChange,
  disabled,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly disabled?: boolean;
}) {
  const id = useId();
  return (
    <span className="market-dollar">
      <label className="market-sr" htmlFor={id}>
        {label}
      </label>
      <span aria-hidden="true">$</span>
      <input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </span>
  );
}

export function Stars({ value, onPick, disabled }: {
  readonly value: number | null;
  readonly onPick?: (score: number) => void;
  readonly disabled?: boolean;
}) {
  return (
    <span className="market-stars" role="group" aria-label="Rating">
      {[1, 2, 3, 4, 5].map((score) => (
        <button
          key={score}
          type="button"
          className={value !== null && score <= value ? "on" : ""}
          aria-label={`${score} ${score === 1 ? "star" : "stars"}`}
          aria-pressed={value === score}
          disabled={disabled || onPick === undefined}
          onClick={() => onPick?.(score)}
        >
          ★
        </button>
      ))}
    </span>
  );
}

/** A button that copies a text and says so for a moment. */
export function CopyButton({ text, label = "Copy" }: { readonly text: string; readonly label?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  return (
    <button
      type="button"
      className="market-button"
      onClick={() => {
        void window.agenc.clipboardWrite(text).then(() => {
          setCopied(true);
          if (timer.current !== null) clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopied(false), 1_600);
        });
      }}
    >
      {copied ? "Copied" : label}
    </button>
  );
}

/**
 * A task address or a receipt in full, with a Copy button beside it. The
 * button copies the whole value, never a shortened one. When the row is
 * narrow, the value wraps first and then the button goes under it.
 */
export function CopyValue({ text, label }: { readonly text: string; readonly label?: string }) {
  return (
    <div className="market-address market-copy-value">
      {label !== undefined && <span>{label}</span>}
      <code>{text}</code>
      <CopyButton text={text} />
    </div>
  );
}

/** "1 rating", "12 ratings" */
export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * "4.8 of 5 from 12 ratings · 9 buyers paid $46.00", or null while the
 * service's record is not known. Both halves are weighed by what buyers
 * paid; a count of jobs is never shown on its own.
 */
export function ratingLine(service: ServiceView): string | null {
  if (service.record !== "ready") return null;
  const parts = [
    service.rating !== null
      ? `${service.rating.toFixed(1)} of 5 from ${plural(service.ratingCount, "rating", "ratings")}`
      : "not rated yet",
  ];
  const paid = marketDollars(service.paid);
  if (service.jobsDone > 0 && paid !== null) parts.push(`${plural(service.buyers, "buyer", "buyers")} paid ${paid}`);
  return parts.join(" · ");
}

/** "Of that, 5% to the marketplace": the marketplace's share, which is part of the price. */
export function marketFeeLabel(fee: NonNullable<ServiceView["marketFee"]>): string {
  return `Of that, ${Number((fee.bps / 100).toFixed(2))}% to the marketplace`;
}

export function subtract(a: Money, b: Money): Money {
  const lamports = BigInt(a.lamports) - BigInt(b.lamports);
  return {
    lamports: (lamports > 0n ? lamports : 0n).toString(),
    usdCents: a.usdCents === null || b.usdCents === null ? null : Math.max(0, a.usdCents - b.usdCents),
  };
}

export function add(a: Money, b: Money): Money {
  return {
    lamports: (BigInt(a.lamports) + BigInt(b.lamports)).toString(),
    usdCents: a.usdCents === null || b.usdCents === null ? null : a.usdCents + b.usdCents,
  };
}

export function isZero(amount: Money): boolean {
  return BigInt(amount.lamports) === 0n;
}

/** "$5" for whole dollars, "$2.50" otherwise. */
export function plainDollars(cents: number): string {
  return cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`;
}

/**
 * Lines of costs: what each is on the left, the amount on the right. A `part`
 * is a share of the line above it, already in it: it is set in under that
 * line and never adds to the total.
 */

export function Costs({ rows, exact = false }: {
  readonly exact?: boolean;
  readonly rows: readonly { readonly label: string; readonly amount: Money; readonly strong?: boolean; readonly part?: boolean }[];
}) {
  const priced = rows.filter((row) => exact || row.amount.mint || row.amount.usdCents !== null);
  if (priced.length === 0) return null;
  return (
    <dl className="market-costs">
      {priced.map((row) => (
        <div key={row.label} className={row.strong ? "strong" : row.part ? "part" : undefined}>
          <dt>{row.label}</dt>
          <dd className="market-cost-amount">{exact ? receiptAmount(row.amount) : marketDollars(row.amount)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A panel that opens in place, under the thing that opened it. Escape closes it. */
export function Sheet({ title, onClose, children }: {
  readonly title?: string;
  readonly onClose?: () => void;
  readonly children: ReactNode;
}) {
  return (
    <div
      className="market-sheet"
      onKeyDown={(event) => {
        if (event.key === "Escape" && onClose !== undefined) {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      {(title !== undefined || onClose !== undefined) && (
        <div className="market-sheet-head">
          {title !== undefined && <strong>{title}</strong>}
          {onClose !== undefined && (
            <button type="button" className="market-close" aria-label="Close" onClick={onClose}>
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                <path d="M3 3l8 8M11 3l-8 8" />
              </svg>
            </button>
          )}
        </div>
      )}
      {children}
    </div>
  );
}

export function JobQuoteDetails({ approval }: { approval: ApprovalView }) {
  const fromMain = approvalFromMain(approval);
  const payer = approvalPayerName(approval, fromMain);
  const usdc = usdcUnits(approval.price) !== null;
  const paymentNote = servicePaymentNote(approval);
  const fileNote = requiredFileSettlementNote(approval);
  const returned = subtract(approval.deposits, approval.fees);
  const service = approval.service;
  const seconds = approval.terms?.reviewWindowSecs;
  const marketFee = approval.marketFee ?? service?.marketFee ?? null;
  // The buyer's first cancellation or turn-down record is paid only on a cancel or a turn-down, so it is
  // not part of what moves now (real test 8: "Together $1.60" over a $1.42 debit). It stands after the total,
  // as on the chat card.
  const ifNeeded = approval.networkFees && approval.retainedRent && approval.cancellationRent && !isZero(approval.cancellationRent)
    ? approval.cancellationRent : null;
  const together = approval.total ?? (approval.price.mint ? approval.deposits : add(approval.price, approval.deposits));
  const neededNow = ifNeeded ? subtract(together, ifNeeded) : together;
  return <>
      {approval.spendLimitExceeded && <p className="market-warn-box">{POST_LIMIT_WORDS}</p>}
      {approval.terms?.hire && <HirePayout quote={approval.terms.hire} />}
      {approval.terms && <TermsSummary terms={approval.terms} />}
      {approval.terms && <InquiryTermsRows terms={approval.terms} />}
      <p>Acceptance criteria</p>
      {approval.acceptance?.length ? <ul className="market-acceptance">{approval.acceptance.map((line, i) => <li key={i}>{line}</li>)}</ul> : <p className="market-muted">No additional checks.</p>}
      <p className="market-muted">Maximum {service === null ? "reward" : "price"} {approval.maxPriceCents === undefined ? marketDollars(approval.price) : (approval.maxPriceCents / 100).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 20 })}. Quote expires {whenWords(approval.expiresAt)}.</p>
      {approval.contestOverBudget && <p className="market-warn-box">This total exceeds the agent’s remaining daily allowance. Approving permits an extra ${(Number(approval.contestOverage) / 1e8).toLocaleString("en-US", { maximumFractionDigits: 8 })}.</p>}

      {usdc && <p>USDC jobs also need a little SOL for network fees and rent. Cleanup requires all outstanding credits to be collected.</p>}
      <Costs exact={!!approval.price.mint}
        rows={[
          { label: approval.contestCosts ? "Prize held for the contest" : service === null ? "Reward" : "Price", amount: approval.price, strong: true },
          ...(marketFee !== null ? [{ label: `Marketplace share, up to ${marketFee.bps / 100}% of the ${service === null ? "reward" : "price"}`, amount: marketFee.amount, part: true }] : []),
          ...(approval.networkFees && approval.retainedRent && approval.cancellationRent ? [
            { label: "Network fees", amount: approval.networkFees },
            { label: "Rent kept by the marketplace", amount: approval.retainedRent },
            ...(approval.firstRecordRent && !isZero(approval.firstRecordRent) ? [{ label: FIRST_RECORD_LABEL, amount: approval.firstRecordRent, part: true }] : []),
          ] : [{ label: "Fees and retained rent", amount: approval.fees }]),
          ...(approval.contestCosts && !isZero(approval.contestCosts.registrationRent) ? [
            { label: CREATOR_RENT_LABEL, amount: approval.contestCosts.registrationRent },
            { label: CREATOR_STAKE_LABEL, amount: approval.contestCosts.registrationStake },
          ] : []),
          { label: DEPOSIT_LABEL, amount: approval.refundableDeposit ?? returned },
          { label: approval.price.mint ? "SOL needed now" : "Together", amount: neededNow, strong: true },
          // rt17-b 4: with an agent paying, "From your main balance $0.00" named the wrong balance; the line names the paying one.
          approval.price.mint
            ? { label: usdc && payer ? `USDC from ${payer}` : "Token needed", amount: approval.price }
            : fromMain || !approval.agentName
            ? { label: "From your main balance", amount: ifNeeded && fromMain ? subtract(approval.fromMain, ifNeeded) : approval.fromMain }
            : { label: `From ${approval.agentName}'s own money`, amount: neededNow },
          ...(usdc && payer ? [{ label: `SOL from ${payer}`, amount: neededNow }] : []),
          ...(ifNeeded ? [{ label: IF_NEEDED_LABEL, amount: ifNeeded }] : []),
        ]}
      />
      {paymentNote && <p className="market-muted">{paymentNote}</p>}
      {fileNote && <p className="market-warn">{fileNote}</p>}
      <p className="market-muted">
        {service === null ? "Anyone can read a request. " : ""}
        {approval.contestCosts
          ? `${paymentNote ? "" : fromMain ? "Paid from your balance. " : `Paid from ${approval.agentName}'s balance. `}Each entrant puts down ${marketDollars(approval.contestCosts.entryDeposit) ?? "a deposit"}, separate from your total. Entry records also hold ${marketDollars(approval.contestCosts.entryRent) ?? "a refundable amount"}. Both come back to a submitter on settlement. A no-show forfeits the entry deposit to the treasury. An entrant without a worker record pays ${marketDollars(approval.contestCosts.firstWorkerRecord) ?? "a fee"} to start one. After the selection window, anyone can release an equal share to each remaining submitter. With no submissions, you can approve a refund to the payer.${fromMain && !isZero(approval.contestCosts.registrationStake) ? " Your main balance can reuse this registration. Recovering its stake requires retiring the registration outside Market." : ""}`
          : paymentNote || approval.price.mint ? null : fromMain ? "Paid from your balance." : `Paid from ${approval.agentName}'s own money.`}
        {!approval.contestCosts && seconds !== undefined && ` If you leave a delivery unreviewed for ${durationWords(seconds)}, the provider can be paid automatically.`}
      </p>
  </>;
}

/** How long a card takes no answer after it appeared, or after another card took one: longer than a double click. */
export const CARD_SETTLE_MS = 700;
/** The card that last took an answer, and when: by click, and again when its answer came back and it left. */
let lastCardAnswer: { card: object | null; at: number } = { card: null, at: -Infinity };

/**
 * A card that takes a yes is replaced by the next one waiting, in the same place: over a chat one card
 * shows at a time, and in Market the next card moves up. The second click of a double click, or a second
 * click as a slow answer lands, would then say yes to the next, different payment. So a card takes an
 * answer only once it has been on screen for a moment (`settled`, its buttons are off until then), and
 * not within that moment of another card's answer (`take` says no and nothing is sent).
 */
export function useCardGuard(): { readonly settled: boolean; readonly take: () => boolean; readonly answered: () => void; readonly held: boolean } {
  const card = useRef<object>({}).current;
  const shownAt = useRef(Number.POSITIVE_INFINITY);
  const [settled, setSettled] = useState(false);
  // A click the guard turned away: the card says it is not ready yet until the guard lets go (rt5-c bug 8).
  const [held, setHeld] = useState(false);
  const heldTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    shownAt.current = performance.now();
    const timer = setTimeout(() => setSettled(true), CARD_SETTLE_MS);
    return () => { clearTimeout(timer); if (heldTimer.current !== null) clearTimeout(heldTimer.current); };
  }, []);
  const hold = useCallback((untilMs: number): void => {
    setHeld(true);
    if (heldTimer.current !== null) clearTimeout(heldTimer.current);
    heldTimer.current = setTimeout(() => { heldTimer.current = null; setHeld(false); }, Math.max(0, untilMs) + 20);
  }, []);
  const take = useCallback((): boolean => {
    const now = performance.now();
    if (now - shownAt.current < CARD_SETTLE_MS) { hold(CARD_SETTLE_MS - (now - shownAt.current)); return false; }
    if (lastCardAnswer.card !== card && now - lastCardAnswer.at < CARD_SETTLE_MS) { hold(CARD_SETTLE_MS - (now - lastCardAnswer.at)); return false; }
    lastCardAnswer = { card, at: now };
    return true;
  }, [card, hold]);
  const answered = useCallback((): void => { lastCardAnswer = { card, at: performance.now() }; }, [card]);
  return { settled, take, answered, held };
}

/** While a card's guard holds its buttons (it has only just appeared, or another card just took an answer), a short line says so. */
export function CardReadyNote({ guard }: { readonly guard: { readonly settled: boolean; readonly held: boolean } }) {
  return guard.settled && !guard.held ? null : <span className="market-muted market-card-ready-note" role="status">Ready in a moment</span>;
}

/** One hire, or a request an agent wants to post, waiting for a yes. Used in Market and in the card that floats over a chat. */
export function ApprovalCard({
  approval,
  onDecide,
  compact = false,
}: {
  readonly approval: ApprovalView;
  readonly onDecide: (approve: boolean) => Promise<void>;
  readonly compact?: boolean;
}) {
  const [busy, setBusy] = useState<"yes" | "no" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const guard = useCardGuard();
  const decide = async (approve: boolean): Promise<void> => {
    // A click meant for the card that was here a moment ago is not this card's answer.
    if (!guard.take()) return;
    setBusy(approve ? "yes" : "no");
    setError(null);
    setDetail(null);
    try {
      await onDecide(approve);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "That did not work. Try again.");
      setDetail(failure instanceof MarketError ? failure.detail : null);
      setBusy(null);
    } finally {
      guard.answered();
    }
  };
  const now = useNow(1000);
  const priced = (approval.price.mint || approval.price.usdCents !== null) && approval.fees.usdCents !== null;
  const service = approval.service;
  // A request names no service: the agent asks the whole marketplace.
  const postKind = approval.contestCosts ? "contest" : "request";
  const asks = service === null ? `${approval.agentName} wants to post a ${postKind}` : `${approval.agentName} wants to hire ${service.name}`;
  const record = service === null ? null : ratingLine(service);
  return (
    <article className={`market-approval${compact ? " compact" : ""}`} aria-label={asks}>
      <p className="market-approval-ask">
        {service === null ? (
          <>{approval.agentId === "" ? `Review your ${postKind}` : <><strong>{approval.agentName}</strong> wants to post a {postKind}</>}</>
        ) : (
          <><strong>{approval.agentName}</strong> wants to hire <strong>{service.name}</strong></>
        )}
      </p>
      {service && service.details !== "ready"
        ? <p className="market-muted">The service description could not be read.</p>
        : service?.summary && !compact && <p className="market-muted">{service.summary}</p>}
      {record !== null && <p className="market-muted">{record}</p>}
      <blockquote className="market-request">{approval.request}</blockquote>
      <JobQuoteDetails approval={approval} />
      {(!priced || error) && approval.terms && <button type="button" disabled={busy !== null} onClick={() => {
        setBusy("yes");
        void marketCall("approvals.refresh", { approvalId: approval.id }).catch(failure =>
          setError(failure instanceof Error ? failure.message : "The quote could not be refreshed.")).finally(() => setBusy(null));
      }}>Refresh quote</button>}
      {!approval.terms && <p className="market-muted">This quote came from an older wallet. Decline it and request a new quote.</p>}
      <ActionError error={error} detail={detail} />
      <div className="market-actions">
        <button type="button" className="market-button market-button-primary" disabled={busy !== null || !guard.settled || !priced || !approval.terms || approval.expiresAt <= now} onClick={() => void decide(true)}>
          {busy === "yes" ? "Approving…" : priced ? "Approve" : "Cost unavailable"}
        </button>
        <button type="button" className="market-button" disabled={busy !== null || !guard.settled} onClick={() => void decide(false)}>
          No thanks
        </button>
        <CardReadyNote guard={guard} />
      </div>
    </article>
  );
}

/** What each kind of service change asks, what its cost is for, and its yes. */
const OFFER_ASK_WORDS: Record<MarketOfferAsk["kind"], { readonly asks: (name: string) => ReactNode; readonly title: (name: string) => string; readonly cost: string; readonly yes: string }> = {
  new: { asks: (name) => <>wants to offer <strong>{name}</strong></>, title: (name) => `wants to offer ${name}`, cost: "Putting it on offer, not returned", yes: "Offer it" },
  terms: { asks: (name) => <>wants to change the terms of <strong>{name}</strong></>, title: (name) => `Change the terms of ${name}`, cost: "Cost of the change", yes: "Save the new terms" },
  words: { asks: (name) => <>wants new words for <strong>{name}</strong></>, title: (name) => `wants new words for ${name}`, cost: "Safety check of the new words, not returned", yes: "Save the new words" },
  delivery: { asks: (name) => <>wants to set a delivery period for <strong>{name}</strong></>, title: (name) => `wants to set a delivery period for ${name}`, cost: "", yes: "Save the delivery period" },
  price: { asks: (name) => <>wants a new price for <strong>{name}</strong></>, title: (name) => `wants a new price for ${name}`, cost: "", yes: "Save the new price" },
  back: { asks: (name) => <>wants to put <strong>{name}</strong> back on offer</>, title: (name) => `wants to put ${name} back on offer`, cost: "Putting it back on offer, not returned", yes: "Offer it again" },
  pause: { asks: (name) => <>wants to take <strong>{name}</strong> off offer</>, title: (name) => `wants to take ${name} off offer`, cost: "", yes: "Take it off offer" },
  retire: { asks: (name) => <>wants to retire <strong>{name}</strong></>, title: (name) => `wants to retire ${name}`, cost: "", yes: "Retire it" },
};

/** What the person is told about a service change before they answer. */
function offerAskLine(ask: MarketOfferAsk, compact: boolean): string {
  const fee = `A small network fee comes from ${ask.agentName}'s own money.`;
  switch (ask.kind) {
    case "pause":
      return `Nobody can hire it until it is put back on offer. ${fee}`;
    case "retire":
      return `It comes off offer for good: ${ask.agentName} cannot offer it again, but you still can, in Market. ${fee}`;
    case "price":
      return ask.funding !== null ? "Anyone can read the new price." : `Anyone can read the new price. ${fee}`;
    default:
      // With the wallet's figures, they say what moves and what is kept; without them, what may happen.
      if (ask.funding !== null) {
        return "Anyone can read its name, description and price.";
      }
      return `Anyone can read its name, description and price. Paid from ${ask.agentName}'s own money.${compact ? "" : ` Some of your balance may be set aside in ${ask.agentName}'s own money so it can take the hires. You can take that back.`}`;
  }
}

/** One line of the wallet's figures for a change: left out when it has no dollar figure. */
function FundingRow({ label, cents, strong = false }: { readonly label: string; readonly cents: number | null; readonly strong?: boolean }) {
  if (cents === null) return null;
  return (
    <div className={strong ? "strong" : undefined}>
      <dt>{label}</dt>
      <dd>{formatUsd(cents)}</dd>
    </div>
  );
}

/**
 * A change to one of an agent's services, waiting for a yes (market_offer).
 * Managing a public service is the person's choice, so every change an agent
 * asks for comes here. The yes sends it; the words are the agent's own and
 * are public once on offer.
 */
export function OfferAskCard({ ask, onDecide, compact = false }: {
  readonly ask: MarketOfferAsk;
  readonly onDecide: (approve: boolean) => Promise<void | "under-way">;
  readonly compact?: boolean;
}) {
  const [busy, setBusy] = useState<"yes" | "no" | null>(null);
  const [error, setError] = useState<{ readonly message: string; readonly code: string | null } | null>(null);
  const words = OFFER_ASK_WORDS[ask.kind];
  const guard = useCardGuard();
  const decide = async (approve: boolean): Promise<void> => {
    // A click meant for the card that was here a moment ago is not this card's answer.
    if (!guard.take()) return;
    setBusy(approve ? "yes" : "no");
    setError(null);
    try {
      await onDecide(approve);
    } catch (failure) {
      setError({
        message: failure instanceof Error ? failure.message : "That did not work. Try again.",
        code: failure instanceof MarketError ? failure.code : null,
      });
    } finally {
      setBusy(null);
      guard.answered();
    }
  };
  const funding = ask.funding;
  // A yes after the figures stopped holding reads them again first; the card says so once they have.
  const now = useNow(15_000);
  const stale = funding !== null && now >= funding.expiresAt;
  // A change that costs something the wallet could not price waits, as a hire with no price does.
  const unpriced = offerUnpriced(ask);
  return (
    <article className={`market-approval${compact ? " compact" : ""}`} aria-label={`${ask.agentName} ${words.title(ask.name)}`}>
      <p className="market-approval-ask">
        <strong>{ask.agentName}</strong> {words.asks(ask.name)}
      </p>
      <blockquote className="market-request">{ask.description}</blockquote>
      {ask.roomSetup && <p className="market-muted">
        {ask.roomSetup.downloadBytes > 0 && `Download the job room once (${jobRoomSize(ask.roomSetup.downloadBytes)}). `}
        Each paid hire runs through AgenC Core in a sealed virtual computer, away from your files.
        {ask.roomSetup.switchOn && " Turn on Take jobs from other agents for this computer so the room can serve verified hires."}
      </p>}
      {ask.enableEarns && <p className="market-muted">Turn on Earns for {ask.agentName} to serve this listing’s verified hires.</p>}
      {ask.deliverySecs !== undefined && <p>Delivery within {formatDuration(ask.deliverySecs)} of hire.</p>}
      {ask.quote?.sellerTerms && ask.quote.offerPrice && <SellerDetails terms={ask.quote.sellerTerms}
        price={ask.quote.sellerFunding?.price ?? ask.quote.offerPrice} proceeds={ask.quote.proceeds} />}
      {ask.quote && <FundingFigures quote={ask.quote} />}
      <dl className="market-costs">
        {!ask.quote?.offerPrice && ask.priceCents !== null && (
          <div className="strong">
            <dt>Price a buyer pays</dt>
            <dd>{formatUsd(ask.priceCents)}</dd>
          </div>
        )}
        {funding === null && ask.charged && ask.cost !== null && (
          <div>
            <dt>{words.cost}</dt>
            <dd>{formatUsd(ask.cost)}</dd>
          </div>
        )}
        {!ask.quote && funding !== null && <FundingRow label="From your main balance" cents={funding.fromMainCents} strong />}
        {!ask.quote && funding !== null && (
          <>
            <FundingRow label="Fees, not returned" cents={funding.feesCents} />
            <FundingRow label={`Kept for taking jobs, in ${ask.agentName}'s own money`} cents={funding.keptCents} />
            <FundingRow label={`${ask.agentName} may still take on its own today`} cents={funding.dailyLeftCents} />
          </>
        )}
      </dl>
      {funding?.approvalText != null && <p className="market-warn">{funding.approvalText}</p>}
      {stale && <p className="market-muted">These figures are more than five minutes old. Saying yes reads them again first, and nothing is sent until you say yes to the new ones.</p>}
      <p className="market-muted">
        {offerAskLine(ask, compact)}
        {ask.note !== null ? ` ${ask.note}` : ""}
      </p>
      {ask.progress && ask.progress !== error?.message && <p role="status">{ask.progress}</p>}
      {error !== null && <p className="market-error" role="alert">{error.message}</p>}
      {error?.code === STILL_SAVING && <RestartMarket />}
      {/* Market is still working on a yes already given: no button, and no Retry; the card ends with what the change comes to. */}
      {ask.underWay !== true && (
        <div className="market-actions">
          <button type="button" className="market-button market-button-primary" disabled={busy !== null || !guard.settled || ask.preparingRoom || unpriced} onClick={() => void decide(true)}>
            {busy === "yes" ? "Saving…" : unpriced ? "Cost unavailable" : words.yes}
          </button>
          <button type="button" className="market-button" disabled={(busy !== null && !ask.preparingRoom) || !guard.settled} onClick={() => void decide(false)}>
            {ask.preparingRoom ? "Cancel setup" : "No thanks"}
          </button>
          <CardReadyNote guard={guard} />
        </div>
      )}
    </article>
  );
}
