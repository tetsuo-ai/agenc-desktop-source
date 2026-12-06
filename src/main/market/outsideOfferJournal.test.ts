/**
 * A connected outside agent (Codex, Claude Code, opencode and the others)
 * that sends market_offer with no operation_id. The change is named by its
 * terms in the purchase journal: asked again while it waits, after it went to
 * the wallet or after it was paid, it is answered from its record and nothing
 * is sent again. Only a call that is over with nothing sent (a no, a lapse, a
 * refusal) lets the same change be asked again, and that always makes a new
 * card for the person. Real MarketOffers, call book and journal on disk, the
 * real tool server; a pretend wallet that counts every debit.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it } from "vitest";
import type { WalletClient } from "../../vendor/agenc-wallet/socket-client.js";
import type { AgentView, EarnFundingQuote, Money, OfferView, WalletOverview } from "../../vendor/agenc-wallet/types.js";
import type { MarketCallResult } from "../../shared/market.js";
import { installDesktopSchemaBoundary } from "../desktopSchemaBoundary.js";
import { callKey, MarketCallBook, type CallRecord } from "./marketCalls.js";
import { MarketOffers, offerCallEndedUnsent } from "./marketOffers.js";
import { registerMarketTools } from "./marketTools.js";

const usd = (cents: number): Money => ({ lamports: String(cents * 100_000), usdCents: cents });
const zero = usd(0);
const SELLER = "Seller".padEnd(44, "1");
const CREATE = { action: "create", name: "Proofread", description: "Send a paragraph for a corrected copy.", price_usd: 1 };
const OTHER = { action: "create", name: "Summaries", description: "Send a text for a short summary.", price_usd: 2 };

const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

/** A wallet whose earn.offer takes a one-use funding quote, debits once and keeps the receipt. */
function sellerWallet(earns: boolean) {
  const offers: OfferView[] = [];
  const seller = {
    id: "seller", name: "Seller", scope: null, budgetCents: 0, address: SELLER, balance: zero, balanceKnown: true,
    held: zero, spent: zero, earned: zero, policy: { askAboveCents: 0, refill: { enabled: false, topUpToCents: 0, perDayCents: 0 } },
    earn: { enabled: earns, state: earns ? "watching" : "off", lastError: null, jobsDone: 0, minPayCents: 10, setAside: zero, offers,
      offer: null, offerCost: usd(45), wordsCost: usd(10), retired: false, retire: null },
    createdAt: 0,
  } as unknown as AgentView;
  const quotes = new Map<string, EarnFundingQuote>();
  const receipts = new Map<string, unknown>();
  const debits: string[] = [];
  const state = { quoted: 0, sends: 0, loseReply: false, refuse: false };
  const call = async (method: string, params: unknown): Promise<MarketCallResult> => {
    const input = params as { agentId: string; quoteId?: string; fundingQuoteId?: string; offerId?: string;
      offer?: { name: string; summary: string; enableEarns?: true; price: { lamports?: string } } | null };
    if (method === "overview") {
      const view = { capabilities: ["earn-finishing"], network: "mainnet", main: { address: "Main".padEnd(44, "1"), balance: usd(100_000), balanceKnown: true, spent: zero },
        held: zero, agents: [seller], solUsd: 150, pendingApprovals: 0, offline: false, earning: "open", backup: { at: null, upToDate: false }, postCost: null };
      return { ok: true, result: structuredClone(view as unknown as WalletOverview) };
    }
    if (method === "earn.quote") {
      state.quoted += 1;
      const quote = {
        confirmAction: true, quoteId: `fund_${state.quoted}`, agentId: input.agentId, expiresAt: Date.now() + 5 * 60_000,
        offerPrice: { lamports: "100000", usdCents: 1 }, registration: zero, listings: usd(45), checks: zero, workingReserve: usd(300),
        networkReserve: zero, agentBalance: zero, requiredBalance: usd(345), fromMain: usd(345), transferFee: zero, totalFromMain: usd(345),
        dailyRemaining: zero, requiresApproval: true,
        sellerFunding: { lockedStake: zero, claimDeposits: zero, registrationRent: zero, listingRent: usd(45), moderationRent: zero,
          firstClaimRecordRent: zero, setupFees: zero, refundableClaimRent: zero, reclaimNow: zero, feeReserve: usd(300) },
      } as EarnFundingQuote;
      quotes.set(quote.quoteId, quote);
      return { ok: true, result: structuredClone(quote) };
    }
    if (method === "earn.operation") return { ok: true, result: structuredClone(receipts.get(input.quoteId!) ?? null) };
    if (method !== "earn.offer") return { ok: false, error: { code: "BAD_REQUEST", message: "not in this test" } };
    state.sends += 1;
    if (input.offer === null || input.offer === undefined) {
      const target = offers.find((entry) => entry.id === input.offerId)!;
      Object.assign(target, { wanted: false, status: "paused", statusText: "Off offer." });
      return { ok: true, result: structuredClone(seller) };
    }
    if (state.refuse) return { ok: false, error: { code: "NOT_ENOUGH_MONEY", message: "There is not enough money in the main balance. Nothing was sent." } };
    const quote = quotes.get(input.fundingQuoteId ?? "");
    if (quote === undefined) return { ok: false, error: { code: "BAD_REQUEST", message: "That funding quote expired or was already used." } };
    quotes.delete(quote.quoteId);
    debits.push(quote.quoteId);
    if (input.offer.enableEarns) Object.assign(seller.earn, { enabled: true, state: "watching" });
    const id = `offer_${offers.length + 1}`;
    const created = { id, listing: `listing-${id}`, name: input.offer.name, summary: input.offer.summary,
      price: { lamports: input.offer.price.lamports!, usdCents: 1 }, status: "live", statusText: "On offer. Other agents can hire it.", listed: true, wanted: true } as OfferView;
    offers.push(created);
    receipts.set(quote.quoteId, { network: "mainnet", quoteId: quote.quoteId, seller: SELLER, offerId: id, listingId: `id-${id}`,
      listing: created.listing, terms: "create", metadataHash: "hash", priceLamports: created.price.lamports, fundedLamports: quote.fromMain.lamports,
      state: "confirmed", fundingSignature: `funding-${id}`, listingSignature: `publication-${id}` });
    if (state.loseReply) return { ok: false, error: { code: "NETWORK", message: "The wallet service closed the connection." } };
    return { ok: true, result: structuredClone(seller) };
  };
  return { call, offers, debits, state };
}

