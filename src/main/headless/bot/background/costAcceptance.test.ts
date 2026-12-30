/** Real chat, order tracking and home ledger. All wallet replies are local examples. */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import type { HistoryRow } from "../../../../vendor/agenc-wallet/money-operations.js";
import { deskOf, forgetDesks, module as buy } from "../buy/module.js";
import type { Amount, BotContext, ToolCall } from "../contract.js";
import { sol, sum, usdc } from "../money.js";
import { MESSAGES_WARNING } from "../money-policy.js";
import { chatAsks, wallet } from "../owner/chat.js";
import { movesOf } from "../owner/history.js";
import { routineRuns } from "../routine.js";
import { openAsks } from "../store/asks.js";
import { openEvents } from "../store/events.js";
import { openNotices } from "../store/notices.js";
import { askDesk } from "./asks.js";
import { openChat } from "./chat.js";
import { moneyReady, walletCall } from "./money.js";

const DAY = 86_400_000, start = Date.UTC(2026, 11, 20, 23, 50);
const money = (units: number) => ({ lamports: String(units), usdCents: null });
const tokens = (units: number) => ({ ...money(units), units: String(units), mint: USDC_MINT, decimals: 6 });
const request = "List three coastal towns in France.";
let home: string, time: number;
const now = () => time;
const stores: { close(): void }[] = [];
function close() {
  for (const store of stores.splice(0)) store.close();
  forgetDesks();
}
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "cost-acceptance-"));
  time = start;
});
afterEach(() => {
  close();
  rmSync(home, { recursive: true, force: true });
});
function enable() {
  mkdirSync(join(home, "messages"), { mode: 0o700 });
  writeFileSync(join(home, "messages", "restricted"), "1", { mode: 0o600 });
}
function reserved(): Amount[] {
  const file = join(home, "money-reservations.json");
  if (!existsSync(file)) return [];
  const { entries } = JSON.parse(readFileSync(file, "utf8")) as { entries: { costs: Amount[] }[] };
  return sum(entries.flatMap(row => row.costs));
}

function sample() {
  const paths = { home, asks: join(home, "asks.json") } as BotContext["paths"];
  const job = { id: "job_1", role: "buying", kind: "request", status: "needs_approval", title: "Coastal towns",
    price: tokens(5_000_000), request, acceptance: [], createdAt: start, canAskChanges: true,
    autoApproveAt: start + DAY, requiredFileNotice: "", terms: { deadline: start / 1000 + 7 * 86400, reviewWindowSecs: 86400 } };
  const approval = { id: "quote_1", jobId: job.id, terms: job.terms, request, price: job.price, fromMain: money(0),
    deposits: money(10_000_000), total: money(10_000_000), fees: money(1_030_000),
    refundableDeposit: money(8_970_000), networkFees: money(30_000), expiresAt: start + 600_000 };
  const text = "Brest, Nice, La Rochelle.";
  const result = { text, verified: true, hash: createHash("sha256").update(text).digest("hex"), files: [], textTruncated: false };
  const rows: HistoryRow[] = [];
  let serial = 0;
  const read = vi.fn(async (method: string, params: unknown) => {
    switch (method) {
      case "overview": return { agents: [{ id: "buyer", balanceKnown: true, balance: money(100_000_000),
        usdcBalance: tokens(20_000_000), earn: { offers: [] } }] };
      case "wallet.pendingTransfers": return [];
      case "market.post":
      case "jobs.callOutcome": return { job, approval };
      case "jobs.list": return { jobs: [job] };
      case "jobs.get": return { job };
      case "jobs.delivery": return { result };
      case "jobs.reviewRecord": return { quote: { id: "review", deliveryHash: result.hash, claim: "claim",
        claimGeneration: "1", submissionCount: 1, canPay: true, fee: money(5_000), actions: ["change", "reject"],
        reviewEndsAt: job.autoApproveAt, missing: {} } };
      case "wallet.moneyHistory": return { rows, next: null };
      case "wallet.transferQuote": {
        const { amount, to, asset } = params as { amount: { lamports?: string; units?: string }; to: string; asset: string };
        const units = Number(amount.lamports ?? amount.units);
        return { id: "send-" + ++serial, asset, payer: "buyer", recipient: to, expiresAt: time + 60_000,
          credit: asset === "SOL" ? money(units) : tokens(units), fee: money(5_000), rent: money(0),
          maximumDebit: money(5_000 + (asset === "SOL" ? units : 0)), retained: money(0), retainedSol: money(0) };
      }
      default: throw new Error("Unexpected read " + method);
    }
  });
  const reader = { call: (method: string, params: unknown) => walletCall(paths, method, params, () => read(method, params)) };
  const sent = vi.fn(async (method: string, _params: unknown) => {
    if (method === "wallet.confirmTransfer") return { state: "confirmed", id: "send-" + serial, signature: "transfer-" + serial } as never;
    job.status = method === "jobs.approve" ? "paid" : "waiting";
    return { job } as never;
  });
  function open() {
    const asks = openAsks(paths.asks, undefined, now);
    const events = openEvents(join(home, "events"), now), notices = openNotices(join(home, "notices"), [], now);
    stores.push(events, notices);
    const signal = new AbortController().signal;
    const ctx = { paths, agentId: "buyer", bot: "buyer", reader, wallet: reader, events, notices, asks, now, signal,
      chat: { run: vi.fn() }, strange: () => false, log: vi.fn(), onWallet: () => () => {},
      limits: async () => ({ state: "off", limits: null }), alone: (_key: string, work: () => unknown) => work() } as unknown as BotContext;
    const desk = askDesk([buy, { name: "fixture", asks: chatAsks, tools: [] }], asks, async () => sent);
    const chat = openChat({ desk, now, secret: async () => "fixture", file: join(home, "told"), alone: work => work() });
    const call = (session = "1111111111111111"): ToolCall => ({ session, call: "call-" + ++serial, signal });
    const answer = (ask: string, word: "show" | "yes" | "no", session?: string) =>
      chat.answer(ctx, { ask, answer: word }, call(session));
    const send = async (asset: string, amount: string) => {
      const proposed = await wallet.run(ctx, { action: "send", asset, amount, to: "B".repeat(44) }, call());
      const id = String(proposed.data!.ask);
      await answer(id, "show");
      time += 10_000;
      return answer(id, "yes");
    };
    return { ctx, asks, call, answer, send };
  }
  return { open, sent, read, job, rows };
}

