import { useLayoutEffect, useRef, useState } from "react";
import type { MethodParams } from "../../../../vendor/agenc-wallet/protocol.js";
import type { ApprovalView } from "../../../../vendor/agenc-wallet/types.js";
import { exactAmount } from "../../../../vendor/agenc-wallet/format.js";
import { publicListingBrief } from "../../../../vendor/agenc-wallet/listing-exchange.js";
import { marketCall, marketDollars, resting } from "../../market.js";
import { onWindowShown } from "../../windowVisibility.js";
import { approvalFromMain } from "../../../../shared/market.js";
import { amountKey, changedFacts } from "./quoteChanges.js";
import { shownAmounts } from "./displayAmount.js";
import { hireMovesNow } from "./hireFormWords.js";

type Draft =
  | { method: "wallet.quoteHire"; params: MethodParams<"wallet.quoteHire"> }
  | { method: "wallet.quotePost"; params: MethodParams<"wallet.quotePost"> };

const ACTIVE_MS = 2 * 60 * 60_000;

/** A press belongs to one mounted form and the exact quote it showed. */
export interface QuotePress {
  quote: ApprovalView;
  current: () => boolean;
}

async function readQuote(draft: Draft): Promise<ApprovalView> {
  const idempotencyKey = crypto.randomUUID();
  const { approval } = draft.method === "wallet.quoteHire"
    ? await marketCall("wallet.quoteHire", { ...draft.params, idempotencyKey })
    : await marketCall("wallet.quotePost", { ...draft.params, idempotencyKey });
  if (draft.method === "wallet.quotePost" && draft.params.contestEntries !== undefined &&
      (approval?.terms?.contest?.maxEntries !== draft.params.contestEntries || !approval.contestCosts)) {
    throw new Error("Restart Market to post this contest.");
  }
  // An expired replacement must not start another read.
  if (!approval?.id || !approval.jobId || !approval.terms || !Number.isFinite(approval.expiresAt) || approval.expiresAt <= Date.now()) {
    throw new Error("Get a new quote to continue.");
  }
  // The wallet publishes NFKC. Accept canonical composition, ideographic space
  // and full-width punctuation. Other folds can change meaning (10⁶ becomes 106).
  // Compare the returned bytes exactly, including any signed agreement suffix.
  const original = draft.params.request;
  const request = original.normalize("NFC").replace(/[\u3000\uFF01-\uFF65]/gu,
    char => char === "\u3000" || /\p{P}/u.test(char) ? char.normalize("NFKC") : char).trim();
  if (request !== original.normalize("NFKC").trim()) {
    throw new Error("Some characters would change when published. Rewrite those characters and refresh the quote.");
  }
  const inquiry = draft.method === "wallet.quoteHire" && draft.params.listingAgreement && approval.terms.inquiry;
  if (approval.request !== request && !(inquiry && inquiry.payingCreator &&
      approval.request === request + publicListingBrief("", inquiry, inquiry.payingCreator).normalize("NFKC"))) {
    throw new Error("The request changed. Check the text and refresh the quote.");
  }
  const main = approvalFromMain(approval);
  if (main === null || (draft.method === "wallet.quotePost" && !main) ||
      approval.agentId !== (draft.method === "wallet.quoteHire" ? draft.params.agentId : "")) {
    throw new Error("The quote names a different buyer. Check who will pay and refresh the quote.");
  }
  return approval;
}

/** Compare what the button charges now, including both currencies and changes smaller than a cent. */
function changeLine(before: ApprovalView | undefined, after: ApprovalView): string | undefined {
  if (!before) return;
  const total = (quote: ApprovalView, exact: boolean) => {
    const debit = hireMovesNow(quote);
    if (quote.price.mint) return `${exactAmount(quote.price)} + ${exactAmount(debit)}`;
    return exact ? exactAmount(debit) : marketDollars(debit) ?? exactAmount(debit);
  };
  const facts = (q: ApprovalView) => ({
    costs: JSON.stringify([[q.price, q.deposits, q.fees, q.networkFees, q.maximumPriorityFees, q.moderationFee, q.retainedRent,
      q.firstRecordRent, q.cancellationRent, q.refundableDeposit, q.marketFee?.amount, q.fromMain].map(amountKey),
      q.marketFee?.bps, q.contestOverage, q.contestOverBudget, [q.contestCosts?.entryDeposit, q.contestCosts?.entryRent,
        q.contestCosts?.firstWorkerRecord, q.contestCosts?.registrationRent, q.contestCosts?.registrationStake].map(amountKey)]),
    payer: JSON.stringify([q.agentId, approvalFromMain(q)]),
    deadline: JSON.stringify([q.terms?.deadline, q.terms?.reviewWindowSecs, q.terms?.listingDurationSecs, q.terms?.contest?.releaseAt]),
    delivery: JSON.stringify([q.acceptance]),
  });
  const moved = total(before, true) !== total(after, true);
  const exact = total(before, false) === total(after, false);
  const from = shownAmounts(total(before, exact));
  const to = shownAmounts(total(after, exact));
  return changedFacts(facts(before), facts(after), moved ? `The price changed from ${from} to ${to}.` : undefined) || undefined;
}

