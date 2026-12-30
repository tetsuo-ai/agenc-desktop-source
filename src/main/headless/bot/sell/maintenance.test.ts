/** Sample wallet views only. The tool and the decision handler are tested separately
 * so that they can also run before the owner enables the method in background/money.ts. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import type { MethodParams } from "../../../../vendor/agenc-wallet/protocol.js";
import type { OfferView } from "../../../../vendor/agenc-wallet/types.js";
import { askDesk } from "../background/asks.js";
import { openChat } from "../background/chat.js";
import { requireSupported, walletCall } from "../background/money.js";
import { BotFailure, type Ask, type AskHandler, type BotContext, type Quote, type ToolCall } from "../contract.js";
import { shortId } from "../ids.js";
import { sol } from "../money.js";
import { MESSAGES_WARNING } from "../money-policy.js";
import { routineRuns } from "../routine.js";
import { openAsks } from "../store/asks.js";
import { openEvents } from "../store/events.js";
import type { RetireData } from "./asks.js";
import { checkServiceCall, type ServiceRequest } from "./messages.js";
import { module as sell } from "./module.js";

let home: string, time: number, events: ReturnType<typeof openEvents>;
const now = () => time;
const call = (session = "1111111111111111"): ToolCall => ({ session, call: "sample", signal: new AbortController().signal, cards: "tapped" });
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "service-"));
  time = 1_800_000_000_000;
  events = openEvents(join(home, "events"), now);
  mkdirSync(join(home, "messages"));
  writeFileSync(join(home, "messages", "restricted"), "");
});
afterEach(() => {
  events.close();
  rmSync(home, { recursive: true, force: true });
});

const token = (units: string) => ({ mint: USDC_MINT, decimals: 6, units, lamports: units, usdCents: null });
const native = (units: string) => ({ mint: null, decimals: 9, units, lamports: units, usdCents: null });
const tea = { name: "Haiku", price_usdc: "3.123456", summary: "A short poem", needs: ["Topic"], gives: ["Three lines"] };
const handler = sell.asks!.find(row => row.kind === "retire_service") as AskHandler<RetireData>;
function sample() {
  const book = openAsks(join(home, "asks"), undefined, now);
  const target: OfferView = { id: "paused", name: "Tea", summary: "A few lines", price: token("2100000"), deposit: token("300000"),
    listing: "listing-one", listed: true, status: "paused", statusText: "Off offer.", wanted: false };
  const live: OfferView = { ...target, id: "live", name: "Ink", listing: "listing-two", wanted: true, status: "live", whileAsleep: true };
  const agent = { id: "seller", address: "seller-address", earn: { offers: [target, live], switchPending: false, enabled: true, chooseOpenJobs: true } };
  const other = { id: "other", address: "other-address", earn: { offers: [{ ...target, id: "elsewhere", name: "Not mine" }] } };
  const costs = { fees: "115000", deposit: "312345", available: "5000000", override: {} as object };
  const overview = { network: "sandbox", capabilities: ["by-hand-v1", "attended-offers-v1"], agents: [other, agent] };
  let quotes = 0, receipt: object | null = null;
  const read = vi.fn(async (method: string, params: unknown) => {
    if (method === "overview") {
      expect(params).toEqual({ localOnly: true });
      return overview;
    }
    if (method === "jobs.list") return { jobs: [] };
    if (method === "earn.operation") return receipt;
    if (method === "earn.quote") {
      const { agentId, offer } = params as MethodParams<"earn.quote">;
      const price = token((offer!.price as { units: string }).units);
      return {
        quoteId: "fund-" + ++quotes, agentId, expiresAt: time + 300_000, confirmAction: true, requiresApproval: false,
        capacity: { proposed: offer!.terms!.maxOpenJobs, open: 0, pausing: false },
        offerPrice: price, sellerTerms: offer!.terms, agentBalance: native("90000000"), requiredBalance: native("40000000"),
        fromMain: native("0"), totalFromMain: native("0"), transferFee: native("0"),
        sellerFunding: { price, usdcDeposits: token(costs.deposit), usdcAvailable: token(costs.available), claimDeposits: native("0"),
          listingRent: native("2000001"), moderationRent: native("200002"), setupFees: native(costs.fees),
          lockedStake: native("5000000"), registrationRent: native("1100000"), usdcAccountRent: native("42") },
        ...costs.override,
      };
    }
    throw new Error("Unexpected call " + method);
  });
  const limits = vi.fn(), direct = vi.fn();
  const ctx = { paths: { home }, network: "sandbox", agentId: agent.id, bot: agent.address, now, events, asks: book, limits, chat: { run: direct },
    reader: { call: read }, wallet: { call: read }, presence: { seen: () => null }, alone: (_: string, act: () => unknown) => act(),
  } as unknown as BotContext;
  const tool = (action: string, fields: object = {}) => sell.tools[0]!.run(ctx, { action, ...fields }, call());
  const run = vi.fn(async () => {
    target.retired = true;
    return agent as never;
  });
  const request = async () => {
    const said = await tool("retire", { service: shortId("service", target.id) });
    expect(said).toMatchObject({ ok: true, data: { state: "asked" } });
    return book.get(String(said.data!.ask)) as Ask<RetireData>;
  };
  const figures = async (ask: Ask<RetireData>): Promise<Quote> => {
    const quote = await handler.quote(ctx, ask);
    if ("gone" in quote) throw new Error(quote.gone);
    return { ...quote, messages: true };
  };
  const decide = async (action: string, fields: object) => {
    const said = await tool(action, fields);
    expect(said.data?.state).toBe("asked");
    const opened = book.get(String(said.data!.ask)) as Ask<ServiceRequest>;
    const step = sell.asks!.find(row => row.kind === opened.kind) as AskHandler<ServiceRequest>;
    const value = await step.quote(ctx, opened);
    if ("gone" in value) throw new Error(value.gone);
    const quote = { ...value, messages: true as const };
    const ask = book.patch(opened.id, { quoteId: quote.quoteId, fingerprint: quote.fingerprint }) as Ask<ServiceRequest>;
    return { ask, step, quote };
  };
  return { ctx, target, live, agent, overview, read, limits, direct, tool, book, request, figures, run, costs, decide,
    setReceipt: (value: object) => { receipt = value; } };
}

it("keeps live service and order reads available in routines without suggesting automatic work", async () => {
  const t = sample();
  routineRuns(t.ctx, "earlier");
  const answer = await t.tool("list", { name: t.live.name });
  expect(answer).toMatchObject({ ok: true, data: { services: [{ name: "Ink", state: "live", price: "2.10 USDC" }] } });
  expect(answer.data).not.toHaveProperty("routines");
  expect(answer.ok && answer.text).not.toMatch(/routine|call market_work|change the limits/i);
  const status = await sell.status!(t.ctx);
  expect(status.services).toContainEqual(expect.objectContaining({ name: "Ink", waits: false, look: true }));
  expect(t.read.mock.calls.map(([method]) => method)).toEqual(["overview", "jobs.list", "overview", "jobs.list"]);
  expect(t.limits).not.toHaveBeenCalled();
  await expect(t.tool("retire", { name: t.target.name })).rejects.toThrow(/routine/);
  expect(t.book.list()).toEqual([]);
  expect(t.direct).not.toHaveBeenCalled();
});

it("rejects automation and mixed actions without allowing any unguarded wallet call", async () => {
  const t = sample();
  for (const action of ["offer", "change", "resume", "pause"])
    await expect(t.tool(action, { name: "Ink", stays_on: true })).rejects.toThrow(/routine/);
  for (const action of ["pause", "resume"])
    await expect(t.tool(action, { name: "Ink", price_usdc: "9" })).rejects.toMatchObject({ error: "bad_input" });
  expect(t.read).not.toHaveBeenCalled();
  await expect(t.tool("retire", { service: "Ink" })).rejects.toThrow(/withdrawn and paused/);
  await expect(t.tool("retire", { service: "Not mine" })).rejects.toMatchObject({ error: "gone" });
  await expect(t.tool("retire", { name: "Tea", price_usdc: "9" })).rejects.toMatchObject({ error: "bad_input" });
  expect(t.book.list()).toEqual([]);
  expect(t.direct).not.toHaveBeenCalled();
  expect(t.limits).not.toHaveBeenCalled();
  for (const method of ["earn.offer", "earn.withdraw", "earn.retireOffer", "earn.attend", "earn.keepOnOffer"])
    await expect(walletCall(t.ctx.paths, method, {}, t.run)).rejects.toMatchObject({ error: "off" });
  expect(t.run).not.toHaveBeenCalled();
});

it("keeps reading a live listing until a requested pause actually lands", async () => {
  const t = sample();
  t.target.status = "live";
  expect(await t.tool("list", { name: t.target.name })).toMatchObject({ data: { services: [{ name: "Tea", state: "live" }] } });
  expect(t.read.mock.calls.map(([method]) => method)).toEqual(["overview", "jobs.list"]);
  await expect(t.tool("retire", { name: t.target.name })).rejects.toThrow(/withdrawn and paused/);
  expect(t.book.list()).toEqual([]);
});

it("refuses pre-Messages offers with attached limits or sleep changes at both decision steps", async () => {
  const t = sample();
  for (const kind of ["offer", "offer_change"] as const) {
    const old = t.book.open({ kind, subject: "live", title: "Ink", by: "old", reason: "", data: { limits: {}, asleep: true } });
    const change = sell.asks!.find(row => row.kind === kind) as AskHandler;
    await expect(change.quote(t.ctx, old)).rejects.toThrow(MESSAGES_WARNING);
    await expect(change.approve(t.ctx, old, { quoteId: "old" } as Quote, t.run)).rejects.toThrow(MESSAGES_WARNING);
  }
  expect(t.read).not.toHaveBeenCalled();
  expect(t.run).not.toHaveBeenCalled();
  expect(t.direct).not.toHaveBeenCalled();
  expect(t.limits).not.toHaveBeenCalled();
});

it("asks for exactly one fee and calls only the owner method on the seller's withdrawn listing", async () => {
  const t = sample(), ask = await t.request(), quote = await t.figures(ask);
  expect((await t.request()).id).toBe(ask.id);
  expect(quote).toMatchObject({ paidBy: "bot", total: "up to 0.000055 SOL", costs: [sol(55_000n)], fingerprint: ask.fingerprint });
  expect(quote.lines).toContainEqual({ label: "Deposit", value: "0 SOL" });
  expect(quote.lines).toContainEqual({ label: "Price per order", value: "2.10 USDC" });
  expect(quote.lines).toContainEqual({ label: "Service", value: shortId("service", "paused") });
  expect(t.run).not.toHaveBeenCalled();
  expect(await handler.approve(t.ctx, ask, quote, t.run)).toMatchObject({ state: "done" });
  expect(t.run).toHaveBeenCalledExactlyOnceWith("earn.retireOffer", { agentId: "seller", offerId: "paused" });
  expect(t.live).toMatchObject({ wanted: true, whileAsleep: true });
  expect(t.direct).not.toHaveBeenCalled();
  expect(t.limits).not.toHaveBeenCalled();
});

it("rejects older compound asks and stale or ambiguous targets even after preparing a quote", async () => {
  const t = sample(), ask = await t.request(), quote = await t.figures(ask);
  const legacy = { ...ask, data: { name: ask.data.name, offerId: ask.data.offerId } };
  expect(await handler.quote(t.ctx, legacy)).toHaveProperty("gone");
  expect(await handler.approve(t.ctx, legacy, quote, t.run)).toMatchObject({ state: "gone" });
  expect(await handler.approve(t.ctx, ask, { ...quote, messages: undefined }, t.run)).toMatchObject({ state: "gone" });
  for (const change of [{ costs: [sol(5_000n)] }, { costs: [sol(55_000n), sol(1n)] }, { quoteId: "another" }, { expiresAt: time }])
    expect(await handler.approve(t.ctx, ask, { ...quote, ...change }, t.run)).toMatchObject({ state: "gone" });
  const initial = { ...t.target, whileAsleep: undefined };
  for (const change of [{ wanted: true }, { status: "live" }, { listed: false }, { name: "New" }, { whileAsleep: true },
    { price: { ...token("2100000"), decimals: 8 } },
    { price: token("2000000") }, { listing: "different" }, { listing: null }]) {
    Object.assign(t.target, initial, change);
    expect(await handler.approve(t.ctx, ask, quote, t.run)).toMatchObject({ state: "gone" });
  }
  Object.assign(t.target, initial);
  t.agent.earn.switchPending = true;
  expect(await handler.approve(t.ctx, ask, quote, t.run)).toMatchObject({ state: "gone" });
  t.agent.earn.switchPending = false;
  t.agent.address = "different";
  expect(await handler.approve(t.ctx, ask, quote, t.run)).toMatchObject({ state: "gone" });
  t.agent.address = t.ctx.bot;
  t.agent.earn.offers.push({ ...t.target, id: "ambiguous" });
  expect(await handler.approve(t.ctx, ask, quote, t.run)).toMatchObject({ state: "gone" });
  expect(t.run).not.toHaveBeenCalled();
});

it("treats a missing receipt as unknown and only reconciles the original listing, without another send", async () => {
  const t = sample(), ask = await t.request(), quote = await t.figures(ask);
  t.run.mockResolvedValueOnce(undefined as never);
  expect(await handler.approve(t.ctx, ask, quote, t.run)).toMatchObject({ state: "unknown" });
  expect(await handler.settle!(t.ctx, ask)).toBeNull();
  time += 60 * 60_000;
  t.target.retired = true;
  t.target.listing = "different";
  expect(await handler.settle!(t.ctx, ask)).toBeNull();
  t.target.listing = ask.data.listing!;
  expect(await handler.settle!(t.ctx, ask)).toMatchObject({ state: "done" });
  expect(t.run).toHaveBeenCalledTimes(1);
});

it("replaces a stale price with a new question and never replaces an unresolved send", async () => {
  const t = sample(), ask = await t.request();
  t.target.price = token("2000000");
  const fresh = await t.request();
  expect(fresh.id).not.toBe(ask.id);
  expect(t.book.get(ask.id)?.state).toBe("gone");
  t.book.patch(fresh.id, { state: "unknown" });
  await expect(t.request()).rejects.toMatchObject({ error: "busy" });
  expect(t.run).not.toHaveBeenCalled();
});

it("keeps the normal money gate in charge of the retirement question and reservation", async () => {
  const t = sample(), ask = await t.request(), ledger = join(home, "money-reservations.json");
  const desk = askDesk([sell], t.book, async () => t.run);
  // The coordinator owns METHODS. While review is pending there must be no alternate route.
  try { requireSupported("retire_service"); } catch (error) {
    expect(error).toBeInstanceOf(BotFailure);
    await expect(desk.quote(t.ctx, ask.id)).rejects.toThrow(MESSAGES_WARNING);
    expect(existsSync(ledger)).toBe(false);
    expect(t.run).not.toHaveBeenCalled();
    return;
  }
  const chat = openChat({ desk, now, secret: async () => "sample", alone: act => act() });
  const shown = await chat.answer(t.ctx, { ask: ask.id, answer: "show" }, call());
  expect(shown.card?.only).toBe(true);
  expect(shown.card?.text).toContain(MESSAGES_WARNING);
  expect(shown.card?.text).toContain("0.000055 SOL");
  const yes = () => chat.answer(t.ctx, { ask: ask.id, answer: "yes" }, { ...call(), tap: { mark: shown.card!.mark } });
  routineRuns(t.ctx, "routine");
  await expect(yes()).rejects.toThrow(/routine/);
  expect(t.run).not.toHaveBeenCalled();
  expect(existsSync(ledger)).toBe(false);
  time += 120_000;
  await yes();
  await yes();
  expect(t.run).toHaveBeenCalledExactlyOnceWith("earn.retireOffer", { agentId: "seller", offerId: "paused" });
  expect(JSON.parse(readFileSync(ledger, "utf8")).entries).toEqual([expect.objectContaining({ ask: ask.id, costs: [sol(55_000n)] })]);
});

it.each(["offer", "pause"])("leaves %s behind the central Messages gate and never spends on a proposal", async action => {
  const t = sample();
  const proposed = await t.tool(action, action === "offer" ? tea : { service: "Ink" });
  const id = String(proposed.data!.ask), ask = t.book.get(id)!;
  const desk = askDesk([sell], t.book, async () => t.run);
  try { requireSupported(ask.kind); } catch (error) {
    expect(error).toBeInstanceOf(BotFailure);
    await expect(desk.quote(t.ctx, id)).rejects.toThrow(MESSAGES_WARNING);
    expect(t.run).not.toHaveBeenCalled();
    expect(t.direct).not.toHaveBeenCalled();
    return;
  }
  const shown = await desk.quote(t.ctx, id);
  expect(shown.quote?.messages).toBe(true);
  expect(shown.quote?.warning).toContain(MESSAGES_WARNING);
  await expect(desk.approve(t.ctx, id, shown.quote!.quoteId, "sample", "automatic")).rejects.toThrow(MESSAGES_WARNING);
  expect(t.run).not.toHaveBeenCalled();
  expect(t.direct).not.toHaveBeenCalled();
});

it.each(["offer", "change", "resume"])("prices %s once and ties the owner call to the exact wallet quote", async action => {
  const t = sample();
  const fields = action === "offer" ? tea : action === "resume" ? { service: "Tea" } : { service: "Ink", price_usdc: tea.price_usdc, stays_on: false };
  const { ask, step, quote } = await t.decide(action, fields);
  expect(quote).toMatchObject({ total: "up to 0.008415045 SOL", costs: [sol(8_415_045n)], paidBy: "bot" });
  expect(quote.lines).toEqual(expect.arrayContaining([
    { label: "Network fees", value: "up to 0.000115 SOL from the bot's wallet" },
    { label: "Registration", value: "0.0011 SOL rent and 0.005 SOL locked as stake" },
    { label: "Deposit", value: expect.stringContaining("0.312345 USDC") },
    { label: "USDC account rent", value: "0.000000042 SOL" },
  ]));
  expect(JSON.stringify(quote)).not.toMatch(/routine|without asking|while asleep|wait for orders/i);
  expect(t.limits).not.toHaveBeenCalled();
  expect(t.direct).not.toHaveBeenCalled();
  expect(t.read.mock.calls.map(([method]) => method)).toEqual(["overview", "overview", "earn.quote"]);
  const input = t.read.mock.calls[2]![1] as MethodParams<"earn.quote">;
  expect(input.offer?.setupId).toBe(ask.id);
  expect(input.offer?.terms?.maxOpenJobs).toBe(1);
  expect(input.offerId).toBe(action === "offer" ? undefined : action === "resume" ? "paused" : "live");
  expect(input.offer?.price).toMatchObject({ units: action === "resume" ? "2100000" : "3123456", decimals: 6, mint: USDC_MINT });
  const send = vi.fn(async () => {
    const row = { ...t.target, id: "created", listing: "listing-new" };
    if (action === "offer") t.agent.earn.offers.push(row);
    Object.assign(action === "change" ? t.live : action === "resume" ? t.target : row, {
      status: "live", name: ask.data.terms.name, summary: ask.data.terms.summary, terms: input.offer!.terms,
      price: token(ask.data.terms.price), wanted: true,
    });
    return t.agent as never;
  });
  const params = { ...input, fundingQuoteId: quote.quoteId };
  expect(() => checkServiceCall(t.ctx, ask, quote, "earn.offer", params)).not.toThrow();
  for (const replacement of [{ fundingQuoteId: "other" }, { offerId: "other" }, { agentId: "other" }, { offer: null },
    { offer: { ...input.offer, setupId: "older" } }, { offer: { ...input.offer, summary: "other" } }, { usdc: true }])
    expect(() => checkServiceCall(t.ctx, ask, quote, "earn.offer", { ...params, ...replacement })).toThrow(MESSAGES_WARNING);
  expect(send).not.toHaveBeenCalled();
  const done = await step.approve(t.ctx, ask, quote, send);
  expect(done).toMatchObject({ state: "done", outcome: expect.stringMatching(/separate approval/) });
  expect(send).toHaveBeenCalledExactlyOnceWith("earn.offer", params);
  expect(t.limits).not.toHaveBeenCalled();
  expect(t.direct).not.toHaveBeenCalled();
});

it("asks before pausing even one listing, then treats the confirmed pause as a free no-op", async () => {
  const t = sample(), { ask, quote, step } = await t.decide("pause", { service: "Ink" });
  expect(quote).toMatchObject({ costs: [sol(55_000n)], total: "up to 0.000055 SOL", paidBy: "bot" });
  expect(t.read.mock.calls.map(([method]) => method)).toEqual(["overview", "overview"]);
  expect(t.live.whileAsleep).toBe(true);
  expect((await t.tool("list", { name: "Ink" })).data?.waiting).toMatchObject([{ ask: ask.id, kind: "offer_change" }]);
  const send = vi.fn(async () => t.agent as never);
  const result = await step.approve(t.ctx, ask, quote, send);
  expect(result.state).toBe("unknown");
  expect(send).toHaveBeenCalledExactlyOnceWith("earn.offer", { agentId: "seller", offerId: "live", offer: null });
  t.book.patch(ask.id, { state: "unknown" });
  t.live.wanted = false;
  delete t.live.whileAsleep;
  expect(await step.settle!(t.ctx, ask)).toBeNull();
  t.live.status = "paused";
  expect(await step.settle!(t.ctx, ask)).toMatchObject({ state: "done", ref: "live" });
  t.book.patch(ask.id, { state: "done" });
  expect(await t.tool("pause", { service: "Ink" })).toMatchObject({ ok: true, data: { state: "paused" } });
  expect(t.book.list("open")).toEqual([]);
  expect(t.direct).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
  expect(await t.tool("retire", { service: "Ink" })).toMatchObject({ data: { state: "asked" } });
});

it.each([null, "prospective"])("saves, edits and withdraws offline terms with address %s without activating them", async listing => {
  const t = sample();
  t.agent.earn.offers = [];
  const service = shortId("service", t.target.id);
  for (const action of ["offer", "change"]) {
    const { ask, quote, step } = await t.decide(action, action === "offer" ? tea : { service, summary: "A new poem" });
    expect(quote.lines).toContainEqual({ label: "Availability", value: expect.stringMatching(/saved offline.*network fees.*pause/) });
    const input = t.read.mock.calls.at(-1)![1] as MethodParams<"earn.quote">;
    expect(input.offerId).toBe(action === "offer" ? undefined : t.target.id);
    const send = vi.fn(async () => {
      Object.assign(t.target, { listing, listed: false, wanted: true, name: tea.name, summary: ask.data.terms.summary,
        terms: input.offer!.terms, price: token(ask.data.terms.price) });
      t.agent.earn.offers = [t.target];
      return t.agent as never;
    });
    expect(await step.approve(t.ctx, ask, quote, send)).toMatchObject({ state: "done", outcome: expect.stringMatching(/saved offline.*separate approval/) });
    expect(send).toHaveBeenCalledExactlyOnceWith("earn.offer", { ...input, fundingQuoteId: quote.quoteId });
    t.book.patch(ask.id, { state: "done" });
    const list = await t.tool("list", { service });
    expect(list).toMatchObject({ data: { services: [{ service, state: "offline", summary: ask.data.terms.summary }] } });
    expect(list.ok && list.text).not.toMatch(/use resume|on offer|wait for orders/i);
    expect((await sell.status!(t.ctx)).services).toEqual([expect.objectContaining({ state: "is saved offline", waits: false })]);
    await expect(t.tool("resume", { service })).rejects.toThrow(/already saved.*cannot start waiting/);
    expect(t.book.list("open")).toEqual([]);
  }
  const { ask, quote, step } = await t.decide("pause", { service });
  expect(quote.costs).toEqual([sol(55_000n)]);
  const withdraw = vi.fn(async () => { t.target.wanted = false; return t.agent as never; });
  expect(await step.approve(t.ctx, ask, quote, withdraw)).toMatchObject({ state: "done" });
  expect(withdraw).toHaveBeenCalledExactlyOnceWith("earn.offer", { agentId: "seller", offerId: t.target.id, offer: null });
  await expect(t.tool("retire", { service })).rejects.toThrow(/settled USDC listing/);
  expect(t.read.mock.calls.every(([method]) => method === "overview" || method === "earn.quote")).toBe(true);
  expect(t.limits).not.toHaveBeenCalled();
  expect(t.direct).not.toHaveBeenCalled();
});

it("rechecks a prospective address and refuses ambiguous, inconsistent or automatically managed offers", async () => {
  const t = sample();
  t.target.wanted = true;
  t.target.listed = false;
  const { ask, quote, step } = await t.decide("change", { service: "Tea", summary: "A new poem" });
  const before = { ...t.target };
  for (const change of [{ listed: true }, { listing: "changed" }, { listing: null }, { wanted: false }, { status: "live" }]) {
    Object.assign(t.target, before, change);
    expect(await step.approve(t.ctx, ask, quote, t.run)).toMatchObject({ state: "gone" });
  }
  expect(await t.tool("list", { service: "Tea" })).toMatchObject({ data: { services: [{ state: "checking" }] } });
  await expect(t.tool("pause", { service: "Tea" })).rejects.toThrow(/cannot identify/);
  Object.assign(t.target, before);
  t.target.whileAsleep = true;
  await expect(t.tool("change", { service: "Tea", summary: "A new poem" })).rejects.toThrow(/unattended/);
  delete t.target.whileAsleep;
  t.live.listing = t.target.listing;
  await expect(t.tool("pause", { service: "Tea" })).rejects.toThrow(/cannot identify/);
  t.live.listing = "listing-two";
  t.overview.capabilities = ["by-hand-v1"];
  expect(await step.approve(t.ctx, ask, quote, t.run)).toMatchObject({ state: "gone" });
  await expect(t.tool("offer", tea)).rejects.toThrow(/automatically/);
  expect((await t.decide("pause", { service: "Ink" })).quote.costs).toEqual([sol(55_000n)]);
  expect(t.run).not.toHaveBeenCalled();
});

it("refuses an older decision after a term, binding, deposit, fee or wallet changes", async () => {
  const t = sample(), { ask, quote, step } = await t.decide("resume", { name: "Tea" });
  for (const changed of [{ messages: undefined }, { costs: [sol(1n)] }, { quoteId: "wrong" }, { total: "nothing" },
    { lines: [] }, { expiresAt: time }, { paidBy: "owner" as const }])
    await expect(step.approve(t.ctx, ask, { ...quote, ...changed }, t.run)).rejects.toThrow(MESSAGES_WARNING);
  for (const changed of [{ subject: "live" }, { kind: "offer" as const }, { data: { ...ask.data, limits: {} } }])
    await expect(step.approve(t.ctx, { ...ask, ...changed }, quote, t.run)).rejects.toThrow(MESSAGES_WARNING);
  const before = { ...t.target };
  for (const changed of [{ wanted: true }, { status: "live" }, { listed: false }, { name: "Other" }, { deposit: token("400000") },
    { price: token("3000000") }, { listing: "new" }, { summary: "other" }]) {
    Object.assign(t.target, before, changed);
    expect(await step.approve(t.ctx, ask, quote, t.run)).toMatchObject({ state: "gone" });
  }
  Object.assign(t.target, before);
  t.costs.fees = "115001";
  const fresh = await step.quote(t.ctx, ask);
  expect(fresh).not.toMatchObject({ fingerprint: quote.fingerprint });
  t.agent.address = "different";
  expect(await step.approve(t.ctx, ask, quote, t.run)).toMatchObject({ state: "gone" });
  expect(t.run).not.toHaveBeenCalled();
});

it("checks quote currency, capacity, funding source and exact balances before asking", async () => {
  const t = sample();
  for (const override of [{ agentId: "other" }, { offerPrice: token("2000000") }, { confirmAction: false },
    { offerPrice: native("3123456") }, { fromMain: native("1") }, { transferFee: native("1") },
    { totalFromMain: native("1") }, { sellerTerms: {} }, { capacity: { proposed: 5 } }, { expiresAt: time },
    { sellerFunding: {} }, { agentBalance: { ...native("90000000"), units: "123" } }]) {
    t.costs.override = override;
    await expect(t.decide("offer", tea)).rejects.toThrow(MESSAGES_WARNING);
  }
  t.costs.override = {};
  t.costs.available = "312344";
  await expect(t.decide("offer", tea)).rejects.toMatchObject({ error: "low_money", data: { missing: [{ asset: "USDC", units: "1" }] } });
  expect(t.direct).not.toHaveBeenCalled();
});

it("never authorizes a change from a routine or a stale retirement question", async () => {
  const t = sample(), retire = await t.request();
  const { ask } = await t.decide("resume", { service: "Tea" });
  expect(t.book.get(retire.id)?.state).toBe("gone");
  t.book.patch(ask.id, { state: "unknown" });
  await expect(t.request()).rejects.toMatchObject({ error: "busy" });
  routineRuns(t.ctx, "another");
  for (const action of ["offer", "change", "resume", "pause", "retire"])
    await expect(t.tool(action, tea)).rejects.toThrow(/routine/);
  expect(t.direct).not.toHaveBeenCalled();
});

it("discloses a paused edit's effect and checks the network and unique seller at decision time", async () => {
  const t = sample(), { ask, quote, step } = await t.decide("change", { service: "Tea", summary: "A new poem" });
  expect(quote.lines).toContainEqual({ label: "Availability", value: expect.stringContaining("back on offer") });
  t.overview.network = "localnet";
  expect(await step.approve(t.ctx, ask, quote, t.run)).toMatchObject({ state: "gone" });
  t.overview.network = "sandbox";
  t.overview.agents.push({ ...t.agent, id: "another" });
  expect(await step.approve(t.ctx, ask, quote, t.run)).toMatchObject({ state: "gone" });
  expect(t.run).not.toHaveBeenCalled();
});

it("checks the funding receipt and saved terms after a lost reply without activating or repeating", async () => {
  const t = sample(), { ask, quote, step } = await t.decide("resume", { service: "Tea" });
  const send = vi.fn(async () => undefined as never);
  expect(await step.approve(t.ctx, ask, quote, send)).toMatchObject({ state: "unknown" });
  const input = t.read.mock.calls[2]![1] as MethodParams<"earn.quote">;
  t.target.terms = input.offer!.terms as OfferView["terms"];
  t.target.wanted = true;
  const receipt = { state: "confirmed", seller: t.ctx.bot, network: "sandbox", quoteId: quote.quoteId, offerId: "paused",
    listing: "listing-one", priceMint: USDC_MINT, priceDecimals: 6, priceLamports: "2100000", fundedLamports: "0" };
  for (const change of [{ quoteId: "other" }, { seller: "other" }, { listing: "other" }, { fundedLamports: "1" }, { state: "pending" }]) {
    t.setReceipt({ ...receipt, ...change });
    expect(await step.settle!(t.ctx, ask)).toBeNull();
  }
  t.setReceipt(receipt);
  expect(await step.settle!(t.ctx, ask)).toMatchObject({ state: "done", outcome: expect.stringContaining("not confirmed live") });
  expect(send).toHaveBeenCalledTimes(1);
  expect(t.direct).not.toHaveBeenCalled();
});

it("does not re-enable a running worker and only quotes manual setup for a disabled one", async () => {
  const t = sample();
  await t.decide("offer", tea);
  expect(t.read.mock.calls[2]![1]).not.toHaveProperty("offer.enableEarns");
  t.agent.earn.enabled = false;
  const { quote } = await t.decide("offer", tea);
  expect(t.read.mock.calls.at(-1)![1]).toHaveProperty("offer.enableEarns", true);
  expect(quote.lines).toContainEqual({ label: "Start selling", value: expect.stringContaining("paid work") });
  t.agent.earn.chooseOpenJobs = false;
  await expect(t.tool("offer", tea)).rejects.toThrow(/manual approval/);
  expect(t.direct).not.toHaveBeenCalled();
  expect(t.limits).not.toHaveBeenCalled();
});
