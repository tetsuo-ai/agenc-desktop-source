import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import type { WorkerSetupCard } from "../../../../shared/market.js";
import { ChatMarketCards, MarketChatCardsContext, workerSetupChatId, type MarketChatCards } from "./ChatMarketCard.js";
import { MarketApprovalToast } from "./MarketApprovalToast.js";
import { holdsUnnamedCard, CHAT_NOTE_WAIT_MS } from "./toastHold.js";

/**
 * Real test 4, tester A bug 1: in a Claude Code chat the setup, take, submit
 * and give-back cards were a title and one button that opened Market. They are
 * full cards with the same yes, short and in cents, like the hire card.
 */
const money = (lamports: string, usdCents: number) => ({ lamports, usdCents });
const job = {
  cleanup: false, brief: "", direct: false, selectionDeadline: null, buyer: "B", worker: "W", treasury: "T",
  futureRent: money("0", 0), task: "Task1", title: "Write one short sentence about the sea", request: "One sentence about the sea.",
  criteria: ["One sentence"], reward: money("1000000", 10), payout: money("900000", 9), deposit: money("5000000", 50),
  deadline: 2_000_000_000, reviewSeconds: 86_400, rent: money("1500000", 15), recordRent: money("0", 0),
  feeReserve: money("0", 0), modelBudgetCents: 19, networkFee: money("5000", 0.05), contest: false, depositReturns: true,
  releaseBy: null, releaseWindow: null, expiresAt: null, resultHash: null, resultBytes: null, preview: "The sea keeps its own time.",
  canSubmit: false, canRelease: false,
};
const quote = (action: "claim" | "submit" | "release", id: string): WorkerQuote => ({
  flows: [], balances: [], id, agentId: "agent_cc", action, job, expiresAt: Date.now() + 300_000,
  charge: money("9000000", 90.4321), dailyRemaining: money("100000000", 1000),
} as unknown as WorkerQuote);
const setup = {
  agentId: "agent_cc", name: "Claude Code", recipient: "R", network: "devnet", room: { downloadBytes: 0, switchOn: false },
  funding: { quoteId: "fund_1", expiresAt: Date.now() + 300_000, totalFromMain: { lamports: "18253520", usdCents: 183, quotedUsd: "1.825352" },
    fromMain: money("18000000", 180), transferFee: money("5000", 0.05), dailyRemaining: money("0", 0), networkReserve: money("0", 0) },
} as unknown as WorkerSetupCard;

function chat(cards: Partial<MarketChatCards>, sessionId = "chat-cc"): string {
  const value: MarketChatCards = { approvals: [], offerAsks: [], workAsks: [], workerSetup: [], chats: {},
    decide: async () => {}, decideOffer: async () => {}, openMarket: () => {}, ...cards };
  return renderToStaticMarkup(createElement(MarketChatCardsContext.Provider, { value }, createElement(ChatMarketCards, { sessionId })));
}

describe("worker cards in the chat that asked", () => {
  it("draw take job as a full card with its yes in the chat, in cents", () => {
    const html = chat({ workAsks: [quote("claim", "work_1")], chats: { work_1: "chat-cc" } });
    expect(html).toContain("Take job for $0.90");
    expect(html).toContain("Decline");
    expect(html).toContain("Reward");
    expect(html).toContain("$0.10");
    expect(html).not.toContain("Review all terms in Market");
    expect(html).not.toMatch(/\$\d+\.\d{3,}/);
  });

  it("draw submit with the room's result and give back with its own yes", () => {
    const submit = chat({ workAsks: [quote("submit", "work_2")], chats: { work_2: "chat-cc" } });
    expect(submit).toContain("Submit room result for $0.90");
    expect(submit).toContain("The sea keeps its own time.");
    expect(submit).not.toContain("The last try did not go through");
    const release = chat({ workAsks: [quote("release", "work_3")], chats: { work_3: "chat-cc" } });
    expect(release).toContain("Give job back for $0.90");
  });

  it("say on a card that comes back that the last try did not go through (0.1.23)", () => {
    const again = { ...quote("submit", "work_4"), lastTry: "not_landed" } as WorkerQuote;
    const html = chat({ workAsks: [again], chats: { work_4: "chat-cc" } });
    expect(html).toContain("The last try did not go through. Nothing was sent.");
    expect(html).toContain("Submit room result for $0.90");
    const refused = chat({ workAsks: [{ ...quote("release", "work_5"), lastTry: "failed" } as WorkerQuote], chats: { work_5: "chat-cc" } });
    expect(refused).toContain("The last try did not go through. Only its network fee was spent.");
  });

  it("draw the setup card with Approve worker setup and the total in cents", () => {
    const html = chat({ workerSetup: [setup], chats: { [workerSetupChatId("agent_cc")]: "chat-cc" } });
    expect(html).toContain("Approve worker setup");
    expect(html).toContain("Moves $1.83 from your main balance");
    expect(html).not.toContain("Review room and funding");
    expect(html).not.toMatch(/\$\d+\.\d{3,}/);
  });

  it("are never drawn in another chat", () => {
    expect(chat({ workAsks: [quote("claim", "work_1")], chats: { work_1: "chat-cc" } }, "chat-other")).toBe("");
  });
});

describe("the card over the app (real test 4, tester B bug 4)", () => {
  it("is not added for a new card whose chat is not named yet, while a chat is on screen", () => {
    const approval = { id: "ap_new", agentId: "a", agentName: "Claude Code", service: null, request: "x", createdAt: Date.now(),
      expiresAt: Date.now() + 60_000, price: money("1", 10), fees: money("1", 1), terms: true } as never;
    const html = renderToStaticMarkup(createElement(MarketApprovalToast, {
      approvals: [approval], onDecide: async () => {}, onOpenMarket: () => {}, chats: {}, onOpenChat: () => {}, visibleChat: "chat-cc",
    }));
    expect(html).toBe("");
  });

  it("holds an unnamed card only for a moment, and a named one not at all", () => {
    const seen = new Map<string, number>();
    expect(holdsUnnamedCard("c1", false, 1000, seen)).toBe(true);
    expect(holdsUnnamedCard("c1", false, 1000 + CHAT_NOTE_WAIT_MS - 1, seen)).toBe(true);
    expect(holdsUnnamedCard("c1", false, 1000 + CHAT_NOTE_WAIT_MS, seen)).toBe(false);
    expect(holdsUnnamedCard("c2", true, 1000, seen)).toBe(false);
  });
});
