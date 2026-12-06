import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentView, JobView, WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import type { TransferQuote as Quote } from "../../../../vendor/agenc-wallet/money-operations.js";
import { ChatWorkCard } from "./ChatWorkCards.js";
import { ChatMarketCards, keepChatCards, MarketChatCardsContext, resetKeptChatCardsForTest, type MarketChatCards } from "./ChatMarketCard.js";
import { chatCardRecords, chatCardRecordWords, noteChatCardOutcome, resetChatCardRecordsForTest } from "./chatCardRecords.js";
import { workLaterWords } from "./workLaterWords.js";
import { ShortOfMoneyNote, shortOfMoneyWords } from "./MarketWorkerJobs.js";
import { deliveryPreview, roomResultPreview } from "./deliveryPreview.js";
import { DeliveryText } from "./DeliveryText.js";
import { TransferQuote } from "./TransferQuote.js";

vi.mock("../../market.js", async (load) => ({ ...(await load<typeof import("../../market.js")>()), marketCall: vi.fn(async () => { throw new Error("no wallet"); }) }));

const money = (lamports: string, usdCents: number) => ({ lamports, usdCents });
const job = {
  cleanup: false, brief: "", direct: false, selectionDeadline: null, buyer: "B", worker: "W", treasury: "T",
  futureRent: money("0", 0), task: "Task1", title: "Write a bakery slogan", request: "A slogan for a bakery.",
  criteria: [], reward: money("1000000", 10), payout: money("900000", 9), deposit: money("5000000", 50),
  deadline: 2_000_000_000, reviewSeconds: 86_400, rent: money("2300000", 23), recordRent: money("1733000", 17),
  feeReserve: money("0", 0), modelBudgetCents: 10, networkFee: money("5000", 0.05), contest: false, depositReturns: true,
  releaseBy: null, releaseWindow: null, expiresAt: null, resultHash: "ab".repeat(32), resultBytes: 72,
  preview: "Freshly baked.", canSubmit: true, canRelease: false,
};
const quote = (action: "claim" | "submit", id: string): WorkerQuote => ({
  flows: [], balances: [], id, agentId: "agent_a", action, job, expiresAt: Date.now() + 300_000,
  charge: money("9000000", 90), dailyRemaining: money("100000000", 1000),
} as unknown as WorkerQuote);
const DISPUTE_ENDS = new Date(2026, 10, 29, 14, 18).getTime();
const NOW = new Date(2026, 10, 26, 14, 18).getTime();
const turnedDown = (over: Partial<JobView> = {}): JobView => ({
  id: "earn_agent_a_Task1", role: "working", agentId: "agent_a", task: "Task1", status: "in_review", price: money("1000000", 10),
  turnDown: { disputable: true, disputeEndsAt: DISPUTE_ENDS, disputed: false, bond: money("10000000", 100), ifNobodyActs: "buyer_refunded", providerSuspended: false },
  canDispute: true, reviewEndsAt: DISPUTE_ENDS, ...over,
} as unknown as JobView);
const cardsOf = (over: Partial<MarketChatCards>): MarketChatCards => ({ approvals: [], offerAsks: [], workAsks: [], chats: {}, working: [],
  decide: async () => {}, decideOffer: async () => {}, openMarket: () => {}, ...over } as MarketChatCards);

// This computer's storage, which a relaunch reads back (`resetChatCardRecordsForTest` forgets what was read).
const stored = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); } });
beforeEach(() => { stored.clear(); resetChatCardRecordsForTest(); resetKeptChatCardsForTest(); });

describe("a job the buyer turned down says so in the chat (rt16-a bug 1)", () => {
  it("the Take card says the turn-down, the time and the bond to dispute it, never that it waits for approval", () => {
    const words = workLaterWords("claim", turnedDown(), NOW)!;
    expect(words).toBe("Job taken. Its result was submitted. The buyer turned it down. You can dispute that in Market until Nov 29, 2:18 PM for a bond of $1.00. If you do not, the price of $0.10 goes back to the buyer.");
    expect(words).not.toContain("Waiting for the buyer to approve it");
    const html = renderToStaticMarkup(createElement(ChatWorkCard, { quote: quote("claim", "work_1"), waiting: false, onOpenMarket: () => {}, job: turnedDown() }));
    expect(html).toContain("The buyer turned it down.");
    expect(html).not.toContain("Waiting for the buyer to approve it");
  });
  it("says a dispute, a lapsed time and a suspended agent as Market does", () => {
    expect(workLaterWords("submit", turnedDown({ turnDown: { ...turnedDown().turnDown!, disputed: true }, canDispute: false }), NOW))
      .toBe("Room result submitted. The buyer turned it down and you disputed it. The marketplace's reviewers rule by Nov 29, 2:18 PM.");
    expect(workLaterWords("claim", turnedDown({ canDispute: false }), NOW)).toContain("nobody disputed it in time, so the price of $0.10 goes back to the buyer.");
    expect(workLaterWords("claim", turnedDown({ canDispute: false, turnDown: { ...turnedDown().turnDown!, providerSuspended: true } }), NOW))
      .toContain("Your agent cannot dispute it: the marketplace has suspended it.");
    expect(workLaterWords("claim", turnedDown({ turnDown: null }), NOW)).toContain("If nobody rules, your agent is paid.");
    // A delivery still waiting reads as before.
    expect(workLaterWords("submit", { status: "delivered", price: money("1000000", 10) })).toBe("Room result submitted. Waiting for the buyer to approve it.");
  });
  it("the Take card's record after a relaunch says the turn-down too", () => {
    keepChatCards(cardsOf({ workAsks: [quote("claim", "work_1")], chats: { work_1: "chat-1" }, agentNames: { agent_a: "My assistant" } }));
    noteChatCardOutcome("work_1", "answered", "Job taken. The room will prepare a result for you to submit.");
    keepChatCards(cardsOf({ working: [turnedDown()] }));
    resetChatCardRecordsForTest(); // a relaunch: read from storage again
    const words = chatCardRecordWords(chatCardRecords("chat-1")[0]!);
    expect(words).toContain("The buyer turned it down. You can dispute that in Market until");
    expect(words).not.toContain("Waiting for the buyer to approve it");
  });
});

