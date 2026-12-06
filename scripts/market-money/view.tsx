import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { PendingTransfers, TransferQuote } from "../../src/renderer/src/components/market/TransferQuote";
import { MoneyHistory } from "../../src/renderer/src/components/market/MoneyHistory";
import { JobRating } from "../../src/renderer/src/components/market/JobRating";
import { ContestStake } from "../../src/renderer/src/components/market/ContestStake";
import type { MoneyMethods } from "../../src/vendor/agenc-wallet/money-operations";
type Reply<K extends keyof MoneyMethods> = MoneyMethods[K]["result"];
interface State {
  reopened?: boolean; transfer: Reply<"wallet.transferQuote">; stake: Reply<"jobs.contestStake">; history: Reply<"wallet.moneyHistory">;
  ratingQuote: Reply<"jobs.ratingQuote">; actualStars?: number;
  outcome?: Reply<"wallet.confirmTransfer">; retired?: Reply<"jobs.retireRegistration">;
  reputation?: { before: number; after: number }; review?: Reply<"jobs.publishReview">["review"];
}
declare global { interface Window { fixture(action: string, ...args: unknown[]): Promise<State> } }

function Cards() {
  const [state, set] = useState<State>(), [receipt, open] = useState("");
  const invoke = (action: string, ...args: unknown[]) => window.fixture(action, ...args).then(set);
  useEffect(() => { void invoke("initial"); }, []);
  if (!state) return null;
  return <main>{state.reopened ? <PendingTransfers/> : <TransferQuote quote={state.transfer} outcome={state.outcome} onConfirm={id => invoke("confirm", id)}/>}
    {!state.reopened && state.outcome?.state === "pending" && <button onClick={() => invoke("reconnect")}>Reconnect wallet</button>}
    <JobRating reputation={state.reputation} review={state.review} onReview={(stars, text) => invoke("review", stars, text)}/>
    <article aria-label="Hired service"><JobRating actualStars={state.actualStars} onQuote={async score => (await window.fixture("quote", score)).ratingQuote}
      onRate={(id, score) => invoke("rate", id, score)}/></article>
    <ContestStake quote={state.stake} receipt={state.retired} onRetire={id => invoke("retire", id)}/>
    <MoneyHistory {...state.history} onReceipt={open} amount={lamports => ({ lamports, usdCents: Math.round(Number(lamports) / 100000) })}/>
    <output>{receipt}</output></main>;
}
createRoot(document.getElementById("root")!).render(<Cards/>);