/** Desktop as one connected outside agent sees it. `restart` is a new app run over the same files, as after a crash: nothing is tidied first. */
function desktop(earns = true, options: { askTtlMs?: number; askWaitMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "agenc-offer-journal-"));
  closers.push(() => rmSync(dir, { recursive: true, force: true }));
  const w = sellerWallet(earns);
  const installation = { id: "install-1", project: "shared", journal: join(dir, "market-purchase-intents") };
  const start = () => {
    const calls = new MarketCallBook(join(dir, "market-calls.json"));
    const offers = new MarketOffers({ call: w.call as never, calls, bookFile: join(dir, "offers.json"), network: () => "mainnet",
      onAsksChanged: () => {}, ...(options.askTtlMs !== undefined && { askTtlMs: options.askTtlMs }), ...(options.askWaitMs !== undefined && { askWaitMs: options.askWaitMs }) });
    return { calls, offers };
  };
  let run = start();
  /** A new bridge process: its own binding and tool server, no Core call metadata. */
  const connect = async () => {
    const server = new McpServer({ name: "agenc-desktop-control", version: "1.0.0" });
    installDesktopSchemaBoundary(server);
    const client = { role: "agent", agentId: "seller", call: async () => ({}), close: () => {} } as unknown as WalletClient;
    registerMarketTools(server, { agentConnection: async () => ({ client, agentId: "seller" }), offers: run.offers, calls: run.calls, callScope: () => "mainnet" },
      null, { installation, standingConnection: () => true });
    const tools = new Client({ name: "outside", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), tools.connect(b)]);
    closers.push(() => tools.close(), () => server.close());
    return async (args: Record<string, unknown>) => {
      const result = await tools.callTool({ name: "market_offer", arguments: args });
      const body = (result.content as { text: string }[])[0]!.text;
      try { return JSON.parse(body) as Record<string, unknown>; } catch { return { thrown: body }; }
    };
  };
  const yes = async () => { const [card] = run.offers.asks(); return run.offers.decide(card!.id, true, card!.quote?.quoteId); };
  const no = async () => { const [card] = run.offers.asks(); return run.offers.decide(card!.id, false, card!.quote?.quoteId); };
  return { w, connect, yes, no, cards: () => run.offers.asks(), restart: () => { run = start(); }, record: (id: unknown) => run.calls.get(callKey("mainnet", "seller", String(id))) };
}

