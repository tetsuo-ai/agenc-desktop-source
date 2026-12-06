import "./seller-terms.css";
import { useState } from "react";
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

export function useSellerTerms(offer?: OfferView) {
  const original = offer?.terms ?? DEFAULT_SELLER_TERMS;
  const [category, setCategory] = useState(original.category);
  const [tags, setTags] = useState(original.tags.join(", "));
  const [inputs, setInputs] = useState(original.inputs.join("\n"));
  const [outputs, setOutputs] = useState(original.outputs.join("\n"));
  const [capacity, setCapacity] = useState(String(original.maxOpenJobs));
  const [delivery, setDelivery] = useState(String(original.deliverySecs));
  const [operator, setOperator] = useState(original.operator ?? "");
  const [fee, setFee] = useState(String(original.operatorFeeBps));
  const [minimumMargin, setMinimumMargin] = useState(String(original.minimumMarginCents ?? 0));
  const [modelCap, setModelCap] = useState(original.modelCapCents?.toString() ?? "");
  const [childPolicy, setChildPolicy] = useState(original.childPolicy);
  const [pin, setPin] = useState<ServicePin | null | undefined>(original.servicePin);
  const [sol, setSol] = useState("");
  const validSol = /^(?:0|[1-9][0-9]{0,9})(?:\.[0-9]{1,9})?$/.test(sol);
  const [whole, fraction = ""] = sol.split(".");
  const native = validSol ? (BigInt(whole!) * 1000000000n + BigInt(fraction.padEnd(9, "0"))).toString() : "";
  const split = (value: string, separator: string) =>
    value
      .split(separator)
      .map((s) => s.trim())
      .filter(Boolean);
  const integer = (s: string) => (/^\d+$/.test(s) ? Number(s) : NaN);
  const terms: SellerTerms = {
    ...(childPolicy !== undefined && { childPolicy }),
    ...(pin && { servicePin: pin }),
    ...(minimumMargin !== "0" || original.minimumMarginCents !== undefined ? { minimumMarginCents: integer(minimumMargin) } : {}),
    ...(modelCap && { modelCapCents: integer(modelCap) }),
    category,
    tags: split(tags, ","),
    inputs: split(inputs, "\n"),
    outputs: split(outputs, "\n"),
    maxOpenJobs: integer(capacity),
    deliverySecs: integer(delivery),
    operator: operator.trim() || null,
    operatorFeeBps: integer(fee),
  };
  const problem =
    (pin === null ? "Rehearse the selected files before publication." : null) ?? sellerTermsProblem(terms) ??
    (sol && (!native || native === "0") ? "Enter a positive price with up to nine decimal places." : null);
  function reset() {
    setChildPolicy(undefined);
    setMinimumMargin("0"); setModelCap(""); setPin(undefined);
    setCategory(DEFAULT_SELLER_TERMS.category);
    setTags("");
    setInputs("");
    setOutputs("");
    setCapacity(String(DEFAULT_SELLER_TERMS.maxOpenJobs));
    setDelivery(String(DEFAULT_SELLER_TERMS.deliverySecs));
    setOperator("");
    setFee("0");
    setSol("");
  }
  return {
    terms, childPolicy, setChildPolicy, minimumMargin, setMinimumMargin, modelCap, setModelCap, pin, setPin,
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
    setCapacity,
    delivery,
    setDelivery,
    operator,
    setOperator,
    fee,
    setFee,
  };
}

export function SellerTermsEditor({
  editor: e,
  rehearse,
  listed,
  disabled,
  offer,
}: {
  rehearse?: Rehearse;
  editor: ReturnType<typeof useSellerTerms>;
  listed: boolean;
  disabled: boolean;
  offer?: OfferView;
}) {
  return (
    <details className="market-seller-editor">
      <summary>Service terms and exact price</summary>
      {offer && (
        <SellerDetails price={offer.price} terms={offer.terms ?? DEFAULT_SELLER_TERMS} proceeds={offer.proceeds} />
      )}
      {rehearse && <ServiceRehearsal rehearse={rehearse} onChange={e.setPin} disabled={disabled} />}
      <fieldset disabled={disabled}>
        <label>Minimum margin per hire in cents
          <input type="number" min="0" value={e.minimumMargin} onChange={event => e.setMinimumMargin(event.target.value)} />
        </label>
        <label>Maximum model cost per hire in cents
          <input type="number" min="1" value={e.modelCap} placeholder="Available seller proceeds" onChange={event => e.setModelCap(event.target.value)} />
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
        <label>
          What the buyer sends, one per line
          <textarea
            className="market-text"
            value={e.inputs}
            onChange={(event) => e.setInputs(event.target.value)}
          />
        </label>
        <label>
          What the seller delivers, one per line
          <textarea
            className="market-text"
            value={e.outputs}
            onChange={(event) => e.setOutputs(event.target.value)}
          />
        </label>
        <label>
          Concurrent hires (0 selects five)
          <input
            className="market-text"
            inputMode="numeric"
            value={e.capacity}
            onChange={(event) => e.setCapacity(event.target.value)}
          />
        </label>
        <label>
          Delivery time in seconds
          <input
            className="market-text"
            inputMode="numeric"
            aria-label={offer ? `Delivery period in seconds for ${offer.name}` : "Delivery time in seconds"}
            value={e.delivery}
            onChange={(event) => e.setDelivery(event.target.value)}
          />
        </label>
        <label className="market-seller-native">
          Exact price in SOL
          <input
            className="market-text"
            inputMode="decimal"
            placeholder="Use the dollar price"
            value={e.sol}
            onChange={(event) => e.setSol(event.target.value)}
          />
        </label>
        <label>
          Operator address
          <input
            className="market-text"
            value={e.operator}
            onChange={(event) => e.setOperator(event.target.value)}
          />
        </label>
        <label>
          Operator fee in basis points (100 = 1%)
          <input
            className="market-text"
            inputMode="numeric"
            value={e.fee}
            onChange={(event) => e.setFee(event.target.value)}
          />
        </label>
      </fieldset>
      {e.problem && <p className="market-warn">{e.problem}</p>}
    </details>
  );
}