it("persists a chat question, reserves the post once and asks separately when the scheduled look finds delivery", async () => {
  enable();
  const t = sample(), first = t.open();
  const proposal = await buy.tools[0]!.run(first.ctx, { action: "post", request, reward_usdc: "5.00" }, first.call());
  expect(t.read).toHaveBeenCalledWith("market.post", expect.objectContaining({ askOwner: true }));
  const id = String(proposal.data!.ask);
  const question = await first.answer(id, "show");
  expect(question.ok && question.text).toContain(MESSAGES_WARNING);
  expect(question.data?.figures).toMatchObject({ together: "5.00 USDC and up to 0.01 SOL" });
  expect(reserved()).toEqual([]);
  close();
  time += 10_000;
  const next = t.open();
  await next.answer(id, "yes", "other");
  expect(t.sent).not.toHaveBeenCalled();
  await next.answer(id, "yes");
  expect(t.sent).toHaveBeenCalledWith("approvals.decide", { approvalId: "quote_1", approve: true });
  expect(reserved()).toEqual([usdc(5_000_000n), sol(10_000_000n)]);
  time += 3_600_000;
  t.job.status = "delivered";
  t.job.autoApproveAt = time + 10 * 60_000;
  await buy.tick!(next.ctx);
  const pay = next.asks.list("open").find(a => a.kind === "pay")!;
  const review = await next.answer(pay.id, "show");
  expect(review.data?.figures).toMatchObject({ together: "5.00 USDC and up to 0.000005 SOL" });
  routineRuns(next.ctx, "scheduled");
  time += 10_000;
  await expect(next.answer(pay.id, "yes")).rejects.toThrow(/routine/);
  expect(t.sent).toHaveBeenCalledTimes(1);
  time += 90_000;
  await next.answer(pay.id, "yes");
  expect(t.sent).toHaveBeenCalledWith("jobs.approve", expect.objectContaining({ jobId: t.job.id }));
  expect(reserved()).toEqual([usdc(5_000_000n), sol(10_005_000n)]);
  await expect(next.send("USDC", "1.00")).rejects.toMatchObject({ error: "over_limit" });
  expect(t.sent).toHaveBeenCalledTimes(2);
});

it("retains the SOL maximum through midnight and restart, releasing it exactly 24 hours after approval", async () => {
  enable();
  const t = sample();
  await t.open().send("SOL", "0.044995");
  expect(reserved()).toEqual([sol(45_000_000n)]);
  close();
  const next = t.open();
  time = start + DAY - 1;
  await expect(next.send("SOL", "0.001")).rejects.toMatchObject({ error: "over_limit" });
  expect(t.sent).toHaveBeenCalledTimes(1);
  time++;
  await next.answer(next.asks.find("send", "SOL")!.id, "yes");
  expect(t.sent).toHaveBeenCalledTimes(2);
  expect(reserved()).toEqual([sol(1_005_000n)]);
});

it("tracks an older funded job and distinguishes its automatic change fee from the price still held", async () => {
  const t = sample(), before = t.open();
  t.job.status = "working";
  t.job.createdAt = start - DAY;
  t.job.request = "List three coastal towns in France in towns.csv.";
  await expect(moneyReady(before.ctx)).resolves.toEqual({ ready: true });
  enable();
  await buy.start!(before.ctx);
  const order = deskOf(before.ctx).book.open()[0]!;
  expect(order.state).toBe("taken");
  time += 3_600_000;
  t.job.status = "changes_requested";
  t.job.requiredFileNotice = "Asked for changes: towns.csv is missing.";
  t.rows.push({ kind: "job update", signature: "change", jobId: t.job.id, account: "buyer", at: time,
    failed: false, delta: "-5000", payerFee: "5000", externalSender: null });
  await buy.tick!(before.ctx);
  const updated = deskOf(before.ctx).order(order.id);
  expect(updated.state).toBe("changes");
  expect(deskOf(before.ctx).say(updated)).toContain("5.00 USDC stays held");
  expect(deskOf(before.ctx).say(updated)).toContain("The worker was not paid. Network fees may apply.");
  const history = await before.ctx.reader.call("wallet.moneyHistory", { account: "buyer", kept: true, limit: 100 });
  expect(movesOf(history.rows[0]!, "buyer")).toEqual([{ what: "network", asset: "SOL", units: -5_000n }]);
  expect(t.sent).not.toHaveBeenCalled();
  // Characterize the separate records at this pin. The wallet fee has no chat ask.
  expect(reserved()).toEqual([]);
  expect(before.ctx.log).not.toHaveBeenCalled();
  // Current discrepancy: the full new-spending allowance is still available after the automatic fee.
  await before.send("SOL", "0.044995");
  expect(t.sent).toHaveBeenCalledTimes(1);
  expect(reserved()).toEqual([sol(45_000_000n)]);
});