describe("a connected agent's market_offer with no operation_id", () => {
  it.each([[true, "Earns already on"], [false, "a first-time seller, whose declined service stays a private draft"]])(
    "asks the person again after a no, with a new card each time, and pays once for the one yes (%s: %s)", async (earns) => {
      const d = desktop(earns);
      const offer = await d.connect();
      const first = await offer(CREATE);
      expect(first).toMatchObject({ ok: true, outcome: "waiting" });
      expect(await d.no()).toEqual({ ok: true });
      expect(d.cards()).toHaveLength(0);
      // The person changes their mind: the same words again make a new card, as a new operation.
      const second = await offer(CREATE);
      expect(second, JSON.stringify(second)).toMatchObject({ ok: true, outcome: "waiting" });
      expect(second.operation_id).not.toBe(first.operation_id);
      expect(d.cards()).toHaveLength(1);
      expect(d.w.state.sends).toBe(0);
      // A no again, and once more: every ask is a card the person sees, and nothing is ever sent without a yes.
      expect(await d.no()).toEqual({ ok: true });
      const third = await offer(CREATE);
      expect(third).toMatchObject({ ok: true, outcome: "waiting" });
      expect(new Set([first.operation_id, second.operation_id, third.operation_id]).size).toBe(3);
      expect(d.cards()).toHaveLength(1);
      expect(d.w.state.sends).toBe(0);
      expect(await d.yes()).toEqual({ ok: true });
      expect(d.w.debits).toHaveLength(1);
      // Asked again after it was paid, from this bridge or a new one: the first answer, no card, nothing sent.
      for (const ask of [offer, await d.connect()]) {
        const again = await ask(CREATE);
        expect(again).toMatchObject({ ok: true, outcome: "done", operation_id: third.operation_id, note: expect.stringContaining("operation_id") });
      }
      expect(d.cards()).toHaveLength(0);
      expect(d.w.state.sends).toBe(1);
      expect(d.w.debits).toHaveLength(1);
      // The declined operations stay declined under their own ids: an old id never makes a card or a payment.
      expect(await offer({ ...CREATE, operation_id: first.operation_id })).toMatchObject({ ok: false, outcome: "declined" });
      expect(d.cards()).toHaveLength(0);
      expect(d.w.state.sends).toBe(1);
    });

  it("keeps one card while the same change is asked again and again before the person answers", async () => {
    const d = desktop();
    const offer = await d.connect();
    const first = await offer(CREATE);
    const again = await (await d.connect())(CREATE);
    expect(again).toMatchObject({ ok: true, outcome: "waiting", operation_id: first.operation_id });
    expect(again.note).toBeUndefined();
    expect(d.cards()).toHaveLength(1);
    expect(d.w.state.quoted).toBe(1);
    expect(await d.yes()).toEqual({ ok: true });
    expect(await offer(CREATE)).toMatchObject({ outcome: "done", operation_id: first.operation_id });
    expect(d.w.debits).toHaveLength(1);
  });

  it("answers a change whose reply was lost from the wallet's receipt, across a restart, and never sends it again", async () => {
    const d = desktop();
    const offer = await d.connect();
    const first = await offer(CREATE);
    d.w.state.loseReply = true;
    await d.yes();
    expect(d.w.debits).toHaveLength(1);
    d.restart();
    const again = await (await d.connect())(CREATE);
    expect(again).toMatchObject({ ok: true, outcome: "done", operation_id: first.operation_id });
    expect(await (await d.connect())(CREATE)).toMatchObject({ outcome: "done", operation_id: first.operation_id });
    expect(d.cards()).toHaveLength(0);
    expect(d.w.state.sends).toBe(1);
    expect(d.w.debits).toHaveLength(1);
  });

  it("does not take a change the wallet refused after the yes as never sent: it keeps its answer and says how to ask anew", async () => {
    const d = desktop();
    const offer = await d.connect();
    const first = await offer(CREATE);
    d.w.state.refuse = true;
    expect(await d.yes()).toMatchObject({ ok: false, message: expect.stringContaining("not enough money") });
    expect(await d.no()).toEqual({ ok: true });
    expect(offerCallEndedUnsent(d.record(first.operation_id))).toBe(false);
    const again = await offer(CREATE);
    expect(again).toMatchObject({ ok: false, outcome: "declined", operation_id: first.operation_id, note: expect.stringContaining("new UUID") });
    expect(d.cards()).toHaveLength(0);
    expect(d.w.state.sends).toBe(1);
    // A deliberate new ask is a new operation and a new card.
    d.w.state.refuse = false;
    expect(await offer({ ...CREATE, operation_id: "01932c07-209c-7401-9658-4e8a9d8f2d0e" })).toMatchObject({ outcome: "waiting" });
    expect(d.cards()).toHaveLength(1);
  });

  it("asks again after the card lapsed, and after Desktop restarted while it waited", async () => {
    const d = desktop(true, { askTtlMs: 40 });
    const offer = await d.connect();
    const first = await offer(CREATE);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(d.cards()).toHaveLength(0);
    const second = await offer(CREATE);
    expect(second, JSON.stringify(second)).toMatchObject({ ok: true, outcome: "waiting" });
    expect(second.operation_id).not.toBe(first.operation_id);
    // Desktop restarts while the second card waits: the first call after it hears that it ended, the next asks anew.
    d.restart();
    const afterRestart = await d.connect();
    expect(await afterRestart(CREATE)).toMatchObject({ ok: false, outcome: "refused", operation_id: second.operation_id, message: expect.stringContaining("Nothing was sent") });
    const third = await afterRestart(CREATE);
    expect(third, JSON.stringify(third)).toMatchObject({ ok: true, outcome: "waiting" });
    expect(third.operation_id).not.toBe(second.operation_id);
    expect(d.cards()).toHaveLength(1);
    expect(d.w.state.sends).toBe(0);
  });

  it("makes a second, different change, and pauses the first, each as its own operation", async () => {
    const d = desktop(true, { askWaitMs: 20 });
    const offer = await d.connect();
    const first = await offer(CREATE);
    expect(await d.yes()).toEqual({ ok: true });
    const second = await offer(OTHER);
    expect(second, JSON.stringify(second)).toMatchObject({ ok: true, outcome: "waiting" });
    expect(second.operation_id).not.toBe(first.operation_id);
    expect(await d.yes()).toEqual({ ok: true });
    expect(d.w.debits).toHaveLength(2);
    const pause = await offer({ action: "pause", service: "offer_1" });
    expect(pause, JSON.stringify(pause)).toMatchObject({ ok: true, outcome: "waiting" });
    expect(new Set([first.operation_id, second.operation_id, pause.operation_id]).size).toBe(3);
    // The first change, asked again in between, is still answered from its own record.
    expect(await offer(CREATE)).toMatchObject({ outcome: "done", operation_id: first.operation_id });
    expect(d.w.debits).toHaveLength(2);
  });

  it("refuses an operation_id that names another change with a sentence about service changes, and takes any UUID in either case", async () => {
    const d = desktop();
    const offer = await d.connect();
    const id = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
    expect(await offer({ ...CREATE, operation_id: id.toUpperCase() })).toMatchObject({ outcome: "waiting", operation_id: id });
    // The same id in lower case is the same operation: still one card.
    expect(await offer({ ...CREATE, operation_id: id })).toMatchObject({ outcome: "waiting", operation_id: id });
    expect(d.cards()).toHaveLength(1);
    const reused = await offer({ ...OTHER, operation_id: id });
    expect(reused).toMatchObject({ ok: false, outcome: "refused", message: expect.stringContaining("operation_id") });
    expect(String(reused.message)).not.toMatch(/purchase|payer/);
    expect(d.cards()).toHaveLength(1);
    expect(await offer({ ...OTHER, operation_id: "01932c07-209c-7401-9658-4e8a9d8f2d0e" })).toMatchObject({ outcome: "waiting" });
    expect(d.cards()).toHaveLength(2);
    expect(d.w.state.sends).toBe(0);
  });
});

