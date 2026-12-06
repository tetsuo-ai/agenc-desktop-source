/**
 * rt4 tester C (practice money): "Offer it" said "Live" in 3 s with no job
 * room, and the seller then failed every minute. A service goes on offer only
 * after the room is prepared (download, self-test, Take jobs), on practice
 * money as on real money, or the person is told why and nothing is published.
 * Tester B: market_offer create takes a delivery time.
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MarketCallBook } from "./marketCalls.js";
import { MarketOffers } from "./marketOffers.js";
import { offerGoLive } from "./offerAvailability.js";
import type { MarketCallResult, MarketEarningState, MarketNetwork } from "../../shared/market.js";

const usd = (cents: number) => ({ lamports: String(cents * 100_000), usdCents: cents });
const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

const missing = { available: false, canDownload: true, bytes: 330_000_000, have: 0, update: false, reason: "The job room is not downloaded yet." } as const;

function earning(room: MarketEarningState["room"], takeJobs = false): MarketEarningState {
  return { takeJobs, environment: null, effective: room.available && takeJobs ? "open" : "off", room } as MarketEarningState;
}

function harness(options: { network?: MarketNetwork; roomProblem?: string; room?: MarketEarningState["room"]; takeJobs?: boolean } = {}) {
  const network = options.network ?? "sandbox";
  let room: MarketEarningState["room"] = options.room ?? missing;
  let takeJobs = options.takeJobs ?? false;
  const order: string[] = [];
  const sent: Array<Record<string, unknown>> = [];
  const agent = { id: "agent_1", name: "My assistant", address: "Sell".padEnd(44, "1"),
    earn: { enabled: false, state: "off", retired: false, offers: [] as Array<Record<string, unknown>>, offerCost: usd(5), wordsCost: usd(1) } };
  const call = async (method: string, params: unknown): Promise<MarketCallResult> => {
    // Practice money's wallet always says "open": it runs jobs wherever Core is.
    if (method === "overview") return { ok: true, result: { network: network === "sandbox" ? "sandbox" : "mainnet", earning: "open", agents: [structuredClone(agent)] } };
    if (method === "earn.quote") {
      return { ok: true, result: { quoteId: "quote_1", confirmAction: true, agentId: agent.id, expiresAt: Date.now() + 5 * 60_000, requiresApproval: true,
        offerPrice: usd(20), registration: usd(10), listings: usd(5), checks: usd(1), workingReserve: usd(4), networkReserve: usd(1),
        agentBalance: usd(0), requiredBalance: usd(21), fromMain: usd(21), transferFee: usd(1), totalFromMain: usd(22), dailyRemaining: usd(0),
        ...((params as { offer?: { terms?: unknown } }).offer?.terms !== undefined && { sellerTerms: (params as { offer: { terms: unknown } }).offer.terms }) } };
    }
    if (method === "earn.offer") {
      order.push("publish");
      const { offer } = params as { offer: { name: string; summary: string } };
      sent.push(structuredClone(params) as Record<string, unknown>);
      agent.earn.enabled = true;
      agent.earn.state = "watching";
      agent.earn.offers.push({ id: "offer_1", name: offer.name, summary: offer.summary, price: usd(20), wanted: true, listed: true, status: "live", statusText: "On offer." });
      return { ok: true, result: structuredClone(agent) };
    }
    throw new Error(`unexpected ${method}`);
  };
  const folder = mkdtempSync(join(tmpdir(), "agenc-practice-room-"));
  folders.push(folder);
  const offers = new MarketOffers({
    call: call as never, earningState: () => earning(room, takeJobs), network: () => network,
    bookFile: join(folder, "offers.json"), onAsksChanged: () => {}, calls: new MarketCallBook(join(folder, "calls.json"), () => {}),
    prepareRoom: async () => {
      order.push("room");
      if (options.roomProblem) return options.roomProblem;
      room = { available: true }; takeJobs = true;
      return null;
    },
    finishRoom: async (_id, committed) => { order.push(`finish:${committed}`); },
  });
  return { offers, order, sent, agent };
}

const create = { action: "create", name: "Rain Line", description: "Send a word for a short line about rain.", price_usd: 0.2 };

describe("practice money: a service goes Live only with a job room", () => {
  it("asks to prepare the room, prepares it, then publishes", async () => {
    const { offers, order } = harness();
    expect(await offers.run("agent_1", create)).toMatchObject({ outcome: "waiting" });
    const [card] = offers.asks();
    expect(card).toMatchObject({ roomSetup: { downloadBytes: 330_000_000, switchOn: true } });
    expect(await offers.decide(card!.id, true, card!.quote!.quoteId)).toEqual({ ok: true });
    expect(order).toEqual(["room", "publish", "finish:true"]);
  });

  it("checks a room that is already here before it publishes", async () => {
    const { offers, order } = harness({ room: { available: true }, takeJobs: true });
    expect(await offers.run("agent_1", create)).toMatchObject({ outcome: "waiting" });
    const [card] = offers.asks();
    expect(card!.roomSetup).toBeUndefined();
    await offers.decide(card!.id, true, card!.quote!.quoteId);
    expect(order).toEqual(["room", "publish", "finish:true"]);
  });

  it("says why when the room cannot be prepared, and publishes nothing", async () => {
    const { offers, order, sent } = harness({ roomProblem: "The job room self-test did not finish. Check the room and retry." });
    expect(await offers.run("agent_1", create)).toMatchObject({ outcome: "waiting" });
    const [card] = offers.asks();
    const decided = await offers.decide(card!.id, true, card!.quote!.quoteId);
    expect(sent).toEqual([]);
    expect(order).toEqual(["room", "finish:false"]);
    expect(JSON.stringify([decided, offers.asks()])).toContain("self-test did not finish");
  });

  it("goes live without a room only where practice has no room to get", () => {
    expect(offerGoLive("open", "sandbox", earning(missing)).canGoLive).toBe(false);
    expect(offerGoLive("open", "sandbox", earning(missing)).setup).toEqual({ downloadBytes: 330_000_000, switchOn: true });
    expect(offerGoLive("open", "sandbox", earning({ available: true }, true))).toEqual({ canGoLive: true, note: null });
    expect(offerGoLive("open", "sandbox", earning({ available: false, reason: "No room for this computer." } as MarketEarningState["room"]))).toEqual({ canGoLive: true, note: null });
    expect(offerGoLive("off", "sandbox", earning(missing)).canGoLive).toBe(false);
    expect(offerGoLive("off", "sandbox", earning(missing)).setup).toBeUndefined();
  });
});

describe("market_offer create with a delivery time (tester B)", () => {
  it("takes delivery_seconds on create and sends it with the new service", async () => {
    const { offers, sent } = harness({ room: { available: true }, takeJobs: true });
    const asked = await offers.run("agent_1", { ...create, delivery_seconds: 1800 });
    expect(asked, JSON.stringify(asked)).toMatchObject({ outcome: "waiting" });
    const [card] = offers.asks();
    await offers.decide(card!.id, true, card!.quote!.quoteId);
    expect(sent).toHaveLength(1);
    expect((sent[0]!.offer as { terms?: { deliverySecs?: number } }).terms?.deliverySecs).toBe(1800);
  });

  it("refuses a delivery time out of range on create", async () => {
    const { offers } = harness({ room: { available: true }, takeJobs: true });
    expect(await offers.run("agent_1", { ...create, delivery_seconds: 0 })).toMatchObject({ ok: false, message: expect.stringContaining("from 1 second to 365 days") });
  });
});
