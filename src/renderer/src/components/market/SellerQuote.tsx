import { useEffect, useRef, useState } from "react";
import type { EarnFundingQuote, Money } from "../../../../vendor/agenc-wallet/types.js";
import type { SellerOfferInput } from "../../../../vendor/agenc-wallet/protocol.js";
import type { SellerTerms, SellerProceeds } from "../../../../vendor/agenc-wallet/seller-terms.js";
import { formatUsd } from "../../../../vendor/agenc-wallet/format.js";
import { marketCall, marketDollars, MarketError, setEarning } from "../../market.js";
import { atPriceRate, capabilityWords } from "./sellerAmounts.js";
import { centsOf, centsText, sellerLines } from "./chatCardWords.js";
import { Dollars, dollarsOnly, SolDetails } from "./DollarsFirst.js";
import { durationWords } from "./plainWords.js";
import "./chat-cards.css";

export function exactMoney(money: Money): string {
  const digits = money.lamports.padStart(10, "0");
  const fraction = digits.slice(-9).replace(/0+$/, "");
  const native = digits.slice(0, -9) + (fraction ? "." + fraction : "") + " SOL";
  return money.usdCents === null ? native : (marketDollars(money) ?? formatUsd(money.usdCents)) + " (" + native + ")";
}

export function ExactAmount({ amount }: { amount: Money }) {
  return <span data-market-exact-amount="">{exactMoney(amount)}</span>;
}

export function SellerDetails({
  terms,
  price,
  proceeds,
}: {
  terms: Partial<SellerTerms>;
  price: Money;
  proceeds?: SellerProceeds;
}) {
  const roundedToZero = !!terms.operatorFeeBps && proceeds?.operatorFee.lamports === "0";
  // Real test 8: dollars and words in the open; the exact SOL figures and the operator's address behind Details.
  const operatorLabel = `${roundedToZero ? "Operator receives" : "Operator fee"} (${(terms.operatorFeeBps ?? 0) / 100}%)`;
  const exact: (readonly [string, Money])[] = [["Price per hire", price]];
  if (proceeds) {
    exact.push([operatorLabel, proceeds.operatorFee]);
    if (proceeds.marketFee) exact.push(["Estimated marketplace fee", proceeds.marketFee]);
    if (proceeds.sellerNet) exact.push(["Seller keeps after fees, estimated", proceeds.sellerNet]);
    if (proceeds.sellerNetIfForfeited) exact.push(["Seller keeps if the operator cannot receive the fee", proceeds.sellerNetIfForfeited]);
  }
  return (
    <>
    <dl className="market-costs market-seller-details">
      <div>
        <dt>Price per hire</dt>
        <dd><Dollars amount={price} /></dd>
      </div>
      {terms.category && (
        <div>
          <dt>Category</dt>
          <dd>{terms.category}</dd>
        </div>
      )}
      {!!terms.tags?.length && (
        <div>
          <dt>Tags</dt>
          <dd>{terms.tags.join(", ")}</dd>
        </div>
      )}
      {!!terms.inputs?.length && (
        <div>
          <dt>Buyer sends</dt>
          <dd>{terms.inputs.join(" · ")}</dd>
        </div>
      )}
      {!!terms.outputs?.length && (
        <div>
          <dt>Seller delivers</dt>
          <dd>{terms.outputs.join(" · ")}</dd>
        </div>
      )}
      {terms.maxOpenJobs !== undefined && (
        <div>
          <dt>Concurrent hires</dt>
          <dd>{terms.maxOpenJobs || "Unlimited"}</dd>
        </div>
      )}
      {terms.deliverySecs !== undefined && (
        <div>
          <dt>Delivery time</dt>
          <dd>{durationWords(terms.deliverySecs)}</dd>
        </div>
      )}
      {terms.childPolicy && <div><dt>Permitted suppliers</dt><dd>{terms.childPolicy.allowedListings.join(", ")}.
        Total limit {dollarsOnly(atPriceRate(terms.childPolicy.maxDebitLamports, price))}. Keep {durationWords(terms.childPolicy.returnBeforeSecs)} for delivery.</dd></div>}
      {terms.operator && (
        <div>
          <dt>Operator</dt>
          <dd>Takes a share, named in Details</dd>
        </div>
      )}
      {proceeds && (
        <>
          <div>
            <dt>{operatorLabel}</dt>
            <dd><Dollars amount={proceeds.operatorFee} /></dd>
          </div>
          {!!terms.operatorFeeBps && !roundedToZero && <div>
            <dt>If the operator cannot receive the fee</dt>
            <dd>The operator receives zero. The seller receives the <Dollars amount={proceeds.operatorFee} /> fee
              {proceeds.sellerNetIfForfeited && <> and keeps an estimated <Dollars amount={proceeds.sellerNetIfForfeited} /> in total</>}.</dd>
          </div>}
          <div>
            <dt>Estimated marketplace fee</dt>
            <dd>{proceeds.marketFee ? <Dollars amount={proceeds.marketFee} /> : "Unavailable"}</dd>
          </div>
          <div>
            <dt>Seller keeps after fees, estimated</dt>
            <dd>{proceeds.sellerNet ? <Dollars amount={proceeds.sellerNet} /> : "Unavailable"}</dd>
          </div>
        </>
      )}
    </dl>
    <SolDetails rows={exact}>
      {terms.operator && <p>Operator <code style={{ overflowWrap: "anywhere" }}>{terms.operator}</code></p>}
    </SolDetails>
    </>
  );
}

