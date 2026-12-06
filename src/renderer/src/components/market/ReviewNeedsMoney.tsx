import { useState } from "react";
import { TransferDecision } from "./ConnectedJobPanels.js";
import { reviewAddAmount, type ReviewShortfall } from "./reviewMoney.js";

/**
 * Said on the turn-down and dispute forms when the payer's money is short,
 * before the person presses yes, with the way forward: add the missing amount
 * to the agent through the usual transfer quote (the person approves it there).
 * The transfer asks for the exact lamports short, so what it moves is always
 * enough; its quote shows the dollars.
 */
export function ReviewNeedsMoney({ short, refresh }: { readonly short: ReviewShortfall; readonly refresh: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="market-warn-box market-review-short" role="note">
      <span>{short.text}</span>
      {short.agentId !== null && (open ? (
        <TransferDecision
          request={{ kind: "fund", agentId: short.agentId, amount: reviewAddAmount(short) }}
          agentName={short.agentName ?? ""}
          refresh={refresh}
          onDone={refresh}
        />
      ) : (
        <button type="button" className="market-button" onClick={() => setOpen(true)}>
          {short.dollars === null ? `Add it to ${short.agentName}` : `Add ${short.dollars} to ${short.agentName}`}
        </button>
      ))}
    </div>
  );
}
