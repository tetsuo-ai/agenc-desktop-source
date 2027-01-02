import { shownCredit } from "./displayAmount.js";
import { followOperation } from "../../marketSubmissions.js";
import { useEffect, useState } from "react";
import { matchesCreditQuote, validCredit, type CreditQuote, type UsdcCredit } from "../../../../shared/usdcCredits.js";
import type { PaymentOutcome } from "../../../../vendor/agenc-wallet/money-operations.js";
import type { WalletOverview } from "../../../../vendor/agenc-wallet/types.js";
import { marketCall, MarketError, useNow } from "../../market.js";
import { ActionError, useAction } from "./parts.js";
import { refusedUnsigned, TransferQuote, useTransferReview } from "./TransferQuote.js";

type Props = { overview: WalletOverview; refresh: () => void };
/** A check that failed is made again by itself, a few times and ever later. */
const AGAIN_MS: readonly number[] = [20_000, 60_000, 300_000];
const sameCredit = (a: UsdcCredit, b: UsdcCredit) => a.task === b.task && a.recipient === b.recipient;

function collectionError(cause: unknown) {
  if (cause instanceof MarketError && cause.code === "NOT_ENOUGH_MONEY" && cause.cut)
    return new Error("Add SOL to your main balance for the fee, any account rent and the reserve.");
  return cause;
}

/** Read on opening Home and explicit refresh only, and again after a check that failed. Delisting USDC does not cancel old credits. */
export function UsdcCredits({ overview, refresh }: Props) {
  const [rows, setRows] = useState<UsdcCredit[]>([]);
  const [error, setError] = useState("");
  const [load, reload] = useState(0);
  const [again, lookAgain] = useState(0);
  const [reading, setReading] = useState(true);
  const transfer = useTransferReview<CreditQuote>("collect");
  const { quote, outcome, open, offer: setQuote } = transfer;
  const uncertain = open && !open.waiting && !outcome;
  const action = useAction(() => {});
  const main = overview.main.address;
  const name = (row: Pick<UsdcCredit, "recipient">) => row.recipient === main ? "Your main balance"
    : overview.agents.find(agent => agent.address === row.recipient)?.name;

  useEffect(() => {
    let open = true;
    setReading(true);
    void marketCall("wallet.usdcCredits", {}).then(credits => {
      if (!open) return;
      if (!Array.isArray(credits) || credits.some(row => !validCredit(row.credit))) throw new Error();
      setRows(credits);
      setError("");
    }).catch(() => {
      if (open) setError("Could not check USDC credits. Any credits shown may be out of date.");
    }).finally(() => { if (open) setReading(false); });
    return () => { open = false; };
  }, [load, again]);

  function review(row: UsdcCredit) {
    void action.run(async () => {
      const { task, recipient } = row;
      const next = await marketCall("wallet.creditQuote", { task, recipient, units: row.credit.units! })
        .catch(cause => { throw collectionError(cause); });
      if (!name(row) || !matchesCreditQuote(row, next, main, overview.network))
        throw new Error("The quote does not match this credit. Check USDC credits again.");
      setQuote(next);
    });
  }

  function receipt(result: PaymentOutcome) {
    if (!quote || !transfer.receive(result)) return;
    if (result.state === "confirmed") setRows(current => current.filter(row => !sameCredit(row, quote)));
    refresh();
  }

  function confirm(id: string) {
    if (!transfer.begin(id)) return;
    void action.run(async () => {
      try {
        await followOperation("wallet.confirmTransfer", id, "Collect USDC", async () => {
          const outcome = await marketCall("wallet.confirmTransfer", { id });
          receipt(outcome);
          return outcome;
        }, signature => transfer.receive({ id, signature, state: "pending" }, signature));
      } catch (cause) {
        transfer.unanswered();
        if (refusedUnsigned(cause)) {
          transfer.unsigned();
          throw collectionError(cause);
        }
      }
    });
  }

  // Whole token units only: a sum can pass the range Number holds exactly.
  const totals = new Map<string, { count: number; units: bigint }>();
  for (const { recipient, credit } of rows) {
    const total = totals.get(recipient) ?? { count: 0, units: 0n };
    totals.set(recipient, { count: total.count + 1, units: total.units + BigInt(credit.units!) });
  }

  const reviewing = !!quote && !outcome;
  const pending = outcome?.state === "pending";
  const busy = action.busy || reading || reviewing || pending;
  // One refused read leaves no sentence standing until somebody presses.
  const wait = error && !busy && !overview.offline ? AGAIN_MS[again] : undefined;
  useEffect(() => {
    if (wait === undefined) return;
    const timer = setTimeout(() => lookAgain(n => n + 1), wait);
    return () => clearTimeout(timer);
  }, [wait]);
  return <section className="market-section" aria-label="USDC credits" style={{ overflowWrap: "anywhere" }}>
    <div className="market-section-head">
      {rows.length > 0 && <h3>USDC owed to you</h3>}
      <button type="button" className="market-link" disabled={busy} onClick={() => reload(n => n + 1)}>
        {reading ? "Checking USDC credits" : "Check USDC credits"}
      </button>
    </div>
    {error && <p role="alert">{error}</p>}
    {load > 0 && !error && !reading && !rows.length && <p role="status">No USDC credits are due.</p>}
    {rows.length > 0 && <ul className="market-owed" aria-label="USDC still owed, by recipient">
      {[...totals].map(([recipient, total]) => <li key={recipient}>
        {name({ recipient }) ?? `Unknown recipient ${recipient}`} · {total.count} {total.count === 1 ? "credit" : "credits"} · {
          creditAmount({ ...rows[0]!.credit, units: String(total.units), lamports: String(total.units) })} still owed
      </li>)}
    </ul>}
    {rows.map(row => <div key={row.task + "/" + row.recipient} className="market-setting">
      <div>
        <strong>{name(row) ?? row.recipient} · {shownCredit(row.credit)}</strong>
        <small>The USDC account could not receive this payment.</small>
        <details className="market-details"><summary>Details</summary>
          <p>Job {row.task}</p><p>Recipient {row.recipient}</p>
        </details>
      </div>
      {(!quote || !sameCredit(row, quote) || outcome?.state === "failed") &&
        <button type="button" className="market-button" disabled={busy || !name(row)} onClick={() => review(row)}>Collect</button>}
    </div>)}
    {quote && <CollectionCard key={quote.id} quote={quote} agentName={name(quote)} outcome={outcome}
      onChecked={receipt} checking={!!open} onMissing={uncertain ? transfer.unsigned : undefined}
      onConfirm={action.busy || open ? undefined : confirm} onCancel={() => setQuote(undefined)} />}
    {transfer.missing && !action.error && <p role="alert">No signed receipt was found. Check USDC credits again.</p>}
    <ActionError error={action.error} detail={action.detail} />
  </section>;
}

function CollectionCard({ onCancel, ...props }: React.ComponentProps<typeof TransferQuote> & { onCancel: () => void }) {
  const now = useNow(5_000);
  return <>
    <TransferQuote {...props} now={now} />
    {!props.outcome && !props.checking && <button type="button" className="market-link" disabled={!props.onConfirm} onClick={onCancel}>Cancel collection</button>}
  </>;
}
