import { shownExact, shownReceipt } from "./displayAmount.js";
import { useState, type ReactNode } from "react";
import { usdcUnits } from "../../../../shared/market.js";
import type { HistoryRow, MoneyMethods } from "../../../../vendor/agenc-wallet/money-operations.js";
import type { JobView, Money } from "../../../../vendor/agenc-wallet/types.js";
import { Dollars } from "./DollarsFirst.js";

/** A history row's kind in plain words. */
const KIND_WORDS: Record<HistoryRow["kind"] | "credit" | "collection", string> = {
  credit: "USDC credit", collection: "USDC collection",
  deposit: "Deposit", fee: "Network fee", refund: "Refund", rent: "Deposits collected", transfer: "Transfer",
  settlement: "Job paid", "job funding": "Job funded", "job check": "Safety check of a job", "job update": "Step of a job",
  rating: "Rating", "stake return": "Stake returned", "service setup": "Service setup", other: "Other change",
  registration: "Agent registration", "job claim": "Job claim", "job delivery": "Job delivery", "job release": "Job given back",
  dispute: "Dispute bond and deposit",
  // rt16-b 5: a turn-down read "Job update"; Lately says "You turned down".
  "turn-down": "Turn-down",
};

function movement(row: HistoryRow): string {
  return row.tokenDelta?.units ?? row.tokenDelta?.lamports ?? row.delta;
}

function oppositeSides(a: HistoryRow, b: HistoryRow): boolean {
  if (!a.tokenDelta && !b.tokenDelta) return a.delta.startsWith("-") !== b.delta.startsWith("-");
  // Fees and account rent can make the SOL change negative on either side.
  const units = usdcUnits(a.tokenDelta);
  return units !== null && units !== 0n && usdcUnits(b.tokenDelta) === -units;
}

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
      && next.kind === "transfer" && !next.failed && next.account !== row.account && oppositeSides(row, next)) : undefined;
    if (other === undefined) { out.push(row); continue; }
    used.add(row); used.add(other);
    out.push({ pair: movement(row).startsWith("-") ? [row, other] : [other, row] });
  }
  return out;
}

/** Optional on receipts from older wallet versions. */
type Leg = { task: string; signature: string; kind: string; amount: Money; recipient: string; deferred: boolean };
type ReceiptRow = HistoryRow & { usdcMovements?: Leg[]; usdcTransfer?: boolean };

/** Credits and itemized legs describe the same event. Keep unmatched credit
 * receipts, including a confirmed collection whose logs were unavailable. */
function Movements({ legs = [], row }: { legs?: Leg[]; row?: ReceiptRow }) {
  const account = row?.account;
  const credits = [...(row?.usdcCredits ?? [])];
  for (const leg of legs) {
    if (leg.recipient !== account || leg.signature !== row?.signature || (!leg.deferred && leg.kind !== "credit collected")) continue;
    const units = usdcUnits(leg.amount);
    const match = credits.findIndex(c => c.task === leg.task && c.kind === (leg.deferred ? "credited" : "collected") &&
      units !== null && usdcUnits(c.amount) === units);
    if (match >= 0) credits.splice(match, 1);
  }
  return <>{legs.map((leg, index) => <div key={index}>
    {leg.kind === "credit collected" ? "Collected " : leg.kind.charAt(0).toUpperCase() + leg.kind.slice(1) + " · "}{shownReceipt(leg.amount)}
    {leg.recipient === account ? " to this account"
      : leg.kind === "bond award" || leg.kind === "deposit award" ? " to the buyer"
      : leg.kind === "bond return" || leg.kind === "deposit return" ? " to the worker" : ""}
    {leg.deferred && " · Held as a credit"}
    <details className="market-details"><summary>Recipient</summary>
      <p>{leg.recipient}</p><p>Task {leg.task}</p>
    </details>
  </div>)}
  {credits.map((event, index) => <div key={index}>
    {event.kind === "credited" ? "Credited" : "Collected"} {shownReceipt(event.amount)}
    <details className="market-details"><summary>Job</summary>{event.task}</details>
  </div>)}</>;
}

/** Split out the exact fee once. Other changes can include several kinds of rent. */
function solWords(row: HistoryRow): string[] {
  const other = BigInt(row.delta) + BigInt(row.payerFee);
  return [...(other === 0n ? [] : [`Deposits and other SOL ${shownExact({ lamports: String(other), usdCents: null })}`]),
    ...(row.payerFee === "0" ? [] : [`Fee ${shownExact({ lamports: row.payerFee, usdCents: null })}`])];
}

