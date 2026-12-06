/**
 * A service funding whose answer was lost holds the agent's services until the
 * wallet's receipt for the approved quote says what became of it. The person's
 * own paths in Market (a change on Home through `serialized`, a yes on a card
 * through `decide`) read that receipt themselves, as a chat repeating its
 * market_offer call does: no chat has to ask again, in the same app or after
 * a restart. They only read. The held funding is never sent a second time, and
 * while the wallet cannot say either way the hold stays, with a sentence that
 * says what to do.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { AgentView, EarnFundingQuote, Money, OfferView, WalletOverview } from "../../vendor/agenc-wallet/types.js";
import type { SellerOperationReceipt } from "../../vendor/agenc-wallet/money-operations.js";
import { FUNDING_UNCONFIRMED, type MarketCallResult, type MarketOfferAsk } from "../../shared/market.js";
import { MarketCallBook } from "./marketCalls.js";
import { MarketOffers, type WalletInstance } from "./marketOffers.js";

const usd = (cents: number): Money => ({ lamports: String(cents * 100_000), usdCents: cents });
const zero = usd(0);
const SELLER = "Seller".padEnd(44, "1");
const CREATE = { action: "create", name: "Proofread", description: "Send a paragraph for a corrected copy.", price_usd: 1 };
const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

/**
 * The stub of sellerReplyRecovery.test.ts. earn.offer loses its reply. When `takes`, it funded first and wrote
 * the quote's receipt; otherwise the wallet never took it and holds no receipt at all.
 */
function sellerWallet() {
  const offers: OfferView[] = [];
  const seller = { id: "seller", name: "Seller", scope: null, budgetCents: 0, address: SELLER, balance: zero, balanceKnown: true, held: zero, spent: zero, earned: zero,
    policy: { askAboveCents: 0, refill: { enabled: false, topUpToCents: 0, perDayCents: 0 } },
    earn: { enabled: true, state: "watching", lastError: null, jobsDone: 0, minPayCents: 10, setAside: zero, offers, offer: null, offerCost: usd(45), wordsCost: usd(10), retired: false, retire: null },
    createdAt: 0 } as unknown as AgentView;
  const quotes = new Map<string, EarnFundingQuote>();
  const receipts = new Map<string, SellerOperationReceipt>();
  const state = { pending: true, takes: true, loseReply: true, reachable: true, sends: 0, receiptReads: 0, now: Date.now(), receiptSeller: SELLER,
    /** When set, the next receipt read waits for it. */
    gate: null as Promise<void> | null };
  const call = async (method: string, params: unknown): Promise<MarketCallResult> => {
    const input = params as { agentId: string; quoteId?: string; fundingQuoteId?: string; offer?: { name: string; summary: string; price: { lamports?: string } } };
    if (method === "overview") {
      if (!state.reachable) return { ok: false, error: { code: "NETWORK", message: "The wallet service is not running." } };
      return { ok: true, result: structuredClone({ capabilities: ["earn-finishing"], network: "mainnet", main: { address: "Main".padEnd(44, "1"), balance: usd(100_000), balanceKnown: true, spent: zero },
        held: zero, agents: [seller], solUsd: 150, pendingApprovals: 0, offline: false, earning: "open", backup: { at: null, upToDate: false }, postCost: null } as unknown as WalletOverview) };
    }
    if (method === "earn.quote") {
      const quote = { confirmAction: true, quoteId: `fund_${quotes.size + 1}`, agentId: input.agentId, expiresAt: state.now + 5 * 60_000, offerPrice: { lamports: "100000", usdCents: 1 },
        registration: zero, listings: usd(45), checks: zero, workingReserve: usd(300), networkReserve: zero, agentBalance: zero, requiredBalance: usd(345), fromMain: usd(345), transferFee: zero,
        totalFromMain: usd(345), dailyRemaining: zero, requiresApproval: true,
        sellerFunding: { lockedStake: zero, claimDeposits: zero, registrationRent: zero, listingRent: usd(45), moderationRent: zero, firstClaimRecordRent: zero, setupFees: zero, refundableClaimRent: zero, reclaimNow: zero, feeReserve: usd(300) } } as EarnFundingQuote;
      quotes.set(quote.quoteId, quote);
      return { ok: true, result: structuredClone(quote) };
    }
    if (method === "earn.operation") {
      state.receiptReads += 1;
      if (state.gate) await state.gate;
      if (!state.reachable) throw new Error("The wallet service is not running.");
      const receipt = receipts.get(input.quoteId!);
      return { ok: true, result: receipt === undefined ? null : structuredClone(state.pending ? { ...receipt, state: "pending" as const, listingSignature: null } : receipt) };
    }
    if (method !== "earn.offer") return { ok: false, error: { code: "BAD_REQUEST", message: "not in this test" } };
    state.sends += 1;
    const quote = quotes.get(input.fundingQuoteId ?? "")!;
    if (state.takes) {
      const created: OfferView = { id: `offer_${offers.length + 1}`, listing: `listing-${offers.length + 1}`, name: input.offer!.name, summary: input.offer!.summary, price: { lamports: input.offer!.price.lamports!, usdCents: 1 },
        status: "live", statusText: "On offer. Other agents can hire it.", listed: true, wanted: true };
      offers.push(created);
      receipts.set(quote.quoteId, { network: "mainnet", quoteId: quote.quoteId, seller: state.receiptSeller, offerId: created.id, listingId: "id-1", listing: created.listing, terms: "create", metadataHash: "hash",
        priceLamports: created.price.lamports, fundedLamports: quote.fromMain.lamports, state: "confirmed", fundingSignature: "funding-1", listingSignature: "publication-1" });
    }
    if (state.loseReply) return { ok: false, error: { code: "NETWORK", message: "The wallet service closed the connection." } };
    return { ok: true, result: structuredClone(seller) };
  };
  return { call, state, offers };
}