export function FundingFigures({ quote }: { quote: EarnFundingQuote }) {
  const details = quote.sellerFunding;
  const rows = [
    ...(details ? [
      ["Current agent balance", quote.agentBalance],
      ["Can be taken back now, after the transfer fee", details.reclaimNow],
      ...(details.alreadyStaked ? [["Stake already locked", details.alreadyStaked] as const] : []),
      ["Additional stake locked until eligible retirement", details.lockedStake],
      ["Claim deposits at risk while working", details.claimDeposits],
      ["Refundable claim and submission rent", details.refundableClaimRent],
      ["Registration rent retained on retirement", details.registrationRent],
      ["Listing rent consumed", details.listingRent],
      ["Safety check rent consumed", details.moderationRent],
      ["First claim record rent", details.firstClaimRecordRent],
      ["Setup transaction fees", details.setupFees],
      ["Additional funds reserved for fees and jobs", details.feeReserve],
    ] as const : [
    ["Registration and deposit", quote.registration],
    ["Listing costs", quote.listings],
    ["Safety checks", quote.checks],
    ["Reserve for jobs", quote.workingReserve],
    ["Already with the agent", quote.agentBalance],
    ] as const),
    ["Network reserve", quote.networkReserve],
    ["Transfer to the agent", quote.fromMain],
    ["Transfer fee", quote.transferFee],
    ["Total from your main balance", quote.totalFromMain],
    ["Daily allowance left", quote.dailyRemaining],
  ] as const;
  // Real test 5: "Turn on Earns" led with these 17 lines, SOL beside each. As
  // the setup card: one total and the few lines that make it up, in cents,
  // then every figure, exact, behind Details.
  const total = centsOf(quote.totalFromMain);
  const lines = sellerLines(quote);
  const terms = quote.serviceAdmission !== undefined || quote.capacity !== undefined;
  return (
    <>
    {terms && <dl className="market-costs market-seller-details">
      {quote.serviceAdmission && <>
        <div><dt>Serve hires for this listing</dt><dd>Verified hires. Open tasks follow your separate work choice.</dd></div>
        <div><dt>Model spending limit per hire</dt><dd>{formatUsd(quote.serviceAdmission.modelBudgetCents)}</dd></div>
        {(quote.sellerFunding?.price ?? quote.offerPrice) && <div><dt>Minimum fulfilment price</dt>
          <dd>{dollarsOnly(atPriceRate(quote.serviceAdmission.minimumPriceLamports, (quote.sellerFunding?.price ?? quote.offerPrice)!))}</dd></div>}
        <div><dt>What the service can do</dt><dd>{capabilityWords(quote.serviceAdmission.capabilities)}</dd></div>
      </>}
      {quote.capacity && <div>
        <dt>Open hires now</dt>
        <dd>{quote.capacity.open}. Proposed limit {quote.capacity.proposed}.
          {quote.capacity.pausing && " New hires pause during the change. Buyers can hire again when fewer than the new limit are open."}</dd>
      </div>}
    </dl>}
    {total !== null && <p className="chat-market-total">{total > 0 ? `Moves ${centsText(total)} from your main balance` : "Moves nothing from your main balance"}</p>}
    {lines.length > 0 && (
      <dl className="market-costs chat-market-lines">
        {lines.map((entry) => <div key={entry.label}><dt>{entry.label}</dt><dd>{entry.amount}</dd></div>)}
      </dl>
    )}
    <details className="market-details" data-market-funding-details="">
      <summary>Details</summary>
      <dl className="market-costs market-seller-details">
        {rows.map(([label, amount]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd><ExactAmount amount={amount} /></dd>
          </div>
        ))}
      </dl>
    </details>
    </>
  );
}

export type SellerAction = { minPayCents: number } | { offer: SellerOfferInput; offerId?: string };
type Review = { action: SellerAction; quote: EarnFundingQuote; completed?: () => void };
export type ReviewSeller = (action: SellerAction, completed?: () => void) => void;

