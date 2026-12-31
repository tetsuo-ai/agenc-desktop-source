/**
 * A hire waiting for a yes, shown over whatever the person is doing, so the
 * answer is one click and never a trip to another screen.
 */

import type { ApprovalView, JobView, WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import { setupCardId, type MarketOfferAsk } from "../../../../shared/market.js";
import { ApprovalCard, OfferAskCard } from "./parts.js";
import "./waiting.css";
import { chatNoticeWords, chatOfCard } from "./chatCardWords.js";
import { workerSetupChatId } from "./ChatMarketCard.js";
import { useEffect, useState } from "react";
import { CHAT_NOTE_WAIT_MS, holdsUnnamedCard } from "./toastHold.js";

export function MarketApprovalToast({
  approvals, workAsks = [], workerSetup = [],
  onDecide,
  offerAsks = [],
  onDecideOffer,
  onOpenMarket,
  chats,
  visibleChat = null,
  chatTitle,
  onOpenChat,
}: {
  /** Card id to the chat that asked for it: such a card is drawn in that chat, never over it. */
  readonly chats?: Readonly<Record<string, string>>;
  /** The chat on screen now, or null: its own cards are in its transcript. */
  readonly visibleChat?: string | null;
  readonly chatTitle?: (sessionId: string) => string | undefined;
  /** Opens a chat at one of its cards. */
  readonly onOpenChat?: (sessionId: string, cardId: string) => void;
  readonly workerSetup?: readonly import("../../../../shared/market.js").WorkerSetupCard[];
  readonly workAsks?: readonly WorkerQuote[];
  readonly approvals: readonly ApprovalView[];
  readonly onDecide: (approvalId: string, approve: boolean) => Promise<JobView | void>;
  /** Changes to agents' services waiting for a yes, after the hires. */
  readonly offerAsks?: readonly MarketOfferAsk[];
  readonly onDecideOffer?: (askId: string, approve: boolean, quoteId?: string) => Promise<void | "under-way">;
  readonly onOpenMarket: () => void;
}) {
  // A chat's own cards are in its transcript (product decision, 2026-11-25): never float over the chat they belong to.
  const inChat = chats !== undefined && onOpenChat !== undefined;
  const chatOf = (id: string, ask?: MarketOfferAsk): string | undefined => inChat ? chatOfCard(id, chats, ask) : undefined;
  // A card whose chat is not known yet waits a moment, so it is never added beside its own chat's card (real test 4).
  const [now, setNow] = useState(() => Date.now());
  const held = (id: string, ask?: MarketOfferAsk): boolean => inChat && visibleChat !== null && holdsUnnamedCard(id, chatOf(id, ask) !== undefined, now);
  const onScreen = (id: string, ask?: MarketOfferAsk): boolean => (visibleChat !== null && chatOf(id, ask) === visibleChat) || held(id, ask);
  const anyHeld = approvals.some((approval) => held(approval.id)) || offerAsks.some((ask) => held(ask.id, ask))
    || workAsks.some((quote) => held(quote.id)) || workerSetup.some((card) => held(workerSetupChatId(card.agentId)));
  useEffect(() => {
    if (!anyHeld) return;
    const timer = setTimeout(() => setNow(Date.now()), CHAT_NOTE_WAIT_MS);
    return () => clearTimeout(timer);
  }, [anyHeld, now]);
  approvals = approvals.filter((approval) => !onScreen(approval.id));
  offerAsks = offerAsks.filter((ask) => ask.underWay !== true && !onScreen(ask.id, ask));
  workAsks = workAsks.filter((quote) => quote.expiresAt > Date.now() && !onScreen(quote.id));
  // A setup whose yes is being carried out asks for nothing any more.
  workerSetup = workerSetup.filter((card) => card.preparing !== true && !onScreen(workerSetupChatId(card.agentId)));
  const first = approvals[0];
  const firstAsk = first === undefined && onDecideOffer !== undefined ? offerAsks[0] : undefined;
  const work = !first && !firstAsk ? workAsks[0] : undefined;
  const setup = !first && !firstAsk && !work ? workerSetup[0] : undefined;
  if (!first && !firstAsk && !work && !setup) return null;
  // A card another chat asked for: a short notice that opens that chat at the card.
  const noticeId = first?.id ?? firstAsk?.id ?? work?.id ?? (setup !== undefined ? workerSetupChatId(setup.agentId) : undefined);
  const alertKey = setup ? "setup:" + (setupCardId(setup) || setup.agentId) : (first ? "buy:" : work ? "work:" : "offer:") + noticeId;
  const noticeChat = noticeId === undefined ? undefined : chatOf(noticeId, firstAsk);
  if (noticeChat !== undefined && noticeId !== undefined && onOpenChat !== undefined) {
    const others = workerSetup.length + workAsks.length + approvals.length + (onDecideOffer !== undefined ? offerAsks.length : 0) - 1;
    const agentName = first?.agentName ?? firstAsk?.agentName ?? setup?.name ?? "An agent";
    const what = first !== undefined ? (first.service === null ? "wants to post a request" : `wants to hire ${first.service.name}`)
      : firstAsk !== undefined ? (firstAsk.kind === "new" ? `wants to offer ${firstAsk.name}` : `wants a change to ${firstAsk.name}`)
      : work === undefined ? "asks to be set up to take work"
      : `asks to ${work.action === "claim" ? "take" : work.action === "submit" ? "send the result of" : "give back"} ${work.job.title}`;
    return (
      <aside className="market-toast market-toast-notice-only" aria-label="Market">
        <p key={alertKey} className="market-sr" role="alert">A chat is waiting for your OK</p>
        <div className="market-toast-notice">
          <p>{chatNoticeWords({ agentName, what, chatTitle: chatTitle?.(noticeChat) })}</p>
          <button type="button" className="market-button market-button-primary" onClick={() => onOpenChat(noticeChat, noticeId)}>Open the chat</button>
        </div>
        {others > 0 && <button type="button" className="market-link market-toast-more" onClick={onOpenMarket}>{`${others} more waiting. Open Market`}</button>}
      </aside>
    );
  }
  const waiting = workerSetup.length + workAsks.length + approvals.length + (onDecideOffer !== undefined ? offerAsks.length : 0);
  const waits = first ? first.service ? "A hire is waiting for your OK" : first.contestCosts
    ? "A contest is waiting for your OK" : "A request is waiting for your OK"
    : work ? "A job request is waiting for your OK" : setup ? "Worker setup is waiting for your OK" : "A service is waiting for your OK";
  return (
    <aside className="market-toast" aria-label="Market">
      {/* The card comes up over whatever the person is doing. The key says the next card too. */}
      <p key={alertKey} className="market-sr" role="alert">{waits}</p>
      {/* One card per hire: the next one never inherits the answer still being given to this one. */}
      {first !== undefined ? (
        <ApprovalCard key={first.id} compact approval={first} onDecide={async (approve) => { await onDecide(first.id, approve); }} />
      ) : setup ? (
        <div className="market-wait-line market-toast-row">
          <div className="market-wait-text"><strong>Set up {setup.name} to take work</strong><span className="market-wait-meta">{setup.name} asks</span></div>
          <button className="market-button market-button-primary" onClick={onOpenMarket}>Review room and funding</button>
        </div>
      ) : work ? (
        <div className="market-wait-line market-toast-row">
          <div className="market-wait-text">
            <strong>{({ claim: "Take job", submit: "Send room result", release: work.job.cleanup ? "Close overdue job" : "Give job back" })[work.action]}</strong>
            <span className="market-wait-meta">{work.job.title}</span>
          </div>
          <button className="market-button market-button-primary" onClick={onOpenMarket}>Review all terms in Market</button>
        </div>
      ) : (
        <OfferAskCard key={firstAsk!.id} compact ask={firstAsk!} onDecide={(approve) => onDecideOffer!(firstAsk!.id, approve, firstAsk!.quote?.quoteId)} />
      )}
      <button type="button" className="market-link market-toast-more" onClick={onOpenMarket}>
        {waiting > 1 ? `${waiting - 1} more waiting. Open Market` : "Open Market"}
      </button>
    </aside>
  );
}
