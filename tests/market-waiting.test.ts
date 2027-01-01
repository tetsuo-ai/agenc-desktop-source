/**
 * "Waiting for you": everything that waits for the person in Market, one row
 * each above every place (WaitingForYou.tsx). A row says what it is, who asks,
 * the amount in dollars and one main action; the card that asks opens under
 * it, and after a few rows the rest wait behind "Show all".
 */
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { MarketOfferAsk, WorkerSetupCard } from "../src/shared/market.js";
import type { JobAction } from "../src/vendor/agenc-wallet/business.js";
import type { AgentView, JobView, Money, WalletOverview, WorkerQuote } from "../src/vendor/agenc-wallet/types.js";
import { readEarnsNotBack, type MarketData } from "../src/renderer/src/market.js";
import { MarketApprovalToast } from "../src/renderer/src/components/market/MarketApprovalToast.js";
import { NeedsYou } from "../src/renderer/src/components/market/MarketPane.js";
import { WAITING_SHOWN, WaitingList, waitingCount, waitingInbox, waitingRows } from "../src/renderer/src/components/market/WaitingForYou.js";
import { workingJobText } from "../src/renderer/src/components/market/roomResultWords.js";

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
  it("indexes a thousand deliveries without comparing every pair of titles", () => {
    let reads = 0;
    const buying = Array.from({ length: 1000 }, (_, i) => ({
      ...delivered, id: "delivery_" + i,
      get title() { reads++; return i < 500 ? "Shared title" : "Service " + i; },
      request: "Request " + i,
    }));
    const all = rows(data({ buying }));
    expect(all).toHaveLength(1000);
    expect(all[499]!.meta[1]).toBe("Asked for: Request 499");
    expect(all[500]!.meta[1]).toBeNull();
    expect(reads).toBeLessThan(10 * buying.length);
  });

  it("checks reminders only against the job role they name and keeps the latest matching row", () => {
    let reads = 0;
    const workers = Array.from({ length: 1000 }, (_, i) => ({
      ...delivered, role: "working" as const, get id() { reads++; return "work-" + i; },
    }));
    const first = { ...delivered, id: reminder.jobId, status: "waiting" as const };
    const latest = { ...first, status: "paid" as const };
    expect(waitingInbox([reminder], [first, latest], workers, 0)).toEqual([]);
    expect(waitingInbox([reminder, reminder], [latest, first], workers, 0)).toEqual([reminder]);
    expect(reads).toBe(0);
    const other = { ...reminder, role: "working" as const };
    expect(waitingInbox([reminder, other], [latest], [{ ...first, role: "working" }], 0)).toEqual([other]);
  });

  it("counts a thousand deliveries without building titles or looking at request text", () => {
    let reads = 0;
    const buying = Array.from({ length: 1000 }, (_, i) => ({
      ...delivered, id: "delivery_" + i,
      get title() { reads++; return "Report"; },
      get request() { reads++; return "Batch " + i; },
    }));
    expect(waitingCount(data({ buying }), 0)).toBe(1000);
    expect(reads).toBe(0);
  });

  it("keeps urgent file reviews first in their original priority order", () => {
    const missing = { ...delivered, finalMissingFile: true as const, autoApproveAt: 60_000 };
    const result = rows(data({ buying: [
      delivered, { ...missing, id: "first" }, { ...delivered, id: "ordinary" }, { ...missing, id: "last" },
    ] }));
    expect(result.map(row => row.key)).toEqual(["delivery:last", "delivery:first", "delivery:job_1", "delivery:ordinary"]);
  });

  it("compares the visible request prefix within each title and keeps each action on its own job", () => {
    const prefix = "Write a long analysis of the same collection of documents ";
    const buying = [prefix + "A", prefix + "B", "  Unique   request ", "Unique request"].map((request, i) => ({
      ...delivered, id: "delivery_" + i, request, createdAt: 1234, title: i === 3 ? "Other" : "Shared",
    }));
    const onLook = vi.fn();
    const all = waitingRows({ data: data({ buying }), names: new Map(), now: 0, onDecide: noop,
      onDecideOffer: noop, onLook, open: noop, refresh: noop, onNotice: noop });
    expect(all.map(row => row.meta[1])).toEqual([expect.stringMatching(/^Hired /), expect.stringMatching(/^Hired /),
      "Asked for: Unique request", null]);
    for (const row of all) if ("run" in row.action) row.action.run();
    expect(onLook.mock.calls.map(([job]) => job.id)).toEqual(buying.map(job => job.id));
  });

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

  it("shows a dozen notifications immediately and offers the rest in longer lists", () => {
    const list = rows(data({ offerAsks: Array.from({ length: 15 }, (_, index) => ask(index)) }));
    const first = renderToStaticMarkup(createElement(WaitingList, { rows: list.slice(0, 12) }));
    expect(first.match(/<li /g)).toHaveLength(12);
    expect(visible(first)).not.toContain("Show all");
    const html = renderToStaticMarkup(createElement(WaitingList, { rows: list }));
    expect(html.match(/<li /g)).toHaveLength(WAITING_SHOWN);
    expect(visible(html)).toContain("Waiting for you 15");
    expect(visible(html)).toContain("Show all 15");
  });

  it("opens a delivery's job and keeps a reminder's dismiss behind Details", () => {
    const list = rows(data({ buying: [delivered], inbox: [reminder] }));
    expect(list.map((row) => row.title)).toEqual(["A haiku about a garden is ready", "Logo ideas for a bike shop"]);
    const shown = visible(renderToStaticMarkup(createElement(WaitingList, { rows: list })));
    expect(shown).toContain("A haiku about a garden is ready For My assistant · $0.20 to pay Look at it");
    expect(shown).toContain("Logo ideas for a bike shop Review delivery · Due within an hour Details Open job");
    expect(shown).not.toContain("Dismiss reminder");
  });

  it("says of a post the person made that it is for them, never for your agent (rt14-c minor)", () => {
    const fromMain = { ...delivered, id: "job_main", agentId: "", kind: "request" } as unknown as JobView;
    const shown = visible(renderToStaticMarkup(createElement(WaitingList, { rows: rows(data({ buying: [fromMain] })) })));
    expect(shown).toContain("Delivered: A haiku about a garden For you · $0.20 to pay");
    expect(shown).not.toContain("your agent");
    // One that cannot be paid yet names no price.
    const unread = { ...fromMain, canApprove: false } as unknown as JobView;
    expect(visible(renderToStaticMarkup(createElement(WaitingList, { rows: rows(data({ buying: [unread] })) })))).toContain("Delivered: A haiku about a garden For you ");
  });

  it("tells a delivery that came back after changes from the first one", () => {
    const line = (more: Partial<JobView>) => visible(renderToStaticMarkup(createElement(WaitingList, { rows: rows(data({ buying: [{ ...delivered, ...more } as unknown as JobView] })) })));
    expect(line({})).not.toMatch(/version/i);
    expect(line({ round: 1 })).toContain("A haiku about a garden is ready Second version · For My assistant · $0.20 to pay");
    expect(line({ round: 2 })).toContain("Third version · For My assistant");
    expect(line({ round: 1, kind: "request", agentId: "" })).toContain("Delivered: A haiku about a garden Second version · For you · $0.20 to pay");
  });

  it("checks deadlines on every badge read with the same data object", () => {
    const quote = { id: "work_submit", agentId: "agent_1", action: "submit", expiresAt: 10,
      job: { title: "Work", reward: usd(10), proposal: true } } as unknown as WorkerQuote;
    const value = data({ workAsks: [quote], buying: [delivered],
      offerAsks: [ask(1), { ...ask(2), underWay: true }] });
    expect(waitingCount(value, 9)).toBe(rows(value).length);
    expect(waitingCount(value, 10)).toBe(2);
  });

  it("counts renewable lapses but excludes dismiss-only cards from both badges", () => {
    const take = { id: "work_take", agentId: "agent_1", action: "claim", expiresAt: 1,
      job: { title: "Sea", reward: usd(10) } } as unknown as WorkerQuote;
    const value = data({ workAsks: [take,
      { ...take, id: "work_closed", price: "ended", reason: "Someone else took this job." },
      { ...take, id: "work_missing", action: "submit", job: { ...take.job, proposal: true } }] });
    const list = rows(value);
    expect(list).toHaveLength(3);
    expect(waitingCount(value, Date.now())).toBe(1);
    const shown = visible(renderToStaticMarkup(createElement(WaitingList, { rows: list })));
    expect(shown).toContain("Waiting for you 1");
    expect(shown.match(/Get a new price/g)).toHaveLength(1);
    expect(shown.match(/Dismiss/g)).toHaveLength(3);
    expect(shown).toContain("Someone else took this job.");
  });

  it("says the room's result is ready on a Submit row (rt14-a 1)", () => {
    const work = (action: "claim" | "submit") => ({
      id: `work_${action}`, agentId: "agent_1", action, expiresAt: 60_000, flows: [], balances: [],
      charge: usd(0), dailyRemaining: usd(0), job: { title: "A sea sentence", cleanup: false, reward: usd(10) },
    }) as unknown as WorkerQuote;
    const draft = work("submit");
    const proposal = { ...draft, id: "proposal", job: { ...draft.job, proposal: true, ownDeliveryText: "Alternative" } };
    const list = rows(data({ workAsks: [draft, work("claim"), proposal] }));
    expect(list.find(row => row.key === "work:proposal")?.note).toMatch(/agent proposal/i);
    expect(list.find((row) => row.key === "work:work_submit")?.note).toBe("The room's result is ready.");
    expect(list.find((row) => row.key === "work:work_claim")?.note).toBeNull();
  });

  it("names the tab on a job's line, since the list's own heading is only on that tab", () => {
    const held = { role: "working", status: "working", agentId: "agent_1", task: "task_1" } as unknown as JobView;
    const submit = (job: object) => [{ id: "work", agentId: "agent_1", action: "submit", expiresAt: 60_000,
      job: { task: "task_1", ...job } } as unknown as WorkerQuote];
    expect(workingJobText(held, submit({ proposal: true }), "", 0)).toBe("Agent proposal in Notifications. For your saved delivery, choose Review submission in Jobs.");
    expect(workingJobText(held, submit({ ownDeliveryText: "Mine" }), "", 0)).toBe("Your delivery is ready. Review it in Notifications.");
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

  it.each(["paid", "refunded", "changes_requested", "in_review"] as const)("drops the old review reminder when the wallet says %s", status => {
    const value = data({ buying: [{ ...delivered, status, canApprove: false }], inbox: [{ ...reminder, jobId: delivered.id }] });
    expect(waitingCount(value, 0)).toBe(0);
    expect(rows(value)).toHaveLength(0);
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

describe("a setup whose yes is being carried out", () => {
  const card = { id: "setup_1", agentId: "agent_1", name: "My assistant", recipient: "", network: "real",
    room: { downloadBytes: 0, switchOn: true }, funding: null } as unknown as WorkerSetupCard;
  const draw = (more: Partial<WorkerSetupCard>) => {
    const value = data({ workerSetup: [{ ...card, ...more }] });
    return { count: waitingCount(value, 0), html: renderToStaticMarkup(createElement(WaitingList, { rows: rows(value) })),
      toast: renderToStaticMarkup(createElement(MarketApprovalToast, { approvals: [], workerSetup: value.workerSetup!, onDecide: async () => {}, onOpenMarket() {} })) };
  };

  it("says that it runs, asks for no second yes and is not counted", () => {
    const asks = draw({}), runs = draw({ preparing: true });
    expect(visible(asks.html)).toContain("Waiting for you 1 Set up My assistant to take work My assistant asks Review");
    expect(asks.count).toBe(1);
    expect(asks.toast).toContain("Worker setup is waiting for your OK");
    expect(visible(runs.html)).toContain("Waiting for you 0 Set up My assistant to take work My assistant asks Setting up now. This can take a few minutes. Details");
    expect(runs.html).toMatch(/class="market-button market-wait-more"[^>]*>Details/);
    expect(runs.count).toBe(0);
    expect(runs.toast).toBe("");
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

it("shows which previous wallet action is waiting, since when, and safe next steps without controls", async () => {
  const { DecisionWaits } = await import("../src/renderer/src/components/market/MarketPane.js");
  const since = new Date(2026, 11, 18, 12, 34).getTime();
  const html = renderToStaticMarkup(createElement(DecisionWaits, {
    waits: [{ action: "Payment", jobId: delivered.id, since }, { action: "USDC credit", since: null }],
    data: data({ buying: [delivered] }),
  }));
  const shown = text(html);
  expect(shown).toContain(delivered.title);
  expect(shown).toMatch(/Payment.*since Dec 18.*12:34/);
  expect(shown).toMatch(/USDC credit.*time.*unknown/i);
  expect(shown).toMatch(/Jobs.*Home.*paid work.*restart your computer/i);
  expect(html).not.toContain("<button");
  expect(shown).not.toMatch(FORBIDDEN);
});

it.each(["approve", "decline by keyboard", "answered elsewhere", "press before layout notification"])(
  "waits 700 ms from the last movement of an open approval: %s", async how => {
    const { installMiniDom, MiniElement, MiniEvent } = await import("./helpers/mini-dom.js");
    vi.resetModules();
    const dom = installMiniDom();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const { createRoot } = await import("react-dom/client");
    const { waitingRows, WaitingList } = await import("../src/renderer/src/components/market/WaitingForYou.js");
    const root = createRoot(dom.document.body as unknown as Element);
    const decide = vi.fn(noop);
    const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    vi.spyOn(performance, "now").mockImplementation(() => Date.now());
    let shift = 0;
    vi.spyOn(MiniElement.prototype, "offsetTop", "get").mockImplementation(function (this: InstanceType<typeof MiniElement>) {
      const row = this.closest(".market-wait-row");
      return shift + (row ? dom.document.querySelectorAll(".market-wait-row").indexOf(row) * 80 : 0);
    });
    const draw = (...ids: string[]) => act(async () => {
      const approvals = ids.map(id => ({ id, agentId: "a1", agentName: "Agent", request: id, service: null,
        terms: { deadline: Math.floor(Date.now() / 1000) + 600, reviewWindowSecs: 60 },
        price: usd(500), deposits: usd(2), fees: usd(1), fromMain: usd(0), expiresAt: Date.now() + 600000 }));
      root.render(createElement(WaitingList, { rows: waitingRows({
        data: data({ approvals: approvals as never }), names: new Map(), now: Date.now(), onDecide: decide, onDecideOffer: noop,
        onLook() {}, open() {}, refresh() {}, onNotice() {},
      }) }));
    });
    const click = (button: InstanceType<typeof MiniElement>) => act(async () => {
      if (how === "decline by keyboard") {
        button.focus();
        button.dispatchEvent(new MiniEvent("keydown", { key: "Enter" }));
      }
      button.dispatchEvent(new MiniEvent("click"));
    });
    try {
      await draw("first", "target");
      if (how === "answered elsewhere") await click(dom.document.querySelectorAll(".market-wait-more")[0]!);
      await click(dom.document.querySelectorAll(".market-wait-more")[1]!);
      await tick(1000);
      const buttons = dom.document.querySelectorAll(".market-wait-details")[1]!.querySelector(".market-actions")!.querySelectorAll("button");
      const button = buttons[how === "decline by keyboard" ? 1 : 0]!;
      if (how === "answered elsewhere") {
        const removed = dom.document.querySelector(".market-purchase-decision")!;
        await draw("target");
        await click(removed);
      } else if (how === "press before layout notification") shift += 25;
      else {
        for (let i = 1; i <= 3; i++) {
          await tick(500);
          await draw(...["a", "b", "c"].slice(0, i), "first", "target");
        }
      }
      await click(button);
      await tick(699);
      await click(button);
      expect(decide).not.toHaveBeenCalled();
      await tick(1);
      await click(button);
      expect(decide).toHaveBeenCalledExactlyOnceWith("target", how !== "decline by keyboard");
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

describe("a service that needs another approval", () => {
  const end = new Date(2027, 0, 30, 12, 45, 25);
  const day = 86_400_000;
  const now = end.getTime() - 14 * day;
  const when = `${end.toLocaleDateString(undefined, { month: "long", day: "numeric" })}, ${end.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
  const line = `To stay in Hire after ${when}, this service needs a new approval.`;
  const refused = `Market can't approve this wording again. Change it to stay in Hire after ${when}.`;
  const offer = { id: "writing", name: "Writer", wanted: true, listed: true, status: "live", approvalEndsAt: end.getTime() / 1000, renewal: "waiting" };
  function model(patch = {}, time = now) {
    const agent = { id: "seller", name: "Alice", earn: { enabled: true, offers: [{ ...offer, ...patch }] } };
    const value = data({ overview: { agents: [agent] } as unknown as WalletOverview });
    const waiting = waitingRows({ data: value, names: new Map(), now: time, onDecide: noop, onDecideOffer: noop,
      onLook: noop, open: noop, refresh: noop, onNotice: noop });
    expect(waitingCount(value, time)).toBe(waiting.length);
    return { waiting, props: { agentId: agent.id, agentName: agent.name, offer: value.overview.agents[0]!.earn.offers[0]!, refresh: noop, now: time } };
  }

  it.each(["theme-light", "theme-dark", "theme-glass"])("shows the same local time and action on the card and in the row in %s", async theme => {
    const { OfferRenewal } = await import("../src/renderer/src/components/market/OfferRenewal.js");
    for (const renewal of ["refused", "needs_money", "waiting"]) {
      const { waiting, props } = model({ renewal }), said = renewal === "refused" ? refused : line;
      expect(waiting).toHaveLength(1);
      expect(waiting[0]).toMatchObject({ title: "Writer", meta: ["Alice"], note: said, action: { label: renewal === "refused" ? "Edit on Home" : "Renew approval" } });
      for (const child of [createElement(OfferRenewal, props), createElement(WaitingList, { rows: waiting })]) {
        const html = renderToStaticMarkup(createElement("div", { className: theme }, child));
        expect(text(html).split(text(said))).toHaveLength(2);
        expect(text(html).split("Renew approval")).toHaveLength(renewal === "refused" ? 1 : 2);
      }
    }
  });

  it.each(["theme-light", "theme-dark", "theme-glass"])("leaves no row or space for a quiet service in %s", async theme => {
    const { OfferRenewal } = await import("../src/renderer/src/components/market/OfferRenewal.js");
    for (const { props, waiting } of [model({ renewal: null }), model({ renewal: undefined }), model({ approvalEndsAt: null }),
      model({}, now - 1), model({}, end.getTime()), model({ wanted: false }), model({ status: "paused" }), model({ retired: true })]) {
      expect(waiting).toEqual([]);
      const html = renderToStaticMarkup(createElement("div", { className: theme }, createElement(OfferRenewal, props)));
      expect(html).toBe(`<div class="${theme}"></div>`);
    }
  });

  it("says after a press that there is no new approval yet, once the next read still waits for one", async () => {
    const { installMiniDom, MiniEvent } = await import("./helpers/mini-dom.js");
    vi.resetModules();
    const dom = installMiniDom();
    const { createRoot } = await import("react-dom/client");
    const { OfferRenewal } = await import("../src/renderer/src/components/market/OfferRenewal.js");
    const root = createRoot(dom.document.body as unknown as Element);
    dom.window.agenc = { marketCall: async () => ({ ok: true, result: {} }) };
    const draw = (patch: object) => act(async () => { root.render(createElement(OfferRenewal, model(patch).props)); });
    const said = () => dom.document.body.textContent.replace("Renew approval", "");
    const yet = `${line} There is none yet. AgenC tries again by itself.`;
    try {
      await draw({});
      await draw({});
      expect(said()).toBe(line);
      await act(async () => { dom.document.querySelectorAll("button")[0]!.dispatchEvent(new MiniEvent("click")); });
      expect(said()).toBe(line);
      // The row goes while Market asks and comes back with the next read.
      await draw({ renewal: null });
      expect(said()).toBe("");
      await draw({});
      expect(said()).toBe(yet);
      await draw({ renewal: "refused" });
      expect(said()).toBe(refused);
      // A later approval begins anew.
      await draw({ approvalEndsAt: end.getTime() / 1000 - 1 });
      expect(said()).not.toContain("There is none yet");
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  });

  it.each(["waiting", "needs_money"])("ends a silent renewal request for a service marked %s", async renewal => {
    const { installMiniDom, MiniEvent } = await import("./helpers/mini-dom.js");
    vi.resetModules();
    const dom = installMiniDom();
    const { createRoot } = await import("react-dom/client");
    const { OfferRenewal } = await import("../src/renderer/src/components/market/OfferRenewal.js");
    const root = createRoot(dom.document.body as unknown as Element);
    const call = vi.fn(() => new Promise<never>(() => {}));
    dom.window.agenc = { marketCall: call };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(async () => { root.render(createElement(OfferRenewal, model({ renewal }).props)); });
      const button = dom.document.querySelectorAll("button")[0]!;
      await act(async () => { button.dispatchEvent(new MiniEvent("click")); });
      await act(async () => { await vi.advanceTimersByTimeAsync(120_001); });
      expect(call).toHaveBeenCalledOnce();
      expect(dom.document.body.textContent).toContain("Check the result before trying again.");
      expect(button.hasAttribute("disabled")).toBe(false);
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("retries the saved service and asks for a funding quote only when needed", async () => {
    const { installMiniDom, MiniEvent } = await import("./helpers/mini-dom.js");
    vi.resetModules();
    const dom = installMiniDom();
    const { createRoot } = await import("react-dom/client");
    const { OfferRenewal } = await import("../src/renderer/src/components/market/OfferRenewal.js");
    const root = createRoot(dom.document.body as unknown as Element);
    const quote = { agentId: "seller", quoteId: "fund_it", expiresAt: Date.now() + 300_000, confirmAction: true,
      fromMain: usd(10), transferFee: usd(1), totalFromMain: usd(11), dailyRemaining: usd(0), networkReserve: usd(1),
      checks: usd(5), workingReserve: usd(4), agentBalance: usd(0), listings: usd(0), registration: usd(0) };
    const call = vi.fn(async (method: string, _params: unknown) => ({ ok: true, result: method === "earn.quote" ? quote : {} }));
    dom.window.agenc = { marketCall: call };
    const draw = (renewal: string) => act(async () => { root.render(createElement(OfferRenewal, model({ renewal }).props)); });
    const click = (label: string) => act(async () => {
      const button = dom.document.querySelectorAll("button").find(b => b.textContent === label);
      expect(button).toBeDefined();
      button!.dispatchEvent(new MiniEvent("click"));
    });
    try {
      const service = { agentId: "seller", offerId: "writing" };
      await draw("waiting");
      await click("Renew approval");
      expect(call.mock.calls).toEqual([["earn.renew", service]]);
      call.mockClear();
      await draw("needs_money");
      await click("Renew approval");
      expect(call.mock.calls).toEqual([["earn.quote", service]]);
      await click("Approve and continue");
      expect(call.mock.calls.slice(1)).toEqual([["earn.approveFunding", { quoteId: quote.quoteId }], ["earn.renew", service]]);
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  });
});
