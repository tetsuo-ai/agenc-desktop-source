/** Sample wallet answers only. Reopen the real journal and ask book across a lost reply. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReviewEntry, ReviewQuote, ReviewRecord } from "../../../../vendor/agenc-wallet/reviews.js";
import { WalletClientError } from "../../../../vendor/agenc-wallet/socket-client.js";
import type { Money } from "../../../../vendor/agenc-wallet/types.js";
import { DAY } from "../allowance.js";
import { askDesk } from "../background/asks.js";
import type { BotContext } from "../contract.js";
import { shortId } from "../ids.js";
import { openAsks } from "../store/asks.js";
import { workAsks } from "./asks.js";
import { Keeper } from "./keeper.js";

const start = 1_800_000_000_000, until = start + 3_600_000;
const task = "2".repeat(44), worker = "3".repeat(44), buyer = "4".repeat(44), registration = "5".repeat(44);
const agentId = "sample", jobId = `earn_${agentId}_${task}`, job = shortId("job", task);
const hash = "b".repeat(64), signature = "2".repeat(88), note = "Please compare the original two lines.";
const cash = (n: number): Money => ({ mint: null, decimals: 9, units: String(n), lamports: String(n), usdCents: null });
let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "dispute-recovery-"));
  mkdirSync(join(home, "messages"));
  writeFileSync(join(home, "messages", "restricted"), "1");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
const contents = (name: string) => readFileSync(join(home, name), "utf8");

async function interrupted(code: "NETWORK" | "NOT_ENOUGH_MONEY" = "NETWORK") {
  let time = start;
  const now = () => time;
  const bond = cash(10_000_000);
  const q: ReviewQuote = { id: "a".repeat(64), actions: ["dispute"], fee: cash(55_000), maximumPriorityFee: cash(50_000),
    rejectionTotal: cash(55_000), rejectionRent: cash(0), disputeTotal: cash(12_055_000), disputeRent: cash(2_000_000),
    bond, payer: worker, canPay: false, submissionCount: 1, claimGeneration: "2", deliveryHash: "d".repeat(64),
    reviewEndsAt: until, reviewWindowSeconds: 3600, estimatedResubmitBy: null };
  const record: ReviewRecord = { quote: q, draft: null, notesPublic: true, termsAvailable: true, entries: [],
    historyAvailable: true, resubmitBy: null };
  const view = { id: jobId, task, agentId, role: "working", status: "in_review", price: cash(90_000_000),
    parties: { creatorWallet: buyer, workerWallet: worker, workerRegistration: registration, claimGeneration: "2", claimedAt: start - 60_000 },
    turnDown: { disputable: true, disputed: false, disputeEndsAt: until, providerSuspended: false, ifNobodyActs: "buyer_refunded", bond },
    reviewEndsAt: until, canDispute: true, result: { hash: q.deliveryHash, verified: true } };
  const read = vi.fn(async (method: string, params: unknown) => {
    if (method === "overview") return { network: "mainnet", agents: [{ id: agentId, address: worker }],
      capabilities: ["delivery-review-v4", "worker-waiver-v1"] };
    expect(params).toMatchObject({ jobId });
    if (method === "jobs.reviewRecord") return record;
    if (method === "jobs.get") return { job: view };
    if (method === "jobs.turnDownQuote") return { id: "waive_000000000001", task, jobId, worker, buyer, deadline: until,
      feeLamports: "5300", expiresAt: time + 60_000 };
    throw new Error("Unexpected read");
  });
  const send = vi.fn(async () => { throw new WalletClientError(code, "sample reply"); });
  const restart = () => {
    const asks = openAsks(join(home, "asks"), undefined, now);
    const paths = { home, jobs: join(home, "jobs"), events: join(home, "events") };
    const ctx = { paths, now, agentId, bot: worker, network: "mainnet", asks, reader: { call: read }, chat: {},
      events: { has: () => false, last: () => [] }, alone: (_key: string, work: () => unknown) => work() } as unknown as BotContext;
    const keeper = new Keeper(ctx);
    const desk = askDesk([{ name: "work", tools: [], asks: workAsks(() => keeper) }], asks, async () => send);
    const open = (kind: "dispute" | "accept_turn_down") => asks.open({ kind, by: "owner", subject: task,
      data: { task, job }, title: kind, reason: "", until }).id;
    return { asks, ctx, keeper, desk, open, settle: () => desk.settle(ctx) };
  };
  const first = restart();
  first.keeper.journal.put({ ...first.keeper.fresh(first.ctx, task, "One job", "open", "owner"),
    step: "turned_down", reviewSecs: 3600, plea: note, final: true });
  const id = first.open("dispute"), waiver = first.open("accept_turn_down");
  const { quote } = await first.desk.quote(first.ctx, id);
  const { ask } = await first.desk.approve(first.ctx, id, quote!.quoteId, "sample", { screen: quote!.question });
  expect(ask.state).toBe("unknown");
  const ended = () => {
    time += 4 * DAY;
    record.quote = null;
    first.keeper.journal.put({ ...first.keeper.journal.get(job)!, step: "ended", endedAt: time, outcome: "Paid.", plea: null });
  };
  const receipt: ReviewEntry = { action: "dispute", signature, hash, note, attachments: [], at: start, deadline: start + 3 * DAY,
    evidenceVerified: true, fee: cash(5_000), rent: q.disputeRent, bond };
  read.mockClear();
  return { restart, id, waiver, record, read, send, receipt, ended, ask };
}

it("recovers only the approved filing after a ruling, without opening the job or reviving its bond", async () => {
  const t = await interrupted();
  t.ended();
  const r = t.restart(), before = contents("work.json"), ledger = contents("money-reservations.json");
  expect(before + contents("asks") + ledger).not.toContain(note);
  await r.settle();
  expect(r.asks.get(t.id)?.state).toBe("unknown");
  t.record.publication = { action: "dispute", confirmed: true, signature, hashes: [hash], published: [hash] };
  for (const mismatch of [{ note: "Different." }, { hash: "c".repeat(64) }, { signature: "3".repeat(88) },
    { evidenceVerified: false }, { bond: cash(1) }, { rent: null }, { fee: cash(55_001) }, { at: until + 1000 },
    { appliedDelivery: { deliveryHash: "f".repeat(64), submissionCount: 1 } }]) {
    t.record.entries = [{ ...t.receipt, ...mismatch }];
    await r.settle();
    expect(r.asks.get(t.id)?.state).toBe("unknown");
  }
  t.record.entries = [t.receipt];
  await r.settle();
  await r.settle();
  expect(r.asks.get(t.id)).toMatchObject({ state: "done", fingerprint: t.ask.fingerprint });
  expect(r.asks.get(t.waiver)?.state).toBe("gone");
  expect(contents("work.json")).toBe(before);
  expect(contents("money-reservations.json")).toBe(ledger);
  expect(t.read.mock.calls.every(([method]) => method === "jobs.reviewRecord")).toBe(true);
  expect(t.send).toHaveBeenCalledTimes(1);
});

it.each([false, true])("holds ambiguous funds, then explains the original reservation after proof (requote %s)", async changed => {
  const t = await interrupted("NOT_ENOUGH_MONEY"), r = t.restart();
  expect(t.ask.outcome).toMatch(/insufficient funds.*network fee.*24-hour/);
  await r.settle();
  expect(r.asks.get(t.id)?.state).toBe("unknown");
  await expect(r.desk.quote(r.ctx, t.waiver)).rejects.toMatchObject({ error: "unknown_outcome" });
  if (changed) t.record.quote!.id = "f".repeat(64);
  t.record.publication = { action: "dispute", confirmed: false, notSent: true, hashes: [], review: { note, attachments: [] } };
  await r.settle();
  expect(r.asks.get(t.id)).toMatchObject({ state: "failed", outcome: expect.stringContaining("24 hours") });
  const next = r.open("dispute");
  if (!changed) await expect(r.desk.quote(r.ctx, next)).rejects.toThrow("24 hours");
  else expect((await r.desk.quote(r.ctx, next)).quote?.quoteId).toBe(t.record.quote!.id);
  expect((await r.desk.quote(r.ctx, t.waiver)).quote?.quoteId).toMatch(/^waive_/);
  const no = await r.desk.decline(r.ctx, t.waiver);
  expect(no.outcome).toMatch(/does not waive.*buyer gets the price back/);
  expect(r.keeper.journal.get(job)?.accepted).toBeUndefined();
  expect(r.asks.get(next)?.state).toBe("open");
  expect(JSON.parse(contents("money-reservations.json")).entries).toHaveLength(1);
  expect(t.send).toHaveBeenCalledTimes(1);
});

it("remembers a pending signature across restarts and refuses a different receipt for the same words", async () => {
  const t = await interrupted();
  t.record.quote = null;
  t.record.publication = { action: "dispute", confirmed: false, signature, hashes: [] };
  await t.restart().settle();
  const r = t.restart(), other = "3".repeat(88);
  t.record.publication = { action: "dispute", confirmed: true, signature: other, hashes: [hash], published: [hash] };
  t.record.entries = [{ ...t.receipt, signature: other }];
  await r.settle();
  expect(r.asks.get(t.id)?.state).toBe("unknown");
  t.record.publication.signature = signature;
  t.record.entries = [t.receipt];
  await r.settle();
  expect(r.asks.get(t.id)?.state).toBe("done");
  expect(t.send).toHaveBeenCalledTimes(1);
});
