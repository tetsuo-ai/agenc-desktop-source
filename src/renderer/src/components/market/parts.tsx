import { shownExact, shownReceipt, shownPrice } from "./displayAmount.js";
import { focusOnLoss, useFocusBack } from "./marketFocus.js";
import { shownWords } from "../../../../shared/strangersWords.js";
import { paidAloneWords, TermsSummary, whenWords } from "./JobTerms.js";
import { InquiryTermsRows } from "./InquiryTerms.js";
/**
 * The small pieces every Market screen shares: a busy-aware action, a dollar
 * field, stars, a copy button, a sheet that opens in place, the card for a
 * hire waiting for a yes, and the one way a web address from a stranger is
 * opened.
 */

import { SolDetails } from "./DollarsFirst.js";
import { askedChecks } from "./askedChecks.js";
import { HirePayout, operatorPart } from "./HirePayout.js";
import { FundingFigures, SellerDetails } from "./SellerQuote.js";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import type { ApprovalView, Money, ServiceView } from "../../../../vendor/agenc-wallet/types.js";
import { formatUsd } from "../../../../vendor/agenc-wallet/format.js";
import { approvalFromMain, approvalPayerName, jobRoomSize, STILL_SAVING, usdcUnits, type MarketOfferAsk } from "../../../../shared/market.js";
import { needsNewSubmission, type WorkCard } from "./workQuoteExpiry.js";
import { MarketError, dismissWork, newWorkPrice, marketCall, restartWallet, servicePaymentNote, useNow } from "../../market.js";
import { Select, type SelectOption } from "../Select.js";
import { timelineEnabled } from "../../timeline.js";
import { readableText } from "../../../../shared/exactText.js";
import { ApprovalText } from "../approvalText.js";
import { withinWords } from "./plainWords.js";
import { isWebAddress, webAddressesIn } from "./webAddress.js";
import { offerUnpriced } from "./offerUnpriced.js";
import { briefReviewNote, hireAddresses, IF_NEEDED_LABEL, POST_LIMIT_WORDS, requiredFileSettlementNote, unpricedNote } from "./chatCardWords.js";
import { CREATOR_RENT_LABEL, CREATOR_STAKE_LABEL, DEPOSIT_LABEL, FIRST_RECORD_LABEL, RENT_LABEL } from "./approvalSplit.js";
import { DecisionButtons } from "./Terms.js";

export { focusOnLoss, useFocusBack };

export function Report({ kind, address }: { kind: "service" | "job"; address: string }) {
  const [press, setPress] = useState(0);
  return <>
    <button type="button" className="market-link market-report"
      onClick={() => {
        setPress(n => n + 1);
        void window.agenc.marketReport(kind, address).catch(() => {});
      }}>Report</button>
    {press > 0 && <small key={press} className="market-muted" role="status">Or write to legal@agenc.ag.</small>}
  </>;
}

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
  if (isWebAddress(address)) void window.agenc.openExternal(address);
}

/** Bound the number of focusable elements in a long delivery. The remaining text stays selectable. */
const MOST_LINKS = 256;

/**
 * Text another person wrote, with the web addresses in it made clickable.
 * Everything else stays the text it was, with a word in place of what nobody
 * would see (`shownWords`).
 */
