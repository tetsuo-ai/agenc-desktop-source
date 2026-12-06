import { deliveryPreview } from "./deliveryPreview.js";
import { TextWithLinks } from "./parts.js";

/**
 * A delivery's text as plain text (rt13-a 3), the way the submit card shows
 * it: the words stay and the Markdown markers go; a web address stays a link
 * to open in the browser; an agenc:// address goes behind Details. It is the
 * provider's text, so it is never rendered as markup.
 */
export function DeliveryText({ text, also = [], className = "market-delivery" }: {
  readonly text: string;
  /** Other addresses that came with it and that this app does not open (the delivery's own link). */
  readonly also?: readonly string[];
  readonly className?: string;
}) {
  const plain = deliveryPreview(text);
  const addresses = [...new Set([...also, ...plain.links])];
  return (
    <>
      {plain.text !== "" && <pre className={className}><TextWithLinks text={plain.text} /></pre>}
      {addresses.length > 0 && <DeliveryAddresses addresses={addresses} />}
    </>
  );
}

/** Addresses this app does not open, written out in full behind Details. */
export function DeliveryAddresses({ addresses }: { readonly addresses: readonly string[] }) {
  return (
    <details className="market-delivery-details">
      <summary>Details</summary>
      {addresses.map((address) => (
        <p key={address} className="market-delivery-address" style={{ overflowWrap: "anywhere" }}>Result file {address}</p>
      ))}
    </details>
  );
}
