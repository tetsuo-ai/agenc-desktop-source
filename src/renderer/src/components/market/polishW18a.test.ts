// w18-polish-a: Market's forms and cards say the same amounts and the same words (real test 17).
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentView, ApprovalView, JobView, WorkerJobView, WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";

vi.mock("../../market.js", async (load) => ({ ...(await load<typeof import("../../market.js")>()), marketCall: vi.fn(async () => { throw new Error("no wallet"); }) }));
const asked: unknown[] = [];
vi.mock("./ConnectedJobPanels.js", async load => ({
  ...(await load<typeof import("./ConnectedJobPanels.js")>()),
  TransferDecision: (props: { request: unknown }) => { asked.push(props.request); return null; },
}));

const { shortOfMoneyWords, ShortOfMoneyNote, WorkApproval, MarketWorkerJobs } = await import("./MarketWorkerJobs.js");
const { keepOpenJobs, keptMarketPlace, keepMarketPlace, rereadForMoney, resetOpenJobsMemoryForTest } = await import("./openJobsMemory.js");
const { postButtonLabel } = await import("./hireFormWords.js");
const { JobQuoteDetails } = await import("./parts.js");
const { apartWords } = await import("./WaitingForYou.js");
const { turnDownLaterWords } = await import("./workLaterWords.js");
const { disputeNeed } = await import("./turnDown.js");
const { deliveryPreview } = await import("./deliveryPreview.js");

const money = (lamports: string, usdCents: number | null) => ({ lamports, usdCents });
const text = (html: string) => html.replace(/<\/(dt|dd)>/g, " | ").replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

beforeEach(() => { resetOpenJobsMemoryForTest(); asked.length = 0; });

describe("rt17-a 3: the shortfall note says the figure its transfer quote shows", () => {
  it("says $1.19 for 11,936,880 lamports at $100 a SOL, not the rounded-up $1.20", () => {
    const short = { jobs: 1, needs: money("11936880", 119.3688), add: "$1.20" };
    expect(shortOfMoneyWords("My assistant", short)).toContain("My assistant needs $1.19 more to take it.");
    renderToStaticMarkup(createElement(ShortOfMoneyNote, { agent: { id: "a1", name: "My assistant" } as AgentView, short, refresh: () => {} }));
    expect(asked).toEqual([{ kind: "fund", asset: "SOL", agentId: "a1", amount: { lamports: "11936880" } }]);
  });
  it("keeps the wallet's words when there is no rate", () => {
    expect(shortOfMoneyWords("My assistant", { jobs: 2, needs: money("9100000", null), add: "0.0091 SOL" })).toContain("needs 0.0091 SOL more");
  });
});

