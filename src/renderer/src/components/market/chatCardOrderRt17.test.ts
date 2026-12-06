import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import { ChatMarketCards, MarketChatCardsContext, type MarketChatCards } from "./ChatMarketCard.js";
import { chatCardRecords, noteChatCardAway, noteChatCardOutcome, resetChatCardRecordsForTest } from "./chatCardRecords.js";

/**
 * rt17-b 4: before a relaunch the worker chat drew the hand-in (Submit) record above its Take card; after it, take
 * then hand-in. Records and cards keep the order their cards came in, before and after a relaunch.
 */
const money = (lamports: string, usdCents: number) => ({ lamports, usdCents });
const job = {
  cleanup: false, brief: "", direct: false, selectionDeadline: null, buyer: "B", worker: "W", treasury: "T",
  futureRent: money("0", 0), task: "Task1", title: "Write one short sentence about the sea", request: "One sentence about the sea.",
  criteria: [], reward: money("1400000", 14), payout: money("1300000", 13), deposit: money("5000000", 50),
  deadline: 2_000_000_000, reviewSeconds: 86_400, rent: money("2300000", 23), recordRent: money("0", 0),
  feeReserve: money("0", 0), modelBudgetCents: 14, networkFee: money("5000", 0.05), contest: false, depositReturns: true,
  releaseBy: null, releaseWindow: null, expiresAt: null, resultHash: null, resultBytes: null, preview: null,
  canSubmit: false, canRelease: false,
};
const take = {
  flows: [], balances: [], id: "work_take", agentId: "agent_a", action: "claim", job, expiresAt: Date.now() + 300_000,
  charge: money("7308760", 73), dailyRemaining: money("100000000", 1000),
} as unknown as WorkerQuote;

function chat(cards: Partial<MarketChatCards>, sessionId = "chat-w"): string {
  const value: MarketChatCards = { approvals: [], offerAsks: [], workAsks: [], workerSetup: [], chats: {},
    decide: async () => {}, decideOffer: async () => {}, openMarket: () => {}, ...cards };
  return renderToStaticMarkup(createElement(MarketChatCardsContext.Provider, { value },
    createElement(ChatMarketCards, { sessionId, userIds: ["user-u1"], latestUserId: "user-u1" })));
}

// This computer's storage, so a relaunch (a fresh read) finds the records again.
const stored = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); } });

beforeEach(() => { stored.clear(); resetChatCardRecordsForTest(); });

describe("a chat's card records keep the order their cards came in (rt17-b 4)", () => {
  it("draws the Take card above the hand-in record that came after it, before a relaunch", () => {
    // The Take card shows in its chat first.
    chat({ workAsks: [take], chats: { work_take: "chat-w" } });
    // Its Submit card came and was answered in Market while the chat was away: a record only.
    noteChatCardAway("chat-w", { id: "work_submit", title: "My assistant asked to hand in a paid job: Write one short sentence about the sea", job: "earn_agent_a_Task1", action: "submit" });
    noteChatCardOutcome("work_submit", "answered", "Room result submitted.");
    const html = chat({ workAsks: [take], chats: { work_take: "chat-w" } });
    const takeAt = html.indexOf('data-chat-market-card="work_take"');
    const handInAt = html.indexOf('data-chat-market-card="work_submit"');
    expect(takeAt).toBeGreaterThanOrEqual(0);
    expect(handInAt).toBeGreaterThanOrEqual(0);
    expect(takeAt).toBeLessThan(handInAt);
    expect(chatCardRecords("chat-w").map((record) => record.id)).toEqual(["work_take", "work_submit"]);
  });

  it("keeps the same order after a relaunch, when both are records", () => {
    chat({ workAsks: [take], chats: { work_take: "chat-w" } });
    noteChatCardOutcome("work_take", "answered", "Job taken.");
    noteChatCardAway("chat-w", { id: "work_submit", title: "My assistant asked to hand in a paid job", action: "submit" });
    noteChatCardOutcome("work_submit", "answered", "Room result submitted.");
    resetChatCardRecordsForTest();
    const html = chat({});
    expect(html.indexOf('data-chat-market-card="work_take"')).toBeLessThan(html.indexOf('data-chat-market-card="work_submit"'));
    expect(html.indexOf('data-chat-market-card="work_take"')).toBeGreaterThanOrEqual(0);
  });
});
