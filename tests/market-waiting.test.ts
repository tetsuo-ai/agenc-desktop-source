/**
 * "Waiting for you": everything that waits for the person in Market, one row
 * each above every place (WaitingForYou.tsx). A row says what it is, who asks,
 * the amount in dollars and one main action; the card that asks opens under
 * it, and after a few rows the rest wait behind "Show all".
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { MarketOfferAsk } from "../src/shared/market.js";
import type { JobAction } from "../src/vendor/agenc-wallet/business.js";
import type { AgentView, JobView, Money, WalletOverview, WorkerQuote } from "../src/vendor/agenc-wallet/types.js";
import { readEarnsNotBack, type MarketData } from "../src/renderer/src/market.js";
import { NeedsYou } from "../src/renderer/src/components/market/MarketPane.js";
import { WAITING_SHOWN, WaitingList, waitingCount, waitingRows } from "../src/renderer/src/components/market/WaitingForYou.js";

const usd = (cents: number): Money => ({ lamports: String(cents * 100_000), usdCents: cents });
const FORBIDDEN = /\b(escrow|lamports?|blockchain|on-chain|signature|transaction|rpc|pda|mainnet|devnet|keypair|private key|smart contract|token account)\b/i;
const ADDRESS = /[1-9A-HJ-NP-Za-km-z]{32,44}/;

const ask = (index: number): MarketOfferAsk => ({
  id: `offer_${index}`, agentId: "agent_1", agentName: "My assistant", kind: "new", name: `Service ${index}`,
  description: "A long description that only shows when the person opens the row to review it.", priceCents: 1_000,
  charged: true, cost: 45, note: null, funding: null, network: "mainnet", createdAt: 0, expiresAt: 60_000,
});

const delivered = {
  id: "job_1", agentId: "agent_1", role: "buying", kind: "hire", title: "A haiku about a garden", status: "delivered",
  statusText: "Delivered.", price: usd(20), canApprove: true, autoApproveAt: null, terms: null,
} as unknown as JobView;

const reminder: JobAction = {
  id: "inbox_1", agentId: "agent_1", jobId: "job_2", role: "buying", event: "review", title: "Logo ideas for a bike shop",
  dueAt: null, stage: "soon",
};

function data(patch: Partial<MarketData> = {}): MarketData {
  const overview = {
    network: "mainnet",
    agents: [{ id: "agent_1", name: "My assistant" }],
    main: { address: "Main1111111111111111111111111111111111111111", balance: usd(0), balanceKnown: true, spent: usd(0) },
  } as unknown as WalletOverview;
  return { overview, approvals: [], offerAsks: [], buying: [], working: [], activity: [], ...patch };
}

const text = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&apos;/g, "'").replace(/\s+/g, " ").trim();
/** Only what is on screen: the rows, not the cards hidden under them. */
const visible = (html: string): string => text(html.replace(/<div class="market-wait-details"[^>]*hidden=""[^>]*>[\s\S]*?(?=<\/li>)/g, ""));
const noop = async () => {};
const rows = (value: MarketData) => waitingRows({
  data: value, names: new Map([["agent_1", "My assistant"]]), now: 0, onDecide: noop, onDecideOffer: noop,
  onLook: () => {}, open: () => {}, refresh: () => {}, onNotice: () => {},
});

