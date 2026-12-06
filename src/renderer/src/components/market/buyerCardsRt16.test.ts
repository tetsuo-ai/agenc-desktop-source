import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ApprovalView, JobView } from "../../../../vendor/agenc-wallet/types.js";
import { outputAgreementCriterion } from "../../../../vendor/agenc-wallet/job-exchange.js";
import type { ReviewQuote, ReviewRecord } from "../../../../vendor/agenc-wallet/reviews.js";
import { ChatApprovalCard, keepChatCards, type MarketChatCards } from "./ChatMarketCard.js";
import {
  chatCardRecords, chatCardRecordWords, noteBuyerCardJob, noteChatCard, noteChatCardOutcome, resetBuyerCardJobsForTest, resetChatCardRecordsForTest,
} from "./chatCardRecords.js";
import { buyerLaterWords } from "./buyerLaterWords.js";
import { ReviewTerms } from "./JobReview.js";
import { sellerTurnDownView } from "./sellerTurnDown.js";
import { statusLabel } from "./MarketJobs.js";
import { jobStatusText } from "./turnDown.js";
import { defaultHirePayer, hireButtonLabel, hirePayerOptions } from "./hireFormWords.js";
import { netChangeRows } from "./netChanges.js";
import { JobQuoteDetails } from "./parts.js";

vi.mock("../../market.js", async (load) => ({ ...(await load<typeof import("../../market.js")>()), marketCall: vi.fn(async () => { throw new Error("no wallet"); }) }));

const money = (lamports: string, usdCents: number | null) => ({ lamports, usdCents });

/** A store that outlives the module's memory, as localStorage outlives a relaunch. */
function fakeStorage(): Storage {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, removeItem: (k: string) => { map.delete(k); },
    clear: () => map.clear(), key: () => null, get length() { return map.size; } } as Storage;
}

const bought = (id: string, status: JobView["status"], extra: Partial<JobView> = {}): JobView => ({
  id, role: "buying", kind: "hire", agentId: "agent_cc", title: "Sea haiku", request: "One haiku about a lighthouse.", status,
  price: money("2000000", 20), result: null, turnDown: null, ...extra,
} as unknown as JobView);

const approval = (id: string, jobId: string, service: boolean): ApprovalView => ({
  id, jobId, agentId: "agent_cc", agentName: service ? "Claude Code" : "Codex", kind: service ? "hire" : "request",
  service: service ? { name: "Sea haiku" } : null, request: "One haiku about a lighthouse.", price: money("2000000", 20),
  deposits: money("14000000", 140), fees: money("2600000", 26), fromMain: money("17300000", 173),
  createdAt: 1, expiresAt: Date.now() + 60_000, terms: { deadline: 0 },
} as unknown as ApprovalView);

const cardsWith = (buying: JobView[], approvals: ApprovalView[] = []): MarketChatCards => ({
  approvals, offerAsks: [], workAsks: [], chats: {}, working: [], buying,
  decide: async () => {}, decideOffer: async () => {}, openMarket: () => {},
} as MarketChatCards);