/** A review holds a snapshot of the form. The wallet consumes its id with that one action. */
export function useSellerReview(agentId: string, run: (work: () => Promise<unknown>, errorScope?: string) => Promise<boolean>) {
  const [review, setReview] = useState<Review | null>(null);
  const [message, setMessage] = useState("");
  const sending = useRef(false);
  async function read(action: SellerAction, completed?: () => void) {
    const quote = await marketCall("earn.quote", { agentId, ...action });
    if (!quote.confirmAction || quote.agentId !== agentId || ("offer" in action && !quote.offerPrice))
      throw new Error("Market could not confirm these terms. Check for a wallet update and try again.");
    setReview({ action, quote, completed });
  }
  const start: ReviewSeller = (action, completed) => {
    if (sending.current) return;
    sending.current = true;
    setReview(null);
    setMessage("");
    if ("offer" in action && !action.offer.setupId)
      action = { ...action, offer: { ...action.offer, setupId: crypto.randomUUID(), ...(!action.offerId && { enableEarns: true }) } };
    void run(() => read(action, completed), "offer" in action ? action.offerId : undefined).finally(() => {
      sending.current = false;
    });
  };
  function confirm() {
    if (!review || sending.current) return;
    sending.current = true;
    const { action, quote, completed } = review;
    void run(async () => {
      const refresh = async (note: string) => {
        setReview(null);
        await read(action, completed);
        setMessage(note);
      };
      const changed = "The previous quote expired or changed. Review these figures before approving.";
      if (Date.now() >= quote.expiresAt) return refresh(changed);
      if (quote.shortfall && quote.shortfall.lamports !== "0") return refresh("The figures have been updated.");
      try {
        const fundingQuoteId = quote.quoteId;
        if ("offer" in action) {
          await marketCall("earn.offer", {
            agentId,
            offerId: action.offerId,
            fundingQuoteId,
            offer: { ...action.offer, price: { lamports: quote.offerPrice!.lamports } },
          });
        } else {
          await setEarning(agentId, true, action.minPayCents, fundingQuoteId);
        }
      } catch (error) {
        if (error instanceof MarketError && error.code === "NOT_ENOUGH_MONEY")
          return refresh("Your main balance changed. Review the updated funding amount.");
        if (
          error instanceof MarketError &&
          (error.code === "PRICE_CHANGED" || (error.code === "BAD_REQUEST" && /quote expired/.test(error.message)))
        )
          return refresh(changed);
        setReview(null);
        throw error;
      }
      setReview(null);
      completed?.();
    }, "offer" in action ? action.offerId : undefined).finally(() => {
      sending.current = false;
    });
  }
  return {
    start,
    review,
    confirm,
    message,
    cancel: () => {
      if (!sending.current) setReview(null);
    },
  };
}

export function SellerReviewCard({
  flow,
  agentName,
  disabled,
}: {
  flow: ReturnType<typeof useSellerReview>;
  agentName: string;
  disabled: boolean;
}) {
  const card = useRef<HTMLElement>(null);
  const quoteId = flow.review?.quote.quoteId;
  useEffect(() => {
    if (quoteId) card.current?.focus();
  }, [quoteId]);
  if (!flow.review) return null;
  const { action, quote } = flow.review;
  const title = "offer" in action ? action.offer.name : "Turn on Earns";
  const short = quote.shortfall && quote.shortfall.lamports !== "0" ? quote.shortfall : null;
  return (
    <section
      ref={card}
      tabIndex={-1}
      className="market-approval market-seller-review"
      aria-label="Review seller funding"
    >
      <h4>
        {title} for {agentName}
      </h4>
      {"offer" in action ? (
        <><p>{action.offer.summary}</p>{action.offer.enableEarns && <p>Serve verified hires for this listing. Existing open-job choices still apply.</p>}</>
      ) : (
        <p>Minimum pay per job {formatUsd(action.minPayCents)}.</p>
      )}
      {quote.sellerTerms && quote.offerPrice && (
        <SellerDetails terms={quote.sellerTerms} price={quote.sellerFunding?.price ?? quote.offerPrice} proceeds={quote.proceeds} />
      )}
      <FundingFigures quote={quote} />
      {quote.requiresApproval && <p>This transfer exceeds the agent's remaining daily allowance.</p>}
      {short && (
        <p className="market-warn market-seller-details">
          Add <Dollars amount={short} /> to your main balance, then refresh this quote.
        </p>
      )}
      <p>Quote expires at {new Date(quote.expiresAt).toLocaleTimeString()}.</p>
      {flow.message && <p role="status">{flow.message}</p>}
      <div className="market-actions">
        <button
          type="button"
          className="market-button market-button-primary"
          disabled={disabled}
          onClick={flow.confirm}
        >
          {short ? "Refresh quote" : "Approve and continue"}
        </button>
        <button type="button" className="market-button" disabled={disabled} onClick={flow.cancel}>
          Cancel
        </button>
      </div>
    </section>
  );
}
