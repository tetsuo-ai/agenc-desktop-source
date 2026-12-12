import { useEffect, useState } from "react";
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";
import type { MethodResult } from "../../../../vendor/agenc-wallet/protocol.js";
import { MarketError, marketCall } from "../../market.js";
import { purchaseJournal } from "./purchaseJournal.js";
import { ActionError, JobQuoteDetails, useAction } from "./parts.js";

export function PurchaseRecovery({ id, scope, finish }: { id: string; scope: string; finish: (job?: JobView) => void }) {
  const [result, setResult] = useState<MethodResult<"approvals.outcome"> | null>(null);
  const [error, setError] = useState("");
  const [gone, setGone] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const action = useAction(() => {});
  useEffect(() => {
    let live = true;
    purchaseJournal(scope).outcome(id).then(value => {
      if (live) { setResult(value); setError(""); }
    }, failure => {
      if (live) {
        setError(failure instanceof Error ? failure.message : "The previous purchase could not be read.");
        setGone(failure instanceof MarketError && failure.code === "NOT_FOUND");
      }
    });
    return () => { live = false; };
  }, [id, scope, attempt]);
  const decide = (approve: boolean) => action.run(async () => {
    const { job } = await marketCall("approvals.decide", { approvalId: id, approve });
    finish(approve ? job : undefined);
  });
  return <section aria-label="Previous purchase">
    <p>{result?.status === "approved" ? "Market already received your approval." : "Checking your previous purchase."}</p>
    {result?.approval && result.status === "pending" && <>
      <blockquote>{result.approval.request}</blockquote>
      <JobQuoteDetails approval={result.approval} />
      <button disabled={action.busy} onClick={() => void decide(true)}>Approve this quote</button>
      <button disabled={action.busy} onClick={() => void decide(false)}>Decline</button>
    </>}
    {result && result.status !== "pending" && <button onClick={() => finish(result.job)}>View job</button>}
    {(error || action.error) && <ActionError error={error || action.error} detail={error ? null : action.detail} />}
    {gone ? <button onClick={() => finish()}>Return to services</button> :
      (error || action.error) && <button onClick={() => setAttempt(n => n + 1)}>Check again</button>}
  </section>;
}
