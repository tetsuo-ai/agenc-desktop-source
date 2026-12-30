/** Disk-backed policy with in-memory wallet responses. No service, keys or network. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WalletClientError } from "../../../../vendor/agenc-wallet/socket-client.js";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import type { Ask, AskHandler, BotContext, Quote, ToolCall } from "../contract.js";
import { shortId } from "../ids.js";
import { sol, usdc } from "../money.js";
import { MESSAGES_WARNING, messagesRestricted, reserveMoney, withMoneyLock } from "../money-policy.js";
import { chatAsks, wallet } from "../owner/chat.js";
import { routineActive, runGoesOn, routineRuns } from "../routine.js";
import { openAsks } from "../store/asks.js";
import { openEvents } from "../store/events.js";
import { workAsks } from "../work/asks.js";
import { module as work } from "../work/module.js";
import { askDesk } from "./asks.js";
import { openChat } from "./chat.js";
import { questionId, restrictedQuote, sendReserved, newDebits, approvedRun, moneyReady, requireSupported, walletCall } from "./money.js";

let home: string, time: number;
const now = () => time;
const ledger = () => join(home, "money-reservations.json");
const rows = () => JSON.parse(readFileSync(ledger(), "utf8")).entries;
const mark = () => {
  mkdirSync(join(home, "messages"), { recursive: true });
  writeFileSync(join(home, "messages", "restricted"), "");
};
const call = (session = "chat"): ToolCall => ({ session, call: "test", signal: new AbortController().signal, cards: "shown" });
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "bot-policy-"));
  time = 1_800_000_000_000;
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

it("serializes the first grant with existing background operations and rechecks under the lock", async () => {
  const paths = { home } as BotContext["paths"];
  const send = vi.fn(async () => "ok");
  await walletCall(paths, "work.apply", {}, send);
  let queued!: Promise<string>;
  await withMoneyLock(paths, () => {
    queued = walletCall(paths, "work.apply", {}, send);
    mark();
  });
  await expect(queued).rejects.toMatchObject({ error: "off" });
  for (const step of ["market.hire", "jobs.approve", "jobs.refund", "earn.attend", "limits.set", "owner.run", "approvals.decide", "future.method"])
    await expect(walletCall(paths, step, {}, send)).rejects.toMatchObject({ error: "off" });
  expect(send).toHaveBeenCalledTimes(1);
  for (const step of ["market.hire","market.post"]) {
    await expect(walletCall(paths, step, {askOwner:false}, send)).rejects.toMatchObject({error:"off"});
    expect(await walletCall(paths, step, {askOwner:true}, send)).toBe("ok");
  }
  expect(await walletCall(paths, "overview", {}, send)).toBe("ok");
  expect(messagesRestricted({ home })).toBe(true);
});

it("counts each currency exactly and keeps the rolling window across restarts", async () => {
  mark();
  const add = (ask: string, tokens: bigint, lamports: bigint) => withMoneyLock({ home }, () =>
    reserveMoney({ home }, { ask, quote: "q-" + ask, costs: [usdc(tokens), sol(lamports)], at: time }));
  await add("first", 4_000_000n, 10_000_000n);
  time += 3_600_000;
  await expect(add("token", 1_000_001n, 1n)).rejects.toMatchObject({ error: "over_limit" });
  await expect(add("fee", 1n, 35_000_001n)).rejects.toMatchObject({ error: "over_limit" });
  await expect(add("first", 1n, 1n)).rejects.toMatchObject({ error: "unknown_outcome" });
  const result = await Promise.allSettled([add("second", 1_000_000n, 35_000_000n), add("other", 1_000_000n, 35_000_000n)]);
  expect(result.filter(item => item.status === "fulfilled")).toHaveLength(1);
  expect(rows()).toHaveLength(2);
  time += 23 * 3_600_000 - 1;
  await expect(add("early", 0n, 1n)).rejects.toMatchObject({ error: "over_limit" });
  time++;
  await add("third", 4_000_000n, 10_000_000n);
  expect(rows()).toHaveLength(2);
  await expect(add("fourth", 0n, 1n)).rejects.toMatchObject({ error: "over_limit" });
});

it("refuses ambiguous marker state, malformed costs, clock rollback and damaged or missing history", () => {
  const paths = { home };
  writeFileSync(join(home, "messages"), "");
  expect(() => messagesRestricted(paths)).toThrow(/cannot check/);
  const add = (units: string) => reserveMoney(paths, { ask: "step", quote: "q", costs: [sol(units)], at: time });
  for (const bad of ["-1", "0", "10.1", ""]) expect(() => add(bad)).toThrow(/cannot verify/);
  add("5000");
  time--;
  expect(() => add("5000")).toThrow(/already/);
  reserveMoney(paths, { ask: "after", quote: "new", at: time, costs: [sol(5_000n)] });
  expect(rows()).toMatchObject([{ at: time + 1 }, { at: time }]);
  writeFileSync(ledger(), "{}");
  expect(() => add("5000")).toThrow(/cannot verify/);
  rmSync(ledger());
  expect(() => add("5000")).toThrow(/cannot verify/);
});

function sample() {
  const events = openEvents(join(home, "events"), now);
  const book = openAsks(join(home, "asks"), undefined, now);
  const terms = { fee: 5_000, lost: false, number: 0 };
  const money = (units: number) => ({ lamports: String(units), usdCents: null });
  const reader = { call: async () => ({
    id: "quote-" + ++terms.number, payer: "sample", recipient: "recipient", asset: "USDC", expiresAt: time + 60_000,
    fee: money(terms.fee), rent: money(2_000_000), maximumDebit: money(2_000_000 + terms.fee), retainedSol: money(0),
    credit: { ...money(3_000_000), mint: USDC_MINT, decimals: 6 }, retained: { ...money(0), mint: USDC_MINT, decimals: 6 },
  }) };
  const ctx = { paths: { home }, asks: book, events, reader, now, strange: () => false, notices: { add: vi.fn() } } as unknown as BotContext;
  const sent = vi.fn(async () => {
    if (terms.lost) throw new Error("no answer");
    return { state: "confirmed" } as never;
  });
  const claim: AskHandler = {
    kind: "claim",
    quote: async () => ({ quoteId: "work", expiresAt: time + 60_000, heading: "Take the job", lines: [{ label: "Network fee", value: "0.000005 SOL" }],
      paidBy: "bot", costs: [sol(5_000n)], ordered: true, total: "0.000005 SOL", fingerprint: "work" }),
    approve: async (_ctx, _ask, quote, run) => {
      await run("work.decide", { id: quote.quoteId, approve: true });
      return { state: "done", outcome: "Taken." };
    },
    decline: async () => ({ state: "declined", outcome: "Declined." }),
  };
  const desk = askDesk([{ name: "test", tools: [], asks: [...chatAsks, claim as never] }], book, async () => sent);
  const chat = openChat({ desk, now, secret: async () => "sample", alone: task => task() });
  const open = (subject: string, kind: "send" | "claim" = "send") => book.open({ kind, subject, title: subject, by: "first", reason: "",
    data: kind === "claim" ? { task: subject, job: shortId("job", subject) } : { to: "recipient", asset: "USDC", units: "3000000" } }).id;
  const answer = (ask: string, mark?: string, session = "2222222222222222") => chat.answer(ctx, { ask, answer: mark ? "yes" : "show" },
    { ...call(session), ...(mark && { tap: { mark, ms: 10_000 } }) });
  return { ctx, terms, sent, desk, chat, open, answer, close: () => events.close() };
}

it("binds the public review and the priced rating to the completed job in the question", async () => {
  mark();
  const t = sample();
  const ask = { id: "rating", kind: "rate", subject: "post", until: time + 60_000, data: { stars: 4, words: "Useful" } } as Ask;
  const quote: Quote = { quoteId: "review:A", reviewJob: "done", fingerprint: "A", expiresAt: time + 50_000,
    heading: "Review", paidBy: "bot", costs: [], lines: [], total: "nothing" };
  const reviewed = restrictedQuote("rate", quote);
  expect(restrictedQuote("rate", reviewed).warning).toBe(MESSAGES_WARNING);
  reviewed.question = questionId(ask, reviewed);
  expect(questionId(ask, { ...reviewed, reviewJob: "different" })).not.toBe(reviewed.question);
  const started = vi.fn();
  const run = approvedRun(t.ctx, ask, reviewed, { screen: reviewed.question }, t.sent, started);
  const comment = { jobId: "done", stars: 4, text: "Useful" };
  for (const change of [{ jobId: "other" }, { stars: 5 }, { text: "Different" }]) {
    await expect(run("jobs.publishReview", { ...comment, ...change })).rejects.toThrow(/changed/);
  }
  expect(started).not.toHaveBeenCalled();
  await run("jobs.publishReview", comment);
  expect(t.sent).toHaveBeenCalledTimes(1);
  expect(() => rows()).toThrow();
  const paid = restrictedQuote("rate", { ...quote, quoteId: "paid-review", costs: [sol(5_000n)], total: "0.000005 SOL" });
  paid.question = questionId(ask, paid);
  const rate = approvedRun(t.ctx, ask, paid, { screen: paid.question }, t.sent, started);
  const order = { jobId: "done", score: 4, ratingQuoteId: "paid-review" };
  for (const change of [{ jobId: "other" }, { score: 2 }, { ratingQuoteId: "old" }]) {
    await expect(rate("jobs.rate", { ...order, ...change })).rejects.toThrow(/changed/);
  }
  await rate("jobs.rate", order);
  expect(t.sent).toHaveBeenCalledTimes(2);
  expect(rows()).toMatchObject([{ ask: ask.id, costs: [sol(5_000n)] }]);
  t.close();
});

it("invalidates old questions, shows tiny fees and rent, and keeps lost results reserved once", async () => {
  const t = sample();
  const id = t.open("transfer");
  const old = await t.answer(id);
  mark();
  const question = await t.answer(id, old.card!.mark);
  expect(question.card!.text).toContain(MESSAGES_WARNING);
  expect(question.card!.text).toContain("0.000005 SOL");
  expect(question.card!.text).toContain("0.002 SOL");
  expect(question.card!.text).toContain("3.00 USDC and 0.002005 SOL");
  const other = await t.chat.answer(t.ctx, { ask: id, answer: "yes" }, call("third"));
  expect(other.ok && other.text).toContain("not told");
  expect(t.sent).not.toHaveBeenCalled();
  await expect(t.answer(id, question.card!.mark, "")).rejects.toThrow(/routine/);
  t.terms.fee++;
  const fresh = await t.answer(id, question.card!.mark);
  expect(fresh.card!.mark).not.toBe(question.card!.mark);
  expect(t.sent).not.toHaveBeenCalled();
  t.terms.fee -= 2; // The lower fee needs no second approval.
  t.terms.lost = true;
  let before: unknown;
  t.sent.mockImplementationOnce(async () => { before = rows(); throw new Error("lost"); });
  await t.answer(id, fresh.card!.mark);
  expect(before).toEqual([expect.objectContaining({ ask: id, costs: [usdc(3_000_000n), sol(2_004_999n)] })]);
  expect(t.ctx.asks.get(id)?.state).toBe("unknown");
  await t.answer(id, fresh.card!.mark);
  expect(t.sent).toHaveBeenCalledTimes(1);
  t.close();
  const again = sample();
  const next = again.open("second transfer"), shown = await again.answer(next);
  await expect(again.answer(next, shown.card!.mark)).rejects.toMatchObject({ error: "over_limit" });
  expect(again.sent).not.toHaveBeenCalled();
  expect(rows()).toHaveLength(1);
  again.close();
});

it("asks even for an ordered tiny claim, and refuses routine decisions across conversations", async () => {
  const t = sample();
  const id = t.open("task", "claim");
  routineRuns(t.ctx, "old-session");
  mark();
  const said = await t.chat.follow(t.ctx, { ok: true, text: "Take", data: { state: "asked", ask: id } }, call("new-session"),
    performance.now() + 5_000, async () => { throw new Error("unexpected repeat"); });
  expect(said.card?.text).toContain(MESSAGES_WARNING);
  await expect(t.answer(id, said.card!.mark)).rejects.toThrow(/routine/);
  await expect(work.tools[0]!.run(t.ctx, { action: "take" }, call("third"))).rejects.toThrow(/routine/);
  expect(t.sent).not.toHaveBeenCalled();
  time += 120_000;
  await t.answer(id, said.card!.mark);
  expect(t.sent).toHaveBeenCalledTimes(1);
  t.close();
});

it("blocks chat wallet changes and unsupported composite actions, including older asks", async () => {
  mark();
  const t = sample();
  for (const action of ["backup", "new", "restore", "stop", "limits"])
    await expect(wallet.run(t.ctx, { action }, call(""))).rejects.toMatchObject({ error: "off" });
  for (const kind of ["choose", "limits", "stop"] as const)
    expect(() => requireSupported(kind)).toThrow(MESSAGES_WARNING);
  t.close();
});

it("checks existing wallet activity before the first grant", async () => {
  const earn = { offers: [] as object[] }, jobs: object[] = [];
  const ctx = { paths: { home }, agentId: "a", asks: { list: () => [] }, reader: {
    call: async (method: string) => method === "wallet.pendingTransfers" ? [] : method === "overview" ? { agents: [{ id: "a", earn }] } : { jobs },
  } } as unknown as BotContext;
  expect(await moneyReady(ctx)).toEqual({ ready: true });
  jobs.push({ status: "starting", role: "buying" });
  await expect(moneyReady(ctx)).rejects.toThrow(/pending wallet steps/);
  jobs.pop();
  jobs.push({ status: "paid" });
  expect(await moneyReady(ctx)).toEqual({ready:true});
  jobs.pop();
  earn.offers.push({ wanted: true, status: "live" });
  expect(await moneyReady(ctx)).toEqual({ready:true});
  Object.assign(earn,{switchPending:true});
  await expect(moneyReady(ctx)).rejects.toThrow(/wallet change/);
});

it("checks earlier purchase pages before granting Messages", async () => {
  const jobs = Array.from({ length: 200 }, (_, id) => ({ id: String(id), status: "paid" }));
  const call = vi.fn(async (method: string, params: { before?: string }) => {
    if (method === "wallet.pendingTransfers") return [];
    if (method === "jobs.list") return { jobs: params.before ? [{ id: "older", status: "starting" }] : jobs };
    throw new Error(method);
  });
  const ctx = { paths: { home }, agentId: "a", asks: { list: () => [] }, reader: { call } } as unknown as BotContext;
  await expect(moneyReady(ctx)).rejects.toThrow(/pending wallet steps/);
  expect(call).toHaveBeenLastCalledWith("jobs.list", { agentId: "a", role: "buying", limit: 200, before: "199" });
});

it("requires the screen to have shown the exact restricted question, without a standing exception", async () => {
  const t = sample();
  const id = t.open("transfer");
  const old = (await t.desk.quote(t.ctx, id)).quote!;
  mark();
  const fresh = await t.desk.approve(t.ctx, id, old.quoteId, "sample", { screen: old.question });
  expect(fresh.quote?.warning).toContain(MESSAGES_WARNING);
  expect(t.sent).not.toHaveBeenCalled();
  const quote = fresh.quote!;
  await t.desk.approve(t.ctx, id, quote.quoteId, "sample", { screen: quote.question });
  expect(t.sent).toHaveBeenCalledTimes(1);
  const next = t.open("transfer two"), other = (await t.desk.quote(t.ctx, next)).quote!;
  await expect(t.desk.approve(t.ctx, next, other.quoteId, "sample", { screen: other.question })).rejects.toMatchObject({ error: "over_limit" });
  expect(t.sent).toHaveBeenCalledTimes(1);
  t.close();
});

it("itemizes a direct job's deposit, record and network fees and does not add a SOL deposit twice", async () => {
  mark();
  const t = sample();
  const money = (lamports: string) => ({ lamports, usdCents: null });
  const token = { ...money("4000000"), mint: USDC_MINT, decimals: 6, units: "4000000" };
  Object.assign(t.ctx, { agentId: "seller", bot: "worker" });
  const job = { direct: true, reviewSeconds: 0, worker: "worker", reward: money("4100000"), rent: money("10000"), futureRent: money("0"),
    contest: false, title: "Test", buyer: "buyer", task: "task", deadline: 0, request: "Work", criteria: [],
    payout: money("4000000"), deposit: money("20000000"), networkFee: money("5000"), recordRent: money("1000000") };
  const flow = (label: string, amount: ReturnType<typeof money>, to = "escrow") => ({ label, amount, from: "worker", to });
  const flows = [flow("Network fee", job.networkFee, "Network"), flow("Claim rent", job.rent),
    flow("Worker record rent", job.recordRent), flow("Claim deposit", job.deposit)];
  const quote = { agentId: "seller", flows, action: "claim", id: "claim", job, charge: money("21015000"), expiresAt: time + 60_000 };
  const keeper = { inHand: () => null, toTake: async () => ({ job, quote }) };
  const desk = askDesk([{ name: "work", tools: [], asks: workAsks(() => keeper as never) }], t.desk.book, async () => t.sent);
  const id = t.open("task", "claim");
  const first = (await desk.quote(t.ctx, id)).quote!;
  expect(first.costs).toEqual([sol(21_015_000n)]);
  expect(first.lines).toEqual(expect.arrayContaining([
    expect.objectContaining({ label: "Deposit", value: expect.stringContaining("0.02 SOL") }),
    { label: "Network fee", value: "0.000005 SOL" }, { label: "Job record", value: "0.001 SOL, not returned" },
  ]));
  job.deposit = job.payout = job.reward = token;
  flows[3]!.amount = token;
  quote.charge = money("1015000");
  expect((await desk.quote(t.ctx, id)).quote!.costs).toEqual([usdc(4_000_000n), sol(1_015_000n)]);
  job.direct = false;
  job.reviewSeconds = 86400;
  expect((await desk.quote(t.ctx, id)).quote!.warning).toContain("Later collection");
  quote.action = "release";
  await expect(desk.quote(t.ctx, id)).rejects.toThrow(/different job, agent or step/);
  expect(t.sent).not.toHaveBeenCalled();
  t.close();
});


it("rechecks a previously authorized send after the handler has waited through a grant", async () => {
  const t = sample();
  const id = t.open("transfer"), { ask, quote } = await t.desk.quote(t.ctx, id);
  const started = vi.fn();
  const run = approvedRun(t.ctx, ask, quote!, "automatic", t.sent, started);
  await withMoneyLock({ home }, mark);
  await expect(run("wallet.confirmTransfer", { id: quote!.quoteId })).rejects.toMatchObject({ error: "changed" });
  expect(started).not.toHaveBeenCalled();
  expect(t.sent).not.toHaveBeenCalled();
  t.close();
});

it("releases a proven pre-signing refusal and allows exactly one retry on fresh figures", async () => {
  mark();
  const t = sample(), ask = t.open("transfer");
  t.sent.mockRejectedValueOnce(new WalletClientError("PRICE_CHANGED", "Review the new figures."));
  const shown = await t.answer(ask);
  const next = await t.answer(ask, shown.card!.mark);
  expect(rows()).toEqual([]);
  expect(t.sent).toHaveBeenCalledTimes(1);
  await t.answer(ask, next.card!.mark);
  expect(t.sent).toHaveBeenCalledTimes(2);
  expect(rows()).toHaveLength(1);
  t.close();
});


it("uses the completed local run before the long work marker, across chats", () => {
  const t = sample();
  routineRuns(t.ctx, "work");
  runGoesOn(t.ctx, "work", { state: "yours", job: "one", round: 1 });
  expect(routineActive(t.ctx, "other")).toBe(true);
  runGoesOn(t.ctx, "work", { state: "sent", job: "one", round: 1 });
  time += 20_001;
  expect(routineActive(t.ctx, "other")).toBe(false);
  t.close();
});

it("counts the network fee once on release, keeps the full quote, and requires the same funded job", () => {
  for (const price of [usdc(3_000_000n), sol(30_000_000n)]) {
    const fee = sol(55_000n);
    const quote = { fundedJob: "held", costs: [price, fee] } as Parameters<typeof newDebits>[0];
    expect(newDebits(quote, "jobs.approve", "held")).toEqual([fee]);
    expect(quote.costs).toEqual([price, fee]);
    expect(newDebits(quote, "approvals.decide")).toEqual([price, fee]);
    expect(() => newDebits(quote, "jobs.approve", "other")).toThrow();
    expect(() => newDebits({ ...quote, costs: [price] }, "jobs.approve", "held")).toThrow();
    expect(() => newDebits({ ...quote, costs: [price, fee, fee] }, "jobs.approve", "held")).toThrow();
  }
});

it("keeps a possible network fee reserved after a balance refusal", async () => {
  const entry = { ask: "chat", quote: "step", costs: [sol(55_000n)], at: time };
  await withMoneyLock({ home }, async () => {
    const undo = reserveMoney({ home }, entry);
    const refusal = new WalletClientError("NOT_ENOUGH_MONEY", "Insufficient balance");
    await expect(sendReserved(undo, async () => { throw refusal; })).rejects.toBe(refusal);
  });
  expect(rows()).toEqual([entry]);
  expect(() => reserveMoney({ home }, { ...entry, ask: "new", quote: "new", costs: [sol(44_945_001n)] }))
    .toThrow(/exceed/);
});

it("a confirmed owner transfer neither consumes nor replenishes the chat allowance", () => {
  const step = (ask: string, units: bigint) => ({ ask, quote: ask, at: time, costs: [sol(units)] });
  reserveMoney({ home }, step("chat", 44_999_999n));
  const owner = { ...step("screen", 75_000_000n), ask: "owner:screen" };
  reserveMoney({ home }, owner, true);
  expect(() => reserveMoney({ home }, owner, true)).toThrow(/already/);
  expect(() => reserveMoney({ home }, { ...step("chat2", 5n), ownerScreen: true })).toThrow(/verify/);
  reserveMoney({ home }, step("last", 1n));
  expect(() => reserveMoney({ home }, step("more", 1n))).toThrow(/exceed/);
});

it("keeps the home restricted with just the requires-id marker", async () => {
  const paths = { home };
  mkdirSync(join(home, "messages"));
  writeFileSync(join(home, "messages", "requires-id"), "1", { mode: 0o600 });
  expect(messagesRestricted(paths)).toBe(true);
  const spend = vi.fn();
  await expect(walletCall(paths as BotContext["paths"], "work.apply", {}, spend)).rejects.toMatchObject({ error: "off" });
  expect(spend).not.toHaveBeenCalled();
});

it("reserves the final 0.005 SOL for checked completion actions in the same allowance", async () => {
  mark();
  const t = sample();
  reserveMoney({ home }, { ask: "start", quote: "initial", at: time, costs: [sol(45_000_000n)] });
  function act(kind: "claim" | "deliver" | "give_back", units: bigint, id: string) {
    const ask = { id, kind, subject: "job", until: time + 60_000, data: {} } as Ask;
    const quote = restrictedQuote(kind, { quoteId: id, fingerprint: id, expiresAt: time + 50_000, heading: kind, paidBy: "bot",
      costs: [sol(units)], lines: [], total: "quoted" });
    quote.question = questionId(ask, quote);
    const run = approvedRun(t.ctx, ask, quote, { screen: quote.question }, t.sent, () => {});
    return run("work.decide", { id, approve: true });
  }
  try {
    await expect(act("claim", 1n, "new")).rejects.toThrow(/0.005 SOL.*finishing/);
    await act("deliver", 2_845_000n, "finish");
    await act("give_back", 2_155_000n, "return");
    await expect(act("give_back", 1n, "over")).rejects.toMatchObject({ error: "over_limit" });
    expect(t.sent).toHaveBeenCalledTimes(2);
  } finally { t.close(); }
});
