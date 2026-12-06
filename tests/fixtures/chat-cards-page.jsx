// A chat with the Market cards its agent asked for, for tests/market-chat-cards.test.ts and the job's screenshots.
import React from "react";
import { createRoot } from "react-dom/client";
import { MarketApprovalToast } from "../../src/renderer/src/components/market/MarketApprovalToast";
import { ChatMarketCards, MarketChatCardsContext } from "../../src/renderer/src/components/market/ChatMarketCard";

const usd = (quotedUsd, lamports) => ({ lamports, usdCents: Number(quotedUsd) * 100, quotedUsd });
const zero = { lamports: "0", usdCents: 0 };
const later = () => Date.now() + 600000;

export function poemAsk(extra = {}) {
  const quote = {
    quoteId: "q1", agentId: "a1", expiresAt: later(), confirmAction: true, offerPrice: usd("0.5", "7500000"),
    sellerTerms: { deliverySecs: 1800, category: "writing", tags: ["poem"], inputs: [], outputs: [], maxOpenJobs: 1 },
    sellerFunding: {
      price: usd("0.5", "7500000"), lockedStake: usd("0.6667948602", "10000000"), claimDeposits: usd("0.3333974301", "5000000"),
      registrationRent: usd("0.1", "1500000"), listingRent: usd("0.2", "3000000"), moderationRent: usd("0.1", "1500000"),
      firstClaimRecordRent: usd("0.0400125", "600000"), setupFees: usd("0.0003333974301", "5000"),
      refundableClaimRent: usd("0.2479516695345312", "3718000"), reclaimNow: zero, feeReserve: usd("1.2", "18000000"),
    },
    registration: zero, listings: zero, checks: zero, workingReserve: zero, networkReserve: usd("0.02", "300000"), agentBalance: zero,
    requiredBalance: zero, fromMain: usd("3.1121609899853088", "46676000"), transferFee: usd("0.0003333974301", "5000"),
    totalFromMain: usd("3.1124943874154088", "46681000"), dailyRemaining: zero, requiresApproval: true, capacity: { open: 0, proposed: 1, pausing: false },
  };
  return {
    id: "offer_1", agentId: "a1", agentName: "AgenC", kind: "new", name: "Short poem", description: "A short poem on any topic, delivered within 30 minutes.",
    priceCents: 50, charged: true, cost: 20, note: null, quote, network: "mainnet", createdAt: 1, expiresAt: later(),
    funding: { fromMainCents: 311.25, feesCents: 64, keptCents: 247, dailyLeftCents: 0, needsApproval: true, approvalText: null, expiresAt: later() },
    roomSetup: { downloadBytes: 0, switchOn: true }, chatSessionId: "chat-1", ...extra,
  };
}

export function hireApproval() {
  return {
    id: "ap_1", jobId: "j1", agentId: "a1", agentName: "AgenC", kind: "hire", request: "Translate the attached README into French.",
    service: { listing: "L1", provider: "P1", name: "French translation", deliverySecs: 3600, details: "ready", record: "unavailable", rating: null, ratingCount: 0, jobsDone: 0, buyers: 0, paid: zero, price: usd("2.5", "37000000") },
    price: usd("2.5", "37000000"), deposits: usd("0.0812345", "1200000"), fees: usd("0.0012345", "18000"), fromMain: usd("2.5812345", "38200000"),
    terms: { deadline: Math.floor(Date.now() / 1000) + 7200, reviewWindowSecs: 86400, listingDurationSecs: 600 }, createdAt: 2, expiresAt: later(),
  };
}

let root = null;
let pending = null;
const props = { offerAsks: [], approvals: [], chats: {}, visible: "chat-1" };
const decided = [];

function Page() {
  const cards = {
    approvals: props.approvals, offerAsks: props.offerAsks, workAsks: [], chats: props.chats,
    decide: async (id, approve) => { decided.push([id, approve]); },
    decideOffer: (id, approve) => { decided.push([id, approve]); return new Promise((resolve, reject) => { pending = { resolve, reject }; }); },
    openMarket: () => {},
  };
  return (
    <MarketChatCardsContext.Provider value={cards}>
      <div className="app" style={{ display: "flex", height: "100vh" }}>
        <div className="sidebar" style={{ width: 200, padding: 16, borderRight: "1px solid rgba(127,127,127,.25)" }}>
          <div style={{ fontWeight: props.visible === "chat-1" ? 700 : 400 }}>Poem service</div>
          <div style={{ fontWeight: props.visible === "chat-2" ? 700 : 400 }}>Other chat</div>
        </div>
        <div className="chat-column" style={{ flex: 1, overflow: "auto", padding: "24px 32px" }}>
          {props.visible === "chat-1" ? (
            <>
              <div className="msg-user" style={{ textAlign: "right", margin: "8px 0 16px" }}>Create a service: a short poem on any topic, $0.50 per poem, delivered within 30 minutes.</div>
              <div className="msg-assistant" style={{ margin: "0 0 8px" }}>I asked Market to put Short poem on offer. Approve the card below.</div>
              <ChatMarketCards sessionId="chat-1" />
            </>
          ) : props.visible === "chat-2" ? <div className="msg-assistant">A different chat about something else.</div> : null}
        </div>
      </div>
      <MarketApprovalToast approvals={props.approvals} offerAsks={props.offerAsks} onDecide={cards.decide} onDecideOffer={cards.decideOffer}
        onOpenMarket={() => {}} chats={props.chats} visibleChat={props.visible} chatTitle={(id) => (id === "chat-1" ? "Poem service" : "Other chat")}
        onOpenChat={(id) => { props.visible = id; draw(); }} />
    </MarketChatCardsContext.Provider>
  );
}

function draw() {
  if (root === null) root = createRoot(document.getElementById("root"));
  root.render(<Page />);
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const button = (text, scope = document) => [...scope.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith(text));
const text = (selector) => document.querySelector(selector)?.innerText ?? "";

window.chatCards = {
  props, decided, draw, sleep, button, text, poemAsk,
  settle: (ok, message) => { const p = pending; pending = null; if (ok) p.resolve(); else p.reject(new Error(message)); },
  async stage(name) {
    Object.assign(props, { offerAsks: [], approvals: [], chats: {}, visible: "chat-1" });
    if (root !== null) { root.unmount(); root = null; }
    if (name === "service" || name === "progress" || name === "error" || name === "live") props.offerAsks = [poemAsk()];
    if (name === "hire") { props.approvals = [hireApproval()]; props.chats = { ap_1: "chat-1" }; }
    // The card as 0.1.16 drew it before: a full card floating over the chat that asked for it.
    if (name === "before") props.offerAsks = [poemAsk({ chatSessionId: undefined })];
    if (name === "notice") { props.offerAsks = [poemAsk()]; props.visible = "chat-2"; }
    draw();
    await sleep(800);
    if (name === "progress" || name === "error" || name === "live") {
      button("Offer it", document.querySelector(".chat-market-cards")).click();
      await sleep(60);
      props.offerAsks = [poemAsk({ progress: "Getting the job room ready for paid hires.", preparingRoom: true })];
      draw();
      await sleep(60);
    }
    if (name === "error") {
      window.chatCards.settle(false, "The job room did not start. Nothing was published and no money moved.");
      props.offerAsks = [poemAsk({ progress: "The job room did not start. Nothing was published and no money moved." })];
      draw();
      await sleep(60);
    }
    if (name === "live") {
      window.chatCards.settle(true);
      props.offerAsks = [];
      draw();
      await sleep(60);
    }
  },
};