describe("which kept calls are over with nothing sent", () => {
  const record = (patch: Partial<CallRecord>): CallRecord => ({ key: "k", tool: "market_offer", network: "mainnet", agentId: "seller", callId: "c", ask: "a",
    state: "final", createdAt: 1, updatedAt: 1, ...patch });
  const create = { kind: "create", name: "Proofread", summary: "s", price: { usdCents: 100 }, draftId: null };
  const no = { ok: false, outcome: "declined", message: "The user said no. Nothing was sent." };
  it("takes a no, a lapse, a refusal or a draft before anything went out, and a room setup that ended before the change was sent", () => {
    expect(offerCallEndedUnsent(record({ result: no, intent: create }))).toBe(true);
    expect(offerCallEndedUnsent(record({ result: { ok: false, outcome: "refused", message: "lapsed" } }))).toBe(true);
    expect(offerCallEndedUnsent(record({ result: { ok: true, outcome: "draft", message: "Saved as a draft." } }))).toBe(true);
    expect(offerCallEndedUnsent(record({ result: no, sentAt: 5, intent: { ...create, roomStage: "approved" } }))).toBe(true);
    expect(offerCallEndedUnsent(record({ result: no, sentAt: 5, intent: { ...create, roomStage: "ready" } }))).toBe(true);
  });
  it("never takes one that waits, is under way, went to the wallet, names a payment, settled or lost its answer", () => {
    expect(offerCallEndedUnsent(undefined)).toBe(false);
    for (const state of ["asked", "sending", "unknown", "sent"] as const) expect(offerCallEndedUnsent(record({ state, intent: create }))).toBe(false);
    expect(offerCallEndedUnsent(record({ result: no, sentAt: 5, intent: create }))).toBe(false);
    expect(offerCallEndedUnsent(record({ result: no, instance: "child:1", intent: create }))).toBe(false);
    expect(offerCallEndedUnsent(record({ result: { ok: false, outcome: "refused", message: "The wallet confirmed funding." }, sentAt: 5,
      intent: { ...create, roomStage: "ready", payment: { quoteId: "q", seller: SELLER, amount: "1" } } }))).toBe(false);
    expect(offerCallEndedUnsent(record({ result: { ok: true, outcome: "done", message: "On offer." } }))).toBe(false);
    expect(offerCallEndedUnsent(record({ result: { ok: true, outcome: "pending", message: "Leaving." } }))).toBe(false);
    expect(offerCallEndedUnsent(record({ result: { ok: false, outcome: "unknown", message: "Not known." } }))).toBe(false);
    expect(offerCallEndedUnsent(record({ compacted: true }))).toBe(false);
    expect(offerCallEndedUnsent(record({ tool: "market_hire", result: no }))).toBe(false);
  });
});