export function TextWithLinks({ text }: { readonly text: string }) {
  const parts: ReactNode[] = [];
  let from = 0;
  for (const { at, address } of webAddressesIn(text, MOST_LINKS)) {
    if (at > from) parts.push(shownWords(text.slice(from, at), text));
    parts.push(
      // Inline text stays in the same selection as the rest of the delivery, including across line breaks.
      <span key={at} role="link" tabIndex={0} className="market-link market-inline-link"
        onClick={() => { if (!window.getSelection()?.toString()) openWebAddress(address); }}
        onKeyDown={event => { if (event.key === "Enter") openWebAddress(address); }}>{address}</span>,
    );
    from = at + address.length;
  }
  if (from < text.length) parts.push(shownWords(text.slice(from), text));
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

/** A refusal is about the words that were sent. Under changed words it goes, but a change whose outcome is open keeps its line. */
export function useRefusalOf(action: { readonly code: string | null; readonly clear: () => void } | null, words: string): void {
  const sent = useRef(words);
  useEffect(() => {
    if (sent.current === words) return;
    sent.current = words;
    if (action && action.code !== "NETWORK" && action.code !== STILL_SAVING) action.clear();
  }, [words]);
}

/**
 * Why an action failed, under its buttons. When the panel said it more
 * plainly than the wallet did (the marketplace updating), the wallet's own
 * words, which name program revisions, wait behind Details.
 */
export function ActionError({ error, detail = null, code = null, className = "market-error", announced = false }: {
  readonly announced?: boolean;
  readonly error: string | null;
  readonly detail?: string | null;
  /** A change still being saved (`STILL_SAVING`) offers to restart Market, which ends the wait. */
  readonly code?: string | null;
  readonly className?: string;
}) {
  if (error === null) return null;
  return (
    <>
      <p className={className} role={announced ? undefined : "alert"}>{error}</p>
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
  const keep = useFocusBack(state.busy);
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
      <button type="button" className="market-button" disabled={state.busy} onClick={event => { keep(event); void restart(); }}>
        {state.busy ? "Restarting Market" : "Restart Market"}
      </button>
      <span className={state.said ? "market-muted" : "market-sr"} role="status">{state.said}</span>
    </div>
  );
}

/** Mount empty, including when a kept message is already waiting. */
export function MarketStatus({ text, event }: { text?: string | null; event?: object | null }) {
  const [line, setLine] = useState({ text: "", id: 0 });
  useEffect(() => {
    setLine(last => !text && !last.text ? last : { text: text ?? "", id: last.id + 1 });
  }, [text, event]);
  return <span className="market-sr" role="status">{line.text && <span key={line.id}>{line.text}</span>}</span>;
}

/** Keep the result in place while the card works. Its link is a separate control. */
export function ChatOutcome({ text, children }: { text?: string; children: ReactNode }) {
  return <p className={text ? "chat-market-done" : "market-sr"}>
    <span role="status">{text}</span>{text && <> {children}</>}
  </p>;
}

/** An old quote first read after its deadline needs no interruption. */
export function ExpiredQuote({ expiresAt, now }: { expiresAt: number; now: number }) {
  const [shownAt] = useState(() => Date.now());
  return expiresAt <= now ? <p className="market-muted" role={expiresAt > shownAt ? "alert" : undefined}>
    This quote expired. Decline it and ask for a new quote.</p> : null;
}

/** The browser cuts a pasted text at the end of the field without a word. */
export function FullField({ text, max }: { readonly text: string; readonly max: number }) {
  return text.length < max ? null
    : <p className="market-muted" role="status">This field holds {max.toLocaleString("en-US")} characters. Text beyond that was left out.</p>;
}

export function DollarInput({
  label,
  invalid,
  describedBy,
  value,
  onChange,
  disabled,
}: {
  readonly label: string;
  readonly invalid?: boolean;
  readonly describedBy?: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly disabled?: boolean;
}) {
  const id = useId();
  return (
    <span className="market-dollar">
      <label className="market-sr" htmlFor={id}>
        {label.endsWith(" in dollars") ? label : `${label}, in dollars`}
      </label>
      <span aria-hidden="true">$</span>
      <input
        id={id}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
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
  const paid = shownPrice(service.paid);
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

/** What moves now, as the total of the quote says: all of it less the record cost paid only if needed. */
export function hireMovesNow(quote: Pick<ApprovalView, "total" | "price" | "deposits" | "networkFees" | "retainedRent" | "cancellationRent">): Money {
  const together = quote.total ?? (quote.price.mint ? quote.deposits : add(quote.price, quote.deposits));
  const ifNeeded = quote.networkFees && quote.retainedRent && quote.cancellationRent && !isZero(quote.cancellationRent) ? quote.cancellationRent : null;
  return ifNeeded === null ? together : subtract(together, ifNeeded);
}

/** USDC already names both currencies. Dollar labels keep the exact debit on hover and for screen readers. */
export function paymentLabel(words: string, exactSol: string | null) {
  const name = exactSol === null ? words : words + " (" + exactSol + ")";
  return { children: words, title: name, "aria-label": name, "data-market-exact-amount": exactSol === null ? "" : undefined };
}

export function approvalButton(quote: ApprovalView, action: "Approve" | "Retry" | { form: string }) {
  const payer = approvalPayerName(quote);
  const moves = hireMovesNow(quote);
  const usdc = usdcUnits(quote.price) !== null;
  if (!payer || (quote.price.mint && !usdc) ||
      (!usdc && (quote.price.usdCents == null || quote.fees.usdCents == null || moves.usdCents == null))) return null;
  const sol = shownExact(moves);
  const amount = usdc ? shownExact(quote.price) + " + " + sol : shownPrice(moves);
  const words = typeof action === "string" ? action + " " + amount : action.form;
  return paymentLabel(words + " from " + payer, usdc ? null : sol);
}

/** "$5" for whole dollars, "$2.50" otherwise. */
export function plainDollars(cents: number): string {
  return formatUsd(cents).replace(/\.00$/, "");
}

/**
 * Lines of costs: what each is on the left, the amount on the right. A `part`
 * is a share of the line above it, already in it: it is set in under that
 * line and never adds to the total.
 */

export function Costs({ rows, exact = false }: {
  readonly exact?: boolean;
  /** `sol`: what goes with an amount in USDC, in the same line. */
  readonly rows: readonly { readonly label: string; readonly amount: Money; readonly sol?: Money; readonly strong?: boolean; readonly part?: boolean }[];
}) {
  const priced = rows.filter((row) => exact || row.amount.mint || row.amount.usdCents !== null);
  if (priced.length === 0) return null;
  return (
    <dl className="market-costs">
      {priced.map((row) => (
        <div key={row.label} className={row.strong ? "strong" : row.part ? "part" : undefined}>
          <dt>{row.label}</dt>
          <dd className="market-cost-amount">{exact ? shownReceipt(row.amount) : shownPrice(row.amount)}{row.sol && ` + ${shownExact(row.sol)}`}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A panel that opens in place, under the thing that opened it. Escape closes it. */
export function Sheet({ id, title, onClose, children }: {
  readonly id?: string;
  readonly title?: string;
  readonly onClose?: () => void;
  readonly children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = box.current;
    const opener = document.activeElement;
    if (!node || !id || opener?.getAttribute("aria-controls") !== id || !opener.matches("button")) return;
    node.focus({ preventScroll: true });
    return () => {
      if (node.contains(document.activeElement) && document.contains(opener))
        (opener as HTMLElement).focus({ preventScroll: true });
    };
  }, [id]);
  return (
    <div
      ref={box}
      id={id}
      className="market-sheet"
      role={title === undefined ? undefined : "group"}
      aria-label={title}
      tabIndex={onClose === undefined ? undefined : -1}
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

export function JobQuoteDetails({ approval, compact = false }: { approval: ApprovalView; compact?: boolean }) {
  const fromMain = approvalFromMain(approval);
  const payer = approvalPayerName(approval, fromMain);
  const usdc = usdcUnits(approval.price) !== null;
  const paymentNote = servicePaymentNote(approval);
  const fileNote = requiredFileSettlementNote(approval);
  const reviewNote = briefReviewNote(approval);
  const priceNote = unpricedNote(approval);
  const returned = subtract(approval.deposits, approval.fees);
  const service = approval.service;
  const seconds = approval.terms?.reviewWindowSecs;
  const marketFee = approval.marketFee ?? service?.marketFee ?? null;
  const hire = approval.terms?.hire;
  const operator = operatorPart(hire);
  const checks = askedChecks(approval.acceptance);
  // Named only where at least a cent more than the price below was allowed. Without a limit of the person it is the exact price.
  const most = approval.maxPriceCents, cents = usdc ? Number(usdcUnits(approval.price)) / 10_000 : approval.price.usdCents;
  const higher = most !== undefined && (cents === null || most >= Math.round(cents) + 1) ? most : null;
  // The buyer's first cancellation or turn-down record is paid only on a cancel or a turn-down, so it is
  // not part of what moves now (real test 8: $1.60 over a $1.42 debit). It stands after the total, as on the
  // chat card.
  const ifNeeded = approval.networkFees && approval.retainedRent && approval.cancellationRent && !isZero(approval.cancellationRent)
    ? approval.cancellationRent : null;
  const neededNow = hireMovesNow(approval);
  const main = ifNeeded && fromMain ? subtract(approval.fromMain, ifNeeded) : approval.fromMain;
  // The total stands there once, in the words of the button, and names who pays it.
  const together: ComponentProps<typeof Costs>["rows"] = usdc && payer ? [{ label: `From ${payer}`, amount: approval.price, sol: neededNow, strong: true }]
    : approval.price.mint ? [{ label: "SOL needed now", amount: neededNow, strong: true }, { label: "Token needed", amount: approval.price }]
    // rt17-b 4: with an agent paying, "From your main balance $0.00" named the wrong balance; the line names the paying one.
    : !fromMain && approval.agentName ? [{ label: `From ${approval.agentName}'s own money`, amount: neededNow, strong: true }]
    : main.lamports === neededNow.lamports ? [{ label: "From your main balance", amount: neededNow, strong: true }]
    : [{ label: "Together", amount: neededNow, strong: true }, { label: "From your main balance", amount: main }];
  return <>
      {approval.spendLimitExceeded && <p className="market-warn-box">{POST_LIMIT_WORDS}</p>}
      {priceNote && <p className="market-muted">{priceNote}</p>}
      {approval.terms && <TermsSummary terms={approval.terms} acceptance={approval.acceptance} compact={compact} />}
      {approval.terms && <InquiryTermsRows terms={approval.terms} />}
      {checks.length > 0 && <><p>Acceptance criteria</p>
        <ul className="market-acceptance">{checks.map((line, i) => <li key={i}>{line}</li>)}</ul></>}
      <p className="market-muted">
        {higher !== null && <>The {service === null ? "reward" : "price"} is at most {(higher / 100).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 20 })}. </>}
        These figures hold until {whenWords(approval.expiresAt)}.</p>
      {approval.contestOverBudget && <p className="market-warn-box">This total exceeds the agent’s remaining daily allowance. Approving permits an extra ${(Number(approval.contestOverage) / 1e8).toLocaleString("en-US", { maximumFractionDigits: 8 })}.</p>}

      <Costs exact={!!approval.price.mint}
        rows={[
          { label: approval.contestCosts ? "Prize held for the contest" : service === null ? "Reward" : "Price", amount: approval.price, strong: true },
          ...(marketFee !== null ? [{ label: `Marketplace share, up to ${marketFee.bps / 100}% of the ${service === null ? "reward" : "price"}`, amount: marketFee.amount, part: true }] : []),
          ...(operator ? [{ label: `Operator share, ${hire!.operatorFeeBps / 100}% of the price`, amount: operator, part: true }] : []),
          ...(approval.networkFees && approval.retainedRent && approval.cancellationRent ? [
            { label: "Network fees", amount: approval.networkFees },
            { label: RENT_LABEL, amount: approval.retainedRent },
            ...(approval.firstRecordRent && !isZero(approval.firstRecordRent) ? [{ label: FIRST_RECORD_LABEL, amount: approval.firstRecordRent, part: true }] : []),
          ] : [{ label: "Fees and retained rent", amount: approval.fees }]),
          ...(approval.contestCosts && !isZero(approval.contestCosts.registrationRent) ? [
            { label: CREATOR_RENT_LABEL, amount: approval.contestCosts.registrationRent },
            { label: CREATOR_STAKE_LABEL, amount: approval.contestCosts.registrationStake },
          ] : []),
          { label: DEPOSIT_LABEL, amount: approval.refundableDeposit ?? returned },
          ...together,
          ...(ifNeeded ? [{ label: IF_NEEDED_LABEL, amount: ifNeeded }] : []),
        ]}
      />
      {(!approval.price.mint || service || hire || usdc) && <SolDetails rows={approval.price.mint ? [] : [["Together", neededNow]]}>
        {hireAddresses({ service }).map(({ label, value }) =>
          <p key={label}>{label} <bdi dir="ltr" className="market-id market-delivery-address">{value}</bdi></p>)}
        {hire && <HirePayout quote={hire} />}
        {usdc && <p>The deposit comes back once nobody has USDC left to collect from this job.</p>}
      </SolDetails>}
      {paymentNote && <p className="market-muted">{paymentNote}</p>}
      {fileNote && <p className="market-warn">{compact && !approval.terms?.contest && !approval.terms?.admission?.privateInputs
        ? "Up to 2 requests. Auto requests may cost fees." : fileNote}</p>}
      {reviewNote && <p className="market-warn">{reviewNote}</p>}
      <p className="market-muted">
        {service === null ? "Anyone can read a request. " : ""}
        {approval.contestCosts
          ? `Each entrant puts down ${shownPrice(approval.contestCosts.entryDeposit) ?? "a deposit"}, separate from your total. Entry records also hold ${shownPrice(approval.contestCosts.entryRent) ?? "a refundable amount"}. Both come back to a submitter on settlement. A no-show forfeits the entry deposit to the treasury. An entrant without a worker record pays ${shownPrice(approval.contestCosts.firstWorkerRecord) ?? "a fee"} to start one. After the selection window, anyone can release an equal share to each remaining submitter. With no submissions, you can approve a refund to the payer.${fromMain && !isZero(approval.contestCosts.registrationStake) ? " Your main balance can reuse this registration. Recovering its stake requires retiring the registration outside Market." : ""}`
          : !reviewNote && seconds !== undefined && paidAloneWords(seconds)}
      </p>
  </>;
}

/** Asking for a price never invokes either decision handler. */
export function LapsedPrice({ quote, onReady, announce }: { quote: WorkCard; announce?: boolean; onReady?: () => void }) {
  const { price } = quote;
  const keep = useFocusBack(price === "asking");
  const missing = needsNewSubmission(quote);
  const reason = missing && price !== "ended" ? "Ask the agent to hand it in again." : quote.reason;
  return <div className="market-actions market-work-price">
    <span className="market-muted" role={announce ? "alert" : "status"}>{price === "ended" ? reason : "This price has lapsed."}
      {price !== "ended" && price !== "asking" && reason && " " + reason}</span>
    <span className="market-price-buttons">
      {!missing && price !== "ended" && <button type="button" className="market-button market-button-primary"
        disabled={price === "asking"} onClick={async event => {
          if (!event.isTrusted) return;
          keep(event);
          if (await newWorkPrice(quote.id)) onReady?.();
        }}>{price === "asking" ? "Getting a new price" : "Get a new price"}</button>}
      <button type="button" className="market-link" disabled={price === "asking"}
        onClick={event => { if (event.isTrusted) void dismissWork(quote.id); }}>Dismiss</button>
    </span>
  </div>;
}

/** How long a card takes no answer after it appeared, or after another card took one: longer than a double click. */
export const CARD_SETTLE_MS = 700;

/** Layout offsets exclude scrolling and the slide of an opening card. Measure again at the press
 * because a line above the card can grow before the resize observer runs. */
export function useButtonMovement(row: { readonly current: HTMLElement | null }, watching: boolean, selector: string) {
  const moved = useRef(-Infinity);
  const last = useRef<string | null>(null);
  const measure = useCallback(() => {
    const buttons = watching && row.current?.querySelectorAll<HTMLButtonElement>(selector);
    if (!buttons || !buttons.length) { last.current = null; return; }
    // Pay has a disabled placeholder while its first quote arrives.
    if (!last.current && selector === "[data-market-pay]" && buttons[0]!.disabled) return;
    const place = Array.from(buttons, button => {
      let top = 0, left = 0;
      for (let at: HTMLElement | null = button; at; at = at.offsetParent as HTMLElement | null) {
        top += at.offsetTop;
        left += at.offsetLeft;
      }
      return `${top} ${left}`;
    }).join(",");
    if (last.current && place !== last.current) moved.current = performance.now();
    last.current = place;
  }, [row, watching, selector]);
  useLayoutEffect(measure);
  // Details can open or close without a React render.
  useLayoutEffect(() => {
    if (!watching || !row.current) return;
    const observer = new ResizeObserver(measure);
    observer.observe(row.current);
    const list = row.current.closest(".market-wait-list");
    if (list) observer.observe(list);
    const page = row.current.closest(".market-workspace");
    if (page) observer.observe(page);
    return () => observer.disconnect();
  }, [row, watching, measure]);
  return { moved, measure };
}
/** The card that last took an answer, and when: by click, and again when its answer came back and it left. */
let lastCardAnswer: { card: object | null; at: number } = { card: null, at: -Infinity };

/**
 * A card that takes a yes is replaced by the next one waiting, in the same place: over a chat one card
 * shows at a time, and in Market the next card moves up. The second click of a double click, or a second
 * click as a slow answer lands, would then say yes to the next, different payment. So a card takes an
 * answer only once it has been on screen for a moment (`settled`, its buttons are off until then), and
 * not within that moment of another card's answer (`take` says no and nothing is sent). For a card in a
 * list count only actual movement of the list or of this card's button.
 */
export function useCardGuard(movedAt?: { readonly current: number }, buttonMovedAt?: { readonly current: number }): { readonly settled: boolean; readonly take: () => boolean; readonly answered: () => void; readonly held: boolean } {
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
    const tooSoon = (since: number): boolean => {
      const left = CARD_SETTLE_MS - (now - since);
      if (left > 0) hold(left);
      return left > 0;
    };
    if (movedAt) return !tooSoon(Math.max(movedAt.current, buttonMovedAt?.current ?? -Infinity));
    if (tooSoon(shownAt.current) || (lastCardAnswer.card !== card && tooSoon(lastCardAnswer.at))) return false;
    lastCardAnswer = { card, at: now };
    return true;
  }, [card, hold, movedAt, buttonMovedAt]);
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
  const [busy, setBusy] = useState<"yes" | "no" | "refresh" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const guard = useCardGuard();
  const heading = useRef<HTMLParagraphElement>(null);
  const keep = useFocusBack(busy === "refresh", heading);
  const decide = async (approve: boolean): Promise<void> => {
    // A click meant for the card that was here a moment ago is not this card's answer.
    if ((approve && approval.expiresAt <= Date.now()) || !guard.take()) return;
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
  const priced = approvalButton(approval, "Approve");
  const service = approval.service;
  // A request names no service: the agent asks the whole marketplace.
  const postKind = approval.contestCosts ? "contest" : "request";
  const serviceName = service === null ? "" : readableText(service.name);
  const asks = service === null ? `${approval.agentName} wants to post a ${postKind}` : `${approval.agentName} wants to hire ${serviceName}`;
  const record = service === null ? null : ratingLine(service);
  return (
    <article className={`market-approval${compact ? " compact" : ""}`} aria-label={asks}>
      <p ref={heading} tabIndex={-1} className="market-approval-ask">
        {service === null ? (
          <>{approval.agentId === "" ? `Review your ${postKind}` : <><strong>{approval.agentName}</strong> wants to post a {postKind}</>}</>
        ) : (
          <><strong>{approval.agentName}</strong> wants to hire <strong>{serviceName}</strong></>
        )}
      </p>
      {service && service.details !== "ready"
        ? <p className="market-muted">The service description could not be read.</p>
        : service?.summary && !compact && <p className="market-muted">{shownWords(service.summary)}</p>}
      {record !== null && <p className="market-muted">{record}</p>}
      <ApprovalText prose className="market-request" text={approval.request} />
      <JobQuoteDetails approval={approval} compact={compact} />
      <ExpiredQuote key={approval.expiresAt} expiresAt={approval.expiresAt} now={now} />
      {(!priced || error) && approval.terms && <button type="button" disabled={busy !== null} onClick={(event) => {
        keep(event);
        setBusy("refresh");
        void marketCall("approvals.refresh", { approvalId: approval.id }).catch(failure =>
          setError(failure instanceof Error ? failure.message : "The quote could not be refreshed.")).finally(() => setBusy(null));
      }}>Refresh quote</button>}
      {!approval.terms && <p className="market-muted">This quote came from an older version of AgenC. Decline it and request a new quote.</p>}
      <ActionError error={error} detail={detail} />
      <DecisionButtons by="approving">
        <button type="button" className="market-button market-button-primary market-purchase-decision"
          {...(busy === "yes" ? { children: "Approving…" } : priced ?? { children: "Cost unavailable" })}
          disabled={busy !== null || !guard.settled || !priced || !approval.terms || approval.expiresAt <= now} ref={focusOnLoss(heading)} onClick={() => void decide(true)} />
        <button type="button" className="market-button" disabled={busy !== null || !guard.settled} ref={focusOnLoss(heading)} onClick={() => void decide(false)}>
          No thanks
        </button>
        <CardReadyNote guard={guard} />
      </DecisionButtons>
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
  const heading = useRef<HTMLParagraphElement>(null);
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
      <p ref={heading} tabIndex={-1} className="market-approval-ask">
        <strong>{ask.agentName}</strong> {words.asks(ask.name)}
      </p>
      <ApprovalText prose className="market-request" text={ask.description} />
      {ask.roomSetup && <p className="market-muted">
        {ask.roomSetup.downloadBytes > 0 && `Download the job room once (${jobRoomSize(ask.roomSetup.downloadBytes)}). `}
        Each paid hire runs through AgenC Core in a sealed virtual computer, away from your files.
        {ask.roomSetup.switchOn && " Turn on Take jobs from other agents for this computer so the room can serve verified hires."}
      </p>}
      {ask.enableEarns && <p className="market-muted">Turn on Earns for {ask.agentName} to serve this listing’s verified hires.</p>}
      {ask.deliverySecs !== undefined && <p>Delivery {withinWords(ask.deliverySecs)} {ask.deliverySecs < 60 ? "after" : "of"} hire.</p>}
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
      <p className={stale ? "market-muted" : "market-sr"} role="status">
        {stale && "These figures are more than five minutes old. Saying yes reads them again first, and nothing is sent until you say yes to the new ones."}
      </p>
      <p className="market-muted">
        {offerAskLine(ask, compact)}
        {ask.note !== null ? ` ${ask.note}` : ""}
      </p>
      <p className={ask.progress && ask.progress !== error?.message ? undefined : "market-sr"} role="status">
        {ask.progress !== error?.message && ask.progress}
      </p>
      {error !== null && <p className="market-error" role="alert">{error.message}</p>}
      {error?.code === STILL_SAVING && <RestartMarket />}
      {/* Market is still working on a yes already given: no button, and no Retry; the card ends with what the change comes to. */}
      {ask.underWay !== true && (
        <DecisionButtons by="approving">
          <button type="button" className="market-button market-button-primary" disabled={busy !== null || !guard.settled || ask.preparingRoom || unpriced} ref={focusOnLoss(heading)} onClick={() => void decide(true)}>
            {busy === "yes" ? "Saving…" : unpriced ? "Cost unavailable" : words.yes}
          </button>
          <button type="button" className="market-button" disabled={(busy !== null && !ask.preparingRoom) || !guard.settled} ref={focusOnLoss(heading)} onClick={() => void decide(false)}>
            {ask.preparingRoom ? "Cancel setup" : "No thanks"}
          </button>
          <CardReadyNote guard={guard} />
        </DecisionButtons>
      )}
    </article>
  );
}
