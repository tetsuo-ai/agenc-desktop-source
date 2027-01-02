import "./seller-terms.css";
import { useId, useState } from "react";
import {
  DEFAULT_SELLER_TERMS,
  SELLER_CATEGORIES,
  sellerTermsProblem,
  type SellerTerms,
  type ServicePin,
} from "../../../../vendor/agenc-wallet/seller-terms.js";
import type { OfferView } from "../../../../vendor/agenc-wallet/types.js";
import { ServiceRehearsal, type Rehearse } from "./ServiceRehearsal.js";
import { SellerDetails } from "./SellerQuote.js";
import { MarketSelect } from "./parts.js";
import { AT_ONCE, DOLLARS, DOLLARS_OR_NONE, MINUTES, PERCENT, useTermField } from "./termFields.js";

const split = (value: string, separator: string) =>
  value
    .split(separator)
    .map((s) => s.trim())
    .filter(Boolean);

function entryCountText(count: number, kind: "input" | "output"): string {
  return `${count} ${kind} ${count === 1 ? "entry" : "entries"}`;
}

export function useSellerTerms(offer?: OfferView, usdc = !!offer?.price.mint) {
  const original = offer?.terms ?? DEFAULT_SELLER_TERMS;
  const [category, setCategory] = useState(original.category);
  const [tags, setTags] = useState(original.tags.join(", "));
  const [inputs, setInputs] = useState(original.inputs.join("\n"));
  const [outputs, setOutputs] = useState(original.outputs.join("\n"));
  const capacity = useTermField(AT_ONCE, original.maxOpenJobs);
  const delivery = useTermField(MINUTES, original.deliverySecs);
  const [operator, setOperator] = useState(original.operator ?? "");
  const fee = useTermField(PERCENT, original.operatorFeeBps);
  const minimumMargin = useTermField(DOLLARS, original.minimumMarginCents ?? 0);
  const modelCap = useTermField(DOLLARS_OR_NONE, original.modelCapCents);
  const [childPolicy, setChildPolicy] = useState(original.childPolicy);
  const [pin, setPin] = useState<ServicePin | null | undefined>(original.servicePin);
  const [sol, setSol] = useState("");
  const validSol = /^(?:0|[1-9][0-9]{0,9})(?:\.[0-9]{1,9})?$/.test(sol);
  const [whole, fraction = ""] = sol.split(".");
  const native = validSol ? (BigInt(whole!) * 1000000000n + BigInt(fraction.padEnd(9, "0"))).toString() : "";
  const terms: SellerTerms = {
    ...(childPolicy !== undefined && { childPolicy }),
    ...(pin && { servicePin: pin }),
    ...(minimumMargin.value !== 0 || original.minimumMarginCents !== undefined ? { minimumMarginCents: minimumMargin.value! } : {}),
    ...(modelCap.value !== null && { modelCapCents: modelCap.value }),
    category,
    tags: split(tags, ","),
    inputs: split(inputs, "\n"),
    outputs: split(outputs, "\n"),
    maxOpenJobs: capacity.value!,
    deliverySecs: delivery.value!,
    operator: operator.trim() || null,
    operatorFeeBps: fee.value!,
  };
  const problem =
    (usdc && childPolicy ? "Remove supplier terms. Supplier hires require SOL." : null) ??
    (pin === null ? "Rehearse the selected files before publication." : null) ?? fieldProblem(terms) ?? sellerTermsProblem(terms) ??
    (sol && (!native || native === "0") ? "Enter a positive price with up to nine decimal places." : null);
  function reset() {
    setChildPolicy(undefined);
    minimumMargin.show(0); modelCap.show(null); setPin(undefined);
    setCategory(DEFAULT_SELLER_TERMS.category);
    setTags("");
    setInputs("");
    setOutputs("");
    capacity.show(DEFAULT_SELLER_TERMS.maxOpenJobs);
    delivery.show(DEFAULT_SELLER_TERMS.deliverySecs);
    setOperator("");
    fee.show(DEFAULT_SELLER_TERMS.operatorFeeBps);
    setSol("");
  }
  return {
    terms, childPolicy, setChildPolicy, minimumMargin, modelCap, pin, setPin,
    problem,
    reset,
    changed: JSON.stringify(terms) !== JSON.stringify(original),
    native,
    sol,
    setSol,
    category,
    setCategory,
    tags,
    setTags,
    inputs,
    setInputs,
    outputs,
    setOutputs,
    capacity,
    delivery,
    operator,
    setOperator,
    fee,
  };
}

