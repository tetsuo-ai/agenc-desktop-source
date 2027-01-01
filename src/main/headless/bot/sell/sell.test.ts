import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import { WalletClientError, type WalletClient } from "../../../../vendor/agenc-wallet/socket-client.js";
import type { SellerOfferInput } from "../../../../vendor/agenc-wallet/protocol.js";
import { openBackground, type Background } from "../background/run.js";
import type { OpenWallet } from "../background/wallet.js";
import type { Caller } from "../channel/server.js";
import { GUARD_CAPABILITIES, type Ask, type BotEvent, type BotModule, type BotPaths, type LimitsInput, type LimitsView, type Quote, type ToolAnswer } from "../contract.js";
import { botPaths, prepareFolders } from "../paths.js";
import { module as owner } from "../owner/module.js";
import { ROUTINE } from "../routine.js";
import { status } from "../status/module.js";
import { decideInChat, KEEP_WAITING, when } from "../words.js";
import { module as realWork } from "../work/module.js";
import { withOrders } from "../owner/limits.js";
import { decided } from "./asks.js";
import { module as sell } from "./module.js";
import { GRACE_MS, WORD_SECS } from "./shop.js";
import { readTerms } from "./terms.js";

/** The address of this seller on the marketplace. */
const SELLER = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const SECRET = Buffer.alloc(32, 7).toString("base64");
const token = (units: string) => ({ lamports: units, units, mint: USDC_MINT, decimals: 6, usdCents: null });
const sol = (lamports: string) => ({ lamports, usdCents: null });
const TEA = { name: "Tea Lines", summary: "Two friendly lines about the tea you name.", price_usdc: "2.00", needs: ["The tea"], gives: ["Two lines of text"] };

interface Offer { id: string; name: string; summary: string; price: ReturnType<typeof token>; terms: object; status: string; statusText: string; wanted: boolean; retired?: true; whileAsleep?: true; listed: boolean; listing: null }

/** What the module needs of the wallet service, in memory, with its rules about who may ask what. */
function fakeWallet() {
  const on = (kinds = ["service"], work = {}, left = {}): LimitsView => ({ state: "on", endedBy: null,
    limits: { id: "lim-1", setAt: 1, until: 9e15, networkLamports: "5000000", buy: null, work: { kinds, jobs: 5, perJobCents: 100, totalCents: 500, minPayCents: 50, ...work } as never },
    left: { ms: 1e9, networkLamports: "5000000", jobs: 5, riskCents: 500, orders: 0, spendCents: 0, ...left } });
  const state = {
    quotedMinimum: undefined as string | undefined,
    enrolled: null as string | null, fees: 115_000, agents: [] as object[], offers: [] as Offer[], limits: on(), usdc: "5000000", usdcRead: false, follows: true, found: true, jobs: [] as { listing: string; status: string }[], sol: "40000000", needs: "20000000",
    earn: { state: "watching" as string, heldChosenJob: false }, said: [] as { seconds: number; offers?: string[] }[], calls: [] as string[], quotes: new Map<string, object>(),
    done: {} as Record<string, { state: string; offerId: string }>, lose: false, refuse: null as WalletClientError | null, on, kill: (_: string) => {}, changed: () => {},
    /** One step of the owner is cut off once: before it is done, after it, or with an answer that never comes. `held`: it is done once the test lets it go. */
    stop: null as { step: string; how: "before" | "after" | "for good" | "held" } | null, letGo: () => {},
    /** How often the balance was read from the network, and how long that takes. The orders that wait, and each look for them. */
    readings: 0, readingMs: 0, orders: [] as string[], scans: [] as object[], scanned: () => {},
  };
  let next = 0;
  const no = (code: string, message: string) => { throw new WalletClientError(code as never, message); };
  const view = (offer: Offer) => ({ ...offer, proceeds: { sellerNet: token(String(BigInt(offer.price.units) * 95n / 100n)), marketFee: token("0"), operatorFee: token("0") } });
  const save = (input: SellerOfferInput, offerId?: string) => {
    const price = token((input.price as { units: string }).units);
    let offer = state.offers.find(row => row.id === offerId);
    if (offer) {
      if ((input.terms!.deliverySecs ?? 0) < 7_200) delete offer.whileAsleep;
      Object.assign(offer, { summary: input.summary, price, terms: input.terms, wanted: true, status: "paused" });
    }
    else state.offers.push(offer = { id: `offer-${++next}`, name: input.name, summary: input.summary, price, terms: input.terms!, status: "paused", statusText: "", wanted: true, listed: false, listing: null });
    return offer;
  };
  const open: OpenWallet = async ({ onEvent }) => {
    state.changed = () => onEvent({ type: "overview" });
    let gone = false;
    let end!: (reason: string) => void;
    const down = new Promise<string>(resolve => { end = reason => { gone = true; resolve(reason); }; });
    state.kill = end;
    const run = async (role: "owner" | "agent", method: string, params: Record<string, never>, secret = false): Promise<unknown> => {
      const { stop } = state, on = (params as { on?: boolean }).on;
      if (stop?.step !== [method, on === undefined ? "" : on ? " on" : " off"].join("")) return step(role, method, params, secret);
      state.stop = null;
      if (stop.how === "held") { await new Promise<void>(resolve => { state.letGo = resolve; }); return step(role, method, params, secret); }
      if (stop.how !== "before") await step(role, method, params, secret);
      return stop.how === "for good" ? new Promise(() => {}) : no("NETWORK", "The connection ended.");
    };
    const step = async (role: "owner" | "agent", method: string, params: Record<string, never>, secret = false): Promise<unknown> => {
      if (gone) no("NETWORK", "The connection ended.");
      state.calls.push(`${role} ${method}`);
      if (state.refuse && method === "earn.attend") throw state.refuse;
      const free = ["overview", "owner.state", "owner.check", "owner.enroll", "owner.run", "earn.quote", "earn.operation", "polls.set", "activity.list", "market.find", "limits.off"];
      const ofAgent = ["earn.attend", "earn.withdraw", "limits.mine", "jobs.list", "work.list"];
      const ends = role === "owner" && method === "earn.keepOnOffer" && (params as { on?: boolean }).on === false;
      if (!secret && !ends && !(role === "owner" ? free : ofAgent).includes(method)) no("NOT_ALLOWED", "This needs the owner's passphrase.");
      const p = params as never as { localOnly?: boolean; fresh?: boolean; secret: string; method: string; params: never; offer: SellerOfferInput; offerId?: string; fundingQuoteId: string; quoteId: string; seconds: number; offers?: string[]; on?: boolean };
      switch (method) {
        case "work.list": {
          const { agentId: _agent, ...which } = params as object as { agentId: string };
          state.scans.push(which);
          state.scanned();
          return { jobs: [], next: null, held: null, now: Math.floor(now() / 1000), open: state.orders.map(task => ({ task, reward: token("2000000"), deadline: Math.floor(now() / 1000) + 20_000, contest: false, own: true })) };
        }
        case "overview": if (p.fresh) { state.readings++; if (state.readingMs) await new Promise(resolve => setTimeout(resolve, state.readingMs)); state.usdcRead = true; } return { capabilities: [...GUARD_CAPABILITIES, ...(state.follows ? ["attended-offers-v1"] : [])], network: "sandbox", offline: false, main: { address: "Owner" }, agents: state.agents.map(agent => ({ ...agent,
          balanceKnown: true, balance: sol(state.sol), usdcBalance: p.localOnly && !state.usdcRead ? null : token(state.usdc), held: sol("0"), earn: { ...state.earn, offers: state.offers.map(view) } })) };
        case "owner.state": return { enrolled: !!state.enrolled, waitUntil: null };
        case "owner.enroll": state.enrolled = p.secret; return { enrolled: true };
        case "owner.check": if (p.secret !== state.enrolled) no("NOT_ALLOWED", "That passphrase is not right."); return { ok: true };
        case "owner.run": if (p.secret !== state.enrolled) no("NOT_ALLOWED", "That passphrase is not right."); return run("owner", p.method, p.params, true);
        case "agents.create": state.agents.push({ id: "agent-1", address: "Bot" }); return state.agents[0];
        case "jobs.list": return { jobs: state.jobs };
        case "market.find": return { services: state.found ? state.offers.map(row => ({ listing: row.listing, provider: SELLER })) : [] };
        case "polls.set": case "activity.list": return { activity: [] };
        case "limits.mine": return state.limits;
        case "limits.off": return state.limits = { limits: null, state: "off", endedBy: null, left: null };
        case "limits.set": {
          const { limits } = p as never as { limits: LimitsInput }, { work, buy, networkLamports } = limits;
          return state.limits = { state: "on", endedBy: null, limits: { ...limits, id: `lim-${++next}`, setAt: 1 },
            left: { ms: 1e9, networkLamports, jobs: work?.jobs ?? 0, riskCents: work?.totalCents ?? 0, orders: buy?.orders ?? 0, spendCents: buy?.totalCents ?? 0 } };
        }
        case "earn.quote": {
          const units = (p.offer.price as { units: string }).units;
          if (BigInt(units) < 1_000_000n) no("BAD_REQUEST", "The minimum service price is 1.00 USDC. Raise the price by 0.50 USDC.");
          const quoteId = `fund-${++next}`, tenth = BigInt(units) / 10n, isNew = !p.offerId;
          state.quotes.set(quoteId, p.offer);
          return { quoteId, agentId: "agent-1",
            ...(state.quotedMinimum !== undefined && { serviceAdmission: { minimumPriceLamports: state.quotedMinimum, modelBudgetCents: 1, capabilities: "1" } }),
            expiresAt: now() + 300_000, offerPrice: token(units), agentBalance: sol(state.sol), requiredBalance: sol(state.needs),
            proceeds: { sellerNet: token(String(BigInt(units) * 95n / 100n)), marketFee: token(String(BigInt(units) * 5n / 100n)), operatorFee: token("0") },
            sellerFunding: { usdcDeposits: token(String(tenth > 300_000n ? tenth : 300_000n)), usdcAvailable: token(state.usdc), usdcAccountRent: sol("0"),
              listingRent: sol(isNew ? "2124375" : "0"), moderationRent: sol("932150"), setupFees: sol(String(state.fees)), registrationRent: sol("0"), lockedStake: sol("0") } };
        }
        case "earn.offer": {
          if (JSON.stringify(state.quotes.get(p.fundingQuoteId)) !== JSON.stringify(p.offer)) no("PRICE_CHANGED", "The figures changed.");
          const offer = save(p.offer, p.offerId);
          state.done[p.fundingQuoteId] = { state: "confirmed", offerId: offer.id };
          if (state.lose) no("NETWORK", "The connection ended.");
          return {};
        }
        case "earn.operation": return state.done[p.quoteId] ?? null;
        case "earn.attend": state.said.push({ seconds: p.seconds, ...(p.offers && { offers: p.offers }) }); return { until: null };
        case "earn.keepOnOffer": {
          const offer = state.offers.find(row => row.id === p.offerId)!;
          if (p.on && !offer.wanted) no("NOT_ALLOWED", "This service is off offer. Put it back on offer first.");
          if (p.on && state.offers.some(row => row !== offer && row.whileAsleep)) no("NOT_ALLOWED", "Only one service can stay on offer while the computer sleeps.");
          if (p.on) offer.whileAsleep = true; else delete offer.whileAsleep;
          if (state.lose) no("NETWORK", "The connection ended.");
          return {};
        }
        case "earn.withdraw": delete state.offers.find(row => row.id === p.offerId)!.whileAsleep; Object.assign(state.offers.find(row => row.id === p.offerId)!, { wanted: false, status: "paused" }); return { status: "paused" };
        case "earn.retireOffer": {
          Object.assign(state.offers.find(row => row.id === p.offerId)!, { wanted: false, retired: true, status: "paused" });
          if (state.lose) no("NETWORK", "The connection ended.");
          return {};
        }
        default: throw new Error(method);
      }
    };
    const client = (role: "owner" | "agent"): WalletClient => ({ role, agentId: role === "agent" ? "agent-1" : null, close() {},
      call: (method, params) => run(role, method, params as never) as Promise<never> });
    return { owner: client("owner"), agent: async () => client("agent"), down, close: async () => end("closed") };
  };
  return { state, open };
}

