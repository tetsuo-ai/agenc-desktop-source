import { useEffect, useState } from "react";
import type { MoneyMethods, TransferQuote as Quote, PaymentOutcome } from "../../../../vendor/agenc-wallet/money-operations.js";
import { whenWords } from "./JobTerms.js";
import { Dollars, exactSol } from "./DollarsFirst.js";

async function walletCall<M extends "wallet.pendingTransfers" | "wallet.operationOutcome" | "wallet.confirmTransfer">(
  method: M, params: MoneyMethods[M]["params"]
): Promise<MoneyMethods[M]["result"]> {
  const reply = await window.agenc.marketCall(method, params);
  if (!reply.ok) throw new Error(reply.error.message);
  return reply.result as MoneyMethods[M]["result"];
}

type Props = { quote: Quote; outcome?: PaymentOutcome; onConfirm?: (id: string) => void; agentName?: string;
  /** The time now, so a quote that runs out on screen says so (rt15-a minor). */
  now?: number };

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

const STATE_WORDS: Record<PaymentOutcome["state"], string> = {
  pending: "Transfer sent, waiting for the network.",
  confirmed: "Transfer confirmed.",
  failed: "Transfer failed. Nothing moved.",
};

export function TransferQuote({ quote, outcome, onConfirm, agentName, now = Date.now() }: Props) {
  const [checked, setChecked] = useState<PaymentOutcome>();
  const [checkedAt, setCheckedAt] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const current = outcome?.state === "pending" && checked?.id === quote.id ? checked : outcome;

  async function recover(retry: boolean) {
    setBusy(true);
    setError("");
    try {
      const receipt = await walletCall(retry ? "wallet.confirmTransfer" : "wallet.operationOutcome", { id: quote.id });
      if (!receipt || receipt.id !== quote.id) throw new Error("The wallet could not find this receipt.");
      setChecked(receipt);
      setCheckedAt(Date.now());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The wallet could not read this transfer.");
    } finally { setBusy(false); }
  }

  const parties = transferParties(quote.kind, agentName);
  return <section aria-label="Transfer quote" style={{ overflowWrap: "anywhere" }}><h3>Review transfer</h3>
    <dl className="market-costs"><dt>From</dt><dd>{parties.from}</dd><dt>To</dt><dd>{parties.to}</dd>
      <dt>Recipient receives</dt><dd><Dollars amount={quote.credit} /></dd><dt>Network fee</dt><dd><Dollars amount={quote.fee} /></dd>
      <dt>Maximum debit</dt><dd><Dollars amount={quote.maximumDebit} /></dd><dt>Balance after transfer</dt><dd><Dollars amount={quote.retained} /></dd></dl>
    {current ? <><p role="status">{STATE_WORDS[current.state] ?? `Transfer ${current.state}.`}{current.state === "confirmed" && <> <Dollars amount={quote.credit} /> to {partyInSentence(parties.to)}.</>}</p>
      {current.state === "pending" && <>
        {checked?.id === quote.id && checkedAt && <p>Last checked {new Date(checkedAt).toLocaleTimeString()}.</p>}
        <button type="button" className="market-button" disabled={busy} onClick={() => void recover(false)}>Check status</button>
        {current.canRetry && <button type="button" className="market-button" disabled={busy} onClick={() => void recover(true)}>Retry signed transfer</button>}
      </>}</> : <>
      {now >= quote.expiresAt
        // rt15-a minor: an expired quote is not a greyed Confirm; it says it ran out, and a new quote is one press away.
        ? <p role="status">This quote ran out at {whenWords(quote.expiresAt)}. Nothing moved. Review a new quote to go on.</p>
        : <>
          <p>Quote expires {whenWords(quote.expiresAt)}.</p>
          {onConfirm && <button type="button" className="market-button market-button-primary" onClick={() => onConfirm(quote.id)}>Confirm transfer</button>}
        </>}
    </>}
    <details className="market-details"><summary>Details</summary>
      <p>From address {quote.payer}</p>
      <p>To address {quote.recipient}</p>
      <p>Recipient receives {exactSol(quote.credit)}</p>
      <p>Network fee {exactSol(quote.fee)}</p>
      <p>Maximum debit {exactSol(quote.maximumDebit)}</p>
      <p>Balance after transfer {exactSol(quote.retained)}</p>
      <p>Operation {quote.id}</p>
      {current && <p>Receipt {current.signature}</p>}
    </details>
    {error && <p role="alert">{error}</p>}
  </section>;
}

export function PendingTransfers() {
  const [rows, setRows] = useState<MoneyMethods["wallet.pendingTransfers"]["result"]>([]);
  const [error, setError] = useState("");
  const [load, reload] = useState(0);
  useEffect(() => {
    let open = true;
    walletCall("wallet.pendingTransfers", {}).then(result => {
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
