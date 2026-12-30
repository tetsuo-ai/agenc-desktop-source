/** A by-hand startup has no single-send registration method in wallet 7ea22ad3. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { EarnFundingQuote, Money } from "../../../../vendor/agenc-wallet/types.js";
import { askDesk } from "../background/asks.js";
import { requireSupported, restrictedQuote, walletCall } from "../background/money.js";
import type { AskHandler, BotContext, Quote } from "../contract.js";
import { sol } from "../money.js";
import { MESSAGES_WARNING } from "../money-policy.js";
import { openAsks } from "../store/asks.js";
import { status } from "../status/module.js";
import { decideInChat } from "../words.js";
import { registered } from "./asks.js";
import { module as work } from "./module.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "register-"));
  mkdirSync(join(home, "messages"));
  writeFileSync(join(home, "messages", "restricted"), "");
});
afterEach(() => { decideInChat(false); rmSync(home, { recursive: true, force: true }); });

const task = "1".repeat(32);
const money = (n: number): Money => ({ lamports: String(n), units: String(n), mint: null, decimals: 9, usdCents: null });
function sample() {
  const agent = { id: "seller", address: "bot", earn: { enabled: false, chooseOpenJobs: true, switchPending: false, state: "off", offers: [] } };
  const zero = money(0);
  const funding: EarnFundingQuote = {
    quoteId: "manual", agentId: agent.id, expiresAt: Date.now() + 300_000, confirmAction: true, offerPrice: null,
    requiredBalance: money(36_790_960), agentBalance: money(36_790_960), registration: money(15_000_000),
    workingReserve: money(16_790_960), networkReserve: money(5_000_000), listings: zero, checks: zero,
    totalFromMain: zero, fromMain: zero, transferFee: zero, requiresApproval: false, dailyRemaining: zero,
    sellerFunding: {
      lockedStake: money(10_000_000), registrationRent: money(4_800_000), setupFees: money(5_000),
      listingRent: zero, moderationRent: zero, claimDeposits: money(10_800_000), firstClaimRecordRent: money(1_000_000),
      refundableClaimRent: money(4_790_960), feeReserve: money(395_000), reclaimNow: zero,
    },
  };
  const read = vi.fn(async (method: string) => {
    if (method === "overview") return { agents: [agent], capabilities: [] };
    if (method === "jobs.list") return { jobs: [] };
    if (method === "business.status") return null;
    if (method === "work.quoteManual") return funding;
    throw new Error("Unexpected call " + method);
  });
  const asks = openAsks(join(home, "asks"));
  const ctx = { paths: { home, run: home, jobs: join(home, "jobs"), events: join(home, "events") }, now: Date.now, agentId: agent.id, bot: agent.address,
    asks, reader: { call: read }, wallet: { call: read }, log: vi.fn(), presence: { wait: vi.fn(), leave: vi.fn() },
    limits: async () => ({ state: "off" }), events: { has: () => false, last: () => [] },
    alone: (_: string, act: () => unknown) => act(),
  } as unknown as BotContext;
  return { ctx, agent, read, funding, asks };
}

function setup() {
  const t = sample(), { ctx, agent, asks } = t;
  const { id } = asks.open({ kind: "register", subject: agent.id, title: "Work", reason: "", by: "1111111111111111", data: { task } });
  const start = vi.fn(async () => {
    agent.earn.enabled = true;
    return agent as never;
  });
  const desk = askDesk([work], asks, async () => start);
  const quote = () => desk.quote(ctx, id);
  const approve = (q: Quote) => desk.approve(ctx, id, q.quoteId, "sample", { screen: q.question });
  return { ...t, id, start, desk, quote, approve };
}

it("asks for a named task and never starts work on the strength of the request", async () => {
  const { ctx, agent, read } = sample();
  const call = { signal: new AbortController().signal, session: "1111111111111111", call: "sample" };
  for (const action of ["next", "wait"])
    await expect(work.tools[0]!.run(ctx, { action }, call)).rejects.toThrow(/Automatic job selection is off/);
  decideInChat(true);
  await expect(work.tools[0]!.run(ctx, { action: "take", task }, call)).resolves.toMatchObject({ ok: true });
  expect(read.mock.calls.map(([method]) => method)).toEqual(["jobs.list", "overview", "overview"]);
  expect(ctx.asks.list("open")).toMatchObject([{ kind: "register", subject: agent.id, data: { task } }]);
  agent.earn.enabled = true;
  expect(await registered(ctx)).toBe(true);
  agent.address = "different";
  expect(await registered(ctx)).toBe(false);
  agent.address = ctx.bot;
  agent.earn.chooseOpenJobs = false;
  expect(await registered(ctx)).toBe(false);
});

it("blocks a pre-Messages registration or restore before enabling work, even for an apparently small quote", async () => {
  const { ctx, read } = sample();
  const ask = ctx.asks.open({ kind: "register", subject: ctx.agentId, title: "Work", reason: "", by: "old", data: {} });
  const handler = work.asks!.find(row => row.kind === "register") as AskHandler;
  const run = vi.fn(async () => undefined as never);
  await expect(handler.quote(ctx, ask)).rejects.toThrow(MESSAGES_WARNING);
  for (const quoteId of ["start", "resume:123"]) {
    const quote = { quoteId, costs: [{ asset: "SOL", units: "11800000" }] } as Quote;
    await expect(handler.approve(ctx, ask, quote, run)).rejects.toMatchObject({ error: "off" });
  }
  expect(() => requireSupported("register")).not.toThrow();
  await expect(walletCall(ctx.paths, "work.startManual", {}, run)).rejects.toMatchObject({ error: "off" });
  expect(read).not.toHaveBeenCalled();
  expect(ctx.presence.wait).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
});

it.each([0, 5_000_001])("reports the exact bot gap when the main wallet lacks %i lamports", async shortfall => {
  const { funding, quote, start } = setup();
  Object.assign(funding, { agentBalance: money(36_790_959), fromMain: money(1), transferFee: money(5_000),
    totalFromMain: money(5_001), requiresApproval: true, shortfall: money(shortfall) });
  await expect(quote()).rejects.toMatchObject({ error: "low_money", again: "later",
    message: expect.stringContaining("The bot's wallet needs 0.000000001 SOL more"), data: { missing: [sol(1n)] } });
  expect(start).not.toHaveBeenCalled();
});

it("keeps the existing owner shortfall outside Messages", async () => {
  rmSync(join(home, "messages", "restricted"));
  const { funding, quote } = setup();
  funding.agentBalance = money(36_790_959);
  funding.shortfall = money(10_000_001);
  await expect(quote()).rejects.toMatchObject({ error: "low_money", message: expect.stringContaining("0.02 SOL more") });
});

it("refuses an unverifiable balance, a main-wallet transfer or a missing fee", async () => {
  const { funding, quote, start } = setup();
  const balance = funding.agentBalance;
  for (const bad of [{ mint: "token" }, { decimals: 6 }, { units: "2" }, { lamports: "-1" }]) {
    funding.agentBalance = { ...money(1), ...bad };
    await expect(quote()).rejects.toMatchObject({ error: "off" });
  }
  funding.agentBalance = balance;
  funding.fromMain = money(1);
  await expect(quote()).rejects.toMatchObject({ error: "off" });
  funding.fromMain = money(0);
  funding.sellerFunding!.setupFees = money(0);
  await expect(quote()).rejects.toMatchObject({ error: "off" });
  expect(start).not.toHaveBeenCalled();
});

function alreadyRegistered() {
  const t = setup();
  const { funding } = t;
  funding.registration = money(0);
  funding.requiredBalance = money(21_790_960);
  Object.assign(funding.sellerFunding!, { alreadyStaked: money(10_000_000), lockedStake: money(0),
    registrationRent: money(0), setupFees: money(0) });
  return t;
}

it("asks separately to re-enable a paid worker with no charge and does not take the job", async () => {
  const { quote, start, approve, agent } = alreadyRegistered();
  agent.earn.state = "watching";
  const { quote: q } = await quote();
  expect(q).toMatchObject({ messages: true, paidBy: "bot", total: "nothing", costs: [] });
  expect(q!.lines).toContainEqual({ label: "Already staked", value: "0.01 SOL" });
  expect(q!.lines).toContainEqual({ label: "New setup charge", value: "0 SOL" });
  expect(q!.warning).toContain("stays on after this job");
  expect(q!.warning).toContain("separate approval");
  expect(q!.warning).toContain("cannot reclaim the worker registration deposit");
  expect(start).not.toHaveBeenCalled();
  expect(() => restrictedQuote("register", { ...q! })).toThrow();
  const { ask } = await approve(q!);
  expect(ask.state).toBe("done");
  expect(ask.outcome).toMatch(/0\.01 SOL already staked.*0 SOL.*Retry take with the same task/);
  expect(ask.outcome).not.toContain("unconfirmed");
  expect(ask.outcome).toContain("needs another yes");
  expect(start.mock.calls).toEqual([["work.startManual", { agentId: agent.id, fundingQuoteId: q!.quoteId }]]);
  expect(() => restrictedQuote("register", q!)).toThrow();
});

it("recognizes the same stake after a pending free setup without sending twice", async () => {
  const { ctx, agent, quote, approve, start, asks, desk, id } = alreadyRegistered();
  const { quote: q } = await quote();
  start.mockImplementationOnce(async () => {
    Object.assign(agent.earn, { enabled: true, state: "starting" });
    return agent as never;
  });
  expect((await approve(q!)).ask.state).toBe("unknown");
  Object.assign(agent.earn, { state: "watching", setAside: money(10_000_000) });
  await desk.settle(ctx);
  expect(asks.get(id)?.outcome).toMatch(/Registration is paid.*0 SOL.*Retry take/);
  expect(start).toHaveBeenCalledTimes(1);
});

it("warns before Messages if restore succeeds but the held worker cannot restart", async () => {
  rmSync(join(home, "messages", "restricted"));
  const { ctx, agent, asks, read } = sample();
  Object.assign(agent.earn, { heldChosenJob: true });
  const run = vi.fn(async () => undefined as never);
  const ask = asks.open({ kind: "register", subject: agent.id, title: "Resume", reason: "", by: "messages", data: {} });
  const handler = work.asks!.find(row => row.kind === "register") as AskHandler;
  read.mockResolvedValueOnce({ requiresConsent: true, restoredAt: 123 } as never).mockRejectedValueOnce(new Error("offline"));
  const result = await handler.approve(ctx, ask, { quoteId: "resume:123" } as Quote, run);
  expect(result.outcome).toMatch(/already in hand.*before allowing Messages/);
  expect(run.mock.calls).toEqual([["business.resume", { restoredAt: 123 }]]);
});

it("keeps a verified stake separate from a startup failure after a free switch", async () => {
  const { quote, approve, agent, start } = alreadyRegistered();
  const { quote: q } = await quote();
  Object.assign(agent.earn, { lastError: "private details", state: "off" });
  const { ask } = await approve(q!);
  expect(ask.outcome).toMatch(/Registration is paid.*0 SOL.*problem.*only when the worker is ready/);
  expect(ask.outcome).not.toMatch(/unconfirmed|private details/);
  expect(start).toHaveBeenCalledTimes(1);
});

it("reports stake and readiness independently without opening a setup question", async () => {
  const { ctx, agent, read, asks } = sample();
  Object.assign(ctx, {
    news: async () => false, notices: { unsaid: () => 0 },
    status: async () => ({ messages: true, ready: true, setup: true, jobs: [], asks: [], orders: [], services: [], paid: [],
      registered: await registered(ctx) }),
  });
  const show = () => status.tools[0]!.run(ctx, {}, { session: "1111111111111111", call: "sample", signal: new AbortController().signal });
  Object.assign(agent.earn, { setAside: money(10_000_001) });
  expect(await show()).toMatchObject({ text: expect.stringContaining("0.010000001 SOL"), data: {
    paidWork: { stake: "0.010000001 SOL", manual: false, readiness: "off" } } });
  Object.assign(agent.earn, { enabled: true, state: "error", lastError: "private details" });
  const trouble = await show();
  expect(trouble).toMatchObject({ data: { registered: false, paidWork: { manual: true, readiness: "problem" } } });
  expect(JSON.stringify(trouble)).not.toContain("private details");
  Object.assign(agent.earn, { state: "watching", lastError: null, setAside: money(0) });
  expect(await show()).toMatchObject({ data: { registered: true, paidWork: { stake: null, readiness: "ready" } } });
  agent.address = "different";
  expect(await show()).toMatchObject({ data: { paidWork: { stake: null, manual: null, readiness: "unknown" } } });
  expect(read.mock.calls.every(([method]) => method === "overview")).toBe(true);
  expect(asks.list()).toEqual([]);
});

it("requires a paid registration, no other charges and no services to reactivate", async () => {
  const { funding, quote, start, approve, agent } = alreadyRegistered();
  funding.sellerFunding!.alreadyStaked = money(0);
  await expect(quote()).rejects.toMatchObject({ error: "off" });
  funding.sellerFunding!.alreadyStaked = money(1);
  funding.transferFee = money(1);
  await expect(quote()).rejects.toMatchObject({ error: "off" });
  funding.transferFee = money(0);
  const { quote: q } = await quote();
  Object.assign(agent.earn, { offers: [{}] });
  await expect(approve(q!)).rejects.toThrow();
  expect(start).not.toHaveBeenCalled();
});

it("confirms only the manual setting after a separately approved, positive quote", async () => {
  const { agent, quote, approve, start, read } = setup();
  const { quote: q } = await quote();
  expect(read).toHaveBeenCalledWith("work.quoteManual", { agentId: agent.id, task });
  expect(q).toMatchObject({ messages: true, paidBy: "bot", total: "0.014805 SOL", costs: [sol(14_805_000n)] });
  expect(q!.warning).toContain("separate approval");
  expect(q!.warning).toContain("cannot reclaim the worker registration deposit");
  expect(start).not.toHaveBeenCalled();
  const { ask } = await approve(q!);
  expect(ask.state).toBe("done");
  expect(ask.outcome).toContain("The bot is set up for paid work");
  expect(ask.outcome).toContain("Marketplace registration is unconfirmed");
  expect(ask.outcome).toContain("needs another yes");
  expect(start.mock.calls).toEqual([["work.startManual", { agentId: agent.id, fundingQuoteId: q!.quoteId }]]);
});

it("keeps a pending wallet switch unresolved and recovers without repeating setup", async () => {
  const { ctx, agent, id, asks, desk, quote, approve, start } = setup();
  const { quote: q } = await quote();
  start.mockImplementationOnce(async () => {
    Object.assign(agent.earn, { enabled: true, switchPending: true });
    return agent as never;
  });
  await expect(approve(q!)).resolves.toMatchObject({ ask: { state: "unknown", outcome: expect.stringContaining("pending") } });
  expect(await registered(ctx)).toBe(false);
  await desk.settle(ctx);
  expect(asks.get(id)?.state).toBe("unknown");
  agent.earn.switchPending = false;
  agent.earn.state = "starting";
  await desk.settle(ctx);
  expect(asks.get(id)?.state).toBe("unknown");
  agent.earn.state = "watching";
  await desk.settle(ctx);
  expect(asks.get(id)).toMatchObject({ state: "done", outcome: expect.stringContaining("Marketplace registration is unconfirmed") });
  expect(start).toHaveBeenCalledTimes(1);
});

it("does not ask for registration again while switching or when manual work is already enabled", async () => {
  const { agent, read, quote } = setup();
  agent.earn.switchPending = true;
  await expect(quote()).rejects.toMatchObject({ error: "busy", again: "later" });
  Object.assign(agent.earn, { switchPending: false, enabled: true, state: "error", lastError: "internal detail" });
  const result = await quote();
  expect(result).toMatchObject({ quote: null, ask: { state: "gone" } });
  expect(result.ask.outcome).toContain("The wallet reported a problem");
  expect(result.ask.outcome).toContain("Marketplace registration is unconfirmed");
  expect(result.ask.outcome).not.toContain("internal detail");
  expect(read.mock.calls.map(([method]) => method)).toEqual(["overview", "overview"]);
});
