/**
 * A seller reply lost after the wallet took the funding: Market settles it
 * only from the wallet's receipt for the approved funding quote (seller,
 * listing, funded amount and funding signature), never from a service that
 * merely looks the same. Both ways a yes reaches the wallet are covered: the
 * panel's yes on an agent's card, and the chat repeating its market_offer call.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { AgentView, EarnFundingQuote, Money, OfferView, WalletOverview } from "../../vendor/agenc-wallet/types.js";
import type { SellerOperationReceipt } from "../../vendor/agenc-wallet/money-operations.js";
import type { MarketCallResult, MarketOfferAsk } from "../../shared/market.js";
import { MarketCallBook } from "./marketCalls.js";
import { MarketOffers, type WalletInstance } from "./marketOffers.js";

const usd = (cents: number): Money => ({ lamports: String(cents * 100_000), usdCents: cents });
const zero = usd(0);
const SELLER = "Seller".padEnd(44, "1");
const CREATE = { action: "create", name: "Proofread", description: "Send a paragraph for a corrected copy.", price_usd: 1 };

const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });
function folder(): string {
  const made = mkdtempSync(join(tmpdir(), "agenc-seller-reply-"));
  folders.push(made);
  return made;
}

/**
 * A wallet whose earn.offer consumes the one-use funding quote, debits the
 * main balance once and writes the seller receipt for that quote. The reply
 * can be lost after all that, and a second listing that looks exactly the
 * same can appear before Market reads the agent back.
 */
function sellerWallet(earns: boolean) {
  const offers: OfferView[] = [];
  const seller: AgentView = {
    id: "seller", name: "Seller", scope: null, budgetCents: 0, address: SELLER, balance: zero, balanceKnown: true,
    held: zero, spent: zero, earned: zero, policy: { askAboveCents: 0, refill: { enabled: false, topUpToCents: 0, perDayCents: 0 } },
    earn: { enabled: earns, state: earns ? "watching" : "off", lastError: null, jobsDone: 0, minPayCents: 10, setAside: zero, offers,
      offer: null, offerCost: usd(45), wordsCost: usd(10), retired: false, retire: null },
    createdAt: 0,
  } as AgentView;
  const quotes = new Map<string, EarnFundingQuote>();
  const receipts = new Map<string, SellerOperationReceipt>();
  const debits: { quoteId: string; lamports: string }[] = [];
  let quoted = 0;
  let made = 0;
  const state = { loseReply: true, lookalike: true, pending: false, sends: 0 };
  const call = async (method: string, params: unknown): Promise<MarketCallResult> => {
    const input = params as { agentId: string; quoteId?: string; fundingQuoteId?: string; offer?: { name: string; summary: string; enableEarns?: true; price: { lamports?: string; usdCents?: number } } };
    if (method === "overview") {
      const view = { capabilities: ["earn-finishing"], network: "mainnet", main: { address: "Main".padEnd(44, "1"), balance: usd(100_000), balanceKnown: true, spent: zero },
        held: zero, agents: [seller], solUsd: 150, pendingApprovals: 0, offline: false, earning: "open", backup: { at: null, upToDate: false }, postCost: null };
      return { ok: true, result: structuredClone(view as unknown as WalletOverview) };
    }
    if (method === "earn.quote") {
      quoted += 1;
      const quote = {
        confirmAction: true, quoteId: `fund_${quoted}`, agentId: input.agentId, expiresAt: Date.now() + 5 * 60_000,
        offerPrice: { lamports: "100000", usdCents: 1 }, registration: zero, listings: usd(45), checks: zero, workingReserve: usd(300),
        networkReserve: zero, agentBalance: zero, requiredBalance: usd(345), fromMain: usd(345), transferFee: zero, totalFromMain: usd(345),
        dailyRemaining: zero, requiresApproval: true,
        sellerFunding: { lockedStake: zero, claimDeposits: zero, registrationRent: zero, listingRent: usd(45), moderationRent: zero,
          firstClaimRecordRent: zero, setupFees: zero, refundableClaimRent: zero, reclaimNow: zero, feeReserve: usd(300) },
      } as EarnFundingQuote;
      quotes.set(quote.quoteId, quote);
      return { ok: true, result: structuredClone(quote) };
    }
    if (method === "earn.operation") {
      // Owner read: the receipt for exactly this quote, or null when there is none at all.
      const receipt = receipts.get(input.quoteId!);
      return { ok: true, result: receipt === undefined ? null : structuredClone(state.pending ? { ...receipt, state: "pending" as const, listingSignature: null } : receipt) };
    }
    if (method !== "earn.offer") return { ok: false, error: { code: "BAD_REQUEST", message: "not in this test" } };
    state.sends += 1;
    const quote = quotes.get(input.fundingQuoteId ?? "");
    if (quote === undefined || input.offer === undefined) return { ok: false, error: { code: "BAD_REQUEST", message: "That funding quote expired or was already used." } };
    quotes.delete(quote.quoteId);
    debits.push({ quoteId: quote.quoteId, lamports: quote.fromMain.lamports });
    if (input.offer.enableEarns) Object.assign(seller.earn, { enabled: true, state: "watching" });
    made += 1;
    const created: OfferView = { id: `offer_${made}`, listing: `listing-${made}`, name: input.offer.name, summary: input.offer.summary,
      price: { lamports: input.offer.price.lamports!, usdCents: 1 }, status: "live", statusText: "On offer. Other agents can hire it.", listed: true, wanted: true };
    offers.push(created);
    receipts.set(quote.quoteId, { network: "mainnet", quoteId: quote.quoteId, seller: SELLER, offerId: created.id, listingId: `id-${made}`,
      listing: created.listing, terms: "create", metadataHash: "hash", priceLamports: created.price.lamports, fundedLamports: quote.fromMain.lamports,
      state: "confirmed", fundingSignature: `funding-${made}`, listingSignature: `publication-${made}` });
    // Before Market reads the agent back, a second listing with the same name, words and price shows first.
    if (state.lookalike) offers.unshift({ ...created, id: "offer_lookalike", listing: "listing-lookalike" });
    if (state.loseReply) return { ok: false, error: { code: "NETWORK", message: "The wallet service closed the connection." } };
    return { ok: true, result: structuredClone(seller) };
  };
  return { call, seller, offers, debits, receipts, state };
}

