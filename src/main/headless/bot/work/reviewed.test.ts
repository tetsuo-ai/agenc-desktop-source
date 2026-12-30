/** Offline by-hand orders. Only the read replies and the owner's one-shot wallet call are fakes. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import type { Money, WorkerJobView, WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import { askDesk } from "../background/asks.js";
import { openChat } from "../background/chat.js";
import { watchReceipts } from "../background/receipts.js";
import type { BotContext, ToolCall } from "../contract.js";
import { shortId } from "../ids.js";
import { sol, usdc } from "../money.js";
import { MESSAGES_WARNING, reserveMoney } from "../money-policy.js";
import { routineRuns } from "../routine.js";
import { openAsks } from "../store/asks.js";
import { openEvents } from "../store/events.js";
import { Desk } from "./desk.js";
import { module as work } from "./module.js";

// This fixture has no wallet or keys.
vi.mock("../store/key.js", () => ({ keysHere: () => ({ addresses: [], secrets: [], texts: [] }) }));

const task = "1".repeat(32), job = shortId("job", task), signature = "1".repeat(64);
const now = () => 1_800_000_000_000;
const money = (lamports: number): Money => ({ lamports: String(lamports), usdCents: null });
const token = (units: number): Money => ({ ...money(units), mint: USDC_MINT, units: String(units), decimals: 6 });
const call: ToolCall = { session: "1111111111111111", call: "test", cards: "tapped", signal: new AbortController().signal };
let home: string, events: ReturnType<typeof openEvents>;
const ledger = () => join(home, "money-reservations.json");
const entries = () => JSON.parse(readFileSync(ledger(), "utf8")).entries;
function mark() {
  mkdirSync(join(home, "messages"));
  writeFileSync(join(home, "messages", "restricted"), "");
}
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "reviewed-"));
  events = openEvents(join(home, "events"), now);
});
afterEach(() => {
  events.close();
  rmSync(home, { recursive: true, force: true });
});

function order() {
  const agentId = "seller", id = `earn_${agentId}_${task}`;
  const terms: WorkerJobView = {
    task, listing: "listing", title: "One bird", buyer: "buyer", worker: "bot", treasury: "treasury",
    brief: "", request: "Name a bird.", criteria: [], offlineBlocker: null, deadline: now() / 1000 + 86_400,
    direct: false, contest: false, selectionDeadline: null, reviewSeconds: 3600,
    reward: token(2_000_000), payout: token(1_900_000), deposit: token(200_000),
    networkFee: money(5_000), recordRent: money(1_000_000), rent: money(2_000_000), ledgerGrowth: money(10_000),
    futureRent: money(2_790_960), feeReserve: money(1_000_000), modelBudgetCents: null,
    depositReturns: true, releaseBy: now() / 1000 + 3500, releaseWindow: null, canRelease: true,
    canSubmit: false, expiresAt: null, resultHash: null, resultBytes: null, preview: null,
  };
  const state = { status: "open", final: false, hash: "a".repeat(64), quotedHash: "", claimId: "held-1", agentId, quoteId: "q-",
    extraDebit: false, depositTo: "", afterWindow: false, enabled: true };
  const direct = () => Object.assign(terms, { direct: true, reviewSeconds: 0, futureRent: money(0) });
  const read = vi.fn(async (method: string, params: { action?: string; facts?: boolean }) => {
    const view = { id, task, role: "working", agentId, request: terms.request, acceptance: terms.criteria, title: terms.title, listing: terms.listing, status: state.status, round: 0, claimSignature: "claim",
      ...(state.status === "in_review" && { turnDown: { disputeEndsAt: now() + 60_000 } }) };
    switch (method) {
      case "overview": return { agents: [{ id: agentId, address: "bot", earn: { enabled: state.enabled, chooseOpenJobs: true, offers: [] } }] };
      case "jobs.list": return { jobs: state.status === "open" ? [] : [view] };
      case "work.list": return params.facts ? { open: [{ ...terms, own: true }] } : { jobs: [terms], held: { ...terms, claimId: state.claimId } };
      case "work.write": return { hash: state.hash };
      case "work.quote": {
        const claim = params.action === "claim", submit = params.action === "submit";
        const flows: WorkerQuote["flows"] = [{ label: "Network fee", from: "bot", to: "Network", amount: money(5000) }];
        const priority = Number(terms.networkFee.lamports) - 5000;
        if (priority > 0) flows.push({ label: "Priority fee", from: "bot", to: "Network", amount: money(priority) });
        if (claim) {
          flows.push({ label: "Claim deposit", from: "bot", to: "escrow", amount: terms.deposit },
            { label: "Worker record rent", from: "bot", to: "record", amount: terms.recordRent },
            { label: "Claim rent", from: "bot", to: "claim", amount: terms.rent });
          if (terms.ledgerGrowth) flows.push({ label: "Token ledger rent", from: "bot", to: "ledger", amount: terms.ledgerGrowth });
        } else {
          flows.push({ label: "Claim deposit returned or paid", from: "escrow", to: state.depositTo || (submit || terms.depositReturns ? "bot" : "buyer"), amount: terms.deposit },
            { label: "Claim rent and remaining balance returned", from: "claim", to: "bot", amount: terms.rent });
          if (submit && !terms.direct) flows.push({ label: "Submission rent", from: "bot", to: "submission", amount: terms.futureRent });
          if (submit && terms.direct) flows.push({ label: "Worker payout", from: "escrow", to: "bot", amount: terms.payout });
        }
        if (state.extraDebit) flows.push({ label: "Another debit", from: "bot", to: "other", amount: token(1) });
        const charge = flows.filter(row => row.from === "bot" && !row.amount.mint).reduce((n, row) => n + Number(row.amount.lamports), 0);
        return { agentId: state.agentId, action: params.action, id: state.quoteId + params.action, expiresAt: now() + 60_000, flows,
          ...(state.afterWindow && { afterWindow: { flows, balances: [] } }),
          job: claim ? { ...terms } : { ...terms, claimId: state.claimId, recordRent: money(0), rent: money(0),
            ...(submit && { canSubmit: true, resultHash: state.quotedHash || state.hash, proposal: true }) }, charge: money(charge) };
      }
      case "activity.list": return { activity: [{ agentId, jobId: id, kind: "earned", amount: terms.payout, ts: now(), signature }] };
      case "jobs.get": return { job: { ...view, usdcReceipts: [{ signature, account: "bot", payerFee: "55000" }] } };
      default: throw new Error("Unexpected call " + method);
    }
  });
  const asks = openAsks(join(home, "asks"), undefined, now);
  const ctx = { paths: { home, jobs: join(home, "jobs"), events: join(home, "events") }, agentId, bot: "bot",
    asks, events, now, wallet: { call: read }, reader: { call: read }, log: vi.fn(), news: vi.fn(), strange: () => false,
    notices: { add: vi.fn() }, presence: { wait: vi.fn(), leave: vi.fn(), seen: now }, limits: async () => ({ state: "off" }),
    alone: (_: string, run: () => unknown) => run(),
    finality: async (sig: string) => ({ state: sig === "claim" || state.final ? "finalized" : "confirmed", slot: 1, at: now() }),
  } as unknown as BotContext;
  const sent = vi.fn(async () => { state.status = "released"; return { approved: true } as never; });
  const desk = askDesk([work], asks, async () => sent);
  const chat = openChat({ desk, now, alone: run => run(), secret: async () => "sample" });
  const run = (action: string, extra: object = { text: "Tern." }) => work.tools[0]!.run(ctx, { action, task, job, ...extra }, call);
  const show = async (action: string, extra?: object) => chat.follow(ctx, await run(action, extra), call, performance.now() + 5_000, async () => { throw new Error("repeat"); });
  const yes = (ask: string, mark: string) => chat.answer(ctx, { ask, answer: "yes" }, { ...call, tap: { mark, ms: 5_000 } });
  return { ctx, terms, state, read, sent, asks, desk, run, show, yes, direct };
}

it("asks once for a named reviewed claim, warns of later fees and never auto-returns it", async () => {
  mark();
  const t = order();
  await expect(t.run("list")).resolves.toMatchObject({ data: { open: [{ task, review: expect.stringContaining("Later collection") }] } });
  for (const action of ["next", "wait"]) await expect(t.run(action)).rejects.toMatchObject({ error: "off" });
  const card = (await t.show("take")).card!;
  for (const line of [MESSAGES_WARNING, task, "Worker: bot", "Buyer: buyer", "Later collection", "lose the deposit",
    "Pays you: 1.90 USDC", "Deposit: 0.20 USDC", "Network fee: 0.000005 SOL", "Job record: 0.001 SOL",
    "Claim rent: 0.002 SOL", "Token ledger rent: 0.00001 SOL", "Later delivery rent: 0.00279096 SOL",
    "Together: 0.20 USDC and 0.003015 SOL"]) expect(card.text).toContain(line);
  expect(t.sent).not.toHaveBeenCalled();
  expect(existsSync(ledger())).toBe(false);
  t.sent.mockImplementationOnce(async () => { t.state.status = "working"; return { approved: true } as never; });
  await t.yes(card.ask, card.mark);
  await t.yes(card.ask, card.mark);
  await work.tick!(t.ctx);
  await t.run("read");
  expect((await t.show("deliver")).card!.text).toContain("Submission rent: 0.00279096 SOL");
  expect(t.sent).toHaveBeenCalledExactlyOnceWith("work.decide", { id: "q-claim", approve: true });
  expect(entries()).toEqual([{ ask: card.ask, quote: "q-claim", at: now(), costs: [usdc(200_000n), sol(3_015_000n)] }]);
});

it.each([true, false])("shows the later fee separately on claim and delivery (USDC service = %s)", async service => {
  mark();
  const t = order();
  if (!service) Object.assign(t.terms, {
    listing: undefined, reward: money(80_000_000), payout: money(75_000_000), deposit: money(5_000_000), ledgerGrowth: undefined,
  });
  const claim = (await t.show("take")).card!;
  expect(t.sent).not.toHaveBeenCalled();
  t.sent.mockImplementationOnce(async () => { t.state.status = "working"; return { approved: true } as never; });
  await t.yes(claim.ask, claim.mark);
  await work.tick!(t.ctx);
  await t.run("read");
  const delivery = (await t.show("deliver")).card!;
  for (const card of [claim, delivery]) {
    expect(card.text).toContain("Collection network fee: Up to 0.000055 SOL per try, with no total cap");
    expect(card.text.includes("rent once for each missing record")).toBe(service);
    expect(card.text).toContain("Network fee: 0.000005 SOL");
  }
  expect(t.sent).toHaveBeenCalledTimes(1);
  expect(entries()[0].costs).toEqual(service ? [usdc(200_000n), sol(3_015_000n)] : [sol(8_005_000n)]);
  expect(JSON.parse(delivery.mark).costs).toEqual([sol(2_795_960n)]);
});

it("invalidates an older order question at the Messages grant and refuses a contest too", async () => {
  const t = order();
  await t.run("take");
  const ask = t.asks.find("claim", task)!;
  const old = (await t.desk.quote(t.ctx, ask.id)).quote!;
  expect(old).toMatchObject({ ordered: true, costs: [usdc(200_000n), sol(3_015_000n)] });
  mark();
  const fresh = await t.desk.approve(t.ctx, ask.id, old.quoteId, "sample", { screen: old.question });
  expect(fresh.quote).toMatchObject({ messages: true, warning: expect.stringContaining("Later collection") });
  t.terms.contest = true;
  await expect(t.desk.quote(t.ctx, ask.id)).rejects.toThrow(/Contest/);
  expect(t.sent).not.toHaveBeenCalled();
  expect(existsSync(ledger())).toBe(false);
});

it("blocks automatic steps on a held order, but asks once for a definite early return", async () => {
  mark();
  const t = order();
  t.state.status = "working";
  await work.tick!(t.ctx);
  expect(t.read.mock.calls.map(([method]) => method)).toEqual(["jobs.list", "work.list"]);
  expect(t.asks.list()).toEqual([]);
  const card = (await t.show("give_back")).card!;
  for (const line of [MESSAGES_WARNING, task, "Buyer: buyer", "0.20 USDC comes back", "Network fee: 0.000005 SOL", "Together: 0.000005 SOL"])
    expect(card.text).toContain(line);
  await work.tick!(t.ctx);
  expect(t.sent).not.toHaveBeenCalled();
  const receipt = await t.yes(card.ask, card.mark);
  expect(receipt).toMatchObject({ data: { state: "done" }, text: expect.stringContaining("0.20 USDC came back") });
  await t.yes(card.ask, card.mark);
  expect(t.sent).toHaveBeenCalledExactlyOnceWith("work.decide", { id: "q-release", approve: true });
  expect(entries()).toEqual([{ ask: card.ask, quote: "q-release", at: now(), costs: [sol(5_000n)] }]);
});

it("keeps a direct order behind its exact question and reserves both currencies once", async () => {
  mark();
  const t = order();
  t.direct();
  const card = (await t.show("take")).card!;
  expect(card.text).toContain("Together: 0.20 USDC and 0.003015 SOL");
  expect(t.sent).not.toHaveBeenCalled();
  t.sent.mockImplementationOnce(async () => { t.state.status = "working"; return { approved: true } as never; });
  await t.yes(card.ask, card.mark);
  expect(t.sent).toHaveBeenCalledExactlyOnceWith("work.decide", { id: "q-claim", approve: true });
  expect(entries()).toEqual([{ ask: card.ask, quote: "q-claim", at: now(), costs: [usdc(200_000n), sol(3_015_000n)] }]);
});

it("requires a verified owner session and worker before offering a dispute", async () => {
  mark();
  const t = order();
  const ask = t.asks.open({ kind: "dispute", subject: task, by: "earlier", title: "Dispute", reason: "", data: { job, task } });
  await expect(t.desk.quote(t.ctx, ask.id)).rejects.toThrow(/could not verify this turn-down/);
  expect(t.read).not.toHaveBeenCalled();
  expect(t.sent).not.toHaveBeenCalled();
});

it("uses passive status reads and does not auto-open a dispute or waive a turn-down", async () => {
  mark();
  const t = order();
  t.state.status = "delivered";
  await work.tick!(t.ctx);
  await work.news!(t.ctx);
  t.state.status = "in_review";
  await work.tick!(t.ctx);
  expect(t.asks.list()).toEqual([]);
  expect(t.read.mock.calls.every(([method]) => method === "jobs.list")).toBe(true);
  expect(await t.run("give_back")).toMatchObject({ ok: true, text: expect.stringContaining("Without a dispute") });
  expect(t.asks.list()).toEqual([]);
  expect(t.read.mock.calls.every(([method]) => method === "jobs.list" || method === "overview")).toBe(true);
  expect(t.sent).not.toHaveBeenCalled();
});

it("refuses ambiguous returns and counts even a refundable job's fee against the cap", async () => {
  mark();
  const t = order();
  t.state.status = "working";
  t.terms.depositReturns = null;
  await work.tick!(t.ctx);
  await t.run("give_back");
  const ask = t.asks.find("give_back", task)!;
  await expect(t.desk.quote(t.ctx, ask.id)).rejects.toThrow(/definite quote/);
  t.terms.depositReturns = true;
  t.state.afterWindow = true;
  await expect(t.desk.quote(t.ctx, ask.id)).rejects.toThrow(/definite quote/);
  t.state.afterWindow = false;
  t.state.depositTo = "buyer";
  await expect(t.desk.quote(t.ctx, ask.id)).rejects.toThrow(/deposit, rent and network fees/);
  t.state.depositTo = "";
  const card = (await t.show("give_back")).card!;
  reserveMoney(t.ctx.paths, { ask: "earlier", quote: "other", at: now(), costs: [sol(49_995_001n)] }, "finish");
  await expect(t.yes(card.ask, card.mark)).rejects.toMatchObject({ error: "over_limit" });
  expect(entries()).toHaveLength(1);
  expect(t.sent).not.toHaveBeenCalled();
});

it("requires a fresh answer when the deposit would now go to the buyer", async () => {
  mark();
  const t = order();
  t.state.status = "working";
  await work.tick!(t.ctx);
  const first = (await t.show("give_back")).card!;
  t.terms.depositReturns = false;
  const changed = (await t.yes(first.ask, first.mark)).card!;
  expect(changed.text).toContain("0.20 USDC goes to the buyer");
  expect(t.sent).not.toHaveBeenCalled();
  const result = await t.yes(changed.ask, changed.mark);
  expect(result).toMatchObject({ text: expect.stringContaining("0.20 USDC went to the buyer") });
  expect(t.sent).toHaveBeenCalledTimes(1);
});

it("reports an already delivered order only once after finality, with the actual fee and deposit", async () => {
  mark();
  const t = order();
  t.state.status = "working";
  await work.tick!(t.ctx);
  t.state.status = "delivered";
  await work.tick!(t.ctx);
  const receipts = watchReceipts(events.all(), undefined, work.depositBack);
  await receipts.look(t.ctx);
  expect(events.last("paid")).toEqual([]);
  t.state.final = true;
  t.state.status = "paid";
  await receipts.look(t.ctx);
  await receipts.look(t.ctx);
  expect(events.last("paid")).toMatchObject([{ task, job, from: "service", amount: usdc(1_900_000n),
    receipt: expect.stringMatching(/Received: 1\.90 USDC[\s\S]*Deposit back: 0\.20 USDC[\s\S]*Network fee: 0\.000055 SOL/) }]);
  expect(t.sent).not.toHaveBeenCalled();
  expect(existsSync(ledger())).toBe(false);
});

it("keeps a disabled held claim intact without asking to claim or deliver it again", async () => {
  mark();
  const t = order();
  t.state.status = "working";
  t.state.enabled = false;
  await work.tick!(t.ctx);
  await expect(t.run("take")).rejects.toThrow(/already held/);
  await t.run("read");
  await expect(t.run("deliver")).rejects.toThrow(/cannot restart work/);
  expect(t.asks.list()).toEqual([]);
  expect(t.read.mock.calls.map(([method]) => method)).not.toContain("work.write");
  expect(t.read.mock.calls.some(([method]) => method.startsWith("work.quote"))).toBe(false);
  expect((await t.show("give_back")).card!.text).toContain("0.20 USDC comes back");
  expect(t.sent).not.toHaveBeenCalled();
  expect(existsSync(ledger())).toBe(false);
});

it("rechecks the switch before staging a saved delivery and keeps its original claim", async () => {
  mark();
  const t = order();
  t.state.status = "working";
  await work.tick!(t.ctx);
  await t.run("read");
  await t.run("deliver");
  const ask = t.asks.find("deliver", task)!;
  t.state.enabled = false;
  await expect(t.desk.quote(t.ctx, ask.id)).rejects.toThrow(/already held/);
  expect(t.read.mock.calls.some(([method]) => method === "work.write")).toBe(false);
  t.state.enabled = true;
  expect((await t.show("deliver", {})).card!.text).toContain("Submission rent");
  expect(t.read).toHaveBeenCalledWith("work.write", { agentId: "seller", claimId: "held-1", task, text: "Tern." });
  expect(t.sent).not.toHaveBeenCalled();
  expect(existsSync(ledger())).toBe(false);
});

it("hands in direct work held before Messages only after a new question for the exact result and fee", async () => {
  const t = order();
  t.direct();
  t.state.status = "working";
  await work.tick!(t.ctx);
  await t.run("read");
  mark();
  t.terms.networkFee = money(55_000);
  const card = (await t.show("deliver")).card!;
  for (const line of [MESSAGES_WARNING, task, "Worker: bot", "Buyer: buyer", "0.20 USDC comes back", "1.90 USDC",
    "Network fee: 0.000055 SOL", "Together: 0.000055 SOL", t.state.hash]) expect(card.text).toContain(line);
  expect(t.read).toHaveBeenCalledWith("work.write", { agentId: "seller", claimId: "held-1", task, text: "Tern." });
  expect(t.read).toHaveBeenCalledWith("work.quote", { agentId: "seller", task, action: "submit", expectedResultHash: t.state.hash });
  t.state.hash = "b".repeat(64);
  const changed = (await t.yes(card.ask, card.mark)).card!;
  expect(changed.text).toContain(t.state.hash);
  await work.tick!(t.ctx);
  expect(t.sent).not.toHaveBeenCalled();
  t.sent.mockImplementationOnce(async () => { t.state.status = "paid"; return { approved: true } as never; });
  await t.yes(changed.ask, changed.mark);
  await t.yes(changed.ask, changed.mark);
  expect(t.sent).toHaveBeenCalledExactlyOnceWith("work.decide", { id: "q-submit", approve: true });
  expect(entries()).toEqual([{ ask: card.ask, quote: "q-submit", at: now(), costs: [sol(55_000n)] }]);
});

it("reopens a saved pre-Messages draft without auto-sending and rejects a different claim or proposal", async () => {
  const t = order();
  t.direct();
  t.state.status = "working";
  await work.tick!(t.ctx);
  await t.run("read");
  new Desk(t.ctx.paths.jobs).handIn(job, 0, { text: "Saved draft.", files: [] });
  mark();
  await work.tick!(t.ctx);
  await expect(t.run("read")).resolves.toMatchObject({ text: expect.stringContaining("saved") });
  const card = (await t.show("deliver", {})).card!;
  expect(t.read).toHaveBeenCalledWith("work.write", { agentId: "seller", claimId: "held-1", task, text: "Saved draft." });
  t.state.quotedHash = "d".repeat(64);
  await expect(t.yes(card.ask, card.mark)).rejects.toThrow(/different delivery/);
  t.state.quotedHash = "";
  t.state.claimId = "held-2";
  await expect(t.yes(card.ask, card.mark)).rejects.toThrow(/different job/);
  expect(t.sent).not.toHaveBeenCalled();
  expect(existsSync(ledger())).toBe(false);
});

it("uses separate approvals for a SOL claim and its delivery without counting the collateral twice", async () => {
  mark();
  const t = order();
  t.direct();
  Object.assign(t.terms, { reward: money(80_000_000), payout: money(75_000_000), deposit: money(5_000_000), ledgerGrowth: undefined });
  const take = (await t.show("take")).card!;
  expect(take.text).toContain("Together: 0.008005 SOL");
  expect(take.text).not.toContain("Collection network fee");
  t.sent.mockImplementationOnce(async () => { t.state.status = "working"; return { approved: true } as never; });
  await t.yes(take.ask, take.mark);
  await t.run("read");
  const delivery = (await t.show("deliver")).card!;
  expect(delivery.text).toContain("Deposit: 0.005 SOL comes back");
  expect(delivery.text).not.toContain("Collection network fee");
  await t.yes(delivery.ask, take.mark);
  expect(t.sent).toHaveBeenCalledTimes(1);
  t.sent.mockImplementationOnce(async () => { t.state.status = "paid"; return { approved: true } as never; });
  await t.yes(delivery.ask, delivery.mark);
  expect(t.sent).toHaveBeenCalledTimes(2);
  expect(entries().map((entry: { costs: unknown }) => entry.costs)).toEqual([[sol(8_005_000n)], [sol(5_000n)]]);
});

it("requires a fresh question for a fee decrease and a changed wallet quote ID", async () => {
  mark();
  const t = order();
  t.terms.networkFee = money(55_000);
  const take = (await t.show("take")).card!;
  t.terms.networkFee = money(5_000);
  const cheaper = (await t.yes(take.ask, take.mark)).card!;
  expect(cheaper.text).toContain("Network fee: 0.000005 SOL");
  t.state.quoteId = "new-";
  const renewed = (await t.yes(cheaper.ask, cheaper.mark)).card!;
  expect(renewed.mark).not.toBe(cheaper.mark);
  expect(t.sent).not.toHaveBeenCalled();
  expect(existsSync(ledger())).toBe(false);
});

it("refuses a different worker, task, agent, mint, precision, fee or deposit denomination", async () => {
  mark();
  const t = order();
  const card = (await t.show("take")).card!;
  for (const change of [{ worker: "other" }, { task: "2".repeat(32) }, { deposit: money(200_000) },
    { payout: { ...token(1_900_000), decimals: 9 } }, { reward: { ...token(2_000_000), mint: "other" } },
    { deposit: { ...token(200_000), units: "10" } }, { networkFee: token(5_000) }, { networkFee: money(0) }]) {
    const before = { ...t.terms };
    Object.assign(t.terms, change);
    await expect(t.yes(card.ask, card.mark)).rejects.toMatchObject({ error: "off" });
    Object.assign(t.terms, before);
  }
  t.state.extraDebit = true;
  await expect(t.yes(card.ask, card.mark)).rejects.toThrow(/deposit, rent and network fees/);
  t.state.extraDebit = false;
  t.state.agentId = "other";
  await expect(t.yes(card.ask, card.mark)).rejects.toMatchObject({ error: "off" });
  expect(t.sent).not.toHaveBeenCalled();
  expect(existsSync(ledger())).toBe(false);
});

it("cannot use a routine or a standing permission to initiate or approve work", async () => {
  mark();
  const t = order();
  t.ctx.limits = vi.fn(async () => { throw new Error("standing permissions should not be read"); });
  const take = (await t.show("take")).card!;
  routineRuns(t.ctx, "another-session");
  for (const action of ["take", "deliver", "give_back"]) await expect(t.run(action)).rejects.toThrow(/routine/);
  await expect(t.yes(take.ask, take.mark)).rejects.toThrow(/routine/);
  expect(t.sent).not.toHaveBeenCalled();
  expect(existsSync(ledger())).toBe(false);
});
