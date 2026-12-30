/** Offline only. Real chat, ask book and reservations, with sample replies in place of every wallet call. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import type { ReviewPublication, ReviewQuote } from "../../../../vendor/agenc-wallet/reviews.js";
import { WalletClientError } from "../../../../vendor/agenc-wallet/socket-client.js";
import type { Money } from "../../../../vendor/agenc-wallet/types.js";
import { askDesk } from "../background/asks.js";
import { openChat } from "../background/chat.js";
import { walletCall } from "../background/money.js";
import type { BotContext, ToolCall } from "../contract.js";
import { shortId } from "../ids.js";
import { sol, usdc } from "../money.js";
import { MESSAGES_WARNING, reserveMoney } from "../money-policy.js";
import { routineRuns } from "../routine.js";
import { openAsks } from "../store/asks.js";
import { openEvents } from "../store/events.js";
import { checkDisputeCall, HOUSEKEEPING_WARNING } from "./disputeQuestion.js";
import { workAsks } from "./asks.js";
import { answer as marketAnswer } from "../owner/chat.js";
import { runTool } from "../registry.js";
import { module as work } from "./module.js";
import { Keeper } from "./keeper.js";

const start = 1_800_000_000_000, deadline = start + 3_600_000;
const task = "2".repeat(44), worker = "3".repeat(44), buyer = "4".repeat(44), registration = "5".repeat(44);
const agentId = "sample", jobId = `earn_${agentId}_${task}`, job = shortId("job", task);
const note = "The two requested files were included.", signature = "2".repeat(88);
const call: ToolCall = { call: "example", session: "1111111111111111", cards: "tapped", signal: new AbortController().signal };
const cash = (n: number, token = false): Money => ({ mint: token ? USDC_MINT : null, decimals: token ? 6 : 9,
  units: String(n), lamports: String(n), usdCents: null });
let home: string, time: number, events: ReturnType<typeof openEvents>;
const now = () => time;
const ledger = () => join(home, "money-reservations.json");
const rows = () => existsSync(ledger()) ? JSON.parse(readFileSync(ledger(), "utf8")).entries : [];
beforeEach(() => {
  time = start;
  home = mkdtempSync(join(tmpdir(), "dispute-question-"));
  mkdirSync(join(home, "messages"));
  writeFileSync(join(home, "messages", "restricted"), "1");
  events = openEvents(join(home, "events"), now);
});
afterEach(() => {
  events.close();
  rmSync(home, { recursive: true, force: true });
});

function sample(token = true) {
  const overview = { network: "mainnet", agents: [{ id: agentId, address: worker }], capabilities: ["delivery-review-v4", "worker-waiver-v1"] };
  const bond = cash(token ? 300_000 : 10_000_000, token);
  const view = { id: jobId, task, agentId, role: "working", status: "in_review", price: cash(token ? 3_000_000 : 90_000_000, token),
    parties: { creatorWallet: buyer, workerWallet: worker, workerRegistration: registration, claimGeneration: "2",
      claimedAt: start - 60_000, ...(token && { rewardMint: USDC_MINT }) },
    turnDown: { disputable: true, disputed: false, disputeEndsAt: deadline, providerSuspended: false, ifNobodyActs: "buyer_refunded", bond },
    reviewEndsAt: deadline, canDispute: true, result: { hash: "d".repeat(64), verified: true } };
  const q: ReviewQuote = { id: "a".repeat(64), actions: ["dispute"], fee: cash(55_000), maximumPriorityFee: cash(50_000),
    rejectionTotal: cash(55_000), rejectionRent: cash(0), disputeTotal: cash(token ? 2_055_000 : 12_055_000),
    disputeRent: cash(2_000_000), bond: { ...bond }, payer: worker, canPay: false, submissionCount: 1, claimGeneration: "2",
    deliveryHash: view.result.hash!, reviewEndsAt: deadline, reviewWindowSeconds: 3600, estimatedResubmitBy: null };
  const record = { quote: q, notesPublic: true, termsAvailable: true, draft: null, publication: undefined as ReviewPublication | undefined,
    entries: [] as unknown[] };
  const waiver = { task, jobId, worker, buyer, deadline, feeLamports: "5300", expiresAt: time + 60_000 };
  let serial = 0;
  const read = vi.fn(async (method: string, params: unknown) => {
    if (method === "overview") return overview;
    if (method === "jobs.list") return { jobs: [view] };
    expect(params).toMatchObject({ jobId });
    if (method === "jobs.get") return { job: view };
    if (method === "jobs.reviewRecord") return record;
    if (method === "jobs.turnDownQuote") return { ...waiver, id: "waive_" + String(++serial).padStart(12, "0") };
    throw new Error("Unexpected read " + method);
  });
  const asks = openAsks(join(home, "asks"), undefined, now);
  const paths = { home, jobs: join(home, "jobs"), events: join(home, "events") } as BotContext["paths"];
  const reader = { call: (method: string, params: unknown) => walletCall(paths, method, params, () => read(method, params)) };
  const ctx = { paths, now, signal: call.signal, wallet: reader, agentId, bot: worker, network: "mainnet", events, asks, reader, chat: {}, log: vi.fn(),
    alone: (_key: string, work: () => unknown) => work() } as unknown as BotContext;
  const keeper = new Keeper(ctx);
  vi.spyOn(keeper.desk, "sweep").mockResolvedValue();
  keeper.journal.put({ ...keeper.fresh(ctx, task, "One job", "open", call.session), final: true,
    step: "turned_down", reviewSecs: 3600, plea: note });
  const markDisputed = () => {
    view.turnDown.disputed = true;
    view.canDispute = false;
    view.reviewEndsAt = time + 72 * 3_600_000;
  };
  const send = vi.fn(async (method: string, _params: unknown) => {
    if (method === "jobs.acceptTurnDown") return { signature } as never;
    markDisputed();
    return { job: view } as never;
  });
  const desk = askDesk([{ name: "sample", tools: [], asks: workAsks(() => keeper) }], asks, async () => send);
  const chat = openChat({ desk, now, secret: async () => "sample", alone: run => run() });
  const open = (kind: "dispute" | "accept_turn_down" = "dispute") => asks.open({ kind, by: call.session, subject: task,
    data: { task, job }, title: kind, reason: "Pay a different buyer", ...(kind === "dispute" && { until: deadline }) }).id;
  const show = async (id: string) => (await chat.answer(ctx, { ask: id, answer: "show" }, call)).card!;
  const yes = (id: string, mark: string) => chat.answer(ctx, { ask: id, answer: "yes" }, { ...call, tap: { mark, ms: 5000 } });
  return { ctx, keeper, asks, desk, chat, open, show, yes, send, read, view, overview, q, record, waiver, markDisputed };
}

it.each([true, false])("asks once and reserves exactly the dispute maximum (USDC = %s)", async token => {
  const t = sample(token), id = t.open(), sibling = t.open("accept_turn_down");
  const card = await t.show(id);
  const costs = token ? [usdc(300_000n), sol(2_055_000n)] : [sol(12_055_000n)];
  for (const text of [MESSAGES_WARNING, HOUSEKEEPING_WARNING, "0.000055 SOL per attempt", "no total cap", worker, buyer,
    task, new Date(deadline).toISOString(), "Refundable rent: 0.002 SOL", "Anyone can read", note,
    token ? "Together: 0.30 USDC and 0.002055 SOL" : "Together: 0.012055 SOL"]) expect(card.text).toContain(text);
  expect(card.text).not.toContain("Pay a different buyer");
  expect(JSON.parse(card.mark).costs).toEqual(costs);
  expect(rows()).toEqual([]);
  expect(t.send).not.toHaveBeenCalled();
  await expect(t.yes(id, card.mark)).resolves.toMatchObject({ data: { state: "done" } });
  await t.yes(id, card.mark);
  expect(t.send).toHaveBeenCalledExactlyOnceWith("jobs.confirmReview", {
    jobId, review: { action: "dispute", note, attachments: [], publicNote: true, quoteId: t.q.id },
  });
  expect(t.keeper.journal.get(job)?.dispute).toEqual({ until: t.view.reviewEndsAt, bond: token ? usdc(300_000n) : sol(10_000_000n) });
  expect(t.asks.get(sibling)?.state).toBe("gone");
  expect(rows()).toEqual([{ ask: id, quote: t.q.id, at: start, costs }]);
});

it("allows a rotating simulation ID only with unchanged waiver terms and sends the current one once", async () => {
  const t = sample(), other = t.open(), id = t.open("accept_turn_down");
  const first = await t.show(id);
  expect(first.text).toContain(HOUSEKEEPING_WARNING);
  expect(first.text).toContain("give up the right to dispute permanently");
  expect(first.text).toContain("Together: 0.0000053 SOL");
  expect(first.text).not.toContain(note);
  t.waiver.feeLamports = "5100";
  const changed = (await t.yes(id, first.mark)).card!;
  expect(changed.text).toContain("0.0000051 SOL");
  expect(t.send).not.toHaveBeenCalled();
  await t.yes(id, changed.mark);
  await t.yes(id, changed.mark);
  expect(t.send).toHaveBeenCalledExactlyOnceWith("jobs.acceptTurnDown", { jobId, id: "waive_000000000003", waiveDispute: true });
  expect(rows()).toEqual([{ ask: id, quote: "waive_000000000003", at: start, costs: [sol(5100n)] }]);
  expect(t.asks.get(other)?.state).toBe("gone");
  expect(t.keeper.journal.get(job)?.accepted).toBe(true);
});

it("a no does not waive, and neither routine nor automatic decisions may spend", async () => {
  const t = sample(), id = t.open();
  const card = await t.show(id);
  const answered = await t.chat.answer(t.ctx, { ask: id, answer: "no" }, call);
  expect(answered).toMatchObject({ data: { state: "declined" } });
  await t.yes(id, card.mark);
  const other = t.open("accept_turn_down");
  const question = await t.show(other);
  await expect(t.desk.approve(t.ctx, other, t.asks.get(other)!.quoteId!, "sample")).rejects.toMatchObject({ error: "off" });
  routineRuns(t.ctx, "background");
  await expect(t.yes(other, question.mark)).rejects.toMatchObject({ error: "off" });
  expect(t.keeper.journal.get(job)?.step).toBe("turned_down");
  expect(t.send).not.toHaveBeenCalled();
  expect(rows()).toEqual([]);
});

it("requires a fresh answer for changed evidence and a different claim at the same price", async () => {
  const t = sample(), id = t.open(), first = await t.show(id);
  t.keeper.journal.put({ ...t.keeper.journal.get(job)!, plea: "One line.\nAnother line." });
  const second = (await t.yes(id, first.mark)).card!;
  expect(second.text).toContain(JSON.stringify("One line.\nAnother line."));
  t.view.parties.claimGeneration = t.q.claimGeneration = "3";
  const third = (await t.yes(id, second.mark)).card!;
  expect(third.mark).not.toBe(second.mark);
  expect(t.send).not.toHaveBeenCalled();
  expect(rows()).toEqual([]);
});

it("checks again after display under the work lock, including the actual buyer and deadline", async () => {
  const t = sample(), id = t.open("accept_turn_down");
  const first = (await t.desk.quote(t.ctx, id)).quote!;
  t.view.parties.creatorWallet = t.waiver.buyer = "6".repeat(44);
  await expect(t.desk.approve(t.ctx, id, first.quoteId, "sample", { screen: first.question })).rejects.toMatchObject({ error: "off" });
  const next = (await t.desk.quote(t.ctx, id)).quote!;
  time = next.expiresAt;
  t.waiver.expiresAt = time + 60_000;
  await expect(t.desk.approve(t.ctx, id, next.quoteId, "sample", { screen: next.question })).resolves.toMatchObject({ changed: true });
  time = deadline;
  expect((await t.desk.quote(t.ctx, id)).quote).toBeNull();
  expect(t.send).not.toHaveBeenCalled();
  expect(rows()).toEqual([]);
});

it("keeps a lost waiver unresolved even after refund, blocking another yes", async () => {
  const t = sample(), id = t.open("accept_turn_down"), other = t.open();
  const card = await t.show(id);
  t.send.mockRejectedValueOnce(new Error("lost reply"));
  await expect(t.yes(id, card.mark)).resolves.toMatchObject({ data: { state: "unknown" } });
  await t.yes(id, card.mark);
  await expect(t.show(other)).rejects.toMatchObject({ error: "unknown_outcome" });
  t.view.status = "refunded";
  await t.desk.settle(t.ctx);
  expect(t.asks.get(id)?.state).toBe("unknown");
  expect(t.keeper.journal.get(job)?.accepted).toBeUndefined();
  expect(t.send).toHaveBeenCalledTimes(1);
  expect(rows()).toHaveLength(1);
});

it("requires matching dispute evidence after a lost reply and never sends from settle", async () => {
  const t = sample(), id = t.open(), card = await t.show(id);
  t.send.mockRejectedValueOnce(new WalletClientError("NETWORK", "no reply"));
  await t.yes(id, card.mark);
  await t.desk.settle(t.ctx);
  expect(t.asks.get(id)?.state).toBe("unknown");
  t.markDisputed();
  const hash = "b".repeat(64);
  t.record.publication = { action: "dispute", signature, confirmed: true, hashes: [hash], published: [hash], evidencePending: true };
  t.record.entries = [{ action: "dispute", signature, hash, note: "Different.", attachments: [] }];
  await t.desk.settle(t.ctx);
  delete t.record.publication.evidencePending;
  await t.desk.settle(t.ctx);
  expect(t.asks.get(id)?.state).toBe("unknown");
  t.record.entries = [{ action: "dispute", signature, hash, note, attachments: [] }];
  await t.desk.settle(t.ctx);
  expect(t.asks.get(id)?.state).toBe("done");
  expect(t.send).toHaveBeenCalledTimes(1);
  expect(rows()).toHaveLength(1);
});

it("reports a proven failed dispute without treating silence as proof or returning a possibly spent fee", async () => {
  const t = sample(), id = t.open(), card = await t.show(id);
  t.send.mockRejectedValueOnce(new WalletClientError("NOT_ENOUGH_MONEY", "A SOL fee may apply."));
  await t.yes(id, card.mark);
  expect(t.asks.get(id)?.state).toBe("unknown");
  t.record.publication = { action: "dispute", confirmed: false, hashes: [], notSent: true, review: { note, attachments: [] } };
  await t.desk.settle(t.ctx);
  expect(t.asks.get(id)?.state).toBe("failed");
  expect(rows()).toHaveLength(1);
});

it("refuses even a refundable bond that would overflow the rolling allowance", async () => {
  const t = sample(), id = t.open(), card = await t.show(id);
  reserveMoney(t.ctx.paths, { ask: "prior", quote: "prior", at: start, costs: [usdc(4_700_001n), sol(5000n)] });
  await expect(t.yes(id, card.mark)).rejects.toMatchObject({ error: "over_limit" });
  expect(t.send).not.toHaveBeenCalled();
  expect(rows()).toHaveLength(1);
});

it("only a pre-send price refusal releases the reservation and asks again", async () => {
  const t = sample(), id = t.open("accept_turn_down"), card = await t.show(id);
  t.send.mockRejectedValueOnce(new WalletClientError("PRICE_CHANGED", "Check the job again."));
  expect((await t.yes(id, card.mark)).card).toBeDefined();
  expect(rows()).toEqual([]);
  expect(t.send).toHaveBeenCalledTimes(1);
});

it("pins the exact method and body inside the reservation guard", async () => {
  const t = sample(), id = t.open(), { ask, quote } = await t.desk.quote(t.ctx, id);
  const review = { action: "dispute", note, attachments: [], publicNote: true, quoteId: t.q.id };
  const check = (params: unknown, method = "jobs.confirmReview") => checkDisputeCall(t.ctx, ask, quote!, method, params);
  expect(() => check({ jobId, review })).toThrow();
  t.asks.patch(id, { state: "approved" });
  check({ jobId, review });
  expect(() => check({ jobId, review }, "jobs.dispute")).toThrow();
  expect(() => check({ jobId, review }, "jobs.acceptTurnDown")).toThrow();
  expect(() => check({ jobId, review, recipient: worker })).toThrow();
  expect(() => check({ jobId: "another", review })).toThrow();
  for (const change of [{ action: "reject" }, { publicNote: false }, { note: "Different" }, { quoteId: "new" },
    { attachments: [{ uri: "extra" }] }, { files: [] }])
    expect(() => check({ jobId, review: { ...review, ...change } })).toThrow();
  expect(() => checkDisputeCall(t.ctx, { ...ask, kind: "changes" }, quote!, "jobs.confirmReview", { jobId, review })).toThrow();
  quote!.costs = [sol(5000n)];
  expect(() => check({ jobId, review })).toThrow();
  expect(rows()).toEqual([]);
});

it("cannot waive another job, omit the waiver, select a recipient or substitute another simulation", async () => {
  const t = sample(), id = t.open("accept_turn_down"), { ask, quote } = await t.desk.quote(t.ctx, id);
  t.asks.patch(id, { state: "approved" });
  const params = { jobId, id: quote!.quoteId, waiveDispute: true };
  const check = (change: object) => checkDisputeCall(t.ctx, ask, quote!, "jobs.acceptTurnDown", { ...params, ...change });
  check({});
  for (const change of [{ jobId: "other" }, { id: "another" }, { waiveDispute: false }, { buyer: worker }])
    expect(() => check(change)).toThrow();
  quote!.warning = MESSAGES_WARNING;
  expect(() => check({})).toThrow();
});

it.each([
  "agent", "network", "payer", "task", "job", "role", "worker", "generation", "delivery", "deadline",
  "unverified", "suspended", "round", "action", "public", "unavailable", "publication", "bond", "mint", "units",
  "rent", "fee", "priority", "total", "negative", "worker quote", "buyer quote", "waiver fee", "waiver time",
  "waiver task", "waiver deadline", "waiver job", "no waiver",
])("blocks missing or conflicting wallet facts (%s)", async problem => {
  const t = sample(), { q, view, waiver } = t;
  const id = t.open(problem.includes("waiver") || problem.includes("quote") ? "accept_turn_down" : "dispute");
  switch (problem) {
    case "agent": t.overview.agents[0].address = buyer; break;
    case "network": t.overview.network = "sandbox"; break;
    case "payer": q.payer = buyer; break;
    case "task": view.task = worker; break;
    case "job": view.id = "unrelated"; break;
    case "role": view.role = "buying"; break;
    case "worker": view.parties.workerWallet = buyer; break;
    case "generation": q.claimGeneration = "1"; break;
    case "delivery": q.deliveryHash = "c".repeat(64); break;
    case "deadline": q.reviewEndsAt++; break;
    case "unverified": view.result.verified = false; break;
    case "suspended": view.turnDown.providerSuspended = true; break;
    case "round": q.submissionCount++; break;
    case "action": q.actions = ["reject"]; break;
    case "public": t.record.notesPublic = false; break;
    case "unavailable": t.record.termsAvailable = false; break;
    case "publication": t.record.publication = { signature, confirmed: false, action: "dispute", hashes: [] }; break;
    case "bond": q.bond = cash(1, true); break;
    case "mint": q.bond.mint = worker; break;
    case "units": q.bond.units = "0"; break;
    case "rent": q.disputeRent = cash(2_000_000, true); break;
    case "fee": q.fee = cash(0); break;
    case "priority": q.maximumPriorityFee = cash(5000); break;
    case "total": q.disputeTotal = cash(2_055_001); break;
    case "negative": q.disputeRent = cash(-1); break;
    case "worker quote": waiver.worker = buyer; break;
    case "buyer quote": waiver.buyer = worker; break;
    case "waiver fee": waiver.feeLamports = "05555"; break;
    case "waiver time": waiver.expiresAt = now(); break;
    case "waiver task": waiver.task = buyer; break;
    case "waiver deadline": waiver.deadline += 1000; break;
    case "waiver job": waiver.jobId = "other"; break;
    case "no waiver": t.overview.capabilities.pop(); break;
  }
  await expect(t.show(id)).rejects.toMatchObject({ error: "off" });
  expect(t.send).not.toHaveBeenCalled();
  expect(rows()).toEqual([]);
});

it("returns the full public evidence, amounts and guidance when a person asks to see it again without cards", async () => {
  const t = sample(), ask = t.open();
  const evidence = 'The first line. ' + '"'.repeat(1_955) + " The very last line.";
  t.keeper.journal.put({ ...t.keeper.journal.get(job)!, plea: evidence });
  t.ctx.chat!.answer = (input, call) => t.chat.answer(t.ctx, input, call);
  const out = await runTool(marketAnswer, t.ctx, { ask, answer: "show" }, { ...call, cards: undefined });
  if (!out.ok) throw new Error(out.error);
  expect(out.text).toContain(JSON.stringify(evidence));
  expect(out.text).toContain("Together: 0.30 USDC and 0.002055 SOL");
  expect(out.text).toContain("Show the entire public note");
  expect(t.send).not.toHaveBeenCalled();
});

it.each(["deliver", "give_back"])("asks after an explicit %s in the same chat and protects evidence through a missing reply", async action => {
  const t = sample();
  t.keeper.journal.put({ ...t.keeper.journal.get(job)!, givenAt: now(), seenAt: now(), session: call.session, plea: null });
  const invoke = (what: string, text?: string) => work.tools[0]!.run(t.ctx, { action: what, job, text }, call);
  await invoke(action, action === "deliver" ? note : undefined);
  const ask = t.asks.find(action === "deliver" ? "dispute" : "accept_turn_down", task)!;
  expect(ask.state).toBe("open");
  const desk = askDesk([work], t.asks, async () => t.send);
  const quote = (await desk.quote(t.ctx, ask.id)).quote!;
  expect(quote.text).toBe(action === "deliver" ? note : undefined);
  expect(quote.warning).toContain(MESSAGES_WARNING);
  t.asks.patch(ask.id, { state: "unknown" });
  await expect(invoke("deliver", "Different evidence")).rejects.toMatchObject({ error: "unknown_outcome" });
  await expect(invoke("give_back")).rejects.toMatchObject({ error: "unknown_outcome" });
  expect(t.send).not.toHaveBeenCalled();
  expect(rows()).toEqual([]);
});

it("never opens an early decision when a wallet advertises it but the job cannot do it", async () => {
  const t = sample();
  const normal = t.read.getMockImplementation()!;
  t.read.mockImplementation((method, params) => method === "jobs.turnDownQuote" ? Promise.resolve(null as never) : normal(method, params));
  const result = await work.tools[0]!.run(t.ctx, { action: "give_back", job }, call);
  expect(result).toMatchObject({ ok: true, text: expect.stringContaining("Without a dispute") });
  expect(t.asks.list()).toEqual([]);
  expect(t.send).not.toHaveBeenCalled();
});

it.each(["ten minutes", "new wallet service"])("ends an unpublished dispute after %s and requires a fresh decision", async cause => {
  const t = sample(), id = t.open(), card = await t.show(id);
  t.send.mockRejectedValueOnce(new WalletClientError("NETWORK", "no reply"));
  await t.yes(id, card.mark);
  const initial = rows()[0];
  time += cause === "ten minutes" ? 599_999 : 1_000;
  await t.desk.settle(t.ctx);
  expect(t.asks.get(id)?.state).toBe("unknown");
  if (cause !== "ten minutes") {
    events.add("closed", { type: "run", what: "wallet_down" });
    events.add("fresh", { type: "run", what: "wallet_up" });
  }
  time++;
  await t.desk.settle(t.ctx);
  expect(t.asks.get(id)).toMatchObject({ state: "failed", outcome: "The dispute was not sent." });
  expect(rows()[0]).toMatchObject({ ask: id, costs: initial.costs, at: initial.at });
  const next = t.open();
  expect(next).not.toBe(id);
  const second = await t.show(next);
  expect(t.send).toHaveBeenCalledTimes(1);
  await t.yes(next, second.mark);
  expect(t.send).toHaveBeenCalledTimes(2);
  expect(t.asks.get(next)?.state).toBe("done");
  expect(rows()).toHaveLength(2);
});

it.each(["entry", "pending", "late publication", "more history"])("keeps the decision uncertain with %s even after ten minutes", async cause => {
  const t = sample(), id = t.open(), card = await t.show(id);
  t.send.mockRejectedValueOnce(new WalletClientError("NETWORK", "no reply"));
  await t.yes(id, card.mark);
  if (cause === "entry") t.record.entries = [{ action: "dispute" }];
  if (cause === "pending") t.record.publication = { action: "dispute", confirmed: false, hashes: [] };
  if (cause === "late publication") {
    const normal = t.read.getMockImplementation()!;
    let reads = 0;
    t.read.mockImplementation((method, params) => {
      if (method === "jobs.reviewRecord" && ++reads === 2)
        t.record.publication = { action: "dispute", confirmed: false, hashes: [] };
      return normal(method, params);
    });
  }
  if (cause === "more history") Object.assign(t.record, { continuation: "more" });
  time += 601_000;
  await t.desk.settle(t.ctx);
  expect(t.asks.get(id)?.state).toBe("unknown");
  expect(t.open()).toBe(id);
  expect(rows()[0].quote).toBe(t.q.id);
  expect(t.send).toHaveBeenCalledTimes(1);
});