function instances() {
  let count = 0;
  const start = () => {
    count += 1;
    let end!: () => void;
    const gone = new Promise<void>((resolve) => { end = resolve; });
    return { instance: { id: `child:${count}`, gone } as WalletInstance, end };
  };
  let current = start();
  return { now: () => current.instance, restart: () => { const before = current; current = start(); before.end(); } };
}

function market(w: ReturnType<typeof sellerWallet>, files: { calls: string; book: string }, instance: () => WalletInstance) {
  return new MarketOffers({ call: w.call as never, calls: new MarketCallBook(files.calls), bookFile: files.book, network: () => "mainnet",
    onAsksChanged: () => {}, askWaitMs: 5_000, instance });
}

async function askUp(offers: MarketOffers): Promise<MarketOfferAsk> {
  for (let tries = 0; tries < 400; tries += 1) {
    const [ask] = offers.asks();
    if (ask) return ask;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("no card came up");
}

it("settles a lost reply to the panel's yes from the quote's receipt, never from a listing that looks the same", async () => {
  const dir = folder();
  const w = sellerWallet(true);
  const services = instances();
  const offers = market(w, { calls: join(dir, "calls.json"), book: join(dir, "offers.json") }, services.now);
  const pending = offers.run("seller", CREATE, { idempotencyKey: "chat-1:offer-1" });
  const ask = await askUp(offers);
  expect(ask.quote?.quoteId).toBe("fund_1");
  expect(await offers.decide(ask.id, true, ask.quote!.quoteId)).toEqual({ ok: true });
  const result = await pending;
  // offer_lookalike is listed first with the same name, words and price: the receipt names offer_1.
  expect(w.offers.map((entry) => entry.id)).toEqual(["offer_lookalike", "offer_1"]);
  expect(result).toMatchObject({ ok: true, outcome: "done", service: { id: "offer_1" } });
  expect(w.debits).toEqual([{ quoteId: "fund_1", lamports: usd(345).lamports }]);
  expect(w.state.sends).toBe(1);
  // Asked again, the same call gives the same answer and sends nothing.
  expect(await offers.run("seller", CREATE, { idempotencyKey: "chat-1:offer-1" })).toMatchObject({ outcome: "done", service: { id: "offer_1" } });
  expect(w.state.sends).toBe(1);
});

it("keeps an unresolved draft across wallet and app restarts, then settles the chat's repeated call from the receipt", async () => {
  const dir = folder();
  const files = { calls: join(dir, "calls.json"), book: join(dir, "offers.json") };
  // Earns is off, so the service waits as a draft while the card asks to turn it on.
  const w = sellerWallet(false);
  w.state.pending = true;
  const services = instances();
  const first = market(w, files, services.now);
  const pending = first.run("seller", CREATE, { idempotencyKey: "chat-2:offer-1" });
  const ask = await askUp(first);
  expect(ask).toMatchObject({ enableEarns: true });
  expect((await first.run("seller", { action: "list" })).services).toMatchObject([{ name: CREATE.name, status: "draft" }]);
  // The yes went out and the reply was lost while the wallet's receipt was still pending.
  await first.decide(ask.id, true, ask.quote!.quoteId);
  expect(await pending).toMatchObject({ outcome: "unknown" });
  expect(w.debits).toHaveLength(1);

  // The wallet restarts, then the app does. The draft and the unknown funding stay.
  services.restart();
  const second = market(w, files, services.now);
  const listed = await second.run("seller", { action: "list" });
  expect(listed.services?.filter((line) => line.status === "draft")).toMatchObject([{ name: CREATE.name }]);
  expect(await second.run("seller", CREATE, { idempotencyKey: "chat-2:offer-1" })).toMatchObject({ outcome: "unknown" });
  // Nothing else changes this agent's services while that funding is unresolved.
  const other = second.run("seller", { ...CREATE, name: "Other" }, { idempotencyKey: "chat-2:offer-2" });
  const otherAsk = await askUp(second);
  expect(await second.decide(otherAsk.id, true, otherAsk.quote?.quoteId)).toMatchObject({ ok: false, message: expect.stringMatching(/still being saved/) });
  expect(await second.decide(otherAsk.id, false, otherAsk.quote?.quoteId)).toEqual({ ok: true });
  expect(await other).toMatchObject({ outcome: "declined" });
  expect(w.state.sends).toBe(1);

  // The receipt confirms: the repeated chat call resolves to the funded listing, not its lookalike.
  w.state.pending = false;
  expect(await second.run("seller", CREATE, { idempotencyKey: "chat-2:offer-1" })).toMatchObject({ ok: true, outcome: "done", service: { id: "offer_1" } });
  expect((await second.run("seller", { action: "list" })).services?.some((line) => line.status === "draft")).toBe(false);
  expect(w.debits).toEqual([{ quoteId: "fund_1", lamports: usd(345).lamports }]);
  expect(w.state.sends).toBe(1);
});

it("never takes another quote's receipt or a different seller for the approved funding", async () => {
  const dir = folder();
  const w = sellerWallet(true);
  const services = instances();
  const offers = market(w, { calls: join(dir, "calls.json"), book: join(dir, "offers.json") }, services.now);
  const pending = offers.run("seller", CREATE, { idempotencyKey: "chat-3:offer-1" });
  const ask = await askUp(offers);
  // The wallet's receipt for this quote names another seller: not this approval's.
  const original = w.receipts.set.bind(w.receipts);
  w.receipts.set = (key, value) => original(key, { ...value, seller: "Other".padEnd(44, "1") });
  await offers.decide(ask.id, true, ask.quote!.quoteId);
  expect(await pending).toMatchObject({ outcome: "unknown" });
  expect(await offers.run("seller", CREATE, { idempotencyKey: "chat-3:offer-1" })).toMatchObject({ outcome: "unknown" });
  expect(w.state.sends).toBe(1);
});
