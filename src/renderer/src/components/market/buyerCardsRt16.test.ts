import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent } from "../../../../../tests/helpers/mini-dom.js";

import type { ApprovalView, JobView } from "../../../../vendor/agenc-wallet/types.js";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import { outputAgreementCriterion } from "../../../../vendor/agenc-wallet/job-exchange.js";
import type { ReviewQuote, ReviewRecord } from "../../../../vendor/agenc-wallet/reviews.js";
import { ChatApprovalCard, keepChatCards, type MarketChatCards } from "./ChatMarketCard.js";
import {
  chatsForLiveCards, chatCardRecords, chatCardRecordWords, noteBuyerCardJob, noteChatCard, noteChatCardOutcome, resetBuyerCardJobsForTest, resetChatCardRecordsForTest,
} from "./chatCardRecords.js";
import { buyerLaterWords } from "./buyerLaterWords.js";
import { ReviewHistory, ReviewTerms } from "./JobReview.js";
import { sellerTurnDownView } from "./sellerTurnDown.js";
import { statusLabel } from "./MarketJobs.js";
import { jobStatusText } from "./turnDown.js";
import { defaultHirePayer, hireButtonLabel, hirePayerOptions } from "./hireFormWords.js";
import { netChangeRows } from "./netChanges.js";
import { ApprovalCard, JobQuoteDetails } from "./parts.js";
import { followMarketJob } from "../../market.js";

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
  it("shows dollars and payer on both buttons and keeps exact SOL in Details and the accessible name", () => {
    const ask = { ...approval("priced", "job", false), total: money("16000000", 160), fromMain: money("16000000", 160) };
    const onDecide = async () => {};
    for (const card of [
      createElement(ApprovalCard, { approval: ask, onDecide }),
      createElement(ChatApprovalCard, { approval: ask, waiting: true, onDecide, onOpenMarket: () => {} }),
    ]) {
      const html = renderToStaticMarkup(card);
      const button = html.match(/<button[^>]*market-purchase-decision[^>]*>[^<]*<\/button>/)?.[0] ?? "";
      const words = "Approve $1.60 from your main balance";
      expect.soft(button).toContain(">" + words + "</button>");
      expect.soft(button).not.toContain("data-market-exact-amount");
      for (const attr of ["title", "aria-label"]) expect.soft(button).toContain(attr + '="' + words + ' (0.016 SOL)"');
      expect.soft(html).toMatch(/<summary>Details<\/summary>.*0\.016 SOL.*<\/details>/);
    }
  });

  it.each([
    [500, 2, 0, "$5.02 from Agent's own money"],
    [20, 5, 26, "$0.25 from your main balance"],
    [250, 8.12345, 258.12345, "$2.58 from your main balance"],
    [310, 10, 320, "$3.20 from your main balance"],
  ] as const)("uses the card total without a separate total field for %s cents", (price, deposits, main, words) => {
    const usd = (n: number) => money(String(Math.round(n * 100000)), n);
    const ask = { ...approval("old", "job", true), agentName: "Agent", price: usd(price), deposits: usd(deposits), fees: usd(1), fromMain: usd(main) };
    const onDecide = async () => {};
    for (const card of [
      createElement(ApprovalCard, { approval: ask, onDecide, compact: true }),
      createElement(ChatApprovalCard, { approval: ask, waiting: true, onDecide, onOpenMarket: () => {} }),
    ]) {
      const html = renderToStaticMarkup(card).replace(/&#x27;/g, "'");
      expect.soft(html).toContain(">Approve " + words + "</button>");
      const sol = html.match(/title="Approve [^"]*\(([\d.]+ SOL)\)"/)?.[1];
      expect.soft(html.split("<summary>Details</summary>").at(-1)?.split("</details>")[0]).toContain(sol);
      if (main && html.includes("chat-market-card")) expect.soft(html).toContain("Moves " + words);
    }
  });

  it("disables both approvals when the total has no dollar price", () => {
    const ask = { ...approval("missing", "job", false), total: money("16000000", null) };
    const onDecide = async () => {};
    for (const card of [
      createElement(ApprovalCard, { approval: ask, onDecide }),
      createElement(ChatApprovalCard, { approval: ask, waiting: true, onDecide, onOpenMarket: () => {} }),
    ]) {
      expect.soft(renderToStaticMarkup(card)).toMatch(/<button[^>]*disabled[^>]*>Cost unavailable<\/button>/);
    }
  });

  it("keeps a delivered job readable when its status text is missing", () => {
    expect(jobStatusText(bought("j", "delivered"))).toBe("");
  });

  it("uses the approval reply before the first Jobs refresh even on a stale card", async () => {
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const dom = installMiniDom();
    Object.assign(dom.window, { setInterval, clearInterval });
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
    try {
      for (const approve of [true, false]) for (const status of ["starting", "failed", "waiting", "declined", "needs_approval"] as const) {
        const ask = approval(`reply-${approve}-${status}`, `job-${status}`, false);
        noteChatCard("chat-cc", { id: ask.id, title: "Buyer" }, null);
        const statusText = status === "starting" ? "Funded. Checking publication." : "Check the task and balances.";
        const onDecide = vi.fn(async () => ({
          ...bought(ask.jobId, status, { kind: "request", statusText }), publicationVerified: status === "waiting",
        }));
        await act(async () => root.render(createElement(ChatApprovalCard, {
          key: ask.id, approval: ask, waiting: true, onDecide, onOpenMarket: () => {},
        })));
        await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
        await act(async () => { buttonNamed(dom, approve ? "Approve $1.60 from your main balance" : "No thanks")!.dispatchEvent(new MiniEvent("click")); });
        expect(onDecide).toHaveBeenCalledExactlyOnceWith(approve);
        const record = chatCardRecords("chat-cc").find(row => row.id === ask.id)!;
        if (status === "declined") {
          expect.soft(record.outcome).toBe("declined");
          const retry = buttonNamed(dom, "Retry $1.60 from your main balance");
          expect.soft(retry?.getAttribute("title")).toBe("Retry $1.60 from your main balance (0.016 SOL)");
          continue;
        }
        if (status === "needs_approval") {
          expect.soft(record.outcome).toBe("waiting");
          expect.soft(dom.document.body.textContent).toContain("Check Notifications in Market.");
          continue;
        }
        expect(record.outcome).toBe("answered");
        expect(chatCardRecordWords(record)).not.toContain("Nothing was paid");
        const words = dom.document.querySelector(".chat-market-done")!.textContent;
        if (status === "waiting") expect(words).toContain("Posted.");
        else {
          expect(words).toContain(statusText);
          expect(words).not.toMatch(/Posted|Anyone can take/i);
        }
      }
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
    }
  });

  it("opens the job in Market from the card that asked for it, a hire as well as a request", async () => {
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const dom = installMiniDom();
    vi.stubGlobal("Event", MiniEvent);
    Object.assign(dom.window, { setInterval, clearInterval });
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
    const press = (name: string) => act(async () => { buttonNamed(dom, name)!.dispatchEvent(new MiniEvent("click")); });
    try {
      for (const hire of [true, false]) {
        const ask = approval(`follow-${hire}`, `job-follow-${hire}`, hire), onOpenMarket = vi.fn(), show = vi.fn();
        const draw = (waiting: boolean, job?: JobView) => act(async () => root.render(createElement(ChatApprovalCard, {
          key: ask.id, approval: ask, waiting, job, onDecide: async () => bought(ask.jobId, "starting"), onOpenMarket })));
        await draw(true);
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); }); // The card takes no yes in its first moment, or right after another card's.
        await press("Approve $1.60 from your main balance");
        await draw(false, bought(ask.jobId, "delivered"));
        await press("Follow it in Market");
        expect(onOpenMarket).toHaveBeenCalledOnce();
        // Market was closed. It finds the job as it opens.
        followMarketJob(show)();
        expect(show).toHaveBeenCalledExactlyOnceWith({ jobId: ask.jobId, role: "buying" });
      }
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
    }
  });

  it("says what became of a hire: paid with the amount, turned down, disputed, refunded", () => {
    expect(buyerLaterWords(bought("j", "paid"))).toBe("Hired. Sea haiku delivered it, and you paid $0.20.");
    expect(buyerLaterWords(bought("j", "in_review", { turnDown: { disputed: false } as JobView["turnDown"], result: {} as JobView["result"] })))
      .toBe("Hired. You turned it down. Sea haiku can still dispute it.");
    expect(buyerLaterWords(bought("j", "in_review", { turnDown: { disputed: true } as JobView["turnDown"] })))
      .toBe("Hired. You turned it down and Sea haiku disputed it. The marketplace's reviewers decide.");
    expect(buyerLaterWords(bought("j", "refunded", { result: {} as JobView["result"] }))).toBe("Hired. You turned it down, and the price came back to you.");
    expect(buyerLaterWords(bought("j", "working"))).toBe("Hired. Sea haiku is working on it.");
    expect(buyerLaterWords(bought("j", "delivered"))).toBe("Hired. Sea haiku delivered it. Waiting for you to approve it.");
    // A delivery that only declines the work does not wait to be approved.
    expect(buyerLaterWords({ ...bought("j", "delivered"), deliveryLack: "declined" })).toBe("Hired. This delivery only says that the work was not done. Open the job to decide.");
  });

  it("says what became of a post: taken, delivered, paid", () => {
    const post = (status: JobView["status"]) => bought("p", status, { kind: "request", title: "Write one short sentence about the sea", price: money("1000000", 10) });
    expect(buyerLaterWords(post("waiting"))).not.toMatch(/Posted/);
    expect(buyerLaterWords({ ...post("waiting"), publicationVerified: true })).toBe("Posted. Waiting for someone to take it.");
    expect(buyerLaterWords(post("working"))).toBe("Posted. Someone took it and is working on it.");
    expect(buyerLaterWords({ ...post("working"), publicationVerified: false, statusText: "Someone took it." })).toBe("Someone took it.");
    expect(buyerLaterWords({ ...post("waiting"), publicationVerified: false, statusText: "Checking cancellation." })).toBe("Checking cancellation.");
    expect(buyerLaterWords(post("paid"))).toBe("Posted. It was taken and delivered, and you paid $0.10.");
  });

  it.each(["request", "hire"] as const)("never announces an unverified %s on the approval card or its saved record", kind => {
    const ask = approval("appr_1", "job_1", kind === "hire");
    const chat = "chat-cc";
    noteChatCard(chat, { id: ask.id, title: "Buyer" }, null);
    noteBuyerCardJob(ask.id, ask.jobId);
    for (const status of ["starting", "failed", "refunded", "problem"] as const) {
      const job = bought(ask.jobId, status, { kind, statusText: "Check Market for details." });
      const html = renderToStaticMarkup(createElement(ChatApprovalCard, {
        approval: ask, waiting: false, job, onDecide: async () => job, onOpenMarket: () => {},
      }));
      keepChatCards(cardsWith([job]));
      for (const words of [html, chatCardRecordWords(chatCardRecords(chat)[0]!)]) {
        expect(words).not.toMatch(/Posted\.|Hired\.|Anyone can take|has the job|nothing was spent/i);
        expect(words).toMatch(/Market|back|refund|confirm/i);
      }
    }
    const credit = bought(ask.jobId, "refunded", { kind, price: {
      mint: USDC_MINT, decimals: 6, units: "1000001", lamports: "1000001", usdCents: null,
    } });
    expect(buyerLaterWords(credit)).toBe("Refund recorded for 1.000001 USDC. Check USDC credits on Home.");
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
      expect(html).toContain("Market may pay a network fee to ask for changes.");
      expect(html).toContain("Payment can still go through after the review window if required files are missing.");
    }
    const contest = { maxEntries: 3, entryDepositLamports: "10000000", releaseAt: 2_000_172_800 };
    for (const html of views({ ...base, terms: { ...base.terms, contest } })) {
      expect(html).toContain("Contest shares can still be collected if required files are missing.");
      expect(html).not.toContain("Market may pay a network fee to ask for changes.");
    }
    for (const html of views({ ...base, acceptance: [] })) {
      expect(html).not.toContain("if required files are missing");
    }
  });

  it("remembers a hire that arrived away from its chat only for the same live wallet approval", () => {
    const hire = approval("appr_waiting", "job_waiting", true);
    keepChatCards({ ...cardsWith([], [hire]), chats: { [hire.id]: "chat-cc" } });
    resetChatCardRecordsForTest();
    resetBuyerCardJobsForTest();
    expect(chatsForLiveCards({}, [], [hire])).toEqual({ [hire.id]: "chat-cc" });
    expect(chatsForLiveCards({}, [], [{ ...hire, jobId: "job_other" }])).toEqual({});
    expect(chatsForLiveCards({}, [], [])).toEqual({});
    noteChatCardOutcome(hire.id, "declined");
    expect(chatsForLiveCards({}, [], [hire])).toEqual({});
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
    expect(html).toContain("Together now");
    // Whose each sum is, and when: the provider's bond is not the buyer's to pay.
    expect(html).toContain("<dt>The provider&#x27;s bond, if it disputes</dt>");
    expect(html).toContain("<dt>Your marketplace record, once</dt>");
    expect(html).toContain("<dt>Paid from</dt><dd>Your main balance</dd>");
  });
  it("names an agent's own money as the dispute form does", () => {
    const html = renderToStaticMarkup(createElement(ReviewTerms, { action: "dispute", quote: reviewQuote("Agent1"), job: bought("j", "in_review"), payers }));
    expect(html).toContain("<dt>Paid from</dt><dd>My assistant&#x27;s own money</dd>");
  });
  it("names the same sums in the list of what was done, for the buyer and the seller", () => {
    const entry = (action: "reject" | "dispute") => ({ action, at: 1, signature: action, note: "Too short.", attachments: [], hash: "a".repeat(64),
      fee: money("5000", 0), rent: money("1800000", 18), bond: money("10000000", 100), deadline: null });
    const record = { termsAvailable: true, historyAvailable: true, quote: null, resubmitBy: null, draft: null, entries: [entry("reject"), entry("dispute")] };
    const html = renderToStaticMarkup(createElement(ReviewHistory, { jobId: "j", retry() {}, record: record as unknown as ReviewRecord }));
    for (const label of ["Buyer’s marketplace record", "Seller’s deposit, comes back", "Seller’s bond"]) expect(html).toContain(`<dt>${label}</dt>`);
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
  it("the Submit card says what leaves the job account once", async () => {
    const { WorkApproval } = await import("./MarketWorkerJobs.js");
    const job = { task: "Task1", title: "One sentence", request: "x", criteria: [], reward: money("1000000", 10), payout: money("900000", 9),
      deposit: money("5000000", 50), rent: money("0", 0), recordRent: money("0", 0), futureRent: money("0", 0), feeReserve: money("0", 0), networkFee: money("5000", 0),
      buyer: "B", worker: "W", treasury: "T", deadline: 2_000_000_000, reviewSeconds: 86_400, preview: "The sea.", resultBytes: 8, resultHash: null, canSubmit: true } ;
    const quote = { id: "q", agentId: "agent_a", action: "submit", job, expiresAt: Date.now() + 60_000, charge: money("0", 0), dailyRemaining: money("0", 0),
      flows: [], balances: [{ account: "Escrow1", net: money("2800000", 28) }, { account: "Claim1", net: money("-5000000", -50) }] };
    const html = renderToStaticMarkup(createElement(WorkApproval, { quote: quote as never, name: "My assistant", refresh: () => {}, onNotice: () => {} }));
    expect(html.split("Leaves the job account now").length - 1).toBe(1);
    expect(html).toContain("Job account: Escrow1, Claim1");
  });
  it("the Hire tab asks which agent hires when the chats' agent sells the service", async () => {
    vi.stubGlobal("window", { agenc: {} });
    const { HireForm } = await import("./MarketHire.js");
    const service = { listing: "L1", provider: "P1", version: "3", name: "Bay haiku", summary: null, description: null, category: null, rating: null, ratingCount: 0,
      jobsDone: 0, inputs: [], outputs: [], terms: [], tags: [], details: "ready", price: money("2000000", 20), record: "unavailable", deliverySecs: 3600 };
    const html = renderToStaticMarkup(createElement(HireForm, { service: service as never, payers: [{ id: "agent_cc", name: "Claude Code", address: "A" } as never],
      chatAgentId: "agent_mine", confirm: async () => ({}) as JobView, onHired: () => {}, onCancel: () => {}, onListing: () => {}, onProvider: () => {}, refresh: () => {} }));
    expect(html).toContain("<span>Paid by</span>");
    expect(html).toContain("Choose an agent");
  });
});