interface Result {
  input: string;
  generation: number;
  quote?: ApprovalView;
  previous?: ApprovalView;
  change?: string;
  error?: string;
}

/** Read on edit, Refresh, expiry or recovery from a busy connection. */
export function usePanelQuote(draft: Draft | null, { shown = true, paused: hold = false, rpcBusy = false } = {}) {
  const paused = hold || rpcBusy;
  const input = draft === null ? null : JSON.stringify(draft);
  const [generation, setGeneration] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const flight = useRef<Promise<ApprovalView> | null>(null);
  const active = useRef(Date.now());
  const shownIds = useRef(new Set<string>());
  const current = !rpcBusy && result?.input === input && result.generation === generation ? result : null;
  const quote = current?.quote;
  const displayed = useRef<{ quote: ApprovalView } | undefined>(undefined);
  useLayoutEffect(() => {
    // Returning to Hire can show the same quote, but it needs a fresh press.
    displayed.current = shown && quote ? { quote } : undefined;
    return () => { displayed.current = undefined; };
  }, [shown, quote]);
  // The outcome read and the durable commit can outlast the remaining time.
  // Pausing renewals during these steps does not extend the person's approval.
  const press = (): QuotePress | undefined => {
    const presentation = displayed.current;
    if (!quote || presentation?.quote !== quote || paused) return;
    const agreement = draft?.method === "wallet.quoteHire" ? draft.params.listingAgreement : undefined;
    const current = () => {
      const now = Date.now();
      return displayed.current === presentation && !flight.current && !resting() && quote.expiresAt > now &&
        !(quote.terms?.deadline && quote.terms.deadline * 1000 <= now) &&
        (!agreement || (agreement.question.message.expires > now && agreement.reply.message.expires > now));
    };
    if (current()) return { quote, current };
  };

  // Drop the pending read and retire the button. Keep the last quote for
  // the price comparison if the brief is still the same after the pause.
  useLayoutEffect(() => {
    if (!rpcBusy) return;
    flight.current = null;
    setGeneration(value => value + 1);
  }, [rpcBusy]);

  // A tab switch may park a timer, but must not duplicate a read already in flight.
  useLayoutEffect(() => {
    setResult(null);
    return () => { flight.current = null; };
  }, [input]);
  useLayoutEffect(() => {
    // Completing a previously incomplete form after a long pause counts as activity.
    if (shown && input) active.current = Date.now();
  }, [shown, input]);

  useLayoutEffect(() => {
    if (!input || !shown || paused || current?.error || flight.current) return;
    const draft: Draft = JSON.parse(input);
    const previous = result?.input === input ? result.quote ?? result.previous : undefined;
    const due = current?.quote?.expiresAt ?? Date.now() + 130;
    let started = false;
    const check = () => {
      const now = Date.now();
      if (started || now < due || resting() || now - active.current >= ACTIVE_MS) return;
      if (draft.params.deadline !== undefined && draft.params.deadline * 1000 <= now) return;
      started = true;
      displayed.current = undefined;
      const reading = flight.current = readQuote(draft);
      if (current?.quote) setResult({ input, generation, previous });
      const finish = (answer: Result) => {
        if (flight.current !== reading) return;
        flight.current = null;
        setResult(answer);
      };
      void reading.then(quote => {
        if (flight.current !== reading) return;
        if (shownIds.current.has(quote.id)) throw new Error("Get a new quote to continue.");
        shownIds.current.add(quote.id);
        finish({ input, generation, quote, change: changeLine(previous, quote) });
      }).catch(error => {
        finish({ input, generation, previous, error: error instanceof Error ? error.message : "The quote could not be read." });
      });
    };
    const attend = () => {
      if (resting()) return;
      active.current = Date.now();
      check();
    };
    // A timeout can fire before the wall-clock expiry, e.g. after a clock correction.
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const left = due - Date.now();
      if (left <= 0) check();
      else timer = setTimeout(schedule, Math.min(1000, left));
    };
    schedule();
    const off = onWindowShown(attend);
    const events = ["keydown", "pointerdown", "input", "wheel"];
    for (const event of events) window.addEventListener(event, attend, { passive: true });
    return () => {
      clearTimeout(timer);
      off();
      for (const event of events) window.removeEventListener(event, attend);
    };
  }, [input, generation, current, result, shown, paused]);

  const refresh = () => {
    if (paused || !shown || flight.current) return;
    displayed.current = undefined;
    active.current = Date.now();
    setGeneration(value => value + 1);
  };
  const ready = !rpcBusy && input !== null;
  const reading = ready && shown && !paused && !quote && !current?.error;
  return { quote, error: current?.error, change: current?.change, ready, reading, refresh, press };
}