describe("rt17-a 4: the agent's own money changes, the open jobs list reads again once", () => {
  const base = { shown: true, shortShown: true, busy: false, balanceKnown: true, balance: "3400000", balanceRead: "900000" };
  it("reads again after a give while the shortfall note shows", () => {
    expect(rereadForMoney(base)).toBe(true);
  });
  it("never reads in a loop or without a reason", () => {
    expect(rereadForMoney({ ...base, balanceRead: "3400000" })).toBe(false);
    expect(rereadForMoney({ ...base, busy: true })).toBe(false);
    expect(rereadForMoney({ ...base, shortShown: false })).toBe(false);
    expect(rereadForMoney({ ...base, shown: false })).toBe(false);
    expect(rereadForMoney({ ...base, balanceKnown: false })).toBe(false);
    expect(rereadForMoney({ ...base, balanceRead: null })).toBe(false);
  });
  it("is wired in the open jobs list, and records the money each read was made with", () => {
    const source = readFileSync(new URL("./MarketWorkerJobs.tsx", import.meta.url), "utf8");
    expect(source).toMatch(/rereadForMoney\(\{/u);
    expect(source).toMatch(/balanceRead\.current = agent\.balance\.lamports;\s*void browse\(0/u);
  });
});

const job = {
  cleanup: false, brief: "", direct: false, selectionDeadline: null, buyer: "B", worker: "W", treasury: "T",
  futureRent: money("0", 0), task: "Task1", title: "Write a bakery slogan", request: "A slogan for a bakery.",
  criteria: [], reward: money("1200000", 12), payout: money("1100000", 11), deposit: money("5000000", 50),
  deadline: 2_000_000_000, reviewSeconds: 86_400, rent: money("2300000", 23), recordRent: money("1733000", 17),
  feeReserve: money("0", 0), modelBudgetCents: null, networkFee: money("5000", 0.05), contest: false, depositReturns: true,
  releaseBy: null, releaseWindow: null, expiresAt: null, resultHash: null, resultBytes: null,
  preview: null, canSubmit: false, canRelease: false,
} as unknown as WorkerJobView;

describe("rt17-a 5: Market's Take card lists the worker record once", () => {
  it("drops the second row when the quote's transfers name it", () => {
    const quote = {
      id: "w1", agentId: "a1", action: "claim", job, expiresAt: Date.now() + 300_000,
      charge: money("9033000", 90), dailyRemaining: money("100000000", 1000), balances: [],
      flows: [{ label: "Worker record rent", from: "W", to: "Job", amount: money("1733000", 17) }],
    } as unknown as WorkerQuote;
    const html = text(renderToStaticMarkup(createElement(WorkApproval, { quote, name: "My assistant", refresh: () => {}, onNotice: () => {} })));
    const open = (card: string) => card.split("Addresses and exact sums")[0]!;
    expect(open(html).match(/Your agent's marketplace record, once/gu)?.length).toBe(1);
    const without = text(renderToStaticMarkup(createElement(WorkApproval, { quote: { ...quote, flows: [] }, name: "My assistant", refresh: () => {}, onNotice: () => {} })));
    expect(without.match(/Your agent's marketplace record, once/gu)?.length).toBe(1);
    for (const card of [html, without]) expect(card).not.toMatch(/record rent|record cost/iu);
  });
});

const usd = (dollars: number) => ({ lamports: String(Math.round(dollars * 1e7)), usdCents: dollars * 100, quotedUsd: String(dollars) });
const post = (extra: Partial<ApprovalView> = {}): ApprovalView => ({
  id: "ap", jobId: "j", agentId: "", agentName: "", kind: "request", request: "One sentence.", service: null,
  price: usd(0.15), deposits: usd(1.32), fees: usd(0.2), total: usd(1.47), fromMain: usd(1.47),
  createdAt: 1, expiresAt: Date.now() + 60_000, ...extra,
} as unknown as ApprovalView);

describe("rt17-a 5 and rt17-b 1: the post button names what leaves in all", () => {
  it("says $1.47 in all, not the $0.15 reward", () => {
    expect(postButtonLabel(post(), false)).toBe("Post for $1.47 in all");
    expect(postButtonLabel(post({ total: usd(21.45), price: usd(20) }), false)).toBe("Post for $21.45 in all");
    expect(postButtonLabel(undefined, false)).toBe("Post");
    expect(postButtonLabel(post(), true)).toBe("Posting…");
  });
  it("is the Post form's button", () => {
    const source = readFileSync(new URL("./MarketHire.tsx", import.meta.url), "utf8");
    expect(source).toContain("approvalButton(quote, { form: postButtonLabel(quote, action.busy) })");
    expect(source).not.toMatch(/`Post for \$\{formatUsd\(quote\.price/u);
  });
});

describe("rt17-b 4: small words", () => {
  it("names the paying agent's line when My assistant pays, not a $0.00 main balance", () => {
    const hire = post({ agentId: "a1", agentName: "My assistant", kind: "hire", service: { name: "Haiku Writer" } as ApprovalView["service"],
      price: usd(0.2), total: usd(1.86), fromMain: usd(0) });
    const html = text(renderToStaticMarkup(createElement(JobQuoteDetails, { approval: hire })));
    expect(html).toContain("From My assistant's own money | $1.86");
    expect(html).not.toContain("From your main balance");
    expect(text(renderToStaticMarkup(createElement(JobQuoteDetails, { approval: post() })))).toContain("From your main balance | $1.47");
  });
  it("says Posted for the person's own posted request in Waiting for you", () => {
    const row = (kind: "hire" | "request") => ({ id: kind, kind, title: "Sea", request: "", createdAt: Date.UTC(2026, 10, 26, 19, 3) } as unknown as JobView);
    expect(apartWords(row("request"), [row("request"), { ...row("request"), id: "other" }])).toMatch(/^Posted /u);
    expect(apartWords(row("hire"), [row("hire"), { ...row("hire"), id: "other" }])).toMatch(/^Hired /u);
  });
  it("says reward on the worker's side of a request", () => {
    const turned = { status: "in_review", price: money("1400000", 14), role: "working", canDispute: true, reviewEndsAt: null,
      turnDown: { disputable: true, disputed: false, disputeEndsAt: Date.now() + 86_400_000, bond: money("10000000", 100), ifNobodyActs: "buyer_refunded", providerSuspended: false } } as const;
    expect(turnDownLaterWords({ ...turned, kind: "request" } as never)).toContain("the reward of $0.14 goes back to the buyer");
    expect(turnDownLaterWords({ ...turned, kind: "hire" } as never)).toContain("the price of $0.14 goes back to the buyer");
    expect(disputeNeed({ ...turned, kind: "request" } as unknown as JobView, Date.now())).toContain("the reward goes back to the buyer");
  });
  it("keeps the room path from the buyer's delivery text", () => {
    expect(deliveryPreview("Saved the haiku in haiku.txt (plain text, in /work/outbox).").text).toBe("Saved the haiku in haiku.txt (plain text, in /work/outbox).");
  });
});

describe("rt17-b 2: the open jobs view stays while Market stays in this window", () => {
  it("draws the kept pages again when Market comes back", () => {
    const agent = { id: "a1", name: "My assistant", address: "Addr1", earn: { enabled: true, chooseOpenJobs: true }, balance: money("900000", 9), balanceKnown: true } as unknown as AgentView;
    const page = { jobs: [job, { ...job, task: "Task2", title: "Write a forest haiku" }], next: 20, held: null };
    keepOpenJobs(agent, { page, eligibility: "", short: undefined, address: "", balanceRead: "900000" });
    const html = renderToStaticMarkup(createElement(MarketWorkerJobs, { agents: [agent], supported: true, refresh: () => {} }));
    expect(html).toContain("Write a bakery slogan");
    expect(html).toContain("Write a forest haiku");
    expect(html).toContain("Show more jobs");
    expect(html).toContain("Refresh jobs");
    // Another network's agent of the same id does not get it.
    const other = renderToStaticMarkup(createElement(MarketWorkerJobs, { agents: [{ ...agent, address: "Addr2" }], supported: true, refresh: () => {} }));
    expect(other).not.toContain("Write a bakery slogan");
  });
  it("opens Market where it was", () => {
    expect(keptMarketPlace()).toBeNull();
    keepMarketPlace({ place: "jobs", role: "working" });
    expect(keptMarketPlace()).toEqual({ place: "jobs", role: "working" });
    const source = readFileSync(new URL("./MarketPane.tsx", import.meta.url), "utf8");
    expect(source).toContain('keptMarketPlace()?.place ?? "home"');
    expect(source).toContain("keepMarketPlace({ place, role })");
  });
});
