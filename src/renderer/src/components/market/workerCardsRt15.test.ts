import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { JobView, WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import { ChatWorkCard, shortWorkCard } from "./ChatWorkCards.js";
import { keepChatCards, type MarketChatCards } from "./ChatMarketCard.js";
import { chatCardRecords, chatCardRecordWords, noteChatCard, noteChatCardOutcome, resetChatCardRecordsForTest } from "./chatCardRecords.js";
import { RoomResultPreview } from "./MarketWorkerJobs.js";
import { inboxLine } from "./JobInbox.js";
import { TransferQuote } from "./TransferQuote.js";
import { heldRewardOnHand, needsHeldReward, resetHeldRewardsForTest } from "./heldReward.js";

vi.mock("../../market.js", async (load) => ({ ...(await load<typeof import("../../market.js")>()), marketCall: vi.fn(async () => { throw new Error("no wallet"); }) }));

const money = (lamports: string, usdCents: number) => ({ lamports, usdCents });
const job = {
  cleanup: false, brief: "", direct: false, selectionDeadline: null, buyer: "B", worker: "W", treasury: "T",
  futureRent: money("0", 0), task: "Task1", title: "Write one short sentence about the sea", request: "One sentence about the sea.",
  criteria: [], reward: money("1000000", 10), payout: money("900000", 9), deposit: money("5000000", 50),
  deadline: 2_000_000_000, reviewSeconds: 86_400, rent: money("2300000", 23), recordRent: money("1733000", 17),
  feeReserve: money("0", 0), modelBudgetCents: 10, networkFee: money("5000", 0.05), contest: false, depositReturns: true,
  releaseBy: null, releaseWindow: null, expiresAt: null, resultHash: "ab".repeat(32), resultBytes: 120,
  preview: "**Deliverable**\n\n---\n\nThe sea keeps its own time.\n\n(Also saved as `slogan.txt` in the outbox.)\n\nFiles with this delivery:\n- agenc://artifact/sha256/4b6c00",
  canSubmit: true, canRelease: false,
};
const quote = (action: "claim" | "submit", id: string, flows: WorkerQuote["flows"] = []): WorkerQuote => ({
  flows, balances: [], id, agentId: "agent_a", action, job, expiresAt: Date.now() + 300_000,
  charge: money("9000000", 90), dailyRemaining: money("100000000", 1000),
} as unknown as WorkerQuote);
const working = (status: JobView["status"], lamports = "1000000"): JobView =>
  ({ id: "earn_agent_a_Task1", role: "working", agentId: "agent_a", task: "Task1", status, price: money(lamports, lamports === "0" ? 0 : 10) } as unknown as JobView);

beforeEach(() => { resetChatCardRecordsForTest(); resetHeldRewardsForTest(); });

describe("the chat that took a job follows it to the end (rt15-a 4, rt15-c 4)", () => {
  it("a Take card answered elsewhere says the job was submitted and paid, not that the room will prepare it", () => {
    const html = renderToStaticMarkup(createElement(ChatWorkCard, { quote: quote("claim", "work_1"), waiting: false, onOpenMarket: () => {}, job: working("paid") }));
    expect(html).toContain("Job taken and submitted. The buyer approved it and your agent was paid $0.10.");
    expect(html).not.toContain("no longer waiting");
    const delivered = renderToStaticMarkup(createElement(ChatWorkCard, { quote: quote("submit", "work_2"), waiting: false, onOpenMarket: () => {}, job: working("delivered") }));
    expect(delivered).toContain("Room result submitted. Waiting for the buyer to approve it.");
  });

  it("the Take card's record says what became of the job, also when its chat is not on screen", () => {
    noteChatCard("chat-1", { id: "work_1", title: "Your agent asked to take a paid job", job: "earn_agent_a_Task1", action: "claim" }, null);
    noteChatCardOutcome("work_1", "answered", "Job taken. The room will prepare a result for you to submit.");
    const cards = { approvals: [], offerAsks: [], workAsks: [], chats: {}, working: [working("paid")],
      decide: async () => {}, decideOffer: async () => {}, openMarket: () => {} } as MarketChatCards;
    keepChatCards(cards);
    const words = chatCardRecordWords(chatCardRecords("chat-1")[0]!);
    expect(words).toContain("The buyer approved it and your agent was paid $0.10.");
    expect(words).not.toContain("The room will prepare");
  });
});

describe("the Submit card's preview in Waiting for you is plain (rt15-a 5, rt15-c 5)", () => {
  it("shows the words without markdown or the outbox, the address behind Details", () => {
    const html = renderToStaticMarkup(createElement(RoomResultPreview, { job }));
    const open = html.slice(0, html.indexOf("<details><summary>Details"));
    expect(open).toContain("The sea keeps its own time.");
    expect(open).not.toMatch(/`|---|\*\*|agenc:\/\/|in the outbox/);
    expect(html.slice(html.indexOf("<details><summary>Details"))).toContain("agenc://artifact/sha256/4b6c00");
  });
});

describe("the Take card's Details name the worker record once (rt15-c 3)", () => {
  it("does not add the quote's Worker record rent beside First worker record cost", () => {
    const card = shortWorkCard(quote("claim", "work_1", [{ label: "Worker record rent", from: "A", to: "B", amount: money("1733000", 17) }]));
    expect(card.details.filter((row) => /worker record/i.test(row.label))).toHaveLength(1);
  });
});

describe("a held job shows its reward while the room works (rt15-a 2)", () => {
  it("takes the reward from the job's own terms, not the wallet's $0.00", () => {
    expect(needsHeldReward(working("working", "0"))).toBe(true);
    // A held job its agent stopped on still holds its claim and its reward (0.1.22 B2).
    expect(needsHeldReward(working("problem", "0"))).toBe(true);
    expect(needsHeldReward(working("paid"))).toBe(false);
    expect(heldRewardOnHand(working("working", "0"), [quote("claim", "work_1")])).toEqual(money("1000000", 10));
  });
});

describe("Market's dates read alike (rt15-a 3)", () => {
  it("a Waiting row's due date has no year in this year", () => {
    const due = new Date(new Date().getFullYear(), 10, 29, 16, 40).getTime();
    const line = inboxLine({ event: "refund", dueAt: due, stage: "new" } as never).join(" · ");
    expect(line).toBe("Check refund · Due Nov 29, 4:40 PM");
  });
});

describe("an expired take-back quote (rt15-a minor)", () => {
  it("says it ran out, with no greyed Confirm", () => {
    const expired = { id: "t1", kind: "reclaim", credit: money("28500000", 285), fee: money("5000", 0.05), maximumDebit: money("28505000", 285),
      retained: money("0", 0), expiresAt: Date.now() - 1_000, payer: "P", recipient: "R" } as never;
    const html = renderToStaticMarkup(createElement(TransferQuote, { quote: expired, onConfirm: () => {}, agentName: "My assistant" }));
    expect(html).not.toContain("Confirm transfer");
    expect(html).toContain("This quote ran out at");
  });
});