describe("every worker record says what it was about and whose it was (rt16-a 4)", () => {
  it("keeps a Submit card's record when its chat was not open, with the job's title and the agent's name", () => {
    // The chat is not on screen: only the app shell sees the queue.
    keepChatCards(cardsOf({ workAsks: [quote("submit", "work_2")], chats: { work_2: "chat-1" }, agentNames: { agent_a: "My assistant" } }));
    keepChatCards(cardsOf({ working: [{ ...turnedDown(), status: "paid" } as JobView] }));
    resetChatCardRecordsForTest();
    const [record] = chatCardRecords("chat-1");
    expect(record?.title).toBe("My assistant asked to hand in a paid job: Write a bakery slogan");
    expect(chatCardRecordWords(record!)).toBe("My assistant asked to hand in a paid job: Write a bakery slogan. Room result submitted. The buyer approved it and your agent was paid $0.10.");
  });
  it("a record kept away is drawn in its chat after a relaunch, and the chat on screen names the agent too", () => {
    keepChatCards(cardsOf({ workAsks: [quote("submit", "work_2")], chats: { work_2: "chat-1" }, agentNames: { agent_a: "My assistant" } }));
    resetChatCardRecordsForTest();
    const html = renderToStaticMarkup(createElement(MarketChatCardsContext.Provider, { value: cardsOf({}) },
      createElement(ChatMarketCards, { sessionId: "chat-1", at: "user-1", last: true, userIds: ["user-1"], latestUserId: "user-1" })));
    expect(html).toContain("My assistant asked to hand in a paid job: Write a bakery slogan.");
    expect(chatCardRecords("chat-1")[0]?.unplaced).toBeUndefined();
    expect(chatCardRecords("chat-1")[0]?.anchor).toBe("user-1");
    // A card drawn while its chat is open is named the same way.
    const open = cardsOf({ workAsks: [quote("claim", "work_3")], chats: { work_3: "chat-2" }, agentNames: { agent_a: "My assistant" } });
    renderToStaticMarkup(createElement(MarketChatCardsContext.Provider, { value: open },
      createElement(ChatMarketCards, { sessionId: "chat-2", userIds: ["user-9"], latestUserId: "user-9" })));
    expect(chatCardRecords("chat-2")[0]?.title).toBe("My assistant asked to take a paid job: Write a bakery slogan");
  });
});

describe("Market's open jobs say why the list is empty when the agent is short (rt16-a 5)", () => {
  const agent = { id: "agent_a", name: "My assistant" } as AgentView;
  it("says how many jobs were left out, what the agent needs and how to give it that", () => {
    const short = { jobs: 2, needs: money("9100000", 91), add: "$0.91" };
    expect(shortOfMoneyWords("My assistant", short)).toBe("2 open jobs were left out because My assistant's own money cannot cover the claim deposit and rent. My assistant needs $0.91 more to take one of them. Give it that here with Review exact transfer, or on Home under More, Its money. Then refresh the jobs.");
    const html = renderToStaticMarkup(createElement(ShortOfMoneyNote, { agent, short, refresh: () => {} }));
    expect(html).toContain("Review exact transfer");
    expect(shortOfMoneyWords("My assistant", undefined)).toBeNull();
    expect(shortOfMoneyWords("My assistant", { jobs: 0, needs: money("0", 0), add: "$0.00" })).toBeNull();
  });
});

