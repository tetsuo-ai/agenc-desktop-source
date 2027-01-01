import { shownCredit } from "./displayAmount.js";
import { dismissOperation, openTransfer, trackTransfer, useSubmissions, waitForAnswer } from "../../marketSubmissions.js";
import { MarketError } from "../../market.js";
import { focusOnLoss } from "./marketFocus.js";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Money } from "../../../../vendor/agenc-wallet/types.js";
import type { MoneyMethods, TransferQuote as Quote, PaymentOutcome } from "../../../../vendor/agenc-wallet/money-operations.js";
import { matchesCollection, type CreditQuote } from "../../../../shared/usdcCredits.js";
import { whenWords } from "./JobTerms.js";
import { Dollars, exactSol } from "./DollarsFirst.js";

async function walletCall<M extends "wallet.pendingTransfers" | "wallet.operationOutcome" | "wallet.confirmTransfer">(
  method: M, params: MoneyMethods[M]["params"]
): Promise<MoneyMethods[M]["result"]> {
  const reply = await window.agenc.marketCall(method, params);
  if (!reply.ok) throw new Error(reply.error.message);
  return reply.result as MoneyMethods[M]["result"];
}

type Props = { quote: Quote | CreditQuote; outcome?: PaymentOutcome; onConfirm?: (id: string) => void; agentName?: string;
  onChecked?: (outcome: PaymentOutcome) => void;
  checking?: boolean;
  submitted?: string;
  onMissing?: () => void;
  /** The time now, so a quote that runs out on screen says so (rt15-a minor). */
  now?: number };

function matchesReceipt(quote: Quote | CreditQuote, result: PaymentOutcome, signature?: string) {
  if (quote.kind === "collect") return matchesCollection(quote, result, signature);
  return result?.id === quote.id && typeof result.signature === "string" && !!result.signature &&
    (result.asset === undefined || result.asset === (quote.asset ?? "SOL")) &&
    (!signature || signature === result.signature) &&
    (result.state === "pending" || result.state === "confirmed" || result.state === "failed");
}

/** The wallet gives these answers before it signs, so nothing of this quote can still land. */
export function refusedUnsigned(error: unknown) {
  const { code } = (error instanceof MarketError ? error : (error as Error | undefined)?.cause ?? {}) as { code?: string };
  return code === "PRICE_CHANGED" || code === "NOT_ENOUGH_MONEY" || code === "BAD_REQUEST";
}

/** The first press consumes this quote, including when its answer goes missing.
 * An older response cannot replace a checked receipt or a later review. */
export function useTransferReview<T extends Quote | CreditQuote>(key: string) {
  useSubmissions();
  const [review, setReview] = useState<{ key: string; quote: T; outcome?: PaymentOutcome }>();
  const [unsignedKey, setUnsignedKey] = useState<string>();
  const open = openTransfer(key);
  const local = review?.key === key ? review : undefined;
  const quote = (open?.quote as T | undefined) ?? local?.quote;
  const outcome = open ? open.outcome : local?.outcome;
  function offer(next?: T, request = key) {
    if (openTransfer(request)) return;
    setUnsignedKey(undefined);
    setReview(next && { key: request, quote: next });
  }
  function begin(id: string) {
    if (!quote || id !== quote.id || outcome || openTransfer(key)) return false;
    setReview(undefined);
    trackTransfer(key, { quote, waiting: true });
    return true;
  }
  function unanswered() {
    const held = openTransfer(key);
    if (held && held.quote === quote) trackTransfer(key, { ...held, waiting: false, submitted: undefined });
  }
  function receive(result: PaymentOutcome, submitted?: string) {
    const held = openTransfer(key);
    if (!quote || !held || held.quote !== quote) return false;
    if (!matchesReceipt(quote, result, held.outcome?.signature))
      throw new Error("Market could not verify this receipt.");
    if (result.state === "pending") {
      trackTransfer(key, { ...held, waiting: false, outcome: result, submitted: submitted ?? held.submitted });
    } else {
      if (result.state === "confirmed") dismissOperation("wallet.confirmTransfer:" + result.id);
      setReview({ key, quote, outcome: result });
      trackTransfer(key, undefined);
    }
    return true;
  }
  function unsigned() {
    const held = openTransfer(key);
    if (held && held.quote === quote && !held.waiting && !held.outcome) {
      trackTransfer(key, undefined);
      setReview(undefined);
      setUnsignedKey(key);
    }
  }
  return { quote, outcome, open, offer, begin, unanswered, receive, unsigned, missing: unsignedKey === key };
}

