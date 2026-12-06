/**
 * "One card, one approval" for a first-time seller on real money whose job
 * room must be downloaded. The wallet's funding quote lives five minutes; the
 * room is a 330 MB download plus a self-test (up to 120 s) plus a wallet
 * restart. The person's one yes survives a setup that outlasts the quote only
 * when the figures read again afterwards are exactly the ones they approved;
 * otherwise the card shows the new figures and nothing is sent. Real
 * MarketOffers, a pretend owner wallet that refuses an expired or used quote,
 * and a room step that takes as long as the test says.
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callKey, MarketCallBook } from "./marketCalls.js";
import { MarketOffers, movedWords, offerCallEndedUnsent, setupEndedWords } from "./marketOffers.js";
import type { MarketCallResult, MarketEarningState } from "../../shared/market.js";

const usd = (cents: number) => ({ lamports: String(cents * 100_000), usdCents: cents });
const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

function harness(roomMinutes: number, options: { hold?: boolean; lose?: boolean; readMs?: number; lockWaitMs?: number } = {}) {
  let now = 1_800_000_000_000;
  let downloaded = false;
  let takeJobs = false;
  let quotes = 0;
  const sent: Array<{ fundingQuoteId: string }> = [];
  const prepared: number[] = [];
  const finished: boolean[] = [];
  /** What the next quotes say; a test changes a figure here while the room is prepared. */
  const figures = { transferFee: 1, requiresApproval: true, fail: false };
  const agent = { id: "agent_1", name: "Codex", address: "Sell".padEnd(44, "1"),
    earn: { enabled: false, state: "off", retired: false, offers: [] as Array<Record<string, unknown>>, offerCost: usd(5), wordsCost: usd(1) } };
  const live: Record<string, { expiresAt: number; total: number }> = {};
  const quoted: unknown[] = [];
  /** A quote on mainnet: many Solana reads, as slow as the test holds it. */
  let quoteHeld: Promise<void> | null = null;
  const call = async (method: string, params: unknown): Promise<MarketCallResult> => {
    if (method === "overview") return { ok: true, result: { network: "mainnet", earning: downloaded && takeJobs ? "open" : "off", agents: [structuredClone(agent)] } };
    if (method === "earn.quote") {
      if (quoteHeld !== null) await quoteHeld;
      if (figures.fail) return { ok: false, error: { code: "NETWORK", message: "The wallet service closed the connection." } };
      quoted.push(structuredClone(params));
      const quoteId = `quote_${++quotes}`;
      live[quoteId] = { expiresAt: now + 5 * 60_000, total: 21 + figures.transferFee };
      return { ok: true, result: { quoteId, confirmAction: true, agentId: agent.id, expiresAt: live[quoteId]!.expiresAt, requiresApproval: figures.requiresApproval,
        offerPrice: usd(100), registration: usd(10), listings: usd(5), checks: usd(1), workingReserve: usd(4), networkReserve: usd(1),
        agentBalance: usd(0), requiredBalance: usd(21), fromMain: usd(21), transferFee: usd(figures.transferFee), totalFromMain: usd(21 + figures.transferFee), dailyRemaining: usd(0) } };
    }
    if (method === "earn.offer") {
      // The answer is lost: the funding may have landed.
      if (options.lose) return { ok: false, error: { code: "NETWORK", message: "The wallet service closed the connection." } };
      const { fundingQuoteId, offer } = params as { fundingQuoteId: string; offer: { name: string; summary: string } };
      // The wallet's own rule (wallet.ts #consumeFunding): a quote past its five minutes, or used, is refused.
      if (!live[fundingQuoteId] || live[fundingQuoteId]!.expiresAt <= now)
        return { ok: false, error: { code: "BAD_REQUEST", message: "That funding quote expired or was already used. Get a new quote." } };
      delete live[fundingQuoteId];
      sent.push(structuredClone(params) as { fundingQuoteId: string });
      agent.earn.enabled = true;
      agent.earn.offers.push({ id: "offer_1", name: offer.name, summary: offer.summary, price: usd(100), wanted: true, listed: true, status: "live", statusText: "On offer." });
      return { ok: true, result: structuredClone(agent) };
    }
    throw new Error(`unexpected ${method}`);
  };
  const earningState = (): MarketEarningState => ({ takeJobs, environment: null, effective: downloaded && takeJobs ? "open" : "off",
    room: downloaded ? { available: true } : { available: false, canDownload: true, bytes: 330_000_000, have: 0, reason: "The job room is not downloaded yet." } } as unknown as MarketEarningState);
  const folder = mkdtempSync(join(tmpdir(), "agenc-slow-room-"));
  folders.push(folder);
  const callsFile = join(folder, "calls.json");
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let started!: () => void;
  const roomStarted = new Promise<void>((resolve) => { started = resolve; });
  const start = () => new MarketOffers({
    call: call as never, earningState, network: () => "mainnet", bookFile: join(folder, "offers.json"), onAsksChanged: () => {}, now: () => now,
    ...(options.readMs !== undefined && { readMs: options.readMs }), ...(options.lockWaitMs !== undefined && { lockWaitMs: options.lockWaitMs }),
    calls: new MarketCallBook(callsFile, () => {}),
    // Download, self-test and the wallet restart: it takes `roomMinutes`, then the room is ready and Take jobs staged.
    prepareRoom: async () => {
      prepared.push(now);
      started();
      if (options.hold) await held;
      // Only the download is slow: a room already here is checked and switched on in a moment.
      if (!downloaded) now += roomMinutes * 60_000;
      downloaded = true; takeJobs = true;
      return null;
    },
    // Not committed: Take jobs is un-staged again. The downloaded room stays.
    finishRoom: async (_id, committed) => { finished.push(committed); if (!committed) takeJobs = false; },
  });
  return { offers: start(), restart: start, sent, prepared, finished, figures, agent, quoted, release, roomStarted, callsFile,
    tick: (ms: number) => { now += ms; }, clock: () => now,
    /** Hold every quote until the returned function is called. */
    holdQuotes: () => {
      let go!: () => void;
      quoteHeld = new Promise<void>((resolve) => { go = resolve; });
      return () => { quoteHeld = null; go(); };
    } };
}