describe("what waits for the person in Market", () => {
  it("shows nothing when nothing waits", () => {
    expect(renderToStaticMarkup(createElement(NeedsYou, { data: data(), onDecide: noop, onDecideOffer: noop, onLook: () => {} }))).toBe("");
  });

  it("gives one item one row: what it is, who asks, dollars and Review, with its card closed under it", () => {
    const html = renderToStaticMarkup(createElement(WaitingList, { rows: rows(data({ offerAsks: [ask(1)] })) }));
    const shown = visible(html);
    expect(shown).toBe("Waiting for you 1 Offer Service 1 My assistant asks · $10.00 a hire Review");
    // The card that asks is there, unchanged, until the person opens it.
    expect(html).toContain('aria-expanded="false"');
    expect(text(html)).toContain("Putting it on offer, not returned $0.45");
    expect(html).toMatch(/class="market-wait-details"[^>]*hidden=""/);
    expect(html).not.toContain("Show all");
  });

  it("shows a few rows of eight and keeps the rest behind Show all", () => {
    const eight = rows(data({ offerAsks: Array.from({ length: 8 }, (_, index) => ask(index)) }));
    expect(eight).toHaveLength(8);
    const html = renderToStaticMarkup(createElement(WaitingList, { rows: eight }));
    expect(html.match(/<li /g)).toHaveLength(WAITING_SHOWN);
    expect(visible(html)).toContain("Waiting for you 8");
    expect(visible(html)).toContain("Show all 8");
  });

  it("opens a delivery's job and keeps a reminder's dismiss behind Details", () => {
    const list = rows(data({ buying: [delivered], inbox: [reminder] }));
    expect(list.map((row) => row.title)).toEqual(["A haiku about a garden is ready", "Logo ideas for a bike shop"]);
    const shown = visible(renderToStaticMarkup(createElement(WaitingList, { rows: list })));
    expect(shown).toContain("A haiku about a garden is ready For My assistant · $0.20 to pay Look at it");
    expect(shown).toContain("Logo ideas for a bike shop Review delivery · Due within an hour Details Open job");
    expect(shown).not.toContain("Dismiss reminder");
  });

  it("names the main balance for a post paid from it, never your agent (rt14-c minor)", () => {
    const fromMain = { ...delivered, id: "job_main", agentId: "", kind: "request" } as unknown as JobView;
    const shown = visible(renderToStaticMarkup(createElement(WaitingList, { rows: rows(data({ buying: [fromMain] })) })));
    expect(shown).toContain("From your main balance");
    expect(shown).not.toContain("your agent");
  });

  it("says the room's result is ready on a Submit row (rt14-a 1)", () => {
    const work = (action: "claim" | "submit") => ({
      id: `work_${action}`, agentId: "agent_1", action, expiresAt: 60_000, flows: [], balances: [],
      charge: usd(0), dailyRemaining: usd(0), job: { title: "A sea sentence", cleanup: false, reward: usd(10) },
    }) as unknown as WorkerQuote;
    const list = rows(data({ workAsks: [work("submit"), work("claim")] }));
    expect(list.find((row) => row.key === "work:work_submit")?.note).toBe("The room's result is ready.");
    expect(list.find((row) => row.key === "work:work_claim")?.note).toBeNull();
  });

  it("never puts an address or the machinery's words in a row", () => {
    const shown = visible(renderToStaticMarkup(createElement(WaitingList, { rows: rows(data({ offerAsks: [ask(1)], buying: [delivered], inbox: [reminder] })) })));
    expect(FORBIDDEN.test(shown), shown).toBe(false);
    expect(ADDRESS.test(shown), shown).toBe(false);
    expect(shown).not.toContain("—");
  });
});

describe("one row per thing that needs the person, and a badge that counts them (real test 3)", () => {
  const waitingRequest = { ...delivered, id: "job_3", kind: "request", title: "Count the lines", status: "waiting", canApprove: false, autoRefundAt: 60_000 } as unknown as JobView;
  const newHire = { ...delivered, id: "job_4", title: "Sea haiku", status: "starting", canApprove: false } as unknown as JobView;
  const refund = (jobId: string): JobAction => ({ ...reminder, id: `inbox_refund_${jobId}`, jobId, event: "refund", stage: "new" });

  it("shows a delivery once, not again as its review reminder", () => {
    const value = data({ buying: [delivered], inbox: [{ ...reminder, id: "inbox_review_job_1", jobId: "job_1" }] });
    expect(rows(value).map((row) => row.title)).toEqual(["A haiku about a garden is ready"]);
  });

  it("leaves out Check refund on a request waiting for a taker and on a new hire", () => {
    const value = data({ buying: [waitingRequest, newHire], inbox: [refund("job_3"), refund("job_4")] });
    expect(rows(value)).toHaveLength(0);
  });

  it("keeps a refund to check on a turned-down job", () => {
    const held = { ...delivered, id: "job_5", status: "in_review", canApprove: false } as unknown as JobView;
    expect(rows(data({ buying: [held], inbox: [refund("job_5")] })).map((row) => row.key)).toEqual(["inbox:inbox_refund_job_5"]);
  });

  it("counts for the sidebar badge exactly the rows the list shows", () => {
    const value = data({
      buying: [delivered, waitingRequest, newHire],
      inbox: [{ ...reminder, id: "inbox_review_job_1", jobId: "job_1" }, refund("job_3"), refund("job_4"), reminder],
      offerAsks: [ask(1), ask(2)],
    });
    const shown = rows(value);
    expect(shown).toHaveLength(4);
    expect(waitingCount(value, 0)).toBe(shown.length);
    expect(waitingCount(data(), 0)).toBe(0);
  });
});

describe("a reminder that is the only thing asking stays", () => {
  it("keeps a dispute reminder for a job with no turn-down row of its own, once", () => {
    const held = { ...delivered, id: "job_6", role: "working", status: "in_review", canApprove: false, turnDown: null } as unknown as JobView;
    const dispute: JobAction = { ...reminder, id: "inbox_d1", jobId: "job_6", role: "working", event: "dispute" };
    const shown = rows(data({ working: [held], inbox: [dispute, { ...dispute, id: "inbox_d2" }] }));
    expect(shown.map((row) => row.key)).toEqual(["inbox:inbox_d1"]);
  });
});