beforeEach(() => {
  vi.stubGlobal("localStorage", fakeStorage());
  resetChatCardRecordsForTest();
  resetBuyerCardJobsForTest();
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("hire and post cards follow their jobs (rt16-b bug 4)", () => {
  it("says what became of a hire: paid with the amount, turned down, disputed, refunded", () => {
    expect(buyerLaterWords(bought("j", "paid"))).toBe("Hired. Sea haiku delivered it, and you paid $0.20.");
    expect(buyerLaterWords(bought("j", "in_review", { turnDown: { disputed: false } as JobView["turnDown"], result: {} as JobView["result"] })))
      .toBe("Hired. You turned it down. Sea haiku can still dispute it.");
    expect(buyerLaterWords(bought("j", "in_review", { turnDown: { disputed: true } as JobView["turnDown"] })))
      .toBe("Hired. You turned it down and Sea haiku disputed it. The marketplace's reviewers decide.");
    expect(buyerLaterWords(bought("j", "refunded", { result: {} as JobView["result"] }))).toBe("Hired. You turned it down, and the price came back to you.");
    expect(buyerLaterWords(bought("j", "working"))).toBe("Hired. Sea haiku is working on it.");
    expect(buyerLaterWords(bought("j", "delivered"))).toBe("Hired. Sea haiku delivered it. Waiting for you to approve it.");
  });

  it("says what became of a post: taken, delivered, paid", () => {
    const post = (status: JobView["status"]) => bought("p", status, { kind: "request", title: "Write one short sentence about the sea", price: money("1000000", 10) });
    expect(buyerLaterWords(post("waiting"))).toBeNull();
    expect(buyerLaterWords(post("working"))).toBe("Posted. Someone took it and is working on it.");
    expect(buyerLaterWords(post("paid"))).toBe("Posted. It was taken and delivered, and you paid $0.10.");
  });

  it("the card itself reads the job's end, not 'has the job'", () => {
    const html = renderToStaticMarkup(createElement(ChatApprovalCard, { approval: approval("appr_1", "job_1", true), waiting: false,
      job: bought("job_1", "paid"), onDecide: async () => {}, onOpenMarket: () => {} }));
    expect(html).toContain("Sea haiku delivered it, and you paid $0.20.");
    expect(html).not.toContain("no longer waiting");
    const post = renderToStaticMarkup(createElement(ChatApprovalCard, { approval: approval("appr_2", "job_2", false), waiting: false,
      job: bought("job_2", "paid", { kind: "request", price: money("1000000", 10) }), onDecide: async () => {}, onOpenMarket: () => {} }));
    expect(post).toContain("Posted. It was taken and delivered, and you paid $0.10.");
  });

  it.each([
    ["changes_requested", "Asked for changes: welcome.txt is missing."],
    ["delivered", "Missing required file in a contest entry: welcome.txt. Contest shares can be collected in 2 days."],
  ] as const)("shows required-file notices in chat and Market for %s", (status, notice) => {
    const job = bought("job_1", status, { requiredFileNotice: notice, statusText: notice });
    const html = renderToStaticMarkup(createElement(ChatApprovalCard, {
      approval: approval("appr_1", "job_1", true), waiting: false, job,
      onDecide: async () => {}, onOpenMarket: () => {},
    }));
    expect(html).toContain(notice);
    expect(jobStatusText(job)).toBe(notice);
  });

  it("discloses timeout payouts and the possible change fee before a buyer approves", () => {
    const base = {
      ...approval("appr_1", "job_1", false),
      acceptance: [outputAgreementCriterion({ requiredFiles: ["welcome.txt"], allowTextOnly: false })],
      terms: { deadline: 2_000_000_000, reviewWindowSecs: 86_400, eligibility: null, listingDurationSecs: null },
    };
    const views = (quote: ApprovalView) => [
      renderToStaticMarkup(createElement(ChatApprovalCard, {
        approval: quote, waiting: true, onDecide: async () => {}, onOpenMarket: () => {},
      })),
      renderToStaticMarkup(createElement(JobQuoteDetails, { approval: quote })),
    ];
    for (const html of views(base)) {
      expect(html).toContain("The wallet may pay a network fee to ask for changes.");
      expect(html).toContain("Payment can still go through after the review window if required files are missing.");
    }
    const contest = { maxEntries: 3, entryDepositLamports: "10000000", releaseAt: 2_000_172_800 };
    for (const html of views({ ...base, terms: { ...base.terms, contest } })) {
      expect(html).toContain("Contest shares can still be collected if required files are missing.");
      expect(html).not.toContain("The wallet may pay a network fee to ask for changes.");
    }
    for (const html of views({ ...base, acceptance: [] })) {
      expect(html).not.toContain("if required files are missing");
    }
  });

  it("the records of two hires and a post say what became of each job, also after a relaunch", () => {
    const hires = [approval("appr_1", "job_1", true), approval("appr_2", "job_2", true), approval("appr_3", "job_3", false)];
    for (const one of hires) {
      noteChatCard("chat-cc", { id: one.id, title: `${one.agentName} asked to ${one.service ? "hire Sea haiku" : "post a request"} for $0.20` }, null);
      noteChatCardOutcome(one.id, "answered", one.service ? "Hired. Sea haiku has the job." : "Posted. Anyone can take it now.");
    }
    keepChatCards(cardsWith([], hires));
    // A relaunch: the queue is empty, the module forgot, and only storage remains.
    resetChatCardRecordsForTest();
    resetBuyerCardJobsForTest();
    keepChatCards(cardsWith([
      bought("job_1", "paid"),
      bought("job_2", "in_review", { turnDown: { disputed: true } as JobView["turnDown"] }),
      bought("job_3", "paid", { kind: "request", price: money("1000000", 10) }),
    ]));
    const words = chatCardRecords("chat-cc").map((record) => chatCardRecordWords(record));
    expect(words[0]).toContain("Sea haiku delivered it, and you paid $0.20.");
    expect(words[1]).toContain("You turned it down and Sea haiku disputed it.");
    expect(words[2]).toContain("Posted. It was taken and delivered, and you paid $0.10.");
    expect(words.join(" ")).not.toMatch(/has the job|Anyone can take it now/u);
  });

  it("a declined card keeps its no", () => {
    noteChatCard("chat-cc", { id: "appr_9", title: "Claude Code asked to hire Sea haiku" }, null);
    noteBuyerCardJob("appr_9", "job_9");
    noteChatCardOutcome("appr_9", "declined", "You said no. Nothing was paid.");
    keepChatCards(cardsWith([bought("job_9", "declined")]));
    expect(chatCardRecordWords(chatCardRecords("chat-cc")[0]!)).toContain("You said no. Nothing was paid.");
  });
});

const reviewQuote = (payer: string): ReviewQuote => ({
  id: "q", actions: ["reject"], fee: money("5000", 0), bond: money("10000000", 100), disputeRent: money("2200000", 22),
  rejectionRent: money("1800000", 18), rejectionTotal: money("1800000", 18), disputeTotal: money("12200000", 122), payer, reviewEndsAt: Date.now() + 3_600_000,
} as unknown as ReviewQuote);
const payers = [
  { address: "Main1", agentId: null, name: "Your main balance", balance: money("100", 1), balanceKnown: true },
  { address: "Agent1", agentId: "agent_a", name: "My assistant", balance: money("100", 1), balanceKnown: true },
];

describe("the turn-down form names the balance that pays (rt16-b bug 1)", () => {
  it("names the main balance beside the total", () => {
    const html = renderToStaticMarkup(createElement(ReviewTerms, { action: "reject", quote: reviewQuote("Main1"), job: bought("j", "delivered"), payers }));
    expect(html).toContain("Total needed now");
    expect(html).toContain("<dt>Paid from</dt><dd>Your main balance</dd>");
  });
  it("names an agent's own money as the dispute form does", () => {
    const html = renderToStaticMarkup(createElement(ReviewTerms, { action: "dispute", quote: reviewQuote("Agent1"), job: bought("j", "in_review"), payers }));
    expect(html).toContain("<dt>Paid from</dt><dd>My assistant&#x27;s own money</dd>");
  });
});

describe("the seller's row reads a turn-down as soon as it shows the reason (rt16-b bug 2)", () => {
  const now = Date.now();
  const seller = { id: "earn_a_T", role: "working", kind: "hire", status: "delivered", statusText: "Delivered. Waiting for the buyer to approve it.",
    turnDown: null, canDispute: false, price: money("2000000", 20), result: null } as unknown as JobView;
  const record = { entries: [{ action: "reject", at: now - 1000, deadline: now + 72 * 3_600_000, bond: null }],
    quote: { actions: ["dispute"], bond: money("10000000", 100) } } as unknown as ReviewRecord;
  it("the row says turned down and offers the dispute, not waiting for approval", () => {
    const seen = sellerTurnDownView(seller, record, now);
    expect(jobStatusText(seen)).toMatch(/^The buyer turned this down\. You can dispute that for a bond of \$1\.00\./u);
    expect(jobStatusText(seen)).not.toContain("Waiting for the buyer");
    expect(seen.canDispute).toBe(true);
    expect(statusLabel(seen, now)).not.toBe(statusLabel(seller, now));
  });
  it("leaves a job alone when the record holds no turn-down", () => {
    expect(sellerTurnDownView(seller, { ...record, entries: [] } as ReviewRecord, now)).toBe(seller);
  });
});

describe("the Hire tab names what leaves and never picks an agent for the person (rt16-b 5)", () => {
  const quote = { price: money("2000000", 20), deposits: money("15300000", 153), total: money("17300000", 173) } as unknown as ApprovalView;
  it("the button names what moves now", () => {
    expect(hireButtonLabel(quote, false)).toBe("Hire for $1.73 in all");
    expect(hireButtonLabel(quote, false)).not.toBe("Hire for $0.20");
  });
  it("starts with the chats' agent, or asks when that agent sells the service", () => {
    const agents = [{ id: "agent_cc", name: "Claude Code" }, { id: "agent_codex", name: "Codex" }];
    expect(defaultHirePayer(agents, "agent_cc")).toBe("agent_cc");
    expect(defaultHirePayer(agents, "agent_mine")).toBe("");
    expect(hirePayerOptions(agents, "")[0]).toEqual({ value: "", label: "Choose an agent" });
  });
});

describe("the Submit card's Details name each party once (rt16-b 5)", () => {
  it("adds up the job's two accounts into one row", () => {
    const rows = netChangeRows([
      { account: "Escrow1", net: money("2800000", 28) }, { account: "Claim1", net: money("-5000000", -50) }, { account: "W", net: money("1000", 0) },
    ], (address) => address === "W" ? "Your agent" : "Job account");
    expect(rows.map((row) => row.name)).toEqual(["Job account", "Your agent"]);
    expect(rows[0]).toEqual({ name: "Job account", accounts: ["Escrow1", "Claim1"], net: { lamports: "-2200000", usdCents: -22 } });
  });
});

describe("the forms draw it (rt16-b 5)", () => {
  it("the Submit card's Details say Net change for Job account once", async () => {
    const { WorkApproval } = await import("./MarketWorkerJobs.js");
    const job = { task: "Task1", title: "One sentence", request: "x", criteria: [], reward: money("1000000", 10), payout: money("900000", 9),
      deposit: money("5000000", 50), rent: money("0", 0), recordRent: money("0", 0), futureRent: money("0", 0), feeReserve: money("0", 0), networkFee: money("5000", 0),
      buyer: "B", worker: "W", treasury: "T", deadline: 2_000_000_000, reviewSeconds: 86_400, preview: "The sea.", resultBytes: 8, resultHash: null, canSubmit: true } ;
    const quote = { id: "q", agentId: "agent_a", action: "submit", job, expiresAt: Date.now() + 60_000, charge: money("0", 0), dailyRemaining: money("0", 0),
      flows: [], balances: [{ account: "Escrow1", net: money("2800000", 28) }, { account: "Claim1", net: money("-5000000", -50) }] };
    const html = renderToStaticMarkup(createElement(WorkApproval, { quote: quote as never, name: "My assistant", refresh: () => {}, onNotice: () => {} }));
    expect(html.split("Net change for Job account").length - 1).toBe(1);
  });
  it("the Hire tab asks which agent hires when the chats' agent sells the service", async () => {
    vi.stubGlobal("window", { agenc: {} });
    const { HireForm } = await import("./MarketHire.js");
    const service = { listing: "L1", provider: "P1", version: "3", name: "Bay haiku", summary: null, description: null, category: null, rating: null, ratingCount: 0,
      jobsDone: 0, inputs: [], outputs: [], terms: [], tags: [], details: "ready", price: money("2000000", 20), record: "unavailable", deliverySecs: 3600 };
    const html = renderToStaticMarkup(createElement(HireForm, { service: service as never, payers: [{ id: "agent_cc", name: "Claude Code", address: "A" } as never],
      chatAgentId: "agent_mine", confirm: async () => ({}) as JobView, onHired: () => {}, onCancel: () => {}, onListing: () => {}, onProvider: () => {}, refresh: () => {} }));
    expect(html).toContain("Hire for");
    expect(html).toContain("Choose an agent");
  });
});