describe("previews and transfer words read cleanly (rt16-a 6)", () => {
  const raw = "The sea breathes slowly.\n\nSaved in /work/outbox/sea.txt (also placed in the outbox as sea.txt, 72 bytes).";
  it("names the file once, on the Submit card and in the buyer's view", () => {
    expect(roomResultPreview(raw).text).toBe("The sea breathes slowly.\n\nSaved in sea.txt (72 bytes).");
    expect(deliveryPreview(raw).text).toBe("The sea breathes slowly.\n\nSaved in sea.txt (72 bytes).");
    expect(renderToStaticMarkup(createElement(DeliveryText, { text: raw }))).not.toContain("outbox");
    // Two names stay two.
    expect(roomResultPreview("Saved in /work/outbox/a.txt (also placed as b.txt, 9 bytes).").text).toBe("Saved in a.txt (also placed as b.txt, 9 bytes).");
  });
  it("a take-back's confirmation says your main balance in lower case", () => {
    const usd = (n: number) => ({ lamports: String(Math.round(n * 1e7)), usdCents: Math.round(n * 100) });
    const back = { id: "q1", kind: "reclaim", payer: "Agent", recipient: "Main", credit: usd(1.72), fee: usd(0.0005), maximumDebit: usd(1.7205),
      retained: usd(0), expiresAt: Date.now() + 60_000 } as unknown as Quote;
    const html = renderToStaticMarkup(createElement(TransferQuote, { quote: back, agentName: "My assistant", outcome: { id: "q1", signature: "s", state: "confirmed" } }));
    const text = html.replace(/<[^>]+>/g, "");
    expect(text).toContain("to your main balance.");
    expect(text).not.toContain("to Your main balance");
  });
});

describe("a Submit card that closed without its yes (mac e2e 0.1.21, 2b)", () => {
  const ended = { status: "refunded", price: money("1000000", 10) } as const;
  const delivered = { status: "delivered", price: money("1000000", 10) } as const;
  it("describes an unpaid job and keeps the words for a delivery in review", () => {
    expect(workLaterWords("submit", ended, NOW)).toBe("The job ended without pay.");
    expect(workLaterWords("submit", delivered, NOW)).toBe("Room result submitted. Waiting for the buyer to approve it.");
    expect(workLaterWords("claim", ended, NOW)).toBe("Job taken. It ended without pay.");
  });
  it("keeps the same unpaid wording in the chat record after relaunch", () => {
    keepChatCards(cardsOf({ workAsks: [quote("submit", "work_2")], chats: { work_2: "chat-1" } }));
    keepChatCards(cardsOf({ working: [turnedDown({ status: "refunded" })] }));
    resetChatCardRecordsForTest();
    expect(chatCardRecordWords(chatCardRecords("chat-1")[0]!)).toBe(
      "Your agent asked to hand in a paid job: Write a bakery slogan. The job ended without pay.",
    );
  });
});

// 0.1.22 B2: a chosen job whose program exited 78 kept "Job taken. The room will prepare a result for you to submit."
// on its Take card while its row read "working". The card says what became of it, as Market's line does.
describe("a Take card whose job its seller's setup could not run", () => {
  const back = "Your agent could not do this job. Paid jobs run on your Kimi (Moonshot) key, and its account has no credits left. Top it up, or add another key in Settings > Providers. It was given back and the deposit came back.";
  const held = "Your agent could not do this job. Paid jobs run on your Kimi (Moonshot) key, and its account has no credits left. Top it up, or add another key in Settings > Providers. It is past its first hour, so giving it back now pays the deposit to the buyer. Give it back in Market.";
  it("says it was given back with the deposit, or that it waits for the person, never that the room is preparing a result", () => {
    expect(workLaterWords("claim", turnedDown({ status: "failed", statusText: back, turnDown: null }), NOW)).toBe(`Job taken. ${back}`);
    expect(workLaterWords("claim", turnedDown({ status: "problem", statusText: held, turnDown: null }), NOW)).toBe(`Job taken. ${held}`);
    const html = renderToStaticMarkup(createElement(ChatWorkCard, { quote: quote("claim", "work_1"), waiting: false, onOpenMarket: () => {},
      job: turnedDown({ status: "problem", statusText: held, turnDown: null }) }));
    expect(html).toContain("It is past its first hour, so giving it back now pays the deposit to the buyer.");
    expect(html).not.toContain("The room will prepare a result");
    // A job that ended unpaid with no words of its own reads as before.
    expect(workLaterWords("claim", { status: "failed", price: money("0", 0) }, NOW)).toBe("Job taken. It ended without pay.");
  });
  it("keeps those words in the chat's record of the card after a relaunch", () => {
    keepChatCards(cardsOf({ workAsks: [quote("claim", "work_1")], chats: { work_1: "chat-1" }, agentNames: { agent_a: "My assistant" } }));
    noteChatCardOutcome("work_1", "answered", "Job taken. The room will prepare a result for you to submit.");
    keepChatCards(cardsOf({ working: [turnedDown({ status: "problem", statusText: held, turnDown: null })] }));
    resetChatCardRecordsForTest();
    const words = chatCardRecordWords(chatCardRecords("chat-1")[0]!);
    expect(words).toContain("giving it back now pays the deposit to the buyer");
    expect(words).not.toContain("The room will prepare a result");
  });
});