describe("an agent whose Earns did not come back on (0.1.22 H2)", () => {
  const notBack = { agentId: "agent_1", name: "Claude Code", minPayCents: 10,
    reason: "Needs your approval: moving $1.87 from your main balance.", at: 0 };

  it("asks the person to switch them back on, in plain words, with the money it waits for", () => {
    const value = data({ earnsNotBack: [notBack] });
    const html = renderToStaticMarkup(createElement(WaitingList, { rows: rows(value) }));
    expect(visible(html)).toBe("Waiting for you 1 Switch Earns back on for Claude Code Claude Code was taking paid jobs before Market started " +
      "again Needs your approval: moving $1.87 from your main balance. Details Open Home");
    // Under Details: keep them off instead, the same Off as the switch on Home. Nothing here switches them on.
    expect(text(html)).toContain("Switch its Earns on in Home to take paid jobs again, or keep them off. Keep Earns off");
    expect(text(html)).not.toMatch(FORBIDDEN);
    expect(html).not.toMatch(ADDRESS);
    expect(html).not.toContain("—");
    // The sidebar badge counts it as the list draws it.
    expect(waitingCount(value, 0)).toBe(1);
  });

  it("says what happened when the wallet gave no reason", () => {
    expect(rows(data({ earnsNotBack: [{ ...notBack, reason: null }] }))[0]).toMatchObject({
      key: "earns:agent_1", title: "Switch Earns back on for Claude Code", note: "Market could not switch its Earns back on.",
    });
  });
});

describe("which agents Market asks about (0.1.22 H2)", () => {
  afterEach(() => vi.unstubAllGlobals());
  const agent = (id: string, enabled: boolean, retired = false) => ({ id, name: `Agent ${id}`, earn: { enabled, retired, minPayCents: 12 } }) as unknown as AgentView;

  it("asks only about agents the wallet shows still off, and never fails the read", async () => {
    const kept = ["off", "on", "retired", "gone"].map((agentId) => ({ agentId, reason: null, at: 1 }));
    vi.stubGlobal("window", { agenc: { marketEarnsNotBack: async () => kept } });
    expect(await readEarnsNotBack([agent("off", false), agent("on", true), agent("retired", false, true)]))
      .toEqual([{ agentId: "off", reason: null, at: 1, name: "Agent off", minPayCents: 12 }]);
    vi.stubGlobal("window", { agenc: { marketEarnsNotBack: async () => { throw new Error("gone"); } } });
    expect(await readEarnsNotBack([agent("off", false)])).toEqual([]);
    // A build without the read (the panel's preview) asks about nothing.
    vi.stubGlobal("window", { agenc: {} });
    expect(await readEarnsNotBack([agent("off", false)])).toEqual([]);
  });
});

// 0.1.23: near the end of its review time, Market asks for changes by itself on a delivery nothing can be read for
// (and since 0.1.21 on one missing a required file). The person is told here, once, until they look at the job.
describe("a change Market asked for by itself", () => {
  const notice = "Asked for changes by itself: nothing was uploaded for this delivery, only its fingerprint, and it was about to be paid.";
  const asked = { ...delivered, id: "job_moon", title: "Write a rhyming couplet about the moon", status: "changes_requested",
    statusText: notice, requiredFileNotice: notice, canApprove: false } as unknown as JobView;

  it("is told once, with what was done, and goes when the person looks at the job", () => {
    const looked: string[] = [];
    const told = waitingRows({ data: data({ buying: [asked] }), names: new Map([["agent_1", "My assistant"]]), now: 0, onDecide: noop,
      onDecideOffer: noop, onLook: job => looked.push(job.id), open: () => {}, refresh: () => {}, onNotice: () => {} });
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ key: "asked:job_moon", title: "Asked for changes: Write a rhyming couplet about the moon", note: notice });
    expect(visible(renderToStaticMarkup(createElement(WaitingList, { rows: told })))).toBe(
      `Waiting for you 1 Asked for changes: Write a rhyming couplet about the moon For My assistant ${notice} Look at it`);
    expect(waitingCount(data({ buying: [asked] }), 0)).toBe(1);
    const run = told[0]!.action as { run: () => void };
    run.run();
    expect(looked).toEqual(["job_moon"]);
    expect(rows(data({ buying: [asked] }))).toHaveLength(0);
    expect(waitingCount(data({ buying: [asked] }), 0)).toBe(0);
    // Delivered again, and asked again by itself: told again.
    expect(rows(data({ buying: [{ ...asked, status: "delivered", requiredFileNotice: undefined } as JobView] })).map(row => row.key)).toEqual(["delivery:job_moon"]);
    expect(rows(data({ buying: [asked] })).map(row => row.key)).toEqual(["asked:job_moon"]);
  });

  it("is not a row for changes the person asked for, or for a job that is not theirs to pay", () => {
    const own = { ...asked, id: "job_own", requiredFileNotice: undefined, statusText: "Changes asked for. Waiting for the provider." } as JobView;
    expect(rows(data({ buying: [own] }))).toHaveLength(0);
    expect(rows(data({ working: [{ ...asked, id: "job_sold", role: "working" } as JobView] }))).toHaveLength(0);
  });
});