const create = { action: "create", name: "Proofread", description: "Send a paragraph for a corrected copy.", price_usd: 1 };
const AGAIN = /figures changed since they were read, so nothing was sent/;

describe("first-time seller on real money: one card, one approval", () => {
  it("publishes on the one yes when the room is ready within the quote's five minutes, on the quote the card showed", async () => {
    const { offers, sent, finished } = harness(2);
    expect(await offers.run("agent_1", create)).toMatchObject({ outcome: "waiting" });
    const [card] = offers.asks();
    expect(card).toMatchObject({ enableEarns: true, roomSetup: { downloadBytes: 330_000_000, switchOn: true } });
    expect(await offers.decide(card!.id, true, card!.quote!.quoteId)).toEqual({ ok: true });
    expect(sent).toMatchObject([{ fundingQuoteId: "quote_1" }]);
    expect(finished).toEqual([true]);
  });

  it("publishes on the one yes when the room setup outlasts the quote and the figures read again are the same", async () => {
    const { offers, sent, tick, quoted, finished, prepared } = harness(6);
    expect(await offers.run("agent_1", create)).toMatchObject({ outcome: "waiting" });
    const [card] = offers.asks();
    tick(30_000); // the person reads the card for half a minute
    const decision = await offers.decide(card!.id, true, card!.quote!.quoteId);
    // The person approved every number on the card once. The download they approved took six minutes.
    expect(decision, JSON.stringify(decision)).toEqual({ ok: true });
    // One payment, on a quote the wallet still takes, for the same setup at the SOL price the card fixed.
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ fundingQuoteId: "quote_2", offer: { name: "Proofread", enableEarns: true, price: { lamports: usd(100).lamports } } });
    const setupId = (quoted[0] as { offer: { setupId: string } }).offer.setupId;
    expect(setupId).toMatch(/^[a-f0-9]{32}$/);
    expect(quoted).toHaveLength(2);
    expect(quoted[1]).toMatchObject({ agentId: "agent_1", offer: { setupId, enableEarns: true, price: { lamports: usd(100).lamports } } });
    expect((sent[0] as unknown as { offer: { setupId: string } }).offer.setupId).toBe(setupId);
    expect(prepared).toHaveLength(1);
    expect(finished).toEqual([true]);
    expect(offers.asks()).toHaveLength(0);
  });

  it.each([
    ["a fee", (h: ReturnType<typeof harness>) => { h.figures.transferFee = 2; }],
    ["whether it needs the person's approval", (h: ReturnType<typeof harness>) => { h.figures.requiresApproval = false; }],
    ["the agent's address", (h: ReturnType<typeof harness>) => { h.agent.address = "Else".padEnd(44, "1"); }],
  ])("asks again and sends nothing when the slow setup ends with %s changed", async (_what, change) => {
    const h = harness(6, { hold: true });
    expect(await h.offers.run("agent_1", create)).toMatchObject({ outcome: "waiting" });
    const [card] = h.offers.asks();
    const deciding = h.offers.decide(card!.id, true, card!.quote!.quoteId);
    await h.roomStarted;
    change(h);
    h.release();
    expect(await deciding).toMatchObject({ ok: false, message: expect.stringMatching(AGAIN) });
    expect(h.sent).toHaveLength(0);
    expect(h.finished).toEqual([false]);
    // The same card stays, with the figures as they are now and their own quote.
    const [shown] = h.offers.asks();
    expect(shown).toMatchObject({ id: card!.id, quote: { quoteId: "quote_2" } });
    // The yes the person gave to the old figures is worth nothing now.
    expect(await h.offers.decide(card!.id, true, card!.quote!.quoteId)).toMatchObject({ ok: false, message: expect.stringContaining("funding quote changed") });
    expect(h.sent).toHaveLength(0);
  });

  it("pays once, at the new figures, after the person says yes to the card shown again", async () => {
    const h = harness(6, { hold: true });
    await h.offers.run("agent_1", create);
    const [card] = h.offers.asks();
    const deciding = h.offers.decide(card!.id, true, card!.quote!.quoteId);
    await h.roomStarted;
    h.figures.transferFee = 2;
    h.release();
    expect(await deciding).toMatchObject({ ok: false, message: expect.stringMatching(AGAIN) });
    const [shown] = h.offers.asks();
    expect(shown!.funding).toMatchObject({ fromMainCents: 23 });
    expect(await h.offers.decide(shown!.id, true, shown!.quote!.quoteId)).toEqual({ ok: true });
    expect(h.sent).toMatchObject([{ fundingQuoteId: shown!.quote!.quoteId }]);
    expect(h.offers.asks()).toHaveLength(0);
  });

  it("keeps the card and sends nothing when the figures cannot be read again after a slow setup", async () => {
    const h = harness(6, { hold: true });
    await h.offers.run("agent_1", create);
    const [card] = h.offers.asks();
    const deciding = h.offers.decide(card!.id, true, card!.quote!.quoteId);
    await h.roomStarted;
    h.figures.fail = true;
    h.release();
    expect(await deciding).toMatchObject({ ok: false, message: expect.stringContaining("could not be read again") });
    expect(h.sent).toHaveLength(0);
    expect(h.offers.asks()).toHaveLength(1);
    expect(h.finished).toEqual([false]);
  });

  // 0.1.22 review: this quote is read under the agent's lock, where the person's own changes wait 20 s at most.
  it("waits for the quote after a slow setup a look's time under the lock, then reads it on after the lock and asks again", async () => {
    const h = harness(6, { hold: true, readMs: 50, lockWaitMs: 100 });
    await h.offers.run("agent_1", create);
    const [card] = h.offers.asks();
    const deciding = h.offers.decide(card!.id, true, card!.quote!.quoteId);
    await h.roomStarted;
    const quoteReady = h.holdQuotes();
    h.release();
    for (let tries = 0; tries < 200 && h.finished.length === 0; tries += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    // Nothing sent, Take jobs taken back, and the lock let go while the quote is still being read.
    expect(h.finished).toEqual([false]);
    expect(h.sent).toHaveLength(0);
    expect(await h.offers.serialized("agent_1", async () => ({ ok: true, result: null }))).toEqual({ ok: true, result: null });
    quoteReady();
    expect(await deciding).toMatchObject({ ok: false,
      message: "These figures were more than five minutes old, so nothing was sent. They were read again: look at them and say yes again. Take jobs was not turned on." });
    const [shown] = h.offers.asks();
    expect(shown).toMatchObject({ id: card!.id, quote: { quoteId: "quote_2" } });
    // The yes to the figures shown pays once, on that quote; the room is already here.
    expect(await h.offers.decide(shown!.id, true, shown!.quote!.quoteId)).toEqual({ ok: true });
    expect(h.sent).toMatchObject([{ fundingQuoteId: "quote_2" }]);
    expect(h.quoted).toHaveLength(2);
  });

  it("still needs a new yes when the quote was already past its time before the yes", async () => {
    const { offers, sent, tick, prepared } = harness(1);
    await offers.run("agent_1", create);
    const [card] = offers.asks();
    tick(6 * 60_000);
    expect(await offers.decide(card!.id, true, card!.quote!.quoteId)).toMatchObject({ ok: false, message: expect.stringContaining("more than five minutes old") });
    expect(prepared).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it("pays once when the person approves twice while the slow setup runs, and when they try again after it", async () => {
    const h = harness(6, { hold: true });
    await h.offers.run("agent_1", create);
    const [card] = h.offers.asks();
    const first = h.offers.decide(card!.id, true, card!.quote!.quoteId);
    await h.roomStarted;
    // The second yes is the same yes: it hears what the first comes to (review 22), and nothing is sent twice.
    const second = h.offers.decide(card!.id, true, card!.quote!.quoteId);
    h.release();
    expect(await first).toEqual({ ok: true });
    expect(await second).toEqual({ ok: true });
    expect(await h.offers.decide(card!.id, true, card!.quote!.quoteId)).toMatchObject({ ok: false, message: "This is no longer waiting for you." });
    expect(await h.offers.decide(card!.id, true, "quote_2")).toMatchObject({ ok: false });
    expect(h.sent).toHaveLength(1);
    expect(h.prepared).toHaveLength(1);
  });

  it("sends nothing after Desktop restarts in the middle of the setup: the call ends unsent and can be asked again with a new card", async () => {
    const h = harness(6, { hold: true });
    expect(await h.offers.run("agent_1", create, { idempotencyKey: "op-1" })).toMatchObject({ outcome: "waiting" });
    const [card] = h.offers.asks();
    void h.offers.decide(card!.id, true, card!.quote!.quoteId);
    await h.roomStarted;
    // Desktop is gone while the room downloads. A new run reads the same record of calls.
    const after = h.restart();
    expect(after.asks()).toHaveLength(0);
    const again = await after.run("agent_1", create, { idempotencyKey: "op-1" });
    expect(again).toMatchObject({ ok: false, outcome: "refused", message: "Desktop closed while it was setting up the job room, so the service was not published. Nothing was paid, and Take jobs was not turned on. Call market_offer with action list to see the service, then ask again to set it up." });
    expect(h.sent).toHaveLength(0);
    const record = new MarketCallBook(h.callsFile, () => {}).get(callKey("mainnet", "agent_1", "op-1"));
    expect(offerCallEndedUnsent(record)).toBe(true);
    // Asked as a new call, the person gets a new card; nothing was paid without one.
    expect(await after.run("agent_1", create, { idempotencyKey: "op-2" })).toMatchObject({ outcome: "waiting" });
    expect(after.asks()).toHaveLength(1);
    expect(h.sent).toHaveLength(0);
  });

  // Money review item 6: an unknown outcome kept Take jobs on unsaid, or turned it off while the funding may have landed.
  it("keeps Take jobs on and says so when the service funding's answer is lost", async () => {
    const h = harness(2, { lose: true });
    expect(await h.offers.run("agent_1", create)).toMatchObject({ outcome: "waiting" });
    const [card] = h.offers.asks();
    const decision = await h.offers.decide(card!.id, true, card!.quote!.quoteId);
    expect(decision).toMatchObject({ ok: false, message: expect.stringMatching(/Take jobs is on\.$/) });
    expect(h.finished).toEqual([true]);
  });

  it("says Take jobs was not turned on when the figures changed during the room setup", async () => {
    const h = harness(6, { hold: true });
    expect(await h.offers.run("agent_1", create)).toMatchObject({ outcome: "waiting" });
    const [card] = h.offers.asks();
    const deciding = h.offers.decide(card!.id, true, card!.quote!.quoteId);
    await h.roomStarted;
    h.figures.transferFee = 2;
    h.release();
    expect(await deciding).toMatchObject({ ok: false, message: expect.stringMatching(/nothing was sent.* Take jobs was not turned on\.$/) });
    expect(h.finished).toEqual([false]);
  });
});

// Money review item 7: plain words for a setup a restart ended, and no "lamports".
describe("words after a setup ended", () => {
  it("says what was done from the stage the call book kept", () => {
    expect(setupEndedWords("ready")).toMatch(/^Desktop closed after the job room was ready and before the service was published\. Nothing was paid, and Take jobs was not turned on\./);
    expect(setupEndedWords(undefined)).toMatch(/^Desktop closed after the setup started and before the service was published\. Nothing was paid\./);
    for (const stage of ["approved", "ready", undefined] as const) expect(setupEndedWords(stage)).not.toMatch(/approval ended|lamports|wallet/i);
  });
  it("names an amount in dollars first, with SOL beside it, never lamports", () => {
    expect(movedWords("21000000", 2100)).toBe("$21.00");
    expect(movedWords("1500000000", null)).toBe("1.5 SOL");
    expect(movedWords("2000000000")).toBe("2 SOL");
  });
});