function SolChange({ row }: { row: HistoryRow }) {
  return <>{solWords(row).map(words => <span key={words} style={{ display: "block" }}> · {words}</span>)}</>;
}

/** What a movement of USDC was for whoever reads the job: `own` is the balance or the agent that these receipts are about. */
function legWords(leg: Leg, job: Pick<JobView, "role" | "kind">, own: string): string {
  const buying = job.role === "buying", other = buying ? (job.kind === "request" ? "the worker" : "the provider") : "the buyer";
  const worker = buying ? `${other.charAt(0).toUpperCase()}${other.slice(1)}'s` : null;
  switch (leg.kind) {
    case "funding": return buying ? "Put aside for this job" : "Put aside by the buyer";
    // One that waits as a credit has not arrived yet.
    case "reward": return `${leg.deferred ? "For" : "Paid to"} ${buying ? other : own}`;
    case "refund": return `${leg.deferred ? "Comes" : "Came"} back to ${buying ? own : other}`;
    case "marketplace fee": return "To the marketplace";
    case "operator fee": return "To the operator";
    case "referrer fee": return "To whoever recommended the service";
    case "deposit posted": return worker ? `${worker} deposit put down` : "Deposit put down";
    case "deposit return": return worker ? `${worker} deposit, back to it` : `Deposit back to ${own}`;
    case "deposit award": return worker ? `${worker} deposit, to ${own}` : "Deposit, to the buyer";
    case "bond posted": return worker ? `${worker} bond put down` : "Bond put down";
    case "bond return": return worker ? `${worker} bond, back to it` : `Bond back to ${own}`;
    case "bond award": return worker ? `${worker} bond, to ${own}` : "Bond, to the buyer";
    default: return `Collected for ${own}`;
  }
}

/** Who got what, a line each, in the order it happened. A step that moved no USDC has none: it stands behind Details. */
function paymentLines(rows: readonly ReceiptRow[], payout: readonly Leg[], job: JobView, own: string): { label: string; amount: Money }[] {
  const said = (leg: Leg, account?: string) => ({ amount: leg.amount,
    label: legWords(leg, job, own) + (!leg.deferred ? "" : leg.recipient === account ? ", waits for you on Home" : ", waits as a credit") });
  return [...rows.filter(row => !row.failed).flatMap(row => {
    const legs = row.usdcMovements ?? [];
    if (legs.length) return legs.map(leg => said(leg, row.account));
    if (row.usdcCredits?.length) return row.usdcCredits.map(event => ({ amount: event.amount, label: event.kind === "credited" ? "Waits for you on Home" : `Collected for ${own}` }));
    const units = usdcUnits(row.tokenDelta);
    if (units === null || units === 0n) return [];
    // A receipt whose lines could not be read says only what the balance did.
    const amount = { ...row.tokenDelta!, units: String(units < 0n ? -units : units), lamports: String(units < 0n ? -units : units) };
    return [{ amount, label: units < 0n ? (row.kind === "job funding" ? "Put aside for this job" : `Went out of ${own}`) : `Came to ${own}` }];
  }), ...payout.map(leg => said(leg))];
}

/** What the price of a job becomes when it is over. Deposits and bonds are money of their own. */
const FROM_THE_PRICE = new Set(["reward", "refund", "marketplace fee", "operator fee", "referrer fee"]);

/** Who got what is known with the payment, the step that put the price aside is read from the chain some seconds later. Its line comes from
 *  the price until then, so that nothing moves when that receipt arrives. Only where everything paid out adds up to exactly that price. */
function putAside(rows: readonly ReceiptRow[], payout: readonly Leg[], job: JobView): { label: string; amount: Money }[] {
  const legs = [...rows.flatMap(row => row.failed ? [] : row.usdcMovements ?? []), ...payout];
  if (job.role !== "buying" || rows.some(row => row.kind === "job funding") || legs.some(leg => leg.kind === "funding")) return [];
  const paid = legs.reduce((sum, leg) => sum + (FROM_THE_PRICE.has(leg.kind) ? usdcUnits(leg.amount) ?? 0n : 0n), 0n);
  return paid > 0n && usdcUnits(job.price) === paid ? [{ label: "Put aside for this job", amount: job.price }] : [];
}