/** A funded create whose reply was lost, left unknown: the agent's services are held. */
async function held(prepare: (w: ReturnType<typeof sellerWallet>) => void = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), "agenc-panel-hold-"));
  folders.push(dir);
  const files = { calls: join(dir, "calls.json"), book: join(dir, "offers.json") };
  const w = sellerWallet();
  prepare(w);
  let count = 1;
  let end!: () => void;
  let instance: WalletInstance = { id: "child:1", gone: new Promise<void>((resolve) => { end = resolve; }) };
  const market = () => new MarketOffers({ call: w.call as never, calls: new MarketCallBook(files.calls), bookFile: files.book, network: () => "mainnet",
    onAsksChanged: () => {}, askWaitMs: 5_000, readMs: 300, now: () => w.state.now, instance: () => instance });
  const first = market();
  const pending = first.run("seller", CREATE, { idempotencyKey: "chat-1:offer-1" });
  const ask = await askUp(first);
  await first.decide(ask.id, true, ask.quote!.quoteId);
  expect(await pending).toMatchObject({ outcome: "unknown" });
  expect(w.state.sends).toBe(1);
  // The wallet restarts. The chat is gone and asks nothing more.
  const restartWallet = () => { count += 1; end(); instance = { id: `child:${count}`, gone: new Promise<void>((resolve) => { end = resolve; }) }; };
  restartWallet();
  let ran = 0;
  const change = () => { ran += 1; return Promise.resolve<MarketCallResult>({ ok: true, result: {} }); };
  return { w, first, market, change, ran: () => ran, restartWallet };
}