/**
 * From and To in words (rt6 tester A 2e): the main balance, the agent by its
 * name, and "An outside address" only for money sent out. The addresses
 * themselves are behind Details.
 */
export function transferParties(kind: Quote["kind"], agentName?: string): { from: string; to: string } {
  const agent = agentName?.trim() || "Your agent";
  if (kind === "fund") return { from: "Your main balance", to: agent };
  if (kind === "reclaim") return { from: agent, to: "Your main balance" };
  return { from: "Your main balance", to: "An outside address" };
}

/** A party's name inside a sentence: "to your main balance", never "to Your main balance" (rt16-a 6). An agent's own name stays. */
export function partyInSentence(party: string): string {
  return party === "Your main balance" || party === "An outside address" || party === "Your agent" ? party.charAt(0).toLowerCase() + party.slice(1) : party;
}

/** The three figures of a transfer, named by who gets the money and who it leaves (From and To stand above them). */
export function transferLabels({ from, to }: { from: string; to: string }): { gets: string; leaves: string; left: string } {
  const payer = partyInSentence(from);
  return {
    gets: to === "An outside address" ? "The address gets" : `${to} gets`,
    leaves: `Leaves ${payer}, at most`,
    left: from === "Your main balance" ? `Left in ${payer}` : `Left with ${payer}`,
  };
}

const STATE_WORDS: Record<PaymentOutcome["state"], string> = {
  pending: "Checking the transfer.",
  confirmed: "Transfer confirmed.",
  failed: "Transfer failed.",
};

/** Older quotes have one payer. On a USDC return the main balance can cover the agent's SOL costs. */
function transferFigures(quote: Quote | CreditQuote, parties: { from: string; to: string }): [string, string][] {
  const { from } = parties, labels = transferLabels(parties);
  if (quote.kind === "collect") {
    const figures: [string, string][] = [
      ["Maximum SOL from your main balance", exactSol(quote.maximumDebit)],
      ["Main balance before rent returns", exactSol(quote.retainedSol)],
    ];
    if (quote.rentRefund.lamports !== "0") figures.push(["Ledger rent returned to recipient", exactSol(quote.rentRefund)]);
    return figures;
  }
  if (quote.asset !== "USDC") return [
    [labels.leaves, exactSol(quote.maximumDebit)],
    [labels.left, exactSol(quote.retained)],
  ];
  if (quote.kind === "reclaim" && "feePayer" in quote && quote.feePayer === quote.recipient) return [
    [`USDC from ${from}`, exactSol(quote.credit)],
    ["SOL from your main balance", exactSol(quote.maximumDebit)],
    [`USDC left with ${from}`, exactSol(quote.retained)],
    ["SOL left in your main balance", exactSol(quote.retainedSol)],
  ];
  return [
    [labels.leaves, `${exactSol(quote.credit)} + ${exactSol(quote.maximumDebit)}`],
    [labels.left, `${exactSol(quote.retained)} + ${exactSol(quote.retainedSol)}`],
  ];
}

