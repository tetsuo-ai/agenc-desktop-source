import { useState } from "react";
import type { HistoryRow, MoneyMethods } from "../../../../vendor/agenc-wallet/money-operations.js";
import type { Money } from "../../../../vendor/agenc-wallet/types.js";
import { Dollars, exactSol } from "./DollarsFirst.js";

/** A history row's kind in plain words. */
const KIND_WORDS: Record<HistoryRow["kind"], string> = {
  deposit: "Deposit", fee: "Network fee", refund: "Refund", rent: "Deposits collected", transfer: "Transfer",
  settlement: "Job paid", "job funding": "Job funded", "job check": "Job check", "job update": "Job update",
  rating: "Rating", "stake return": "Stake returned", "service setup": "Service setup", other: "Other change",
  registration: "Agent registration", "job claim": "Job claim", "job delivery": "Job delivery", "job release": "Job given back",
  dispute: "Dispute bond and deposit",
  // rt16-b 5: a turn-down read "Job update"; Lately says "You turned down".
  "turn-down": "Turn-down",
};

/**
 * One transfer between the person's own balances is one row (rt8-b: an unnamed Money out and
 * Money in pair in the same second): the two sides of one receipt, out and in, become one entry.
 */
export function joinTransfers(rows: readonly HistoryRow[]): (HistoryRow | { pair: [HistoryRow, HistoryRow] })[] {
  const out: (HistoryRow | { pair: [HistoryRow, HistoryRow] })[] = [];
  const used = new Set<HistoryRow>();
  for (const row of rows) {
    if (used.has(row)) continue;
    const other = row.kind === "transfer" && !row.failed ? rows.find((next) => next !== row && !used.has(next) && next.signature === row.signature
      && next.kind === "transfer" && next.account !== row.account && next.delta.startsWith("-") !== row.delta.startsWith("-")) : undefined;
    if (other === undefined) { out.push(row); continue; }
    used.add(row); used.add(other);
    out.push({ pair: row.delta.startsWith("-") ? [row, other] : [other, row] });
  }
  return out;
}

/** The two sides of a transfer between the person's own balances, as one row. */
function TransferEntry({ pair: [from, to], amount, onReceipt }: { pair: [HistoryRow, HistoryRow]; amount: Props["amount"]; onReceipt: Props["onReceipt"] }) {
  const moved = amount(to.delta.replace(/^-/, ""));
  const fee = from.payerFee !== "0" ? amount(from.payerFee) : null;
  return <li>
    Transfer between your balances · Moved <Dollars amount={moved}/>
    {fee && <> · Fee <Dollars amount={fee}/></>}
    {from.at !== null && <> · {new Date(from.at).toLocaleString()}</>}
    <details className="market-details"><summary>Details</summary>
      <p>Moved {exactSol(moved)}{fee && <>, fee {exactSol(fee)}</>}</p>
      <p>From account {from.account}</p>
      <p>To account {to.account}</p>
      {from.jobId && <p>Job {from.jobId}</p>}
      <button onClick={() => onReceipt(from.signature)}>Receipt {from.signature}</button>
    </details></li>;
}

/**
 * One row of wallet history (rt6 tester A 2e): what it was and the dollars in
 * the open; the address, the job, the receipt and every SOL figure behind its
 * Details.
 */
function HistoryEntry({ row, amount, onReceipt }: { row: HistoryRow; amount: Props["amount"]; onReceipt: Props["onReceipt"] }) {
  const out = row.delta.startsWith("-");
  const moved = amount(row.delta.replace(/^-/, ""));
  const fee = row.payerFee !== "0" ? amount(row.payerFee) : null;
  return <li>
    {KIND_WORDS[row.kind] ?? "Other change"} · {out ? "Money out" : "Money in"} <Dollars amount={moved}/>
    {fee && <> · Fee <Dollars amount={fee}/></>}
    {row.failed && <> · Failed, nothing moved</>}
    {row.at !== null && <> · {new Date(row.at).toLocaleString()}</>}
    <details className="market-details"><summary>Details</summary>
      <p>{out ? "Out" : "In"} {exactSol(moved)}{fee && <>, fee {exactSol(fee)}</>}</p>
      <p>Account {row.account}</p>
      {row.externalSender && <p>From {row.externalSender}</p>}
      {row.jobId && <p>Job {row.jobId}</p>}
      <button onClick={() => onReceipt(row.signature)}>Receipt {row.signature}</button>
    </details></li>;
}

type Page = MoneyMethods["wallet.moneyHistory"]["result"];
type Props = Pick<Page, "rows" | "gaps"> & Partial<Pick<Page, "next" | "query" | "catchingUp">> & {
  amount: (lamports: string) => Money; onReceipt: (signature: string) => void;
};

export function MoneyHistory(props: Props) {
  const key = JSON.stringify([props.query, props.rows[0]?.account, props.rows[0]?.signature, props.next]);
  return <HistoryPage key={key} {...props} />;
}

function HistoryPage(first: Props) {
  const [older, setOlder] = useState<Page>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { rows, gaps, next, query } = older ?? first;

  async function loadOlder() {
    if (!next) return;
    setBusy(true);
    setError("");
    try {
      const reply = await window.agenc.marketCall("wallet.moneyHistory", { ...query, before: next });
      if (!reply.ok) throw new Error(reply.error.message);
      setOlder(reply.result as Page);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not read older transactions.");
    } finally { setBusy(false); }
  }

  return <section aria-label="Wallet history"><h3>Wallet history</h3>
    {/* rt13-a bug 4: never a history that disagrees with Home without saying so. */}
    {first.catchingUp && !older && <p role="status">Still catching up. The newest moves of money can take a few seconds to show here.</p>}
    {gaps.map(g => <div key={g.account}><p>{g.message}</p><details className="market-details"><summary>Details</summary>Account {g.account}</details></div>)}
    <ul>{joinTransfers(rows).map((r) => "pair" in r
      ? <TransferEntry key={r.pair[0].account + r.pair[0].signature} pair={r.pair} amount={first.amount} onReceipt={first.onReceipt}/>
      : <HistoryEntry key={r.account + r.signature} row={r} amount={first.amount} onReceipt={first.onReceipt}/>)}</ul>
    {next && <button disabled={busy} onClick={() => void loadOlder()}>Older transactions</button>}
    {older && <button disabled={busy} onClick={() => { setOlder(undefined); setError(""); }}>Latest transactions</button>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
