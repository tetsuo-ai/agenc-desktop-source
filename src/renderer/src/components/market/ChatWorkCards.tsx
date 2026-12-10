/**
 * The worker cards inside the chat that asked for them (real test 4, tester
 * A): set up to take work, take a job, submit the room's result, give a job
 * back. Each is the same yes as its card in Market (`WorkerSetup`,
 * `WorkApproval`): the same quote id, the same request (`work.setupDecide`,
 * `work.decide`) and the same checks in the main process and the wallet. Only
 * where it is drawn and how short it reads change: a title, the job, a few
 * lines in cents, everything else behind Details, and the end in place.
 */

import { beginDecisionWatch } from "../../readGate.js";
import { useState, type ReactNode } from "react";
import type { Money, WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import { jobRoomSize, paidSetupSteps, setupCardId, type WorkerSetupCard } from "../../../../shared/market.js";
import { SetupSignIn } from "./WorkerSetup.js";
import { businessCall, marketCall, selectMarketJob, useNow } from "../../market.js";
import { CardReadyNote, useCardGuard } from "./parts.js";
import { detailMoneyText, moneyText, quoteDetailRows, sellerLines, type DetailRow, type ShortLine } from "./chatCardWords.js";
import { dailyAmountYesWords, durationWords, workButtonLabel } from "./plainWords.js";
import { whenWords } from "./JobTerms.js";
import { releaseNoticeWords } from "./releaseWords.js";
import { noteChatCardOutcome } from "./chatCardRecords.js";
import { roomResultPreview } from "./deliveryPreview.js";
import { workLaterWords, type WorkLaterJob } from "./workLaterWords.js";
import { lastTryWords } from "./roomResultWords.js";
import { doneWords, JOB_TAKEN, sendingWords } from "./takeWords.js";
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";

/** How each worker card's yes ended, kept across the chat being closed and opened again. */
const ended = new Map<string, { readonly ok: boolean; readonly words: string }>();

const WORK_TITLES = { claim: "Take job", submit: "Submit room result", release: "Give job back" } as const;

function positive(money: Money | null | undefined): money is Money {
  if (money === null || money === undefined) return false;
  try { return BigInt(money.lamports) > 0n; } catch { return false; }
}

function lineOf(label: string, money: Money | null | undefined): ShortLine | null {
  if (!positive(money)) return null;
  const amount = moneyText(money);
  return amount === null ? null : { label, amount };
}

/** The short lines and the Details rows of a worker quote, every amount in cents (SOL only in Details). */
export function shortWorkCard(quote: WorkerQuote): { readonly lines: readonly ShortLine[]; readonly details: readonly DetailRow[]; readonly note: string | null } {
  const { job } = quote;
  const lines = [
    lineOf("Reward", job.reward),
    quote.action === "claim" ? lineOf(job.contest ? "Prize after fees if selected" : "Your agent gets after fees", job.payout) : null,
    quote.action === "claim" ? lineOf("Deposit, back on delivery", job.deposit) : null,
    // rt12-a 3: the rent beside the deposit, so the open lines add up to what comes out ($1.00 + $0.23 = $1.23).
    quote.action === "claim" ? lineOf("Claim rent", job.rent) : null,
    quote.action === "claim" ? lineOf("First worker record cost", job.recordRent) : null,
    lineOf("From your agent's own money", quote.charge),
  ].filter((line): line is ShortLine => line !== null);
  const flows = quote.flows ?? [];
  const details: DetailRow[] = flows.map(flow => ({
    label: flow.label,
    value: `${detailMoneyText(flow.amount)}. From ${flow.from} to ${flow.to}.`,
  }));
  // Use the transfer itself when the same figure also has a summary label.
  const flowLabels = new Set(flows.map(flow => flow.label.toLowerCase()));
  const add = (label: string, money: Money | null | undefined): void => {
    if (positive(money)) details.push({ label, value: detailMoneyText(money) });
  };
  if (quote.action === "claim") {
    if (!flowLabels.has("claim rent")) add("Claim rent", job.rent);
    if (!flowLabels.has("worker record rent") && !flowLabels.has("first worker record cost")) add("First worker record cost", job.recordRent);
    add("Set aside for delivery rent", job.futureRent);
    add("Balance kept for network fees", job.feeReserve);
  }
  if (!flowLabels.has("network fee") && !flowLabels.has("estimated network fee")) add("Estimated network fee", job.networkFee);
  add("Left of today's amount", quote.dailyRemaining);
  if (job.deadline > 0) details.push({ label: "Deliver by", value: whenWords(job.deadline * 1000) });
  if (!job.direct && job.reviewSeconds > 0) details.push({ label: "Buyer review window", value: durationWords(job.reviewSeconds) });
  if (job.releaseBy !== null) details.push({ label: "Deposit return window ends", value: whenWords(job.releaseBy * 1000) });
  details.push({ label: "Quote expires", value: whenWords(quote.expiresAt) });
  const note = quote.action === "release" ? releaseNoticeWords(job)?.text ?? null
    : quote.action === "claim" && !job.contest ? "The deposit comes back on delivery, or if the job is given back within its first hour." : null;
  return { lines, details, note };
}

function Lines({ lines }: { readonly lines: readonly ShortLine[] }): ReactNode {
  if (lines.length === 0) return null;
  return <dl className="market-costs chat-market-lines">{lines.map((entry) => <div key={entry.label}><dt>{entry.label}</dt><dd>{entry.amount}</dd></div>)}</dl>;
}

function DetailRows({ rows, children }: { readonly rows: readonly DetailRow[]; readonly children?: ReactNode }): ReactNode {
  return (
    <details className="market-details chat-market-details">
      <summary>Details</summary>
      {children}
      <dl className="market-costs" style={{ overflowWrap: "anywhere" }}>{rows.map((row, i) => <div key={`${row.label}-${i}`}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}</dl>
    </details>
  );
}

type Phase = { readonly kind: "asking" } | { readonly kind: "working" } | { readonly kind: "done"; readonly words: string } | { readonly kind: "failed"; readonly message: string };

function phaseOf(id: string): Phase {
  const end = ended.get(id);
  return end === undefined ? { kind: "asking" } : end.ok ? { kind: "done", words: end.words } : { kind: "failed", message: end.words };
}

/**
 * "Follow it in Market" opens the job the card is about (rt14-c 2), in Jobs
 * under Working on: the wallet names a worker's job `earn_<agent>_<task>`.
 */
export function openWorkJob(quote: WorkerQuote, onOpenMarket: () => void): void {
  if (quote.job.task) selectMarketJob({ jobId: `earn_${quote.agentId}_${quote.job.task}`, role: "working" });
  onOpenMarket();
}

/** Take a job, submit the room's result or give a job back, in the chat. */
export function ChatWorkCard({ quote, waiting, onOpenMarket, job: worked }: {
  readonly quote: WorkerQuote;
  /** False once the quote left the queue: the card keeps its end. */
  readonly waiting: boolean;
  readonly onOpenMarket: () => void;
  /** The job as Market sees it now (Working on): once it is past the room's work, the card says what became of it. */
  readonly job?: WorkLaterJob;
}): ReactNode {
  const guard = useCardGuard();
  const [phase, setPhase] = useState<Phase>(() => phaseOf(quote.id));
  const now = useNow(15_000);
  const { job } = quote;
  const title = job.cleanup && quote.action === "release" ? "Close expired claim" : WORK_TITLES[quote.action];
  const card = shortWorkCard(quote);
  const preview = quote.action === "submit" && job.preview !== null ? roomResultPreview(job.preview) : null;
  let overDaily = false;
  try { overDaily = BigInt(quote.charge.lamports) > BigInt(quote.dailyRemaining.lamports); } catch { /* no figure, no note */ }
  const answer = async (approve: boolean): Promise<void> => {
    if (!guard.take()) return;
    if (approve) setPhase({ kind: "working" });
    try {
      const endWatch = beginDecisionWatch();
      try { await marketCall("work.decide", { id: quote.id, approve }); } finally { endWatch(); }
      // The wallet's yes to a take comes once its claim is confirmed: only then "Job taken" (0.1.23).
      const words = approve ? doneWords(quote.action, job.cleanup === true && quote.action === "release") : "You said no. Nothing was done.";
      ended.set(quote.id, { ok: approve, words });
      // The chat's record keeps the end too, so after a relaunch the card reads as answered, not as ended elsewhere.
      noteChatCardOutcome(quote.id, approve ? "answered" : "declined", words);
      setPhase(approve ? { kind: "done", words } : { kind: "failed", message: words });
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : "That did not work. Try again.";
      // 0.1.23: a yes takes the card off the queue before the wallet answers, so its words are kept with its end,
      // also when the chat is closed and opened again (a Submit that never landed said nothing).
      if (approve) ended.set(quote.id, { ok: false, words: message });
      setPhase({ kind: "failed", message });
    } finally {
      guard.answered();
    }
  };
  const lastTry = lastTryWords(quote.lastTry);
  // rt15-c 4: the job went on since this card's yes (submitted, paid): say what became of it.
  const later = waiting ? null : workLaterWords(quote.action, worked, now);
  // A take whose yes did not end in "taken" (the network had not confirmed it) and whose job is held now, with no
  // step waiting for the network: its claim landed since, and only now the card says it was taken (0.1.23).
  const takenSince = quote.action === "claim" && phase.kind === "failed" && !waiting && worked !== undefined && worked.sending === undefined;
  if (!waiting && phase.kind === "asking") {
    return <p className="chat-market-ended market-muted" data-chat-market-card={quote.id}>{later !== null ? `${job.title}: ${later}` : `${job.title}: this is no longer waiting for you.`}</p>;
  }
  const expired = quote.expiresAt <= now;
  return (
    <article className="market-approval chat-market-card" data-chat-market-card={quote.id} tabIndex={-1} aria-label={`${title}: ${job.title}`}>
      <p className="market-approval-ask"><strong>{title}</strong> {job.title}</p>
      {lastTry !== null && waiting && phase.kind === "asking" && <p className="market-warn" role="status">{lastTry}</p>}
      {job.request !== "" && <blockquote className="market-request">{job.request}</blockquote>}
      {quote.action === "submit" && preview !== null && preview.text !== "" && <blockquote className="market-request" aria-label="Room result" style={{ whiteSpace: "pre-wrap" }}>{preview.text}</blockquote>}
      <Lines lines={card.lines} />
      {card.note !== null && <p className="market-muted">{card.note}</p>}
      {overDaily && phase.kind === "asking" && <p className="market-warn">{dailyAmountYesWords("your agent", quote.charge, quote.dailyRemaining)}</p>}
      <DetailRows rows={card.details}>
        {job.criteria.length > 0 && <ul className="market-acceptance">{job.criteria.map((line, i) => <li key={i}>{line}</li>)}</ul>}
        {preview !== null && preview.links.map(link => <p key={link} className="market-delivery-address" style={{ overflowWrap: "anywhere" }}>Result file {link}</p>)}
      </DetailRows>
      {/* The step's own words while it goes through, as the job's row says them: never "taken" before the wallet's yes (0.1.23). */}
      {phase.kind === "working" && <p className="market-muted" role="status">{sendingWords(quote.action, job.cleanup === true && quote.action === "release")}</p>}
      {(phase.kind === "done" || takenSince) && <p className="chat-market-done" role="status">{later ?? (phase.kind === "done" ? phase.words : JOB_TAKEN)} <button type="button" className="market-link" onClick={() => openWorkJob(quote, onOpenMarket)}>Follow it in Market</button></p>}
      {phase.kind === "failed" && !takenSince && <p className={waiting ? "market-error" : "market-muted"} role={waiting ? "alert" : undefined}>{phase.message}</p>}
      {waiting && phase.kind !== "done" && phase.kind !== "working" && (
        <div className="market-actions">
          <button type="button" className="market-button market-button-primary" disabled={!guard.settled || expired} onClick={() => void answer(true)}>
            {phase.kind === "failed" ? "Retry" : workButtonLabel(quote.action === "submit" && job.direct ? "Complete job and collect pay" : title, quote.charge)}
          </button>
          <button type="button" className="market-button" disabled={!guard.settled} onClick={() => void answer(false)}>Decline</button>
          <CardReadyNote guard={guard} />
        </div>
      )}
      {expired && waiting && phase.kind === "asking" && <p className="market-muted">This quote ran out. Ask the agent for a new one.</p>}
    </article>
  );
}

/** Set an agent up to take work, in the chat. */
export function ChatSetupCard({ card, waiting, chatId, onOpenMarket }: {
  readonly card: WorkerSetupCard;
  readonly waiting: boolean;
  /** Its id in the chat map (`setup:<agent id>`). */
  readonly chatId: string;
  readonly onOpenMarket: () => void;
}): ReactNode {
  const guard = useCardGuard();
  const id = setupCardId(card);
  const [phase, setPhase] = useState<Phase>(() => phaseOf(id));
  const total = card.funding ? moneyText(card.funding.totalFromMain) : null;
  // The same lines as Market's own setup view (`SetupFigures`). The deposit is
  // part of what moves to the agent, so it is never a line beside it (real
  // test 5: $3.37 + $1.00 under "Moves $3.38").
  const lines = !card.funding ? [] : card.funding.sellerFunding ? sellerLines(card.funding) : [
    lineOf("Moved to the agent", card.funding.fromMain),
    lineOf("Transfer fee", card.funding.transferFee),
  ].filter((line): line is ShortLine => line !== null);
  const short = Number(card.funding?.shortfall?.lamports ?? 0) > 0;
  const answer = async (approve: boolean): Promise<void> => {
    if (!guard.take()) return;
    if (approve) setPhase({ kind: "working" });
    try {
      await businessCall("work.setupDecide", { id, approve });
      const words = approve ? (card.paid ? `${card.paid.name} is set up for paid jobs${card.funding ? ` and ${card.name} takes work` : ""}.` : `${card.name} is set up to take work.`) : "You said no. Nothing was moved.";
      ended.set(id, { ok: approve, words });
      // The record is kept under the card's chat id (`setup:<agent id>`), not the quote id.
      noteChatCardOutcome(chatId, approve ? "answered" : "declined", words);
      setPhase(approve ? { kind: "done", words } : { kind: "failed", message: words });
    } catch (failure) {
      setPhase({ kind: "failed", message: failure instanceof Error ? failure.message : "That did not work. Try again." });
    } finally {
      guard.answered();
    }
  };
  if (!waiting && phase.kind === "asking") {
    return <p className="chat-market-ended market-muted" data-chat-market-card={chatId}>Setting up {card.name}: this is no longer waiting for you.</p>;
  }
  const preparing = card.preparing === true || phase.kind === "working";
  return (
    <article className="market-approval chat-market-card" data-chat-market-card={chatId} tabIndex={-1} aria-label={`Set up ${card.name} to take work`}>
      <p className="market-approval-ask"><strong>{card.paid ? (card.funding ? `Set up ${card.paid.name} for paid jobs, and ${card.name} to take work` : `Set up ${card.paid.name} for paid jobs`) : `Set up ${card.name} to take work`}</strong></p>
      {card.paid ? (
        <>
          <p className="market-muted">After your yes, this runs in Settings &gt; Market, the same steps you would take there:</p>
          <ul className="market-muted" data-chat-setup-steps="">{paidSetupSteps(card).map((step) => <li key={step}>{step}</li>)}</ul>
        </>
      ) : (
        <p className="market-muted">
          {card.room.downloadBytes > 0 ? `Downloads the ${jobRoomSize(card.room.downloadBytes)} job room once. ` : ""}
          Paid jobs run in a sealed job room, away from your files.{card.room.switchOn ? " Turns on Take jobs for this computer." : ""} You choose each job and see its deposit before it is taken.
        </p>
      )}
      {card.paid && card.funding && <p className="market-muted">Paid jobs run in a sealed job room, away from your files. You choose each job and see its deposit before it is taken.</p>}
      {total !== null && <p className="chat-market-total">Moves {total} from your main balance</p>}
      <Lines lines={lines} />
      {card.funding && <DetailRows rows={quoteDetailRows(card.funding)}><p className="market-muted">Quote expires {whenWords(card.funding.expiresAt)}.</p></DetailRows>}
      {preparing && phase.kind !== "done" && <p className="market-muted" role="status">Preparing the room</p>}
      {phase.kind === "done" && <p className="chat-market-done" role="status">{phase.words} <button type="button" className="market-link" onClick={onOpenMarket}>Open Market</button></p>}
      {phase.kind === "failed" && <p className={waiting ? "market-error" : "market-muted"} role={waiting ? "alert" : undefined}>{phase.message}</p>}
      {card.problem !== undefined && !preparing && phase.kind === "asking" && <p className="market-error" role="alert">{card.problem}</p>}
      {card.paid?.signIn === true && waiting && !preparing && <SetupSignIn card={card} />}
      {short && <p className="market-warn">Your main balance is short for this. Add money in Market first.</p>}
      {waiting && phase.kind !== "done" && !preparing && (
        <div className="market-actions">
          {!card.outcomeUnknown && (
            <button type="button" className="market-button market-button-primary" disabled={!guard.settled || short} onClick={() => void answer(true)}>
              {card.problem !== undefined || phase.kind === "failed" ? "Retry" : "Approve worker setup"}
            </button>
          )}
          <button type="button" className="market-button" disabled={!guard.settled} onClick={() => void answer(false)}>{card.outcomeUnknown ? "Dismiss" : "Decline"}</button>
          <CardReadyNote guard={guard} />
        </div>
      )}
    </article>
  );
}