/** The wallet names credits after every refund in USDC. The receipt tells one that is back from one that waits as a credit. */
export function refundIsBack(job: JobView & { usdcReceipts?: ReceiptRow[] }): boolean {
  const own = (job.usdcReceipts ?? []).flatMap(row => row.failed ? [] : (row.usdcMovements ?? []).filter(leg => leg.recipient === row.account));
  return job.role === "buying" && job.status === "refunded" && own.some(leg => leg.kind === "refund") && !own.some(leg => leg.deferred);
}

/** The payments of a USDC job: who got what in the open. Every step, account and exact sum stands behind one Details. */
export function JobReceipt({ job, own, children }: {
  job: JobView & { usdcReceipts?: ReceiptRow[]; usdcPayout?: Leg[] };
  /** "your main balance", or whose own money: the balance these receipts are about. */
  own: string;
  children?: ReactNode;
}) {
  const rows: ReceiptRow[] = job.usdcReceipts ?? [];
  const indexed = rows.some(row => row.usdcMovements?.some(leg => leg.kind === "reward"));
  const payout = indexed ? [] : job.usdcPayout ?? [];
  if (!rows.length && !payout.length) return <>{children}</>;
  const lines = [...putAside(rows, payout, job), ...paymentLines(rows, payout, job, own)];
  return <section aria-label="Payments" style={{ overflowWrap: "anywhere" }}>
    <h4>Payments</h4>
    {lines.length > 0 && <dl className="market-costs">{lines.map(({ label, amount }, index) =>
      <div key={index}><dt>{label}</dt><dd className="market-cost-amount">{shownReceipt(amount)}</dd></div>)}</dl>}
    {!indexed && !payout.length && children}
    <details className="market-details"><summary>Details</summary>
      {rows.map(row => <div key={row.signature}>
        <p>{row.failed ? "This step failed." : KIND_WORDS[row.kind] ?? "Other change"}{row.at !== null && <> · {new Date(row.at).toLocaleString()}</>}</p>
        {row.tokenDelta && <p>Change {shownReceipt(row.tokenDelta)}</p>}
        {solWords(row).map(words => <p key={words}>{words}</p>)}
        {row.usdcMovements?.map((leg, index) => <LegDetails key={index} leg={leg} />)}
        <p>Account {row.account}</p>
        <p>Receipt {row.signature}</p>
      </div>)}
      {payout.length > 0 && <div>{payout.map((leg, index) => <LegDetails key={index} leg={leg} />)}<p>Receipt {payout[0]!.signature}</p></div>}
    </details>
  </section>;
}

function LegDetails({ leg }: { leg: Leg }) {
  return <p>{leg.kind.charAt(0).toUpperCase() + leg.kind.slice(1)} {shownReceipt(leg.amount)}{leg.deferred && ", held as a credit"}, to {leg.recipient}</p>;
}

/** The two sides of a transfer between the person's own balances, as one row. */
function TransferEntry({ pair: [from, to], amount, onReceipt }: { pair: [HistoryRow, HistoryRow]; amount: Props["amount"]; onReceipt: Props["onReceipt"] }) {
  const moved = to.tokenDelta ?? amount(to.delta);
  const fee = !to.tokenDelta && from.payerFee !== "0" ? amount(from.payerFee) : null;
  return <li>
    Transfer between your balances · Moved {to.tokenDelta ? shownReceipt(moved) : <Dollars amount={moved}/>}
    {to.tokenDelta && <><SolChange row={from}/><SolChange row={to}/></>}
    {fee && <> · Fee <Dollars amount={fee}/></>}
    {from.at !== null && <> · {new Date(from.at).toLocaleString()}</>}
    <details className="market-details"><summary>Details</summary>
      <p>Moved {shownReceipt(moved)}{fee && <>, fee {shownExact(fee)}</>}</p>
      <p>From account {from.account}</p>
      <p>To account {to.account}</p>
      {from.jobId && <p>Job {from.jobId}</p>}
      <button onClick={() => onReceipt(from.signature)}>Receipt {from.signature}</button>
    </details></li>;
}

