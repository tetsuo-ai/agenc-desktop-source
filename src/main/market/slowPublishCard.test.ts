/**
 * Hotfix 0.1.18: a listing's safety check takes minutes, longer than the 90 seconds a sent change is waited for. The card
 * must not say "Stopped at: Publishing the service" with a Retry while Market is still working: the yes stays under way,
 * says so, ends with what the change comes to, and a second click is never an error. Real MarketOffers, a pretend owner
 * wallet that answers a publish only when released (or refuses it), and a send wait of 40 ms in place of 90 s.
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

function harness(roomMinutes: number, options: { hold?: boolean; lose?: boolean; slowPublish?: boolean; refusePublish?: boolean; sendMs?: number; unlisted?: boolean; publishMinutes?: number } = {}) {
  const changed: string[] = [];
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
  const call = async (method: string, params: unknown): Promise<MarketCallResult> => {
    if (method === "overview") return { ok: true, result: { network: "mainnet", earning: downloaded && takeJobs ? "open" : "off", agents: [structuredClone(agent)] } };
    if (method === "earn.quote") {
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
      // The listing's safety check takes minutes: Market answers only when released.
      if (options.slowPublish) await publishHeld;
      if (options.refusePublish) return { ok: false, error: { code: "NOT_ALLOWED", message: "Market's check refused this listing: its words are not allowed." } };
      agent.earn.enabled = true;
      if (options.publishMinutes) now += options.publishMinutes * 60_000;
      const made = options.unlisted
        ? { wanted: true, listed: false, status: "paused", statusText: "Off offer while taking jobs is switched off." }
        : { wanted: true, listed: true, status: "live", statusText: "On offer." };
      const existing = agent.earn.offers.find((entry) => entry.name === offer.name);
      if (existing) Object.assign(existing, { summary: offer.summary }, made);
      else agent.earn.offers.push({ id: "offer_1", name: offer.name, summary: offer.summary, price: usd(100), ...made });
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
  let releasePublish!: () => void;
  const publishHeld = new Promise<void>((resolve) => { releasePublish = resolve; });
  let started!: () => void;
  const roomStarted = new Promise<void>((resolve) => { started = resolve; });
  const start = () => new MarketOffers({
    call: call as never, earningState, network: () => "mainnet", bookFile: join(folder, "offers.json"), onAsksChanged: (id) => { changed.push(id); }, now: () => now, ...(options.sendMs !== undefined ? { sendMs: options.sendMs } : {}),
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
  return { offers: start(), restart: start, changed, releasePublish, sent, prepared, finished, figures, agent, quoted, release, roomStarted, callsFile,
    tick: (ms: number) => { now += ms; }, clock: () => now };
}


const create = { action: "create", name: "Proofread", description: "Send a paragraph for a corrected copy.", price_usd: 1 };
const later = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

describe("a publish slower than the wait for a sent change (hotfix 0.1.18)", () => {
  it("cause: the yes used to come back as unknown after the send wait and end the card, while Market went on and published", async () => {
    // The old behaviour, named: past the send wait the yes answered "unknown" and ended the request, so the card showed
    // "Stopped at: Publishing the service" with the failure line, although the call record ended final and done minutes later.
    const h = harness(0.01, { slowPublish: true, sendMs: 40 });
    expect(await h.offers.run("agent_1", create, { idempotencyKey: "chat-1:slow" })).toMatchObject({ outcome: "waiting" });
    const [card] = h.offers.asks();
    const decision = await h.offers.decide(card!.id, true, card!.quote!.quoteId);
    // Now: under way, not a failure.
    expect(decision).toEqual({ ok: true, underWay: true });
    expect(h.sent).toHaveLength(1);
    h.releasePublish();
    await later();
    expect(h.agent.earn.offers).toHaveLength(1);
  });

  it("keeps the card under way with a plain note, never Retry, and a second yes is not an error", async () => {
    const h = harness(0.01, { slowPublish: true, sendMs: 40 });
    await h.offers.run("agent_1", create);
    const [card] = h.offers.asks();
    expect(await h.offers.decide(card!.id, true, card!.quote!.quoteId)).toEqual({ ok: true, underWay: true });
    expect(h.offers.asks()).toMatchObject([{ id: card!.id, underWay: true, progress: "Still publishing. This card updates when it is done." }]);
    // Retry during it: the same answer, and nothing is sent twice.
    expect(await h.offers.decide(card!.id, true, card!.quote!.quoteId)).toEqual({ ok: true, underWay: true });
    expect(h.sent).toHaveLength(1);
    // No thanks cannot stop it, and says so plainly.
    expect(await h.offers.decide(card!.id, false, card!.quote!.quoteId)).toEqual({ ok: false, message: "It is being saved and cannot be stopped now. This card updates when it is done." });
    expect(h.offers.asks()).toHaveLength(1);
    h.releasePublish();
  });

  it("stamps when the yes went under way, keeps that stamp while it waits, and drops it when the request goes back to waiting (0.1.19 D2c)", async () => {
    const h = harness(0.01, { slowPublish: true, refusePublish: true, sendMs: 40 });
    await h.offers.run("agent_1", create);
    const [card] = h.offers.asks();
    await h.offers.decide(card!.id, true, card!.quote!.quoteId);
    const [under] = h.offers.asks();
    expect(under).toMatchObject({ underWay: true, underWaySince: h.clock() });
    h.tick(60_000);
    expect(h.offers.asks()[0]!.underWaySince).toBe(under!.underWaySince);
    h.releasePublish();
    await later();
    const [after] = h.offers.asks();
    expect(after!.underWay).toBeUndefined();
    expect(after!.underWaySince).toBeUndefined();
  });

  it("the owner's sequence (2026-11-30): a never-listed service put back on offer, answered minutes after the wait, leaves the queue and tells the window (0.1.19 D2)", async () => {
    const h = harness(0.01, { slowPublish: true, sendMs: 40, unlisted: true, publishMinutes: 3.6 });
    h.agent.earn.offers.push({ id: "offer_1", name: "Proofread", summary: "Send a paragraph for a corrected copy.", price: usd(100), wanted: false, listed: false, status: "paused", statusText: "Off offer." });
    const resume = { action: "resume", service: "offer_1" };
    expect(await h.offers.run("agent_1", resume, { idempotencyKey: "chat-1:back" })).toMatchObject({ outcome: "waiting" });
    const [card] = h.offers.asks();
    expect(card).toMatchObject({ kind: "back" });
    expect(await h.offers.decide(card!.id, true, card!.quote!.quoteId)).toEqual({ ok: true, underWay: true });
    expect(h.offers.asks()).toMatchObject([{ id: card!.id, underWay: true, progress: "Still publishing. This card updates when it is done." }]);
    const told = h.changed.length;
    h.releasePublish();
    await later();
    // Gone from the queue (no copy waits again with its buttons), the window told, the outcome in plain words.
    expect(h.offers.asks()).toEqual([]);
    expect(h.changed.slice(told)).toContain(card!.id);
    expect(h.offers.outcomeOf(card!.id)).toEqual({ ok: true, words: "It is not on offer, so nobody can see or hire it yet. Off offer while taking jobs is switched off." });
    // A yes from an old copy on another screen is told it is no longer waiting, and nothing is sent again.
    expect(await h.offers.decide(card!.id, true, card!.quote!.quoteId)).toEqual({ ok: false, message: "This is no longer waiting for you." });
    expect(h.sent).toHaveLength(1);
    expect(await h.offers.run("agent_1", resume, { idempotencyKey: "chat-1:back" })).toMatchObject({ ok: true, outcome: "done" });
  });

  it("ends with what the change came to: done, in the result's own words, and the call record final", async () => {
    const h = harness(0.01, { slowPublish: true, sendMs: 40 });
    await h.offers.run("agent_1", create, { idempotencyKey: "chat-1:done" });
    const [card] = h.offers.asks();
    await h.offers.decide(card!.id, true, card!.quote!.quoteId);
    expect(h.offers.outcomeOf(card!.id)).toBeNull();
    h.releasePublish();
    await later();
    expect(h.offers.asks()).toEqual([]);
    expect(h.offers.outcomeOf(card!.id)).toMatchObject({ ok: true, words: expect.stringContaining("On offer.") });
    // The tool, asked again, hears the settled answer.
    expect(await h.offers.run("agent_1", create, { idempotencyKey: "chat-1:done" })).toMatchObject({ ok: true, outcome: "done" });
  });

  it("ends with the real refusal when Market refuses after the wait, and the request stays for a retry", async () => {
    const h = harness(0.01, { slowPublish: true, refusePublish: true, sendMs: 40 });
    await h.offers.run("agent_1", create);
    const [card] = h.offers.asks();
    expect(await h.offers.decide(card!.id, true, card!.quote!.quoteId)).toEqual({ ok: true, underWay: true });
    h.releasePublish();
    await later();
    const [after] = h.offers.asks();
    expect(after).toMatchObject({ id: card!.id, progress: expect.stringContaining("Market's check refused this listing: its words are not allowed.") });
    expect(after!.underWay).toBeUndefined();
  });

  it("a second yes while the first is still checked hears what the first comes to, never under way (review 22)", async () => {
    const h = harness(6, { hold: true });
    await h.offers.run("agent_1", create);
    const [card] = h.offers.asks();
    const first = h.offers.decide(card!.id, true, card!.quote!.quoteId);
    await h.roomStarted;
    // The other screen's yes while the room is still prepared: the first yes is being checked, nothing is under way.
    const second = h.offers.decide(card!.id, true, card!.quote!.quoteId);
    h.figures.transferFee = 2;
    h.release();
    const [a, b] = await Promise.all([first, second]);
    // The figures moved: the first yes is refused and the request waits for a new yes. The second hears the same refusal.
    expect(a.ok).toBe(false);
    expect(b).toEqual(a);
    const [shown] = h.offers.asks();
    expect(shown).toMatchObject({ id: card!.id });
    expect(shown!.underWay).toBeUndefined();
    expect(h.sent).toHaveLength(0);
  });

  it("a second yes while the first is still sent hears under way as soon as the first does, and nothing is sent twice", async () => {
    const h = harness(0.01, { slowPublish: true, sendMs: 40 });
    await h.offers.run("agent_1", create);
    const [card] = h.offers.asks();
    const first = h.offers.decide(card!.id, true, card!.quote!.quoteId);
    const second = h.offers.decide(card!.id, true, card!.quote!.quoteId);
    expect(await first).toEqual({ ok: true, underWay: true });
    expect(await Promise.race([second, later(500).then(() => "held")])).toEqual({ ok: true, underWay: true });
    expect(h.sent).toHaveLength(1);
    h.releasePublish();
    await later();
    expect(h.sent).toHaveLength(1);
    expect(h.offers.asks()).toEqual([]);
  });

  it("asks of the tool are never held for the minutes it takes: the call is let go with unknown, then waiting", async () => {
    const h = harness(0.01, { slowPublish: true, sendMs: 40 });
    await h.offers.run("agent_1", create, { idempotencyKey: "chat-1:tool" });
    const [card] = h.offers.asks();
    await h.offers.decide(card!.id, true, card!.quote!.quoteId);
    const again = await Promise.race([h.offers.run("agent_1", create, { idempotencyKey: "chat-1:tool" }), later(500).then(() => "held")]);
    expect(again).toMatchObject({ ok: true, outcome: "waiting", message: expect.stringContaining("Still publishing") });
    h.releasePublish();
    await later();
  });
});
