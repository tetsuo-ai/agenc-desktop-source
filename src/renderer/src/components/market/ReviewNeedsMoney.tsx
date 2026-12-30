import { useState } from "react";
import { TransferDecision } from "./ConnectedJobPanels.js";
import { reviewAddAmount, usdcText, type ReviewShortfall } from "./reviewMoney.js";

/**
 * Said on the turn-down and dispute forms when the payer's money is short,
 * before the person presses yes, with the way forward: add the missing amount
 * to the agent through the usual transfer quote (the person approves it there).
 * If both currencies are short, quote the token transfer first. The refreshed
 * form still needs its separate SOL quote and approval.
 */
export function ReviewNeedsMoney({ short, refresh }: { readonly short: ReviewShortfall; readonly refresh: () => void }) {
  const [open, setOpen] = useState(false);
  const amount = short.usdcUnits ? usdcText(BigInt(short.usdcUnits)) : short.dollars;
  return (
    <div className="market-warn-box market-review-short" role="note">
      <span>{short.text}</span>
      {short.agentId !== null && (open ? (
        <TransferDecision readAhead
          key={short.agentId + (short.usdcUnits ? ":USDC:" + short.usdcUnits : ":SOL:" + short.lamports)}
          request={short.usdcUnits
            ? { kind: "fund", asset: "USDC", agentId: short.agentId, amount: { units: short.usdcUnits } }
            : { kind: "fund", asset: "SOL", agentId: short.agentId, amount: reviewAddAmount(short) }}
          agentName={short.agentName ?? ""}
          refresh={refresh}
          onDone={() => { setOpen(false); refresh(); }}
        />
      ) : (
        <button type="button" className="market-button" onClick={() => setOpen(true)}>
          {amount === null ? `Add it to ${short.agentName}` : `Add ${amount} to ${short.agentName}`}
        </button>
      ))}
    </div>
  );
}