/** Keep token amounts out of the SOL exchange-rate conversion. */
function HistoryEntry({ row, amount, onReceipt }: { row: ReceiptRow; amount: Props["amount"]; onReceipt: Props["onReceipt"] }) {
  const details = <>
    <p>Account {row.account}</p>
    {row.externalSender && <p>From {row.externalSender}</p>}
    {row.jobId && <p>Job {row.jobId}</p>}
    <button onClick={() => onReceipt(row.signature)}>Receipt {row.signature}</button>
  </>;
  const collection = (row.kind as keyof typeof KIND_WORDS) === "collection";
  if (row.failed || collection || row.usdcCredits?.length || row.usdcMovements?.length) return <li>
    {row.failed ? (row.usdcTransfer || row.tokenDelta ? "Failed. No USDC moved." : "This step failed.")
      : collection && !row.usdcCredits?.length && !row.usdcMovements?.length ? "USDC collection"
      : <Movements legs={row.usdcMovements} row={row}/>}
    <SolChange row={row}/>
    {row.at !== null && <> · {new Date(row.at).toLocaleString()}</>}
    <details className="market-details"><summary>Details</summary>
      {!row.failed && row.tokenDelta && !row.usdcCredits?.some(event =>
        event.kind === "collected" && usdcUnits(event.amount) === usdcUnits(row.tokenDelta)) &&
        <p>Token balance change {shownReceipt(row.tokenDelta)}</p>}
      {details}
    </details>
  </li>;
  const change = movement(row);
  const out = change.startsWith("-");
  const units = change.replace(/^-/, "");
  const moved = row.tokenDelta ? { ...row.tokenDelta, units, lamports: units } : amount(units);
  const fee = !row.tokenDelta && row.payerFee !== "0" ? amount(row.payerFee) : null;
  return <li>
    {KIND_WORDS[row.kind] ?? "Other change"} · {out ? "Money out" : "Money in"} {row.tokenDelta ? shownReceipt(moved) : <Dollars amount={moved}/>}
    {row.tokenDelta && <SolChange row={row}/>}
    {fee && <> · Fee <Dollars amount={fee}/></>}
    {row.at !== null && <> · {new Date(row.at).toLocaleString()}</>}
    <details className="market-details"><summary>Details</summary>
      {row.tokenDelta
        ? <p>Change {shownReceipt(row.tokenDelta)}</p>
        : <p>{out ? "Out" : "In"} {shownExact(moved)}{fee && <>, fee {shownExact(fee)}</>}</p>}
      {details}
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
  const [search, setSearch] = useState("");
  const { rows, gaps, next, query } = older ?? first;
  const needle = search.trim().toLowerCase();
  const includes = (value?: string | null) => value?.toLowerCase().includes(needle);
  const matches = (row: HistoryRow) => includes(row.signature) || includes(row.jobId) || includes(row.account)
    || includes(row.externalSender) || row.usdcCredits?.some(credit => includes(credit.task))
    || row.usdcMovements?.some(leg => includes(leg.task) || includes(leg.recipient));
  const entries = joinTransfers(rows);
  const shown = needle ? entries.filter(entry => "pair" in entry ? entry.pair.some(matches) : matches(entry)) : entries;

  async function loadOlder() {
    if (!next) return;
    setBusy(true);
    setError("");
    try {
      const reply = await window.agenc.marketCall("wallet.moneyHistory", { ...query, before: next });
      if (!reply.ok) throw new Error(reply.error.message);
      setOlder(reply.result as Page);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not read the older ones.");
    } finally { setBusy(false); }
  }

  return <section aria-label="Money history"><h3>Money history</h3>
    {/* rt13-a bug 4: never a history that disagrees with Home without saying so. */}
    {first.catchingUp && !older && <p role="status">Still catching up. The newest moves of money can take a few seconds to show here.</p>}
    {gaps.map(g => <div key={g.account + g.message}><p>{g.message}</p><details className="market-details"><summary>Details</summary>Account {g.account}</details></div>)}
    <input type="search" aria-label="Search this page by receipt, job ID or account" placeholder="Receipt, job ID or account"
      value={search} onChange={event => setSearch(event.currentTarget.value)} />
    {search && <button type="button" onClick={() => setSearch("")}>Clear</button>}
    <p role="status">{shown.length} of {entries.length} on this page{needle && !shown.length && " · No matching transactions"}</p>
    <ul>{shown.map((r) => "pair" in r
      ? <TransferEntry key={r.pair[0].account + r.pair[0].signature} pair={r.pair} amount={first.amount} onReceipt={first.onReceipt}/>
      : <HistoryEntry key={r.account + r.signature} row={r} amount={first.amount} onReceipt={first.onReceipt}/>)}</ul>
    {rows.length === 0 && gaps.length === 0 && !next && !first.catchingUp && <p className="market-muted">No money has moved yet.</p>}
    {next && <button disabled={busy} onClick={() => void loadOlder()}>Older</button>}
    {older && <button disabled={busy} onClick={() => { setOlder(undefined); setError(""); }}>Latest</button>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