/** The five fields in the units they are typed in. The wallet's own sentences name cents, seconds and basis points. */
function fieldProblem(terms: SellerTerms): string | null {
  const within = (value: number | undefined, least: number, most: number) => value === undefined || (Number.isSafeInteger(value) && value >= least && value <= most);
  if (!within(terms.minimumMarginCents, 0, Number.MAX_SAFE_INTEGER)) return "Say what to keep per job in dollars, such as 0.50.";
  if (!within(terms.modelCapCents, 1, Number.MAX_SAFE_INTEGER)) return "Say what AI may cost per job in dollars, 0.01 or more.";
  if (!within(terms.maxOpenJobs, 0, 65_535)) return "Jobs at the same time are a number up to 65535.";
  if (!within(terms.deliverySecs, 1, 31_536_000)) return "Say the time to deliver in whole minutes, up to one year.";
  if (!within(terms.operatorFeeBps, 0, 2_000)) return "The operator's share is 0 to 20 percent, such as 2.5.";
  return null;
}

export function SellerTermsEditor({
  editor: e, usdc,
  rehearse,
  listed,
  disabled,
  offer,
}: {
  rehearse?: Rehearse;
  editor: ReturnType<typeof useSellerTerms>;
  usdc?: boolean;
  listed: boolean;
  disabled: boolean;
  offer?: OfferView;
}) {
  const inputsCountId = useId();
  const outputsCountId = useId();
  const inputCount = split(e.inputs, "\n").length;
  const outputCount = split(e.outputs, "\n").length;
  return (
    <details className="market-seller-editor">
      <summary>Service terms and exact price</summary>
      {offer && (
        <SellerDetails price={offer.price} terms={offer.terms ?? DEFAULT_SELLER_TERMS} proceeds={offer.proceeds} />
      )}
      {rehearse && <ServiceRehearsal rehearse={rehearse} onChange={e.setPin} disabled={disabled} />}
      <fieldset disabled={disabled}>
        <label>Keep at least, per job, in dollars
          <input className="market-text" inputMode="decimal" value={e.minimumMargin.text} onChange={event => e.minimumMargin.setText(event.target.value)} />
        </label>
        <label>Spend on AI at most, per job, in dollars
          <input className="market-text" inputMode="decimal" value={e.modelCap.text} placeholder="What the price leaves" onChange={event => e.modelCap.setText(event.target.value)} />
        </label>
        <label>
          Category{" "}
          <MarketSelect
            ariaLabel="Service category"
            value={e.category}
            disabled={disabled || listed}
            options={SELLER_CATEGORIES.map((value) => ({ value, label: value }))}
            onChange={e.setCategory}
          />
        </label>
        <label>
          Tags, separated by commas
          <input className="market-text" value={e.tags} onChange={(event) => e.setTags(event.target.value)} />
        </label>
        <div className="market-seller-field">
          <label>
            What the buyer sends, one per line
            <textarea
              className="market-text"
              aria-describedby={inputsCountId}
              value={e.inputs}
              onChange={(event) => e.setInputs(event.target.value)}
            />
          </label>
          <span id={inputsCountId} className="market-muted market-seller-count" role="status">
            {entryCountText(inputCount, "input")}
          </span>
        </div>
        <div className="market-seller-field">
          <label>
            What the seller delivers, one per line
            <textarea
              className="market-text"
              aria-describedby={outputsCountId}
              value={e.outputs}
              onChange={(event) => e.setOutputs(event.target.value)}
            />
          </label>
          <span id={outputsCountId} className="market-muted market-seller-count" role="status">
            {entryCountText(outputCount, "output")}
          </span>
        </div>
        <label>
          Jobs at the same time (empty: 5)
          <input
            className="market-text"
            inputMode="numeric"
            value={e.capacity.text}
            onChange={(event) => e.capacity.setText(event.target.value)}
          />
        </label>
        <label>
          Time to deliver, in minutes
          <input
            className="market-text"
            inputMode="numeric"
            aria-label={offer ? `Time to deliver in minutes for ${offer.name}` : "Time to deliver, in minutes"}
            value={e.delivery.text}
            onChange={(event) => e.delivery.setText(event.target.value)}
          />
        </label>
        {!usdc && <label className="market-seller-native">
          Exact price in SOL
          <input
            className="market-text"
            inputMode="decimal"
            placeholder="Use the dollar price"
            value={e.sol}
            onChange={(event) => e.setSol(event.target.value)}
          />
        </label>}
        <label>
          Operator address
          <input
            className="market-text"
            value={e.operator}
            onChange={(event) => e.setOperator(event.target.value)}
          />
        </label>
        <label>
          Operator&apos;s share, in percent
          <input
            className="market-text"
            inputMode="decimal"
            value={e.fee.text}
            onChange={(event) => e.fee.setText(event.target.value)}
          />
        </label>
      </fieldset>
      {e.problem && <p className="market-warn">{e.problem}</p>}
    </details>
  );
}