/** A bot that waits: its call stays open until the test ends it. */
let waiting: (() => void)[] = [];
const work: BotModule = { name: "work", tools: [{ name: "market_work", description: "", readOnly: false, input: { action: (await import("zod")).z.string() },
  run: () => new Promise<ToolAnswer>(resolve => { waiting.push(() => resolve({ ok: true, text: "Nothing yet." })); }) }] };

const caller: Caller = { id: 1, role: "owner", signal: new AbortController().signal };
let paths: BotPaths, wallet: ReturnType<typeof fakeWallet>, background: Background, shift = 0, lines: string[] = [];
const now = () => Date.now() + shift;
const ask = <T = never>(method: string, params: object = {}) => background.handle(caller, method as never, params as never) as Promise<T>;
const tool = (args: object, name = "market_sell") => ask<ToolAnswer & { ok: true }>("tool.call", { name, args, call: "c1", session: "s1" });
const open = async (modules: BotModule[] = [sell, work], quickMs = 20) => { background = openBackground({ paths, network: "sandbox", version: "1", open: wallet.open, enroll: true, modules, quickMs, slowMs: 50, now, log: line => lines.push(line) }); await background.opened; };
const askId = (answer: ToolAnswer) => answer.data!.ask as string;
const yes = async (id: string, secret = SECRET) => {
  const { quote } = await ask<{ quote: Quote }>("asks.quote", { id });
  return ask<{ ask: Ask; changed: boolean }>("asks.approve", { id, quoteId: quote.quoteId, secret });
};
const events = async () => (await ask<{ events: BotEvent[] }>("events.since", { seq: 0 })).events;

beforeEach(async () => {
  paths = botPaths(mkdtempSync(join(tmpdir(), "bot-sell-")));
  prepareFolders(paths);
  wallet = fakeWallet();
  shift = 0;
  lines = [];
  await open();
  await ask("owner.enroll", { secret: SECRET });
});
afterEach(async () => { waiting.forEach(end => end()); waiting = []; await background.stop(); rmSync(paths.home, { recursive: true, force: true }); decideInChat(false); });

describe("the first answer of a bot that sells", () => {
  it("names the order that came, looks for it beside everything else, and reads the balance once", async () => {
    await yes(askId(await tool({ action: "offer", ...TEA, delivery_hours: 8, stays_on: true })));
    Object.assign(wallet.state.offers[0]!, { status: "live", listed: true, listing: "Listing" });
    await background.stop();
    const { state } = wallet, task = "21nS9Wz9sUTQ6MkcYUtnN8aSfPA26xJJP7zqshfzCzqc";
    Object.assign(state, { usdcRead: false, readings: 0, readingMs: 100, orders: [task] });
    state.limits.limits!.until = now() + 20 * 86_400_000;
    // What others did takes until somebody has asked for the orders. Whoever asked for one after the other would wait for good.
    const scanned = new Promise<boolean>(resolve => { state.scanned = () => resolve(true); });
    await open([sell, realWork, status, { name: "others", tools: [], news: () => scanned }]);
    // AgenC has just started. Nothing is read for its services before somebody has an answer.
    expect([state.readings, state.scans]).toEqual([0, []]);
    const said = await tool({ routine: true }, "market_status");
    expect(said).toMatchObject({ ok: true, data: { order_waits: task }, text: expect.stringMatching(new RegExp(`^An order for "Tea Lines" waits, its buyer has paid\\. .+ task ${task}\\.`)) });
    expect(said.text).not.toMatch(/is not read yet|could not be read/);
    // The status wants to know the balance, and why a service would be off offer. That is one reading, and the scan is one for orders alone.
    expect([state.readings, state.scans]).toEqual([1, [{ facts: true, orders: true }]]);
    expect((await tool({ action: "list" })).text).toMatch(/\nSomebody looked for orders last: [A-Z][a-z]{2} \d+, \d\d:\d\d UTC\.$/);
  });
});

