import { useRef } from "react";
import type { WorkerSetupCard } from "../../../../shared/market.js";
import { paidSetupSteps, setupCardId, setupSignInAgent } from "../../../../shared/market.js";
import { OUTSIDE_AGENT_LABELS } from "../../../../shared/outsideAgents.js";
import { businessCall } from "../../market.js";
import { centsOf, centsText, quoteDetailRows, sellerLines } from "./chatCardWords.js";
import { ActionError, focusOnLoss, useAction } from "./parts.js";
import { DecisionButtons } from "./Terms.js";
import { whenWords } from "./JobTerms.js";

export function WorkerSetup({
  card,
  refresh,
}: {
  card: WorkerSetupCard;
  refresh: () => void;
}) {
  const action = useAction(refresh);
  const heading = useRef<HTMLElement>(null);
  const decide = (approve: boolean) =>
    action.run(async () => {
      try {
        await businessCall("work.setupDecide", {
          id: setupCardId(card),
          approve,
        });
      } finally {
        refresh();
      }
    });
  return (
    <article className="market-need" aria-label="Worker setup">
      <div className="market-need-main">
        <strong ref={heading} tabIndex={-1}>{card.paid ? (card.funding ? `Set up ${card.paid.name} for paid jobs, and ${card.name} to take work` : `Set up ${card.paid.name} for paid jobs`) : `Set up ${card.name} to take work`}</strong>
        {card.funding && (
          <p>
            You will choose each open job and review its deposit before claiming
            it.
          </p>
        )}
        <SetupSteps card={card} />
        {card.funding && <SetupFigures card={card} />}
        {card.funding && (
          <p>
            Quote expires {whenWords(card.funding.expiresAt)}.
          </p>
        )}
        <DecisionButtons by="approving">
          {!card.outcomeUnknown && (
            <button
              className="market-button market-button-primary"
              disabled={
                action.busy ||
                card.preparing ||
                Number(card.funding?.shortfall?.lamports ?? 0) > 0
              }
              ref={focusOnLoss(heading)} onClick={() => void decide(true)}
            >
              {card.preparing
                ? "Preparing the room"
                : card.problem !== undefined
                  ? "Retry"
                  : "Approve worker setup"}
            </button>
          )}
          <button
            className="market-button"
            disabled={action.busy || card.preparing}
            ref={focusOnLoss(heading)} onClick={() => void decide(false)}
          >
            {card.outcomeUnknown ? "Dismiss" : "Decline"}
          </button>
        </DecisionButtons>
        {card.problem !== undefined && !card.preparing && action.error === null && (
          <p className="market-error" role="alert">{card.problem}</p>
        )}
        <ActionError error={action.error} detail={action.detail} />
      </div>
    </article>
  );
}

/** Every step the yes takes, in plain words and in order: the job room, the agent's room, its login or key, Take jobs. */
export function SetupSteps({ card }: { card: WorkerSetupCard }) {
  const steps = paidSetupSteps(card);
  if (steps.length === 0) return null;
  return (
    <>
      <p>{card.paid ? "After your yes, this runs in Settings > Market, the same steps you would take there:" : "After your yes:"}</p>
      <ul className="market-muted" data-market-setup-steps="">
        {steps.map((step) => <li key={step}>{step}</li>)}
      </ul>
      {card.paid?.signIn === true && <SetupSignIn card={card} />}
    </>
  );
}

/** Both setup cards retry the saved plan after the seller signs in outside Desktop. */
export function SetupSignIn({ card }: { card: WorkerSetupCard }) {
  const agent = card.paid && setupSignInAgent(card.paid.agent);
  if (!agent || card.outcomeUnknown) return null;
  return <p>Open {OUTSIDE_AGENT_LABELS[agent]} and sign in. Then click Retry.</p>;
}

/**
 * The setup's money as the chat cards say it (real test 4 read 17 lines with
 * SOL in the open): one total and a few lines in cents, then every figure,
 * with SOL beside it, and where the money goes behind Details.
 */
export function SetupFigures({ card }: { card: WorkerSetupCard }) {
  const quote = card.funding;
  if (quote === null) return null;
  const total = centsOf(quote.totalFromMain);
  const lines = sellerLines(quote);
  const short = quote.shortfall && Number(quote.shortfall.lamports) > 0 ? centsOf(quote.shortfall) : null;
  return (
    <>
      {total !== null && <p className="chat-market-total">{total > 0 ? `Moves ${centsText(total)} from your main balance` : "Moves nothing from your main balance"}</p>}
      {lines.length > 0 && (
        <dl className="market-costs chat-market-lines">
          {lines.map((entry) => <div key={entry.label}><dt>{entry.label}</dt><dd>{entry.amount}</dd></div>)}
        </dl>
      )}
      {short !== null && <p className="market-warn">Add {centsText(short)} to your main balance first.</p>}
      <details className="market-details" data-market-setup-details="">
        <summary>Details</summary>
        <dl className="market-costs">
          {quoteDetailRows(quote).map((row) => <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
        </dl>
        <p>The money goes to {card.name}'s own money, at <code>{card.recipient}</code>.</p>
      </details>
    </>
  );
}