/** One line of the review: its label at the left, its figure at the right, as on every other cost list. */
function Line({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt>{label}</dt><dd>{children}</dd></div>;
}

export function TransferQuote({ quote, outcome, onConfirm, onChecked, checking, submitted, onMissing, agentName, now = Date.now() }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const failed = useRef<HTMLParagraphElement>(null);
  const toTitle = focusOnLoss(heading, failed);
  const [shownAt] = useState(now);
  const [checked, setChecked] = useState<PaymentOutcome>();
  const [checkedAt, setCheckedAt] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const recovering = useRef(false);
  if (outcome && !matchesReceipt(quote, outcome)) return <p role="alert">{quote.kind === "collect"
    ? "Market could not verify the collection. Check the receipt." : "Market could not verify this receipt."}</p>;
  const current: (PaymentOutcome & { actualFee?: Money }) | undefined =
    outcome?.state === "pending" && checked?.id === quote.id ? checked : outcome;

  async function recover(retry: boolean) {
    if (recovering.current || (retry && (!current?.canRetry || current.id !== quote.id || !current.signature))) return;
    recovering.current = true;
    setBusy(true);
    setError("");
    // Bound the wait, while letting a later matching receipt settle the review.
    const check = async () => {
      const retryRequest = retry && current && { id: current.id, retry: true as const };
      const receipt = retryRequest ? await walletCall("wallet.confirmTransfer", retryRequest)
        : await walletCall("wallet.operationOutcome", { id: quote.id });
      if (receipt === null && !current && !retry && onMissing) { onMissing(); return; }
      if (!receipt || receipt.id !== quote.id) throw new Error("Market could not find this receipt.");
      if (!matchesReceipt(quote, receipt, current?.signature))
        throw new Error(quote.kind === "collect" ? "The receipt does not match the collection. Check again." : "Market could not verify this receipt.");
      if (onChecked) onChecked(receipt);
      else setChecked(previous => previous?.id === receipt.id && previous.state !== "pending" ? previous : receipt);
      setCheckedAt(Date.now());
      setError("");
    };
    try { await waitForAnswer(check()); }
    catch (cause) {
      setError(cause instanceof Error ? cause.message : "Market could not read this transfer.");
    } finally { recovering.current = false; setBusy(false); }
  }

  const collect = quote.kind === "collect";
  const parties = collect ? { from: "Job credit", to: quote.recipient === quote.payer ? "Your main balance" : agentName ?? "Your agent" }
    : transferParties(quote.kind, agentName);
  const credit = collect ? shownCredit(quote.credit) : exactSol(quote.credit);
  if (current?.state === "failed" && (!collect || matchesCollection(quote, current))) return <section
    aria-label={collect ? "Collection receipt" : "Transfer receipt"} style={{ overflowWrap: "anywhere" }}>
    <p ref={failed} tabIndex={-1} role="alert">{collect ? "Collection failed." : STATE_WORDS.failed} {quote.asset === "USDC" ? "No USDC moved." : "The recipient got no SOL."}</p>
    <p>{current.actualFee ? `Network fee ${exactSol(current.actualFee)}` : "A SOL network fee may still apply."}</p>
    <details className="market-details"><summary>Details</summary>
      {collect ? <><p>Job {quote.task}</p><p>SOL payer {quote.payer}</p></> : <p>From {parties.from} · {quote.payer}</p>}
      <p>To {parties.to} · {quote.recipient}</p>
      <p>Requested {credit}</p><p>Operation {quote.id}</p><p>Receipt {current.signature}</p>
    </details>
  </section>;
  const figures = transferFigures(quote, parties), labels = transferLabels(parties);
  const note = "feeNote" in quote ? quote.feeNote : "reserveNote" in quote ? quote.reserveNote : null;
  return <section aria-label={collect ? "Collection quote" : "Transfer quote"} style={{ overflowWrap: "anywhere" }}><h3 ref={heading} tabIndex={-1}>{collect ? "Review collection" : "Review transfer"}</h3>
    <dl className="market-costs"><Line label="From">{parties.from}</Line><Line label="To">{parties.to}</Line>
      {quote.asset === "USDC" ? <>
        {quote.kind === "withdraw" && <Line label="Address"><code>{quote.recipient}</code></Line>}
        <Line label={collect ? "Credit to collect" : labels.gets}>{credit}</Line>
        <Line label="Network fee">{exactSol(quote.fee)}</Line>
        <Line label={quote.createRecipientAccount ? "New USDC account rent" : "Account rent"}>{exactSol(quote.rent)}
          {quote.kind === "withdraw" && quote.rent.lamports !== "0" && " (not returned)"}</Line>
        {figures.map(([label, amount]) => <Line key={label} label={label}>{amount}</Line>)}
      </> : <>
        <Line label={labels.gets}><Dollars amount={quote.credit} /></Line>
        <Line label="Network fee"><Dollars amount={quote.fee} /></Line>
        <Line label={labels.leaves}><Dollars amount={quote.maximumDebit} /></Line>
        <Line label={labels.left}><Dollars amount={quote.retained} /></Line>
      </>}</dl>
    {typeof note === "string" && <p className="market-muted">{note}</p>}
    <p className={current || checking ? undefined : "market-sr"} role="status">{!current
      ? checking && (collect
        ? onMissing ? "Collection may have been sent. Check the receipt before trying again." : "Checking the collection."
        : STATE_WORDS.pending)
      : collect
      ? current.state === "failed" || !matchesCollection(quote, current) ? "Market could not verify the collection. Check the receipt."
        : current.state === "pending" ? "Collection is awaiting confirmation. Check the receipt before trying again."
        : `Collected ${shownCredit(quote.credit)} for ${partyInSentence(parties.to)}.`
      : current.state === "pending" && submitted === current.signature ? "Transfer sent, waiting for the network."
      : <>{STATE_WORDS[current.state]}{current.state === "confirmed" && <> <Dollars amount={quote.credit} /> to {partyInSentence(parties.to)}.</>}</>}</p>
    {checking && !current ? <>
      {onMissing && <button ref={toTitle} type="button" className="market-button" disabled={busy} onClick={() => void recover(false)}>Check status</button>}
    </> : current ? <>
      {current.state === "pending" && <>
        {checkedAt && <p>Last checked {new Date(checkedAt).toLocaleTimeString()}.</p>}
        <button ref={toTitle} type="button" className="market-button" disabled={busy} onClick={() => void recover(false)}>Check status</button>
        {!collect && current.canRetry && <button ref={toTitle} type="button" className="market-button" disabled={busy} onClick={() => void recover(true)}>Retry signed transfer</button>}
      </>}</> : <>
      {now >= quote.expiresAt
        // rt15-a minor: an expired quote is not a greyed Confirm; it says it ran out, and a new quote is one press away.
        ? <p role={shownAt < quote.expiresAt ? "alert" : "status"}>This quote ran out at {whenWords(quote.expiresAt)}. Nothing moved. Review a new quote to go on.</p>
        : <>
          <p>Quote expires {whenWords(quote.expiresAt)}.</p>
          {onConfirm && <button ref={toTitle} type="button" className="market-button market-button-primary" onClick={() => onConfirm(quote.id)}>{collect ? "Confirm collection" : "Confirm transfer"}</button>}
        </>}
    </>}
    <details className="market-details"><summary>Details</summary>
      {collect && <p>Job {quote.task}</p>}
      <p>{collect ? "SOL payer" : "From address"} {quote.payer}</p>
      <p>To address {quote.recipient}</p>
      <p>{collect ? "Credit" : labels.gets} {credit}</p>
      <p>Network fee {exactSol(quote.fee)}</p>
      {quote.asset === "USDC" && <p>Account rent {exactSol(quote.rent)}</p>}
      {figures.map(([label, amount]) => <p key={label}>{label} {amount}</p>)}
      <p>Operation {quote.id}</p>
      {current && <p>Receipt {current.signature}</p>}
    </details>
    {error && current?.state !== "confirmed" && <p role="alert">{error}</p>}
  </section>;
}

export function PendingTransfers() {
  const [rows, setRows] = useState<MoneyMethods["wallet.pendingTransfers"]["result"]>([]);
  const [error, setError] = useState("");
  const [load, reload] = useState(0);
  useEffect(() => {
    let open = true;
    waitForAnswer(walletCall("wallet.pendingTransfers", {})).then(result => {
      if (open) { setRows(result); setError(""); }
    }, cause => { if (open) setError(cause instanceof Error ? cause.message : "Could not read pending transfers."); });
    return () => { open = false; };
  }, [load]);
  if (error) return <section><p role="alert">{error}</p><button onClick={() => reload(load + 1)}>Reload transfers</button></section>;
  if (!rows.length) return null;
  return <section aria-label="Pending transfers"><h3>Pending transfers</h3>
    {rows.map(row => <TransferQuote key={row.quote.id} {...row} />)}
  </section>;
}