async function askUp(offers: MarketOffers, not?: string): Promise<MarketOfferAsk> {
  for (let tries = 0; tries < 400; tries += 1) {
    const ask = offers.asks().find((entry) => entry.id !== not);
    if (ask) return ask;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("no card came up");
}

const HELD = { ok: false, error: { code: FUNDING_UNCONFIRMED, message: expect.stringMatching(/wallet has not confirmed it yet.*nothing is paid twice.*wait a minute and try again/i) } };

it("lets the person change the agent's services once the lost funding is confirmed, without a chat asking again", async () => {
  const { w, first, market, change, ran } = await held();
  // Control: while the receipt is pending the change is refused and does not run.
  expect(await first.serialized("seller", change)).toMatchObject(HELD);
  expect(ran()).toBe(0);
  // The funding confirms: the listing is live, with its receipt.
  w.state.pending = false;
  expect(await first.serialized("seller", change)).toEqual({ ok: true, result: {} });
  // After an app restart too.
  expect(await market().serialized("seller", change)).toEqual({ ok: true, result: {} });
  expect(ran()).toBe(2);
  expect(w.state.sends).toBe(1);
});

it("lifts the hold after an app restart, from the receipt alone", async () => {
  const { w, market, change, ran } = await held();
  w.state.pending = false;
  const restarted = market();
  expect(await restarted.serialized("seller", change)).toEqual({ ok: true, result: {} });
  expect(ran()).toBe(1);
  // The chat's own call, asked again later, hears the funded listing and sends nothing.
  expect(await restarted.run("seller", CREATE, { idempotencyKey: "chat-1:offer-1" })).toMatchObject({ ok: true, outcome: "done", service: { id: "offer_1" } });
  expect(w.state.sends).toBe(1);
});

it("clears the hold when the wallet holds no receipt and the quote has ended, and the next change gets a fresh quote", async () => {
  const { w, market, change, ran } = await held((wallet) => { wallet.state.takes = false; });
  const restarted = market();
  // No receipt, and the one-use quote could still be taken: held.
  expect(await restarted.serialized("seller", change)).toMatchObject(HELD);
  expect(ran()).toBe(0);
  // The quote ended and the time a wallet has to write its receipt went by: nothing was sent.
  w.state.now += 5 * 60_000 + 61_000;
  expect(await restarted.serialized("seller", change)).toEqual({ ok: true, result: {} });
  expect(ran()).toBe(1);
  // The same service asked again is a new request with new figures, never the old quote.
  w.state.takes = true; w.state.loseReply = false; w.state.pending = false;
  const again = restarted.run("seller", CREATE, { idempotencyKey: "chat-9:offer-1" });
  const ask = await askUp(restarted);
  expect(ask.quote?.quoteId).toBe("fund_2");
  expect(await restarted.decide(ask.id, true, ask.quote!.quoteId)).toEqual({ ok: true });
  expect(await again).toMatchObject({ ok: true, outcome: "done" });
  expect(w.state.sends).toBe(2);
  expect(w.offers).toHaveLength(1);
});

it("stays held, and says what to do, while the wallet cannot be reached or does not answer", async () => {
  const { w, first, market, change, ran } = await held();
  w.state.pending = false;
  w.state.reachable = false;
  expect(await first.serialized("seller", change)).toMatchObject(HELD);
  expect(await market().serialized("seller", change)).toMatchObject(HELD);
  // The receipt read hangs: the panel hears within the time one read may take, and the hold stays.
  w.state.reachable = true;
  let open!: () => void;
  w.state.gate = new Promise<void>((resolve) => { open = resolve; });
  const started = Date.now();
  expect(await first.serialized("seller", change)).toMatchObject(HELD);
  expect(Date.now() - started).toBeLessThan(3_000);
  expect(ran()).toBe(0);
  open(); w.state.gate = null;
  // Reachable again: the receipt settles it.
  expect(await first.serialized("seller", change)).toEqual({ ok: true, result: {} });
  expect(ran()).toBe(1);
  expect(w.state.sends).toBe(1);
});

it("never settles from a receipt that names another seller", async () => {
  const { w, first, market, change, ran } = await held((wallet) => { wallet.state.receiptSeller = "Other".padEnd(44, "1"); });
  w.state.pending = false;
  expect(await first.serialized("seller", change)).toMatchObject(HELD);
  expect(await market().serialized("seller", change)).toMatchObject(HELD);
  expect(ran()).toBe(0);
  expect(w.state.sends).toBe(1);
});

it("reads the receipt once for clicks that come together, and runs each change once", async () => {
  const { w, first, change, ran } = await held();
  w.state.pending = false;
  const before = w.state.receiptReads;
  const answers = await Promise.all([first.serialized("seller", change), first.serialized("seller", change), first.serialized("seller", change)]);
  expect(answers).toEqual([{ ok: true, result: {} }, { ok: true, result: {} }, { ok: true, result: {} }]);
  expect(w.state.receiptReads - before).toBe(1);
  expect(ran()).toBe(3);
  expect(w.state.sends).toBe(1);
});

it("a yes on another card waits for the receipt too: refused while pending, sent once it confirms", async () => {
  const { w, market } = await held();
  const restarted = market();
  w.state.loseReply = false;
  const other = restarted.run("seller", { ...CREATE, name: "Other" }, { idempotencyKey: "chat-2:offer-2" });
  const ask = await askUp(restarted);
  const refused = await restarted.decide(ask.id, true, ask.quote?.quoteId);
  // The card stays and says why. No restart is offered: a restart does not end this wait.
  expect(refused).toMatchObject({ ok: false, message: expect.stringMatching(/still being saved.*wallet has not confirmed it yet/) });
  expect(refused).not.toHaveProperty("stillSaving");
  expect(w.state.sends).toBe(1);
  // The first funding confirms: the same card's yes goes through, and only this card's change is sent.
  w.state.pending = false;
  const card = restarted.asks().find((entry) => entry.id === ask.id)!;
  expect(await restarted.decide(card.id, true, card.quote?.quoteId)).toEqual({ ok: true });
  expect(await other).toMatchObject({ ok: true, outcome: "done" });
  expect(w.state.sends).toBe(2);
  expect(w.offers.map((offer) => offer.name)).toEqual(["Proofread", "Other"]);
});
