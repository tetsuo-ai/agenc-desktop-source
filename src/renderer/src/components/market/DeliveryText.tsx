import { useMemo } from "react";
import { shownWords } from "../../../../shared/strangersWords.js";
import { plural, TextWithLinks } from "./parts.js";

/** Provider text is selectable as delivered, including addresses and markup characters. */
export function DeliveryText({ text, also = [], className = "market-delivery", showWordCount = false }: {
  readonly text: string;
  readonly literal?: boolean;
  readonly showWordCount?: boolean;
  /** Other addresses that came with it and that this app does not open (the delivery's own link). */
  readonly also?: readonly string[];
  readonly className?: string;
}) {
  const count = useMemo(() => showWordCount ? text.match(/\S+/gu)?.length ?? 0 : null, [showWordCount, text]);
  return (
    <>
      {text !== "" && <pre className={className} style={{ whiteSpace: "pre-wrap", userSelect: "text" }}><TextWithLinks text={text} /></pre>}
      {count !== null && <output className="market-label" aria-label="Delivery word count">{plural(count, "word", "words")}</output>}
      {also.length > 0 && <DeliveryAddresses addresses={also} />}
    </>
  );
}

/** Addresses this app does not open, written out in full behind Details. */
export function DeliveryAddresses({ addresses }: { readonly addresses: readonly string[] }) {
  return (
    <details className="market-delivery-details">
      <summary>Details</summary>
      {addresses.map((address) => (
        <p key={address} className="market-delivery-address" style={{ overflowWrap: "anywhere" }}>Result file {shownWords(address)}</p>
      ))}
    </details>
  );
}
