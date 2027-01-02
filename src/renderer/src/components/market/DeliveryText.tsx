import { shownWords } from "../../../../shared/strangersWords.js";
import { TextWithLinks } from "./parts.js";

/** Provider text is selectable as delivered, including addresses and markup characters. */
export function DeliveryText({ text, also = [], className = "market-delivery" }: {
  readonly text: string;
  readonly literal?: boolean;
  /** Other addresses that came with it and that this app does not open (the delivery's own link). */
  readonly also?: readonly string[];
  readonly className?: string;
}) {
  return (
    <>
      {text !== "" && <pre className={className} style={{ whiteSpace: "pre-wrap", userSelect: "text" }}><TextWithLinks text={text} /></pre>}
      {also.length > 0 && <DeliveryAddresses addresses={also} />}
    </>
  );
}

/** Addresses this app does not open, each written out once and in full behind Details. */
export function DeliveryAddresses({ addresses }: { readonly addresses: readonly string[] }) {
  const distinct = [...new Set(addresses)];
  if (distinct.length === 0) return null;
  return (
    <details className="market-delivery-details">
      <summary>Details ({distinct.length} result file address{distinct.length === 1 ? "" : "es"})</summary>
      {distinct.map((address) => (
        <p key={address} className="market-delivery-address" style={{ overflowWrap: "anywhere" }}>Result file {shownWords(address)}</p>
      ))}
    </details>
  );
}