describe("offering a service", () => {
  it("shows a list where it wants one, because a model sends a single string otherwise", () => {
    const { needs, gives } = sell.tools[0]!.input as Record<string, { description?: string }>;
    for (const field of [needs, gives]) expect(field!.description).toMatch(/^A list of short lines: .*, for example \["[^"]+"\]\.$/);
  });
  it("asks the owner with every figure, and only the passphrase puts it on its way", async () => {
    const answer = await tool({ action: "offer", ...TEA, category: "writing", reason: "You asked me to sell tea lines." });
    expect(answer).toMatchObject({ ok: true, data: { service: "Tea Lines", state: "asked" } });
    expect(answer.text).toContain("for 2.00 USDC, delivered within 1 hour, is proposed. Putting it on offer costs 0.003171525 SOL once. Each order brings the bot's wallet 1.90 USDC, the marketplace keeps 0.10 USDC. For each order the bot's wallet puts down 0.30 USDC and gets it back when it delivers.");
    expect(wallet.state.offers).toEqual([]);
    const id = askId(answer);
    const { quote, ask: row, changed } = await ask<{ quote: Quote; ask: Ask; changed: boolean }>("asks.quote", { id });
    expect(row).toMatchObject({ kind: "offer", title: 'Offer "Tea Lines"', reason: "You asked me to sell tea lines." });
    expect(changed).toBe(false);
    expect(quote).toMatchObject({ heading: 'Offer the service "Tea Lines"', total: "0.003171525 SOL", costs: [{ asset: "SOL", units: "3171525" }], paidBy: "bot",
      warning: "Everybody can read the text below and order this service.",
      textBy: "bot", text: "Tea Lines\nTwo friendly lines about the tea you name.\nThe buyer sends:\n- The tea\nThe buyer gets:\n- Two lines of text" });
    expect(quote.lines).toEqual([
      { label: "Buyers pay", value: "2.00 USDC for each order" },
      { label: "The bot gets", value: "1.90 USDC, after 0.10 USDC for the marketplace" },
      { label: "Category", value: "writing, cannot change later" },
      { label: "Time to deliver", value: "1 hour, counted from the order" },
      { label: "On offer", value: "only while a bot waits for orders" },
      { label: "Orders", value: "up to 3 open, done one by one" },
      { label: "On and off", value: "up to 0.000055 SOL for the network each time" },
      { label: "Deposit", value: "0.30 USDC for each order, back with the delivery" },
      { label: "Paid now", value: "0.003171525 SOL, does not come back" },
      { label: "Kept ready", value: "0.016828475 SOL in the bot's wallet for its orders" },
      { label: "Bot's wallet", value: "5.00 USDC and 0.04 SOL" },
    ]);
    await expect(ask("asks.approve", { id, quoteId: quote.quoteId, secret: "wrong" })).rejects.toMatchObject({ error: "bad_input" });
    expect(wallet.state.offers).toEqual([]);
    expect(await yes(id)).toMatchObject({ changed: false, ask: { state: "done", outcome: "The service is on offer only while your bot waits for orders.", next: "Write to your bot now: Wait for orders." } });
    expect(wallet.state.offers).toMatchObject([{ name: "Tea Lines", price: { units: "2000000" }, terms: { maxOpenJobs: 3, deliverySecs: 3600, inputs: ["The tea"], outputs: ["Two lines of text"] } }]);
    expect((await tool({ action: "list" })).text).toBe('"Tea Lines" for 2.00 USDC is off offer for now. No bot waits for orders. It is on offer again when a bot starts waiting.\n' + KEEP_WAITING);
  });

  it.each([
    [{ name: "" }, "Give the service a name."],
    [{ name: "A name that is far too long for the marketplace" }, "Use a shorter name: up to 32 letters."],
    [{ summary: " " }, "Say in a sentence what the buyer gets."],
    [{ summary: "x".repeat(281) }, "Use a shorter summary: up to 280 letters."],
    [{ price_usdc: "free" }, "Give a positive USDC price with up to six decimal places."],
    [{ price_usdc: undefined }, "Give the price per order in USDC, for example \"2.00\"."],
    [{ price_usdc: "0.50" }, "The minimum service price is 1.00 USDC. Raise the price by 0.50 USDC."],
    [{ delivery_hours: 25 }, "Set the time to deliver to 1 to 24 full hours."],
    [{ needs: [] }, "Say what the buyer has to send (needs) and what the buyer gets (gives), one short line each."],
    [{ gives: ["x".repeat(161)] }, "Use up to eight inputs and eight outputs, each one line of up to 160 characters."],
  ])("refuses %j before the owner is asked", async (wrong, message) => {
    expect(await tool({ action: "offer", ...TEA, ...wrong })).toMatchObject({ ok: false, error: "bad_input", message, again: "now" });
    expect((await ask<{ asks: Ask[] }>("asks.list")).asks).toEqual([]);
  });

  it("says what the bot's wallet lacks, and takes no yes before it is there", async () => {
    Object.assign(wallet.state, { usdc: "100000", sol: "15000000" });
    const answer = await tool({ action: "offer", ...TEA });
    expect(answer.text).toContain("The bot's wallet needs 0.20 USDC and 0.005 SOL more for this. The AgenC screen shows where to send it.");
    const id = askId(answer);
    await expect(ask("asks.quote", { id })).rejects.toMatchObject({ error: "low_money" });
    Object.assign(wallet.state, { usdc: "300000", sol: "20000000" });
    expect(await yes(id)).toMatchObject({ ask: { state: "done" } });
  });

  it("shows the owner only the newest proposal for a name, and respects a no for a day", async () => {
    const first = askId(await tool({ action: "offer", ...TEA }));
    expect(askId(await tool({ action: "offer", ...TEA }))).toBe(first);
    const second = askId(await tool({ action: "offer", ...TEA, price_usdc: "3.00" }));
    expect(second).not.toBe(first);
    const { asks } = await ask<{ asks: Ask[] }>("asks.list");
    expect(asks.map(({ id, state }) => [id, state])).toEqual([[second, "open"], [first, "gone"]]);
    await ask("asks.quote", { id: second });
    await ask("asks.decline", { id: second });
    expect(wallet.state.offers).toEqual([]);
    expect(await tool({ action: "offer", ...TEA, price_usdc: "3.00" })).toMatchObject({ ok: false, error: "declined" });
    expect(await tool({ action: "offer", ...TEA, price_usdc: "4.00" })).toMatchObject({ ok: true });
  });

  it("looks up a yes whose answer was lost, and never sends it twice", async () => {
    const id = askId(await tool({ action: "offer", ...TEA }));
    wallet.state.lose = true;
    expect(await yes(id)).toMatchObject({ ask: { state: "unknown" } });
    expect(await tool({ action: "offer", ...TEA })).toMatchObject({ ok: false });
    await vi.waitFor(async () => expect((await ask<{ asks: Ask[] }>("asks.list")).asks[0]).toMatchObject({ id, state: "done" }));
    expect(wallet.state.offers).toHaveLength(1);
    expect(wallet.state.calls.filter(call => call === "owner earn.offer")).toHaveLength(1);
  });

  it("says that nothing was sent when the wallet service has no trace of it after the quote ended", async () => {
    const id = askId(await tool({ action: "offer", ...TEA }));
    wallet.state.lose = true;
    await yes(id);
    wallet.state.done = {};
    await background.tick();
    expect((await ask<{ asks: Ask[] }>("asks.list")).asks[0]).toMatchObject({ state: "unknown" });
    shift = 8 * 60_000;
    await background.tick();
    expect((await ask<{ asks: Ask[] }>("asks.list")).asks[0]).toMatchObject({ state: "failed", outcome: "It did not go through. Nothing was sent." });
  });
});

describe("a service that exists", () => {
  const live = () => Object.assign(wallet.state.offers[0]!, { status: "live", listed: true });
  let service = "";
  beforeEach(async () => {
    await yes(askId(await tool({ action: "offer", ...TEA })));
    live();
    service = ((await tool({ action: "list" })).data as { services: { service: string }[] }).services[0]!.service;
    expect(service).toMatch(/^service-[0-9a-f]{8}$/);
  });

  it("does not resolve a retired service ID to the name of another service", async () => {
    await yes(askId(await tool({ action: "retire", service })));
    expect(wallet.state.offers[0]?.retired).toBe(true);
    await yes(askId(await tool({ action: "offer", ...TEA, name: service })));
    expect(wallet.state.offers[1]?.wanted).toBe(true);
    expect(await tool({ action: "pause", service })).toMatchObject({ ok: true, data: { service, state: "retired" } });
    expect(wallet.state.offers[1]?.wanted).toBe(true);
  });

  it("means the service that is there when one that was taken off for good had the same name", async () => {
    await yes(askId(await tool({ action: "retire", service })));
    await yes(askId(await tool({ action: "offer", ...TEA })));
    expect(await tool({ action: "pause", service: TEA.name })).toMatchObject({ ok: true, data: { state: "paused" } });
    expect(wallet.state.offers[1]).toMatchObject({ name: TEA.name, wanted: false });
    // The old one is still found by its short name.
    expect(await tool({ action: "pause", service })).toMatchObject({ ok: true, data: { service, state: "retired" } });
  });

  it("takes a field that is sent empty for one that names nothing", async () => {
    expect(await tool({ action: "list", service: "", name: "" })).toMatchObject({ ok: true, data: { services: [{ service }] } });
    expect(await tool({ action: "pause", service: "", name: "" })).toMatchObject({ ok: true, data: { service, state: "paused" } });
  });

  it("does not pause the only service when the person named a different one", async () => {
    const reply = await tool({ action: "pause", name: "Ink Lines" });
    expect(wallet.state.offers[0]?.wanted).toBe(true);
    expect(reply).toMatchObject({ok:false});
  });

  it("reads only the service requested and does not start a search for it", async () => {
    await yes(askId(await tool({ action: "offer", ...TEA, name: "Ink Lines" })));
    const result = await tool({ action: "list", service });
    expect(result.data).toMatchObject({ services: [{ service, name: TEA.name }] });
    expect(result.text).not.toContain("action next");
    expect(result.text).not.toContain("Ink Lines");
    expect(await tool({ action: "list", service: "missing" })).toMatchObject({ ok: false });
    expect(await tool({ action: "pause", service: "Ink Lines" })).toMatchObject({ ok: true, data: { state: "paused" } });
    expect(wallet.state.offers[0]?.wanted).toBe(true);
  });

  it("refuses contradictory targets before a change, pause or new offer", async () => {
    for (const action of ["resume", "pause", "retire", "change", "offer"])
      expect(await tool({ action, ...TEA, name: "Ink Lines", service })).toMatchObject({ ok: false, error: "bad_input" });
    expect(wallet.state.offers[0]?.wanted).toBe(true);
  });

  it.each(["", "  "])("treats a blank name as omitted when changing a service by ID (%j)", async name => {
    const answer = await tool({ action: "change", service, name, price_usdc: "4.50" });
    expect(answer).toMatchObject({ ok: true, data: { service } });
    const { quote } = await ask<{ quote: Quote }>("asks.quote", { id: askId(answer) });
    expect(quote.heading).toBe('Change the service "Tea Lines"');
  });

  it("is changed only with a yes that shows what changes, and keeps its name", async () => {
    expect(await tool({ action: "change", service, name: "Coffee Lines" })).toMatchObject({ ok: false, message: expect.stringContaining("cannot change") });
    expect(await tool({ action: "change", service })).toMatchObject({ ok: false, message: expect.stringContaining("Nothing would change") });
    const answer = await tool({ action: "change", service: "tea lines", price_usdc: "4.50", summary: "Three lines about the tea you name." });
    expect(answer.text).toContain("Until the yes the service stays as it is.");
    const { quote } = await ask<{ quote: Quote }>("asks.quote", { id: askId(answer) });
    expect(quote).toMatchObject({ heading: 'Change the service "Tea Lines"' });
    expect(quote.lines.slice(0, 2)).toEqual([{ label: "Price", value: "4.50 USDC (was 2.00 USDC)" }, { label: "Text", value: "New words, checked again by the marketplace. See below." }]);
    expect(wallet.state.offers[0]!.price.units).toBe("2000000");
    await yes(askId(answer));
    expect(wallet.state.offers).toMatchObject([{ id: wallet.state.offers[0]!.id, price: { units: "4500000" }, summary: "Three lines about the tea you name." }]);
  });

  it("keeps the one place it had before several orders could be open, until the owner says yes to three", async () => {
    const offer = wallet.state.offers[0]!;
    offer.terms = { ...offer.terms, maxOpenJobs: 1 } as object;
    const list = await tool({ action: "list" });
    expect(list.text).toContain('"Tea Lines" for 2.00 USDC is on offer. It takes one order at a time. A change of its terms lets 3 be open, with the person\'s yes: action change.');
    expect(list.data).toMatchObject({ services: [{ orders_at_a_time: 1 }] });
    // Also with nothing else that is new, and in every other request about it the owner reads what it has and what it gets.
    for (const more of [{}, { price_usdc: "2.50" }]) {
      const { quote } = await ask<{ quote: Quote }>("asks.quote", { id: askId(await tool({ action: "change", ...more })) });
      expect(quote.lines).toContainEqual({ label: "Orders", value: "up to 3 open, done one by one (was one at a time)" });
      expect(offer.terms).toMatchObject({ maxOpenJobs: 1 });
    }
    await tool({ action: "pause" });
    const back = await ask<{ quote: Quote }>("asks.quote", { id: askId(await tool({ action: "resume" })) });
    expect(back.quote.lines[0]).toEqual({ label: "Orders", value: "up to 3 open, done one by one (was one at a time)" });
    expect(offer.terms).toMatchObject({ maxOpenJobs: 1 });
    await yes(askId(await tool({ action: "resume" })));
    live();
    expect(offer.terms).toMatchObject({ maxOpenJobs: 3 });
    expect((await tool({ action: "list" })).text).not.toContain("one order at a time");
  });

  it("is paused at once without the owner, and put back only with a yes", async () => {
    expect(await tool({ action: "pause", service })).toMatchObject({ ok: true, data: { service, state: "paused" }, text: expect.stringContaining("is off offer now. An order that came before still has to be done") });
    expect(wallet.state.offers[0]).toMatchObject({ wanted: false });
    const back = await tool({ action: "resume", service });
    expect(back).toMatchObject({ ok: true, data: { state: "asked" } });
    expect((await ask<{ quote: Quote }>("asks.quote", { id: askId(back) })).quote.heading).toBe('Put the service "Tea Lines" back on offer');
    expect(wallet.state.offers[0]).toMatchObject({ wanted: false });
    await yes(askId(back));
    expect(wallet.state.offers[0]).toMatchObject({ wanted: true });
    expect(await tool({ action: "resume", service })).toMatchObject({ ok: true, text: expect.stringContaining("is not paused") });
  });

  it("is taken off for good only with a yes, also when the answer was lost", async () => {
    const answer = await tool({ action: "retire" });
    const { quote } = await ask<{ quote: Quote }>("asks.quote", { id: askId(answer) });
    expect(quote).toMatchObject({ heading: 'Take the service "Tea Lines" off for good', total: "up to 0.00011 SOL", costs: [{ asset: "SOL", units: "110000" }] });
    wallet.state.lose = true;
    expect(await yes(askId(answer))).toMatchObject({ ask: { state: "unknown" } });
    await vi.waitFor(async () => expect((await ask<{ asks: Ask[] }>("asks.list")).asks.find(row => row.kind === "retire_service")).toMatchObject({ state: "done", outcome: "It is off the marketplace for good." }));
    wallet.state.lose = false;
    expect((await tool({ action: "list" })).text).toBe("The bot offers no service yet. Use action offer to propose one.");
    expect(await tool({ action: "change", service, price_usdc: "9.00" })).toMatchObject({ ok: false, error: "gone" });
    expect(await tool({ action: "offer", ...TEA })).toMatchObject({ ok: true });
  });

  it("tells once that it is on offer and once about a problem, and writes down every change", async () => {
    await background.tick();
    expect((await tool({ action: "list" })).notices).toMatchObject([
      { kind: "attention", text: 'The service "Tea Lines" for 2.00 USDC is on offer for the first time. It is there only while a bot waits for orders.' }]);
    Object.assign(wallet.state.offers[0]!, { status: "problem", statusText: "The marketplace refused this service's description, so it is not on offer." });
    await background.tick();
    await background.tick();
    const said = (await tool({ action: "list" })).notices!.filter(row => row.text.includes("refused"));
    expect(said).toMatchObject([{ text: 'The service "Tea Lines" is not on offer. The marketplace refused this service\'s description, so it is not on offer.' }]);
    const states = (await events()).filter(event => event.type === "service").map(event => event.state);
    expect(states.slice(-2)).toEqual(["live", "problem"]);
  });
});

describe("a service that stays on offer while the computer sleeps", () => {
  const LONG = { ...TEA, delivery_hours: 2 };
  const stored = () => wallet.state.offers[0]!;
  const live = () => Object.assign(stored(), { status: "live", listed: true });
  const owned = () => wallet.state.calls.filter(call => /^owner earn\.(offer|keepOnOffer)$/.test(call));

  it("is chosen by the owner, who reads what it means, and the bot hears about the routine", async () => {
    await yes(askId(await tool({ action: "offer", ...LONG })));
    live();
    expect((await tool({ action: "list" })).text).toContain(KEEP_WAITING);
    // Nobody can close the door during a sleep, so it has one place: another term of the service, which costs its fee.
    const first = await tool({ action: "change", stays_on: true });
    expect(first.text).toContain("It would stay on offer while this computer sleeps, and an order then waits until you look. That needs a routine. The change costs ");
    const { quote: change } = await ask<{ quote: Quote }>("asks.quote", { id: askId(first) });
    expect(change.lines[0]).toEqual({ label: "Orders", value: "one at a time (was up to 3 open, done one by one)" });
    await yes(askId(first));
    live();
    expect(stored()).toMatchObject({ whileAsleep: true, terms: { maxOpenJobs: 1 } });
    await tool({ action: "change", stays_on: false });
    expect(stored().whileAsleep).toBeUndefined();

    // Once it has one place, staying on offer is a choice and nothing else.
    const answer = await tool({ action: "change", stays_on: true });
    expect(answer.text).toContain("That needs a routine. The change costs nothing.");
    const { quote, changed } = await ask<{ quote: Quote; changed: boolean }>("asks.quote", { id: askId(answer) });
    expect(changed).toBe(false);
    expect(quote).toMatchObject({ heading: 'Keep the service "Tea Lines" on offer while the computer sleeps', total: "nothing", costs: [], paidBy: "nobody", textBy: "bot", lines: [
        { label: "Buyers pay", value: "2.00 USDC for each order" },
        { label: "Time to deliver", value: "2 hours, counted from the order" },
        { label: "On offer", value: "always" },
        { label: "While asleep", value: "Stays on offer while the computer sleeps. An order then waits until your bot looks. That needs a routine in Grok." },
        { label: "Orders", value: "one at a time" },
      ] });
    expect(stored().whileAsleep).toBeUndefined();
    const calls = owned().length;
    expect((await yes(askId(answer))).ask).toMatchObject({ state: "done",
      outcome: "The service stays on offer, also while the computer sleeps.", next: "Write to your bot now: Set up the routines for my orders." });
    // Nothing but the choice went to the wallet service.
    expect(owned().slice(calls)).toEqual(["owner earn.keepOnOffer"]);
    // Both routines, ready to copy, once as a notice and always in the list. The address of the page is whole.
    const watch = { when: `Watch the web page https://api.agenc.ag/api/explorer/listings?provider=${SELLER}`,
      then: 'When totalHires of "Tea Lines" goes up: ask AgenC Market for market_status with routine true, do the order it names and hand it in. When it names none, start no job.' };
    const byTime = { when: "Every 2 hours", then: "Ask AgenC Market for market_status with routine true. Go on with work in hand, or do the order it names and hand it in. When it names none, start no job. Say nothing when nothing changed." };
    const list = await tool({ action: "list" });
    expect(list.text).toBe('"Tea Lines" for 2.00 USDC is on offer, also while the computer sleeps. An order waits until you look. That needs routines: when the person has none for it yet, ' +
      "propose the ones in data.routines once.\nNobody has looked for orders since AgenC was started.");
    expect(list.data).toMatchObject({ services: [{ stays_on: true }], routines: [watch, byTime] });
    const told = [...answer.notices ?? [], ...list.notices ?? []].filter(row => row.id.includes(":routines:"));
    expect(told).toMatchObject([{ kind: "attention", text: `"Tea Lines" stays on offer while this computer sleeps. Propose these routines to the person, and set them up after their yes. 1. ${watch.when}. ${watch.then} 2. ${byTime.when}. ${byTime.then}` }]);
    void tool({ action: "next" }, "market_work");
    await vi.waitFor(async () => expect((await tool({ action: "list" })).text).toMatch(/\nSomebody looked for orders last: [A-Z][a-z]{2} \d+, \d\d:\d\d UTC\.$|\nSomebody looked for orders last: [A-Z][a-z]+ \d+, \d\d:\d\d UTC\.$/));
  }, 30_000);

  it.each([{ stays_on: true }, {}])("says what becomes of an order that came while the limits ended, once it was on offer: %j", async choice => {
    await yes(askId(await tool({ action: "offer", ...LONG, ...choice })));
    Object.assign(stored(), { status: "paused" });
    wallet.state.limits = { ...wallet.state.on(), state: "ended", endedBy: "time" };
    const over = "The limits are used up or over, so no order can be taken.";
    expect((await tool({ action: "list" })).text).toBe(`"Tea Lines" for 2.00 USDC is off offer for now. ${over}${choice.stays_on ? "\nNobody has looked for orders since AgenC was started." : ""}`);
    Object.assign(stored(), { listed: true, listing: "Tea" });
    expect((await tool({ action: "list" })).text).toContain(`${over} An order that came meanwhile is not taken. ` +
      "It can be, once that is put right. Else its buyer gets the price back when its time is over.");
  }, 30_000);

  it("proposes the one by time more often when the page of the seller is not known", async () => {
    wallet.state.found = false;
    await yes(askId(await tool({ action: "offer", ...LONG, stays_on: true })));
    live();
    expect((await tool({ action: "list" })).data).toMatchObject({ routines: [{ when: "Every 30 minutes" }] });
  }, 30_000);

  it("comes with other terms in one yes, also in the first one", async () => {
    await yes(askId(await tool({ action: "offer", ...TEA, delivery_hours: 4, stays_on: true })));
    expect(stored()).toMatchObject({ whileAsleep: true, terms: { deliverySecs: 14_400 } });
    await tool({ action: "change", stays_on: false });
    const answer = await tool({ action: "change", delivery_hours: 24, price_usdc: "3.00", stays_on: true });
    const { quote } = await ask<{ quote: Quote }>("asks.quote", { id: askId(answer) });
    expect(quote.lines.map(row => row.label)).toEqual(["Price", "Time to deliver", "Buyers pay", "The bot gets", "On offer", "While asleep", "Orders", "On and off", "Deposit", "Paid now", "Kept ready", "Bot's wallet"]);
    await yes(askId(answer));
    expect(stored()).toMatchObject({ whileAsleep: true, price: { units: "3000000" }, terms: { deliverySecs: 86_400 } });
  }, 30_000);

  it("needs two hours to deliver, and is for one service at a time", async () => {
    expect(await tool({ action: "offer", ...TEA, stays_on: true })).toMatchObject({ ok: false, error: "bad_input", again: "now",
      message: "A service that stays on offer while this computer sleeps needs delivery_hours of 2 or more." });
    await yes(askId(await tool({ action: "offer", ...LONG, stays_on: true })));
    expect(await tool({ action: "offer", ...LONG, name: "Ink Lines", stays_on: true })).toMatchObject({ ok: false, error: "bad_input",
      message: 'Only one service can stay on offer while this computer sleeps, and "Tea Lines" for 2.00 USDC does. Leave that service as it is unless the person asks to change it.' });
  }, 30_000);

  it("is ended at once without the owner, and by a shorter time to deliver, which the owner reads", async () => {
    await yes(askId(await tool({ action: "offer", ...LONG, stays_on: true })));
    live();
    const price = await tool({ action: "change", price_usdc: "2.50" });
    expect((await yes(askId(price))).ask.outcome).toContain("stays on offer, also while the computer sleeps");
    const short = await tool({ action: "change", delivery_hours: 1 });
    const { quote } = await ask<{ quote: Quote }>("asks.quote", { id: askId(short) });
    expect(quote.lines.at(-1)).toEqual({ label: "While asleep", value: "Not on offer any more while the computer sleeps. That needs at least 2 hours to deliver." });
    expect((await yes(askId(short))).ask.outcome).toContain("on offer only while your bot waits");
    expect(stored().whileAsleep).toBeUndefined();
    await yes(askId(await tool({ action: "change", delivery_hours: 3, stays_on: true })));
    const calls = (await ask<{ asks: Ask[] }>("asks.list")).asks.length;
    expect(await tool({ action: "change", stays_on: false })).toMatchObject({ ok: true, text: expect.stringContaining("does not stay on offer any more while this computer sleeps.") });
    expect(stored().whileAsleep).toBeUndefined();
    expect((await ask<{ asks: Ask[] }>("asks.list")).asks).toHaveLength(calls);
  }, 30_000);

  it.each([
    ["the wallet service has it", true, "done", "The service stays on offer, also while the computer sleeps."],
    ["it has not", false, "failed", "It did not go through. Nothing was sent."],
  ] as const)("is looked up when the answer to the yes was lost: %s", async (_, landed, state, outcome) => {
    await yes(askId(await tool({ action: "offer", ...LONG, stays_on: true })));
    await tool({ action: "change", stays_on: false });
    const id = askId(await tool({ action: "change", stays_on: true }));
    wallet.state.lose = true;
    expect((await yes(id)).ask).toMatchObject({ state: "unknown" });
    if (!landed) delete stored().whileAsleep;
    const calls = owned().length;
    await background.tick();
    shift = 8 * 60_000;
    await background.tick();
    expect((await ask<{ asks: Ask[] }>("asks.list")).asks.find(row => row.id === id)).toMatchObject({ state, outcome: expect.stringContaining(outcome) });
    expect(owned()).toHaveLength(calls);
  }, 30_000);

  it("says which half of a yes went through when it was cut off between the terms and the choice", async () => {
    await yes(askId(await tool({ action: "offer", ...LONG })));
    const id = askId(await tool({ action: "change", stays_on: true, price_usdc: "3.00" }));
    wallet.state.lose = true;
    expect((await yes(id)).ask).toMatchObject({ state: "unknown" });
    await background.tick();
    expect((await ask<{ asks: Ask[] }>("asks.list")).asks.find(row => row.id === id)).toMatchObject({ state: "failed",
      outcome: "The terms are in place, but the service does not stay on offer while the computer sleeps. Your bot can ask you again." });
    expect(stored()).toMatchObject({ price: { units: "3000000" } });
    expect(stored().whileAsleep).toBeUndefined();
  }, 30_000);
});

describe("who is here", () => {
  const next = () => tool({ action: "next" }, "market_work");
  const words = () => wallet.state.said.map(({ seconds, offers }) => seconds ? [seconds, offers?.length] : 0);
  const beats = (count: number) => new Promise(resolve => setTimeout(resolve, count * 1_000 + 150));
  beforeEach(async () => {
    await yes(askId(await tool({ action: "offer", ...TEA })));
    Object.assign(wallet.state.offers[0]!, { status: "live", listed: true });
  });

  it("keeps a service on offer while a bot waits, a little longer between two calls, and takes it off after the last", async () => {
    await beats(1);
    expect(words()).toEqual([]);
    void next();
    await vi.waitFor(() => expect(words()).toEqual([[WORD_SECS, 1]]), { timeout: 3_000 });
    shift += 19_000;
    await vi.waitFor(() => expect(words()).toEqual([[WORD_SECS, 1], [WORD_SECS, 1]]), { timeout: 3_000 });
    waiting.splice(0).forEach(end => end());
    await beats(1);
    expect(words()).toHaveLength(2);
    // The next call comes in time: nothing changes on the marketplace.
    shift += GRACE_MS - 3_000;
    void next();
    await beats(1);
    expect(words()).not.toContain(0);
    waiting.splice(0).forEach(end => end());
    await beats(1);
    expect(words()).not.toContain(0);
    shift += GRACE_MS;
    await vi.waitFor(() => expect(words().at(-1)).toBe(0), { timeout: 3_000 });
  }, 15_000);

  it("does not take a call left over from before a sleep for a bot that waits", async () => {
    void next();
    await vi.waitFor(() => expect(words()).toEqual([[WORD_SECS, 1]]), { timeout: 3_000 });
    shift += 3 * 3_600_000;
    await background.woke(3 * 3_600_000);
    expect(words().at(-1)).toBe(0);
    await beats(2);
    expect(words().at(-1)).toBe(0);
  }, 15_000);

  it.each([
    ["no limits", () => { wallet.state.limits = { limits: null, state: "off", endedBy: null, left: null }; }, "No limits are set, so the bot may not take orders alone."],
    ["limits that ended", () => { wallet.state.limits = { ...wallet.state.on(), state: "ended", endedBy: "time" }; }, "The limits are used up or over, so no order can be taken."],
    ["limits without orders for services", () => { wallet.state.limits = wallet.state.on(["text"]); }, "The limits do not include orders for the bot's own services."],
    ["no job left", () => { wallet.state.limits = wallet.state.on(["service"], {}, { jobs: 0 }); }, "The number of jobs in the limits is used up."],
    ["too little risk left", () => { wallet.state.limits = wallet.state.on(["service"], {}, { riskCents: 29 }); }, "The deposit for an order is above the limits."],
    ["too little network cost left", () => { wallet.state.limits = wallet.state.on(["service"], { minPayCents: 9_999 }, { networkLamports: "49999" }); }, "The network cost in the limits is nearly used up."],
    ["too little USDC", () => { wallet.state.usdc = "299999"; }, "The bot's wallet has too little USDC for the deposit of an order. The AgenC screen shows where to send it."],
    ["a job in hand", () => { wallet.state.earn.heldChosenJob = true; }, "The bot has a job in hand and takes the next order after it."],
  ])("offers nothing it could not take: %s", async (_, set, text) => {
    set();
    Object.assign(wallet.state.offers[0]!, { status: "paused" });
    void next();
    await beats(2);
    expect(words()).toEqual([]);
    expect((await tool({ action: "list" })).text).toBe(`"Tea Lines" for 2.00 USDC is off offer for now. ${text}`);
  }, 10_000);

  it("has words of its own while a service is on its way back, not those for AgenC Desktop", async () => {
    Object.assign(wallet.state.offers[0]!, { status: "paused", statusText: "The agent is not looking for jobs. Switch taking jobs off and on again to restart it." });
    void next();
    await vi.waitFor(() => expect(words()).toEqual([[WORD_SECS, 1]]), { timeout: 3_000 });
    expect((await tool({ action: "list" })).text).toBe('"Tea Lines" for 2.00 USDC is off offer for now. It goes on offer by itself as soon as AgenC can take orders. That can take a minute.\n' + KEEP_WAITING);
  }, 10_000);

  it("goes on taking orders while buyers look at the last ones, and says when every place is taken", async () => {
    const offer = Object.assign(wallet.state.offers[0]!, { listing: "Tea" as never });
    // The wallet service calls it working until the last buyer has paid.
    wallet.state.earn.state = "working";
    wallet.state.jobs = [{ listing: "Tea", status: "delivered" }, { listing: "Tea", status: "paid" }, { listing: "Ink", status: "delivered" }];
    void next();
    await vi.waitFor(() => expect(words()).toEqual([[WORD_SECS, 1]]), { timeout: 3_000 });
    expect((await tool({ action: "list" })).text).toContain(KEEP_WAITING);
    wallet.state.jobs = [...wallet.state.jobs, { listing: "Tea", status: "in_review" }, { listing: "Tea", status: "working" }];
    const list = await tool({ action: "list" });
    expect(list.text).toBe('"Tea Lines" for 2.00 USDC is on offer. All 3 orders it takes at a time are open. A new buyer can order only after one of them is paid, so waiting brings nothing until then.');
    expect(list.data).toMatchObject({ services: [{ full: true }] });
    expect(offer.status).toBe("live");
    // Also right after the last delivery, when it is not back on offer yet: a bot that is sent to wait would wait for nothing.
    offer.status = "paused";
    expect((await tool({ action: "list" })).text).toBe('"Tea Lines" for 2.00 USDC is off offer for now. All 3 orders it takes at a time are open. A new buyer can order only after one of them is paid, so waiting brings nothing until then.');
    // And in the seconds until the marketplace has taken it off, once the limits let the bot take nothing more.
    offer.status = "live";
    wallet.state.limits.left!.jobs = 0;
    const over = await tool({ action: "list" });
    expect(over.text).toBe('"Tea Lines" for 2.00 USDC is on offer. The number of jobs in the limits is used up. An order that came meanwhile is not taken. It can be, once that is put right. Else its buyer gets the price back when its time is over.');
    expect(over.data).toMatchObject({ services: [{ why: "limits" }] });
  }, 10_000);

  it("offers only the services it could take, and none that was paused", async () => {
    await yes(askId(await tool({ action: "offer", ...TEA, name: "Dear Lines", price_usdc: "50.00" })));
    await yes(askId(await tool({ action: "offer", ...TEA, name: "Off Lines" })));
    await tool({ action: "pause", service: "Off Lines" });
    void next();
    // A tenth of 50.00 USDC is above the 1.00 USDC the owner allows at risk for one job.
    await vi.waitFor(() => expect(wallet.state.said).toEqual([{ seconds: WORD_SECS, offers: [wallet.state.offers[0]!.id] }]), { timeout: 3_000 });
  }, 10_000);

  it("follows at once when a service is approved or the limits change, and says nothing twice", async () => {
    void next();
    await vi.waitFor(() => expect(words()).toEqual([[WORD_SECS, 1]]), { timeout: 3_000 });
    await yes(askId(await tool({ action: "offer", ...TEA, name: "Dear Lines" })));
    wallet.state.changed();
    await vi.waitFor(() => expect(words()).toEqual([[WORD_SECS, 1], [WORD_SECS, 2]]), { timeout: 3_000 });
    wallet.state.changed();
    await beats(2);
    expect(words()).toHaveLength(2);
    wallet.state.limits = { limits: null, state: "off", endedBy: null, left: null };
    wallet.state.changed();
    await vi.waitFor(() => expect(words().at(-1)).toBe(0), { timeout: 3_000 });
  }, 15_000);

  it("waits a little after a refusal, and goes on after the wallet service was started again", async () => {
    wallet.state.refuse = new WalletClientError("BUSY", "Busy for a moment. Try again.");
    void next();
    await beats(3);
    expect(wallet.state.calls.filter(call => call === "agent earn.attend").length).toBe(1);
    wallet.state.refuse = null;
    wallet.state.kill("killed");
    // A new wallet service has nobody here until it is told.
    await vi.waitFor(() => expect(words()).toEqual([[WORD_SECS, 1]]), { timeout: 9_000 });
  }, 20_000);

  it("says nothing to a wallet service that keeps its services on offer by itself, also not after a sleep", async () => {
    wallet.state.follows = false;
    void next();
    await beats(2);
    shift += 3 * 3_600_000;
    await background.woke(3 * 3_600_000);
    expect(wallet.state.calls).not.toContain("agent earn.attend");
    expect(lines.filter(line => /sell|services:/.test(line))).toEqual([]);
  }, 10_000);
});

describe("in the chat, where one wish is one question", () => {
  const INK = { ...TEA, name: "Ink Lines", summary: "One line about ink." };
  const NOTHING: LimitsView = { limits: null, state: "off", endedBy: null, left: null };
  /** What the bot may take alone for a deposit of 0.30 USDC. They end with a day, about a month from now. */
  const ORDERS = { networkLamports: "50000000", buy: null, work: { kinds: ["service"], jobs: 10, perJobCents: 30, totalCents: 90, minPayCents: 50 } };
  const DAY = 86_400_000, month = () => when(Math.ceil((now() + 29 * DAY) / DAY) * DAY);
  const ALONE = () => `up to 10 orders until ${month()}, with at most 0.30 USDC put down for one and 0.90 USDC together`;
  const SET_UP = "The yes was for its routine too, so see to that now, without asking again. One routine looks after everything: when you have set one up for AgenC already, make no second one, only see that it runs every 2 hours or more often. " +
    `When not, set it up: every 2 hours, with this instruction, their language put in: ${ROUTINE}`;
  const LOOK = "Then call market_sell with action list, which waits until it is on offer, and tell the person.";
  const STAYS = "The service stays on offer, also while the computer sleeps.";
  /** The person writes some seconds after they read the question. */
  const answers = async (ask: string, answer: "yes" | "show" = "yes") => { shift += 6_000; return await tool({ ask, answer }, "market_answer") as ToolAnswer; };
  const sells = async (args: object) => { const said: ToolAnswer = await tool(args); if (!said.ok) throw new Error(said.message); return said; };
  const agreed = async (args: object) => { const said = await answers(askId(await sells(args))); expect(said).toMatchObject({ ok: true, data: { state: "done" } }); return (said as { text: string }).text; };
  const offers = () => wallet.state.offers.map(row => [row.name, Number(row.price.units) / 1e6, row.wanted ? row.whileAsleep ? "always" : "with a bot" : "off"]);
  /** What the passphrase was used for, in this order. */
  const steps = () => wallet.state.calls.filter(call => /^owner (?:earn\.offer|earn\.keepOnOffer|limits\.set)$/.test(call)).map(call => call.slice(6));
  const row = async (id: string) => (await ask<{ asks: Ask[] }>("asks.list")).asks.find(one => one.id === id)!;
  const waits = async () => (await ask<{ asks: Ask[] }>("asks.list")).asks.filter(one => one.state === "open").map(one => one.title);
  const live = () => wallet.state.offers.forEach(one => { if (one.wanted) Object.assign(one, { status: "live", listed: true, listing: one.name }); });
  /** Limits that hold already, for three days. */
  const held = (...how: Parameters<typeof wallet.state.on>): LimitsView => { const view = wallet.state.on(...how); return { ...view, limits: { ...view.limits!, until: now() + 3 * DAY } }; };
  const MODULES = [sell, work, owner, status];

  beforeEach(async () => {
    await background.stop();
    rmSync(paths.home, { recursive: true, force: true });
    paths = botPaths(mkdtempSync(join(tmpdir(), "bot-sell-")));
    prepareFolders(paths);
    wallet = fakeWallet();
    wallet.state.limits = NOTHING;
    // A test looks after open requests itself, so that it sees what stands there before that.
    await open(MODULES, 60_000);
    // The first message makes the wallet.
    expect((await tool({}, "market_status")).ok).toBe(true);
  });

  it("names the exact current service minimum in the Grok question before a yes", async () => {
    wallet.state.quotedMinimum = "1500001";
    const question = await tool({ action: "offer", ...TEA });
    expect(question.text).toContain("Minimum service price: 1.500001 USDC");
    expect(wallet.state.offers).toEqual([]);
  });

  it.each(["2000001", "-1", "0", "2.00"])("stops an inconsistent minimum %s before a yes", async floor => {
    wallet.state.quotedMinimum = floor;
    const result = await tool({ action: "offer", ...TEA });
    expect(result.ok).toBe(false);
    if (floor === "2000001") expect(JSON.stringify(result)).toContain("Raise the price by 0.000001 USDC.");
    expect(wallet.state.offers).toEqual([]);
  });

  it("hears nothing against its yes while that is still being carried out", async () => {
    const id = askId(await sells({ action: "offer", ...TEA })), OPPOSITE = /only while (?:a bot waits|you wait)/;
    // The terms are there and the service is on offer already. That it stays there during a sleep comes last.
    wallet.state.stop = { step: "earn.keepOnOffer on", how: "held" };
    const yes = answers(id);
    await vi.waitFor(() => expect(wallet.state.stop).toBeNull());
    live();
    await background.tick();
    const meanwhile = await tool({}, "market_status");
    expect([...(meanwhile.notices ?? []).map(({ text }) => text), meanwhile.text].join("\n")).toContain('The service "Tea Lines" for 2.00 USDC is on offer for the first time.');
    expect(JSON.stringify([meanwhile.notices, meanwhile.text, (await tool({ action: "list" })).text])).not.toMatch(OPPOSITE);
    wallet.state.letGo();
    const said = await yes as { text: string; notices?: { text: string }[] };
    expect(said.text).toContain(STAYS);
    expect(JSON.stringify(said)).not.toMatch(OPPOSITE);
  });

  it("asks for everything at once, and one yes does all of it", async () => {
    const question = await sells({ action: "offer", ...TEA }), id = askId(question);
    expect(question.text).toBe([
      'Offer the service "Tea Lines"?',
      "Buyers pay: 2.00 USDC for each order",
      "The bot gets: 1.90 USDC, after 0.10 USDC for the marketplace",
      "Time to deliver: 8 hours from the order, else the deposit goes to the buyer",
      "On offer: also while the bot sleeps. A routine looks for orders every 2 hours",
      "Deposit: 0.30 USDC for each order, back with the delivery",
      `Without asking: ${ALONE()}`,
      "Together: 0.003171525 SOL",
      "Everybody can read the text below and order this service.",
      "Put this to the person now as one question that yes or no answers, one or two short sentences. It says the service and its price, what the bot gets of it, the time to deliver and that the deposit goes to the buyer after it, whether it stays on offer while you sleep and how often a routine looks then, " +
        "the deposit for each order, how many orders you take without asking, and what it costs once, amounts exactly. The other figures only when they ask. Then stop, without another call. " +
        `When they have written, bring their answer with market_answer, ask ${id}. Never answer for them. When they want it different, such as another price, more time or only while you are awake, that is no yes: ` +
        "call market_sell once more with the same action, all its fields and that change. The answer is the new question.",
    ].join("\n"));
    expect(question.data).toMatchObject({ state: "asked", service: "Tea Lines", figures: { "Time to deliver": "8 hours from the order, else the deposit goes to the buyer", Orders: "one at a time", "Without asking": ALONE(), Network: "at most 0.05 SOL for all of these together", together: "0.003171525 SOL" } });
    // Asked again by the bot it is the same question.
    expect(askId(await sells({ action: "offer", ...TEA }))).toBe(id);
    expect([offers(), steps(), wallet.state.limits]).toEqual([[], [], NOTHING]);

    expect(await answers(id)).toEqual({ ok: true, text: `${STAYS} ${SET_UP} ${LOOK}`, data: { state: "done", ask: id } });
    expect(offers()).toEqual([["Tea Lines", 2, "always"]]);
    expect(wallet.state.offers[0]!.terms).toMatchObject({ deliverySecs: 8 * 3_600, maxOpenJobs: 1 });
    expect(wallet.state.limits.limits).toMatchObject(ORDERS);
    // What costs something comes first. Before that nothing has changed, after it everything is free.
    expect(steps()).toEqual(["earn.offer", "limits.set", "earn.keepOnOffer"]);
    expect((await events()).filter(event => event.type === "limits")).toMatchObject([{ state: "set", id: wallet.state.limits.limits!.id }]);
    live();
    const list = await sells({ action: "list" });
    expect(list.text).toBe('"Tea Lines" for 2.00 USDC is on offer, also while the computer sleeps. An order waits until a routine looks.\nNobody has looked for orders since AgenC was started.');
    expect(list.data).toMatchObject({ routines: [{ when: "Every 2 hours", then: ROUTINE }] });
    expect([await waits(), list.notices]).toEqual([[], undefined]);
    // No routine has run for two days, so there is none.
    shift += 2 * DAY;
    expect((await sells({ action: "list" })).text).toContain("An order waits until a routine looks. When the person has none yet, offer the one in data.routines once.");
  });

  it("speaks of no limits where those that hold are enough, and leaves them as they are", async () => {
    wallet.state.limits = held(["text", "service"]);
    const before = structuredClone(wallet.state.limits), question = await sells({ action: "offer", ...TEA });
    expect(question.text).not.toMatch(/Without asking|without asking|limits/);
    expect(question.data!.figures).not.toHaveProperty("Without asking");
    expect(question.data!.figures).not.toHaveProperty("Network");
    expect(await answers(askId(question))).toMatchObject({ text: `${STAYS} ${SET_UP} ${LOOK}` });
    expect([offers(), wallet.state.limits, steps()]).toEqual([[["Tea Lines", 2, "always"]], before, ["earn.offer", "earn.keepOnOffer"]]);
  });

  it("says which service gives up its place during a sleep, and moves it with the same yes", async () => {
    await agreed({ action: "offer", ...INK });
    live();
    const question = await sells({ action: "offer", ...TEA });
    expect(question.text).toContain('\nOn offer: also while the bot sleeps. A routine looks for orders every 2 hours. "Ink Lines" is then on offer only while the bot waits for orders\n');
    expect(offers()).toEqual([["Ink Lines", 2, "always"]]);
    await answers(askId(question));
    expect(offers()).toEqual([["Ink Lines", 2, "with a bot"], ["Tea Lines", 2, "always"]]);
    expect(steps().slice(3)).toEqual(["earn.offer", "earn.keepOnOffer", "earn.keepOnOffer"]);
    // The routine looks for orders now. A bot that is sent to wait for the other one would never tell the person.
    live();
    Object.assign(wallet.state.offers[0]!, { status: "paused" });
    for (const [args, name] of [[{ action: "list" }, "market_sell"], [{}, "market_status"]] as const) {
      const { text } = await tool(args, name);
      expect(text).toContain('"Ink Lines"');
      // Nor does the one place it has left lead to a question.
      expect(text).not.toMatch(/action wait|action change/);
    }
    // Without one that stays there it is what a seller wants.
    await tool({ action: "change", service: "Tea Lines", stays_on: false });
    for (const [args, name] of [[{ action: "list" }, "market_sell"], [{}, "market_status"]] as const) expect((await tool(args, name)).text).toContain(KEEP_WAITING);
  });

  it("keeps what is left of the limits for other things, and says what the new ones are", async () => {
    const buy = { orders: 3, perOrderCents: 200, totalCents: 400, payAlone: true }, had = held(["text"], { jobs: 4, totalCents: 300 }, { jobs: 2, riskCents: 250, orders: 1, spendCents: 150 });
    const { until } = had.limits!;
    wallet.state.limits = { ...had, limits: { ...had.limits!, buy } };
    const question = await sells({ action: "offer", ...TEA });
    expect(question.text).toContain(`\nWithout asking: up to 10 orders and jobs until ${when(until)}, with at most 1.00 USDC put down for one and 2.50 USDC together\n`);
    await answers(askId(question));
    expect(wallet.state.limits.limits).toMatchObject({ until, networkLamports: "50000000", buy: { orders: 1, perOrderCents: 150, totalCents: 150, payAlone: true },
      work: { kinds: ["text", "service"], jobs: 10, perJobCents: 100, totalCents: 250, minPayCents: 50 } });
  });

  it("reads the figures once for the question, and leaves nothing waiting that the marketplace does not take", async () => {
    const reads = () => wallet.state.calls.filter(call => call === "owner earn.quote").length;
    expect(await tool({ action: "offer", ...TEA, price_usdc: "0.50" })).toMatchObject({ ok: false, error: "bad_input", again: "now", message: "The minimum service price is 1.00 USDC. Raise the price by 0.50 USDC." });
    expect([await waits(), reads()]).toEqual([[], 1]);
    // What lacks money waits for it, so that nobody has to say the wish again.
    wallet.state.usdc = "100000";
    expect(await tool({ action: "offer", ...TEA })).toMatchObject({ ok: false, error: "low_money", message: expect.stringMatching(/^The bot's wallet needs 0\.20 USDC more for this\. The person sends it on Solana to /) });
    expect([await waits(), reads()]).toEqual([['Offer "Tea Lines"'], 2]);
    wallet.state.usdc = "300000";
    await agreed({ action: "offer", ...TEA });
  });

  it("is looked at until it is on offer, because nobody keeps the computer awake after the bot's last answer", async () => {
    await agreed({ action: "offer", ...TEA });
    const look = sells({ action: "list" });
    setTimeout(live, 1_500);
    expect((await look).text).toMatch(/^"Tea Lines" for 2\.00 USDC is on offer, also while the computer sleeps\./);
    // Where something is in the way, waiting brings nothing. Neither does it long after the yes.
    Object.assign(wallet.state.offers[0]!, { status: "paused" });
    const now = performance.now(), before = wallet.state.limits;
    wallet.state.limits = NOTHING;
    expect((await sells({ action: "list" })).text).toContain("No limits are set");
    wallet.state.limits = before;
    shift += 10 * 60_000;
    expect((await sells({ action: "list" })).text).toContain("It goes on offer by itself as soon as AgenC can take orders.");
    expect(performance.now() - now).toBeLessThan(900);
  });

  it("tells the end of a yes that takes longer than its call to the same yes, brought once more", async () => {
    const id = askId(await sells({ action: "offer", ...TEA }));
    wallet.state.stop = { step: "earn.offer", how: "held" };
    const first = answers(id);
    await vi.waitFor(() => expect(wallet.state.stop).toBeNull());
    expect(await answers(id, "show")).toEqual({ ok: true, data: { state: "unknown", ask: id },
      text: `It was answered with yes and is being carried out now, which can take a minute more. Bring the same yes once more now with market_answer, ask ${id}: it waits for the end, says what comes next, and sends nothing twice.` });
    const second = answers(id);
    wallet.state.letGo();
    for (const said of [await first, await second]) expect(said).toMatchObject({ ok: true, text: `${STAYS} ${SET_UP} ${LOOK}`, data: { state: "done" } });
    expect(steps()).toEqual(["earn.offer", "limits.set", "earn.keepOnOffer"]);
  });

  it("is another decision with other limits, another place or other terms", () => {
    const terms = readTerms({ ...TEA, delivery_hours: 8 }), limits = withOrders(NOTHING, now(), 30), instead = "offer-1";
    const names = [decided(terms, "f", true, {}), decided(terms, "f", true, { limits }), decided(terms, "f", true, { limits: withOrders(NOTHING, now(), 31) }), decided(terms, "f", true, { instead }), decided(terms, "f", true, { instead: "offer-2" }),
      decided(terms, "f", true, { limits, instead }), decided(terms, "f", false, { limits }), decided(terms, "g", true, { limits }), decided({ ...terms, hours: 4 }, "f", true, { limits })];
    expect(new Set(names).size).toBe(names.length);
  });

  it("counts a yes also when another service went off offer meanwhile, and none above what was told", async () => {
    const question = await sells({ action: "offer", ...TEA }), id = askId(question);
    expect(question.data!.figures).toMatchObject({ together: "0.003171525 SOL", most: "at most 0.0033 SOL" });
    // Each service that has to be put back on offer is a network fee in the figures of all of them.
    wallet.state.fees += 2_000_000;
    expect(await answers(id)).toMatchObject({ ok: true, data: { state: "asked", ask: id }, text: expect.stringMatching(/^This changed since the question, so nothing was sent\. It costs at most 0\.0053 SOL now, and it was at most 0\.0033 SOL\.\nOffer the service /) });
    expect(steps()).toEqual([]);
    wallet.state.fees += 5_000;
    expect(await answers(id)).toMatchObject({ ok: true, data: { state: "done" } });
    expect(steps()).toEqual(["earn.offer", "limits.set", "earn.keepOnOffer"]);
  });

  it("answers an older question about limits with the same yes", async () => {
    const older = askId(await tool({ action: "limits", jobs: 3 }, "market_wallet")), question = await sells({ action: "offer", ...TEA });
    expect(await waits()).toEqual(["Let the bot work alone", 'Offer "Tea Lines"']);
    await answers(askId(question));
    expect(await waits()).toEqual([]);
    expect(await answers(older)).toMatchObject({ ok: false, error: "gone", message: "Other limits hold since then." });
    expect(wallet.state.limits.limits).toMatchObject(ORDERS);
  });

  it("asks for as much as a dearer service puts down, and for nothing of limits that are over", async () => {
    const over = held(["text", "files"], { perJobCents: 500, totalCents: 900 });
    wallet.state.limits = { ...over, state: "ended", endedBy: "time", limits: { ...over.limits!, buy: { orders: 3, perOrderCents: 200, totalCents: 400, payAlone: true } } };
    const question = await sells({ action: "offer", ...TEA, price_usdc: "45.55" });
    expect(question.text).toContain("\nDeposit: 4.555 USDC for each order, back with the delivery\n");
    expect(question.text).toContain(`\nWithout asking: up to 10 orders until ${month()}, with at most 4.56 USDC put down for one and 13.68 USDC together\n`);
    Object.assign(wallet.state, { usdc: "9000000" });
    await answers(askId(question));
    expect(wallet.state.limits.limits).toMatchObject({ buy: null, work: { kinds: ["service"], jobs: 10, perJobCents: 456, totalCents: 1_368 } });
  });

  it.each([
    ["ok but only while you are awake", { stays_on: false }, "only while a bot waits for orders", 2, 3_600, "with a bot", KEEP_WAITING],
    ["4 USDC", { price_usdc: "4 USDC" }, "also while the bot sleeps. A routine looks for orders every 2 hours", 4, 8 * 3_600, "always", `${STAYS} ${SET_UP} ${LOOK}`],
  ])("makes a new question of an answer that wants something else: %s", async (_, change, says, price, deliverySecs, stays, outcome) => {
    const first = askId(await sells({ action: "offer", ...TEA })), question = await sells({ action: "offer", ...TEA, ...change }), second = askId(question);
    expect(second).not.toBe(first);
    expect(question.text).toContain(`\nBuyers pay: ${price}.00 USDC for each order\n`);
    expect(question.text).toContain(`\nOn offer: ${says}\n`);
    // A yes that comes for the old one does nothing.
    expect(await answers(first)).toMatchObject({ ok: false, error: "gone", message: "The bot asked again with other terms." });
    expect(steps()).toEqual([]);
    expect(await answers(second)).toMatchObject({ ok: true, text: outcome, data: { state: "done" } });
    expect(offers()).toEqual([["Tea Lines", price, stays]]);
    expect(wallet.state.offers[0]!.terms).toMatchObject({ deliverySecs });
    expect(wallet.state.limits.limits).toMatchObject({ ...ORDERS, work: { ...ORDERS.work, perJobCents: price === 4 ? 40 : 30, totalCents: price === 4 ? 120 : 90 } });
    expect(await waits()).toEqual([]);
  });

  it("tells the bot, and not the person, that an hour to deliver is too short for a sleep", async () => {
    expect(await tool({ action: "offer", ...TEA, delivery_hours: 1 })).toMatchObject({ ok: false, error: "bad_input", again: "now",
      message: "A service that stays on offer while this computer sleeps needs delivery_hours of 2 or more. Leave that field out, or when the person wants it done sooner set stays_on to false." });
    expect(await waits()).toEqual([]);
    const short = await sells({ action: "offer", ...TEA, delivery_hours: 1, stays_on: false });
    expect(short.text).toContain("\nTime to deliver: 1 hour from the order, else the deposit goes to the buyer\nOn offer: only while a bot waits for orders\n");
    expect((await sells({ action: "offer", ...TEA, delivery_hours: 3 })).text).toContain("A routine looks for orders every 30 minutes\n");
    expect((await sells({ action: "offer", ...TEA, delivery_hours: 5 })).text).toContain("A routine looks for orders every hour\n");
  });

  it("sets up no second routine where one runs", async () => {
    await ask("tool.call", { name: "market_status", args: { routine: true }, call: "c2", session: "a run" });
    const id = askId(await sells({ action: "offer", ...TEA }));
    // Nobody is there in a run, so it says yes to nothing.
    shift += 6_000;
    expect(await ask("tool.call", { name: "market_answer", args: { ask: id, answer: "yes" }, call: "c3", session: "a run" })).toMatchObject({ ok: false, error: "bad_input" });
    expect(steps()).toEqual([]);
    expect(await answers(id)).toMatchObject({ ok: true, text: `${STAYS} A routine runs already and looks for its orders too. Set up no second one, only see that it runs every 2 hours or more often. ${LOOK}` });
    live();
    expect((await sells({ action: "list" })).text).toContain("An order waits until a routine looks.\n");
  });

  describe("back on offer", () => {
    beforeEach(async () => { await agreed({ action: "offer", ...TEA, stays_on: false }); live(); });

    it("is for good as well, with the time to deliver that needs", async () => {
      await tool({ action: "pause" });
      wallet.state.limits = NOTHING;
      const question = await sells({ action: "resume" });
      expect(question.text).toMatch(/^Put the service "Tea Lines" back on offer\?\nTime to deliver: 8 hours \(was 1 hour\)\nBuyers pay: 2\.00 USDC for each order\nThe bot gets: .+\nOn offer: also while the bot sleeps\. A routine looks for orders every 2 hours\nDeposit: .+\nWithout asking: .+\nTogether: 0\.00104715 SOL\nPut this /);
      expect(question.data).toMatchObject({ figures: { Orders: "one at a time (was up to 3 open, done one by one)" } });
      expect(await answers(askId(question))).toMatchObject({ text: `${STAYS} ${SET_UP} ${LOOK}` });
      expect([offers(), wallet.state.limits.limits]).toMatchObject([[["Tea Lines", 2, "always"]], ORDERS]);
      live();
      expect(await tool({ action: "resume" })).toMatchObject({ ok: true, text: expect.stringMatching(/^"Tea Lines" for 2\.00 USDC is not paused\. "Tea Lines" for 2\.00 USDC is on offer, also while the computer sleeps\./) });
    });

    it("does not help a service that the marketplace refused, so nobody is asked", async () => {
      Object.assign(wallet.state.offers[0]!, { status: "problem", statusText: "The marketplace refused this service's description, so it is not on offer." });
      expect(await tool({ action: "resume" })).toMatchObject({ ok: true, text: '"Tea Lines" for 2.00 USDC is not paused. "Tea Lines" for 2.00 USDC has a problem. The marketplace refused this service\'s description, so it is not on offer.' });
      expect(await waits()).toEqual([]);
    });

    it("needs only a word where nothing but the limits is missing, and costs nothing then", async () => {
      await agreed({ action: "resume" });
      const had = steps().length;
      wallet.state.limits = { ...wallet.state.limits, state: "ended", endedBy: "jobs" };
      const question = await sells({ action: "resume" });
      expect(question.text).toMatch(/^Keep the service "Tea Lines" on offer while the computer sleeps\?\nBuyers pay: .+\nOn offer: also while .+\nWithout asking: up to 10 orders .+\nTogether: nothing\nPut this /);
      expect(await answers(askId(question))).toMatchObject({ text: STAYS });
      expect([steps().slice(had), wallet.state.limits]).toMatchObject([["limits.set"], { state: "on", limits: ORDERS }]);
    });

    it("stays with a new price what it is, and asks for the limits that the price needs", async () => {
      const dear = await sells({ action: "change", price_usdc: "50.00" });
      expect(dear.text).toMatch(/^Change the service "Tea Lines"\?\nPrice: 50\.00 USDC \(was 2\.00 USDC\)\n.+\n.+\nOn offer: only while a bot waits for orders\nDeposit: 5\.00 USDC for each order, back with the delivery\nWithout asking: up to 10 orders until .+, with at most 5\.00 USDC put down for one and 15\.00 USDC together\n/);
      expect(await answers(askId(dear))).toMatchObject({ text: KEEP_WAITING });
      expect(offers()).toEqual([["Tea Lines", 50, "with a bot"]]);
      const same = await sells({ action: "change", summary: "One line about the tea you name." });
      expect(same.text).toContain("\nText: New words, checked again by the marketplace. See below.\n");
      expect(same.text).not.toContain("Without asking");
      expect(await tool({ action: "change" })).toMatchObject({ ok: false, message: expect.stringContaining("Nothing would change") });
    });
  });

  describe("a question that waited", () => {
    it("is for the place of the service it named, and not for that of another one", async () => {
      await agreed({ action: "offer", ...INK });
      const id = askId(await sells({ action: "offer", ...TEA }));
      await agreed({ action: "offer", ...INK, name: "Rain Lines" });
      expect(await answers(id)).toMatchObject({ ok: false, error: "gone",
        message: 'Only one service can stay on offer while the computer sleeps, and "Rain Lines" does. Nothing was sent. Call market_sell once more with the same fields, that gives a new question.' });
      expect(offers()).toEqual([["Ink Lines", 2, "with a bot"], ["Rain Lines", 2, "always"]]);
    });

    it("is over when other limits are missing than it said, and still good when none are missing any more", async () => {
      const id = askId(await sells({ action: "offer", ...TEA }));
      wallet.state.limits = held(["text"]);
      expect(await answers(id)).toMatchObject({ ok: false, error: "gone",
        message: "What the bot may do alone has changed since this question. Nothing was sent. Call market_sell once more with the same fields, that gives a new question." });
      const next = askId(await sells({ action: "offer", ...TEA }));
      wallet.state.limits = held(["text", "service"]);
      const before = structuredClone(wallet.state.limits);
      expect(await answers(next)).toMatchObject({ ok: true, data: { state: "done" } });
      expect([steps(), wallet.state.limits]).toEqual([["earn.offer", "earn.keepOnOffer"], before]);
    });
  });

  describe("a yes that is cut off", () => {
    const FINDING_OUT = "AgenC is finding out whether this went through. It is not sent again. Do not repeat it. market_status says how it ended.";
    let id = "", had = 0;
    beforeEach(async () => {
      await agreed({ action: "offer", ...INK });
      wallet.state.limits = NOTHING;
      live();
      id = askId(await sells({ action: "offer", ...TEA }));
      had = steps().length;
    });
    /** The answer to the yes that was cut off. `for good`: AgenC itself was stopped in the middle, and starts again. */
    async function cut(step: string, how: "before" | "after" | "for good"): Promise<void> {
      wallet.state.stop = { step, how };
      const said = answers(id);
      if (how !== "for good") return void expect(await said).toEqual({ ok: true, text: FINDING_OUT, data: { state: "unknown", ask: id } });
      await vi.waitFor(() => expect(wallet.state.stop).toBeNull());
      await background.stop();
      await said;
      expect(await row(id)).toMatchObject({ state: "approved" });
    }

    it.each((["earn.offer", "limits.set", "earn.keepOnOffer off", "earn.keepOnOffer on"] as const).flatMap(step => (["before", "after", "for good"] as const).map(how => [step, how] as const)).slice(1))(
      "at %s, %s it: nothing is wrong until it goes on from there, and every step is done once", async (step, how) => {
        await cut(step, how);
        const done = ["earn.offer", "limits.set", "earn.keepOnOffer off", "earn.keepOnOffer on"].indexOf(step) + (how === "before" ? 0 : 1);
        // The old one keeps its place until the new one can take it, and the new one is off offer and says why.
        expect(offers()).toEqual([["Ink Lines", 2, done < 3 ? "always" : "with a bot"], ["Tea Lines", 2, done < 4 ? "with a bot" : "always"]]);
        expect(wallet.state.limits.state).toBe(done < 2 ? "off" : "on");
        if (how === "for good") await open(MODULES, 60_000);
        else {
          if (done < 2) expect((await sells({ action: "list", service: "Tea Lines" })).text).toContain('"Tea Lines" for 2.00 USDC is off offer for now. No limits are set, so the bot may not take orders alone.');
          await background.tick();
        }
        // The same yes once more says how it ended. It does nothing a second time.
        expect(await answers(id)).toMatchObject({ ok: true, text: `${STAYS} ${SET_UP} ${LOOK}`, data: { state: "done", ask: id } });
        expect(offers()).toEqual([["Ink Lines", 2, "with a bot"], ["Tea Lines", 2, "always"]]);
        expect(wallet.state.limits).toMatchObject({ state: "on", limits: ORDERS });
        expect(steps().slice(had)).toEqual(["earn.offer", "limits.set", "earn.keepOnOffer", "earn.keepOnOffer"]);
        expect(await waits()).toEqual([]);
      });

    it("before anything was sent leaves everything as it was, and the wish can be said again", async () => {
      await cut("earn.offer", "before");
      expect(offers()).toEqual([["Ink Lines", 2, "always"]]);
      await background.tick();
      shift += 8 * 60_000;
      await background.tick();
      expect(await row(id)).toMatchObject({ state: "failed", outcome: "It did not go through. Nothing was sent." });
      expect([offers(), wallet.state.limits.state, steps().slice(had)]).toEqual([[["Ink Lines", 2, "always"]], "off", []]);
      await agreed({ action: "offer", ...TEA });
      expect([offers(), wallet.state.limits]).toMatchObject([[["Ink Lines", 2, "with a bot"], ["Tea Lines", 2, "always"]], { state: "on" }]);
    });

    it("stays off when the person turned everything off after it, and says so", async () => {
      await cut("earn.offer", "after");
      await tool({ action: "limits_off" }, "market_wallet");
      await background.tick();
      expect(await row(id)).toMatchObject({ state: "done", outcome: "The service is there, but everything was turned off meanwhile, so it is not on offer." });
      expect([offers(), wallet.state.limits.state]).toEqual([[["Ink Lines", 2, "always"], ["Tea Lines", 2, "with a bot"]], "off"]);
    });

    it("leaves other limits alone that got a yes of their own after it", async () => {
      await cut("earn.offer", "after");
      expect(await answers(askId(await tool({ action: "limits", kinds: ["text"], jobs: 2, days: 3 }, "market_wallet")))).toMatchObject({ ok: true, data: { state: "done" } });
      const newer = structuredClone(wallet.state.limits);
      expect(newer.limits!.work).toMatchObject({ kinds: ["text"], jobs: 2 });
      await background.tick();
      expect(await row(id)).toMatchObject({ state: "done" });
      expect([wallet.state.limits, offers()]).toEqual([newer, [["Ink Lines", 2, "with a bot"], ["Tea Lines", 2, "always"]]]);
      expect((await sells({ action: "list", service: "Tea Lines" })).text).toContain("The limits do not include orders for the bot's own services.");
    });

    it("takes no place for a service that the person wanted only with a bot since then", async () => {
      await cut("limits.set", "after");
      expect(await tool({ action: "change", service: "Tea Lines", stays_on: false })).toMatchObject({ ok: true, text: expect.stringMatching(/^"Tea Lines" for 2\.00 USDC does not stay on offer any more while this computer sleeps\./) });
      await background.tick();
      expect(await row(id)).toMatchObject({ state: "done", outcome: KEEP_WAITING });
      expect([offers(), wallet.state.limits.state]).toEqual([[["Ink Lines", 2, "always"], ["Tea Lines", 2, "with a bot"]], "on"]);
      // A yes to it that comes later counts again.
      await agreed({ action: "change", service: "Tea Lines", stays_on: true });
      expect(offers()).toEqual([["Ink Lines", 2, "with a bot"], ["Tea Lines", 2, "always"]]);
    });

    it("takes the place from no service that got it back with a later yes", async () => {
      await cut("earn.keepOnOffer off", "after");
      expect(offers()).toEqual([["Ink Lines", 2, "with a bot"], ["Tea Lines", 2, "with a bot"]]);
      await agreed({ action: "change", service: "Ink Lines", stays_on: true });
      await background.tick();
      expect(await row(id)).toMatchObject({ state: "failed", outcome: "The terms are in place, but the service does not stay on offer while the computer sleeps. Your bot can ask you again." });
      expect(offers()).toEqual([["Ink Lines", 2, "always"], ["Tea Lines", 2, "with a bot"]]);
    });

    it("takes no place away for a service that was taken off again since then", async () => {
      await cut("limits.set", "after");
      await tool({ action: "pause", service: "Tea Lines" });
      await background.tick();
      expect(await row(id)).toMatchObject({ state: "failed", outcome: "The terms are in place, but the service does not stay on offer while the computer sleeps. Your bot can ask you again." });
      expect(offers()).toEqual([["Ink Lines", 2, "always"], ["Tea Lines", 2, "off"]]);
    });

    it("leaves the place to the service that got it with a later yes", async () => {
      await cut("earn.offer", "after");
      await agreed({ action: "offer", ...INK, name: "Rain Lines" });
      await background.tick();
      expect(await row(id)).toMatchObject({ state: "failed", outcome: "The terms are in place, but the service does not stay on offer while the computer sleeps. Your bot can ask you again." });
      expect(offers()).toEqual([["Ink Lines", 2, "with a bot"], ["Tea Lines", 2, "with a bot"], ["Rain Lines", 2, "always"]]);
    });

    it("is looked at again when the rest of it is cut off once more, right after a new start", async () => {
      await cut("earn.offer", "for good");
      wallet.state.stop = { step: "limits.set", how: "before" };
      await open(MODULES, 60_000);
      await vi.waitFor(async () => expect(await row(id)).toMatchObject({ state: "unknown" }));
      wallet.state.stop = { step: "earn.keepOnOffer on", how: "after" };
      await background.tick();
      expect(await row(id)).toMatchObject({ state: "unknown" });
      await background.tick();
      expect(await row(id)).toMatchObject({ state: "done" });
      expect(steps().slice(had)).toEqual(["earn.offer", "limits.set", "earn.keepOnOffer", "earn.keepOnOffer"]);
    });
  });
});
