import { useState } from "react";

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

/** Addresses this app does not open, written out in full behind Details. */
export function DeliveryAddresses({ addresses }: { readonly addresses: readonly string[] }) {
  const [outcome, setOutcome] = useState<{ readonly address: string; readonly copied: boolean } | null>(null);
  const copy = async (address: string) => {
    setOutcome(null);
    try {
      await window.agenc.clipboardWrite(address);
      setOutcome({ address, copied: true });
    } catch {
      setOutcome({ address, copied: false });
    }
  };
  return (
    <details className="market-delivery-details">
      <summary>Details</summary>
      {addresses.map((address) => (
        <div key={address}>
          <p className="market-delivery-address" style={{ overflowWrap: "anywhere" }}>Result file {shownWords(address)}</p>
          <div className="market-actions">
            <button type="button" className="market-button" aria-label={`Copy address ${shownWords(address)}`}
              onClick={() => void copy(address)}>Copy address</button>
            <span className="market-muted" role="status">
              {outcome?.address !== address ? "" : outcome.copied ? "Address copied" : "Could not copy the address"}
            </span>
          </div>
        </div>
      ))}
    </details>
  );
}
