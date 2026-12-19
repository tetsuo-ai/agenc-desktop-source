import { useRef, useState } from "react";
import type {
  ChildEscrow,
  ChildHirePolicy,
  ChildHireRequest,
  ChildHireView,
  ChildShareBinding,
} from "../../../../vendor/agenc-wallet/child-hire.js";
import { childSharePayload } from "../../../../vendor/agenc-wallet/child-hire.js";
import type { Money } from "../../../../vendor/agenc-wallet/types.js";
import { marketDollars } from "../../market.js";
import { whenWords } from "./JobTerms.js";
import { receiptAmount } from "../../../../shared/market.js";
import { formatDuration } from "../../../../vendor/agenc-wallet/format.js";
import { CopyValue } from "./parts.js";

const sol = (lamports: string) => {
  const amount = BigInt(lamports);
  const part = (amount % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return (amount / 1_000_000_000n).toString() + (part ? "." + part : "") + " SOL";
};
const amount = (value: Money) => {
  if (value.mint != null) return receiptAmount(value);
  // In cents, as every Market figure: never the wallet's long exact decimal.
  const dollars = marketDollars(value);
  return dollars ? dollars + " (" + sol(value.lamports) + ")" : sol(value.lamports);
};
const time = (secs: number) => whenWords(secs * 1000);

export function ChildDependencyDisclosure({ policy, cap }: { policy: ChildHirePolicy; cap: Money }) {
  return (
    <section aria-label="Supplier terms">
      <h4>One paid supplier</h4>
      <p>The seller may hire one supplier and pays up to {amount(cap)} from its own funds.</p>
      <p>
        Allowed services: {policy.allowedListings.join(", ")}. The seller keeps{" "}
        {formatDuration(policy.returnBeforeSecs)} to finish your job.
      </p>
      <p>
        {policy.sharing === "public-brief"
          ? "The supplier receives the public brief and required outputs."
          : "Private files need your approval for the named supplier and the exact files."}
      </p>
    </section>
  );
}

/** Mount on the original buyer's order. The owner wallet signs only the displayed binding. */
export function ChildShareConsent({
  parentTask,
  supplier,
  request,
  files,
  authorize,
  choose,
}: {
  parentTask: string;
  supplier: string;
  request: ChildHireRequest;
  files: readonly string[];
  authorize(binding: ChildShareBinding): Promise<string>;
  choose(binding: ChildShareBinding, proof: string): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [approved, setApproved] = useState("");
  const binding = { parentTask, supplier, request };
  const current = JSON.stringify([parentTask, childSharePayload(supplier, request), files]);
  const latest = useRef(current);
  latest.current = current;
  async function allow() {
    setBusy(true);
    setError("");
    try {
      const proof = await authorize(binding);
      if (latest.current === current) {
        choose(binding, proof);
        setApproved(current);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "File approval failed.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Private supplier approval">
      <h4>Share with this supplier</h4>
      <CopyValue label="Parent order" text={parentTask} />
      <p>
        {supplier} · {request.listing}
      </p>
      <p>Public brief: {request.brief}</p>
      <p>Files to share: {files.join(", ")}</p>
      <p>Required outputs: {request.outputs.join(", ")}</p>
      <button
        type="button"
        disabled={busy || !request.privateCommitment || !files.length || approved === current}
        onClick={() => void allow()}
      >
        {approved === current ? "Files approved" : "Allow these files for this supplier"}
      </button>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

/** The containing seller form supplies its selected paying agent and current dollar quote. */
export function ChildHireSettings({
  initial,
  seller,
  onSave,
}: {
  initial: ChildHirePolicy | null;
  seller: string;
  onSave(policy: ChildHirePolicy | null): Promise<void>;
}) {
  const [enabled, enable] = useState(initial !== null);
  const [listings, setListings] = useState(initial?.allowedListings.join("\n") ?? "");
  const [limit, setLimit] = useState(initial ? sol(initial.maxDebitLamports).split(" ")[0]! : "");
  const [buffer, setBuffer] = useState(String(initial?.returnBeforeSecs ?? 3600));
  const [review, setReview] = useState(String(initial?.reviewWindowSecs ?? 3600));
  const [privateFiles, setPrivate] = useState(initial?.sharing === "buyer-approved-input");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    setError("");
    setSaving(true);
    try {
      if (!enabled) {
        await onSave(null);
        return;
      }
      if (!/^(?:0|[1-9][0-9]{0,10})(?:\.[0-9]{1,9})?$/.test(limit))
        throw new Error("Enter the spending cap in SOL.");
      const [whole, fraction = ""] = limit.split(".");
      const allowedListings = listings.split(/\s+/).filter(Boolean);
      await onSave({
        allowedListings,
        maxDebitLamports: String(BigInt(whole!) * 1_000_000_000n + BigInt(fraction.padEnd(9, "0"))),
        returnBeforeSecs: Number(buffer),
        reviewWindowSecs: Number(review),
        sharing: privateFiles ? "buyer-approved-input" : "public-brief",
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "The supplier settings could not be saved.");
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="market-seller-editor market-supplier-settings">
      <h4>Supplier settings</h4>
      <label>
        <input type="checkbox" checked={enabled} onChange={(e) => enable(e.target.checked)} /> Allow one
        supplier per job
      </label>
      {enabled && (
        <fieldset>
          <legend>Paid by {seller}</legend>
          <label>
            Allowed service addresses
            <textarea value={listings} onChange={(e) => setListings(e.target.value)} />
          </label>
          <label>
            Total spending cap in SOL
            <input value={limit} inputMode="decimal" onChange={(e) => setLimit(e.target.value)} />
          </label>
          <label>
            Seconds to keep before the parent deadline
            <input value={buffer} inputMode="numeric" onChange={(e) => setBuffer(e.target.value)} />
          </label>
          <label>
            Supplier review window in seconds
            <input value={review} inputMode="numeric" onChange={(e) => setReview(e.target.value)} />
          </label>
          <label>
            <input type="checkbox" checked={privateFiles} onChange={(e) => setPrivate(e.target.checked)} />{" "}
            Allow files the buyer approves for this supplier
          </label>
        </fieldset>
      )}
      <button type="button" className="market-button" disabled={saving} onClick={() => void save()}>
        Save supplier settings
      </button>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
function EscrowRow({ label, escrow, open }: { label: string; escrow: ChildEscrow; open(id: string): void }) {
  return (
    <section>
      <h4>{label}</h4>
      <p>
        {escrow.status.replaceAll("_", " ")}
        {escrow.deadline ? " · Due " + time(escrow.deadline) : ""}
      </p>
      {escrow.task && <CopyValue text={escrow.task} />}
      {escrow.reviewEndsAt && <p>Review ends {time(escrow.reviewEndsAt)}</p>}
      {escrow.fundingSignature && <CopyValue label="Funding receipt" text={escrow.fundingSignature} />}
      {escrow.signature && <CopyValue label="Settlement receipt" text={escrow.signature} />}
      {escrow.action && <p>{escrow.action}</p>}
      {escrow.task && (
        <button type="button" onClick={() => open(escrow.jobId)}>
          Open {label.toLowerCase()} job
        </button>
      )}
    </section>
  );
}
export function ChildHireCard({
  view,
  decide,
  refresh,
  openJob,
}: {
  view: ChildHireView;
  decide(parent: string, quoteId: string, approve: boolean): Promise<void>;
  refresh(parent: string, quoteId: string): Promise<void>;
  openJob(id: string): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function answer(approve: boolean | "refresh", quoteId = view.quote.id) {
    setBusy(true);
    setError("");
    try {
      if (approve === "refresh") await refresh(view.parent.task!, view.quote.id);
      else await decide(view.parent.task!, quoteId, approve);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Check the purchase receipt.");
    } finally {
      setBusy(false);
    }
  }
  const q = view.quote;
  return (
    <section className="market-seller-editor" aria-label="Supplier hire">
      <h3>{view.phase === "approval" ? "Approve a supplier hire" : "Supplier hire"}</h3>
      <p>
        {q.service?.name ?? view.request.listing} · {view.supplierAuthority}
      </p>
      <p>{view.request.brief}</p>
      <p>Required outputs: {view.request.outputs.join(", ")}</p>
      <dl>
        {[
          ["Paying seller", view.payer],
          ["Parent seller net", amount(view.parentSellerNet)],
          ["Parent spending cap", amount(view.cap)],
          ["Daily allowance available", amount(view.dailyAvailable)],
          ["Supplier price", amount(q.price)],
          ["Supplier net, at least", amount(view.payout.minimumSellerNet)],
          [
            "Supplier net if operator cannot receive",
            amount(view.payout.minimumSellerNetIfOperatorCannotReceive),
          ],
          ["Marketplace fee included", amount(view.payout.maximumMarketplaceFee) + " to " + view.treasury],
          [
            "Operator share included",
            amount(view.payout.operatorFee) + (view.payout.operator ? " to " + view.payout.operator : ""),
          ],
          ["Listing version", view.payout.listingVersion],
          ["Refundable deposits", q.refundableDeposit && amount(q.refundableDeposit)],
          ["Network fees", q.networkFees && amount(q.networkFees)],
          ["Retained rent", q.retainedRent && amount(q.retainedRent)],
          ["Cancellation record", q.cancellationRent && amount(q.cancellationRent)],
          ["Review fees and rent reserved", amount(view.reviewReserve)],
          ["Maximum debit", amount(view.maxDebit)],
          ["Supplier cutoff", time(view.cutoff)],
          ["Supplier review", formatDuration(view.policy.reviewWindowSecs)],
          ["Quote expires", new Date(q.expiresAt).toLocaleString()],
        ].map(
          ([label, value]) =>
            value && (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ),
        )}
      </dl>
      <p>
        {view.request.privateCommitment
          ? "The buyer approved a protected input for this supplier."
          : "Only the public brief and outputs go to the supplier."}
      </p>
      <p>
        The marketplace treasury may change before settlement. Review the current recipient before paying.
      </p>
      {view.settlementRecipient && (
        <p>
          Current settlement treasury: {view.settlementRecipient.treasury}. Maximum marketplace fee:{" "}
          {amount(view.payout.maximumMarketplaceFee)}.{" "}
          <button
            type="button"
            disabled={busy}
            onClick={() => void answer(true, view.settlementRecipient!.quoteId)}
          >
            Approve settlement recipient
          </button>
        </p>
      )}
      {view.returnTimedOut && (
        <p>The return cutoff passed. The parent can continue while the supplier escrow is resolved.</p>
      )}
      <EscrowRow label="Parent" escrow={view.parent} open={openJob} />
      <EscrowRow label="Supplier" escrow={view.child} open={openJob} />
      {(view.phase === "approval" || view.phase === "expired") && (
        <>
          <button type="button" disabled={busy} onClick={() => void answer(false)}>
            Decline
          </button>{" "}
          <button
            type="button"
            disabled={busy}
            onClick={() => void answer(view.phase === "expired" ? "refresh" : true)}
          >
            {view.phase === "expired" ? "Refresh supplier quote" : "Approve supplier hire"}
          </button>
        </>
      )}
      {(view.phase === "dispatching" || view.phase === "awaiting-publication") && (
        <button type="button" disabled={busy} onClick={() => void answer(true)}>
          {view.phase === "awaiting-publication"
            ? "Finish publishing supplier job"
            : "Check and continue purchase"}
        </button>
      )}
      {view.importReceipt && <p>Verified delivery imported into the parent room.</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
