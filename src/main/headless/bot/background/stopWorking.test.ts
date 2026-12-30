/** Characterize the Grok stop question with sample replies. No wallet service or chain. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WalletClientError } from "../../../../vendor/agenc-wallet/socket-client.js";
import type { BotContext, ToolCall } from "../contract.js";
import { sol } from "../money.js";
import { reserveMoney, withMoneyLock } from "../money-policy.js";
import { answer, chatAsks, wallet } from "../owner/chat.js";
import { movesOf } from "../owner/history.js";
import { routineRuns } from "../routine.js";
import { MOST_FEE } from "../sell/figures.js";
import { openAsks } from "../store/asks.js";
import { openEvents } from "../store/events.js";
import { decideInChat } from "../words.js";
import { askDesk } from "./asks.js";
import { openChat, SOON_MS } from "./chat.js";
import { requireSupported, walletCall } from "./money.js";

let home: string, time: number, events: ReturnType<typeof openEvents>;
const now = () => time;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "stop-working-"));
  time = 1_800_000_000_000;
  events = openEvents(join(home, "events"), now);
  decideInChat(true, "sample-bot");
});
afterEach(() => {
  decideInChat(false);
  events.close();
  rmSync(home, { recursive: true, force: true });
});

function sample() {
  const book = openAsks(join(home, "asks"), undefined, now);
  const call: ToolCall = { call: "request", session: "1111111111111111", signal: new AbortController().signal };
  const earn = {
    enabled: false, retired: false, retire: { refusal: null }, setAside: { lamports: "10000000", usdCents: null },
    offers: [] as { id: string; listing: string; wanted: boolean; status: string }[],
  };
  const agent = { id: "worker", address: "sample-bot", balanceKnown: true, balance: { lamports: "2000000", usdCents: null }, earn };
  const changes: string[] = [];
  const read = async (method: string, params: unknown) => {
    if (method === "overview") return { agents: [agent], offline: false };
    if (method === "wallet.pendingTransfers") return [];
    if (method === "earn.set") expect(params).toEqual({ agentId: agent.id, enabled: false });
    else if (method !== "limits.off") throw new Error(method);
    changes.push(method);
    return agent;
  };
  const run = vi.fn(async (method: string, _params: unknown) => {
    changes.push(method);
    earn.retired = true;
    return agent as never;
  });
  const desk = askDesk([{ name: "owner", tools: [], asks: chatAsks }], book, async () => run);
  const chat = openChat({ desk, now, secret: async () => "sample", alone: task => task() });
  const status = { jobs: [] as string[], orders: [] as string[] };
  const ctx = { paths: { home }, now, events, asks: book, agentId: agent.id, bot: agent.address,
    reader: { call: read }, status: async () => status, limits: async () => ({}),
    chat: { answer: (input: Parameters<typeof chat.answer>[1], from: ToolCall) => chat.answer(ctx, input, from) },
  } as unknown as BotContext;
  const request = () => wallet.run(ctx, { action: "stop_working" }, call);
  const show = async () => chat.follow(ctx, await request(), call, performance.now() + 5_000, request);
  const reply = (ask: string, word = "yes") => {
    time += SOON_MS + 1;
    return answer.run(ctx, { ask, answer: word }, { ...call, call: "reply" });
  };
  return { ctx, book, desk, earn, status, changes, run, show, reply };
}

it("blocks a new stop and a previously shown stop once Messages applies to the home", async () => {
  const t = sample();
  const id = String((await t.show()).data?.ask);
  mkdirSync(join(home, "messages"));
  writeFileSync(join(home, "messages", "restricted"), "");
  await expect(t.show()).rejects.toMatchObject({ error: "off", message: expect.stringContaining("cannot reclaim the worker registration deposit") });
  await expect(t.reply(id)).rejects.toMatchObject({ error: "off" });
  await expect(t.desk.quote(t.ctx, id)).rejects.toMatchObject({ error: "off" });
  expect(() => requireSupported("retire_service")).not.toThrow();
  for (const [method, params] of [["earn.set", { agentId: "worker", enabled: false }], ["agents.retire", { agentId: "worker" }]] as const) {
    await expect(walletCall(t.ctx.paths, method, params, () => t.run(method, params)))
      .rejects.toMatchObject({ error: "off" });
  }
  expect(t.changes).toEqual([]);
});

it("asks separately in ordinary chat and sends one agent RPC even on a duplicate reply", async () => {
  const t = sample();
  const question = await t.show(), id = String(question.data?.ask);
  expect(question.data).toMatchObject({ state: "asked", figures: {
    "Comes back": expect.stringContaining("0.01 SOL"), together: "less than 0.001 SOL", most: "at most 0.0011 SOL",
  } });
  expect(t.changes).toEqual([]);
  await expect(t.reply(id)).resolves.toMatchObject({ data: { state: "done" } });
  await expect(t.reply(id)).resolves.toMatchObject({ data: { state: "done" } });
  expect(t.run).toHaveBeenCalledExactlyOnceWith("agents.retire", { agentId: "worker" });
  expect(t.changes).toEqual(["earn.set", "agents.retire", "limits.off"]);
});

it("quotes the same figures for zero and nine paused listings, even though wallet batching differs", async () => {
  const t = sample();
  const id = String((await t.show()).data?.ask);
  const before = (await t.desk.quote(t.ctx, id)).quote;
  expect(before).toMatchObject({ paidBy: "bot", costs: [sol(1_000_000n)] });
  t.earn.offers = Array.from({ length: 9 }, (_, i) => ({ id: "offer-" + i, listing: "listing-" + i, wanted: false, status: "paused" }));
  expect((await t.desk.quote(t.ctx, id)).quote).toEqual(before);
  await expect(t.reply(id, "no")).resolves.toMatchObject({ data: { state: "declined" } });
  expect(t.changes).toEqual([]);
});

it("refuses a routine reply and checks again for open orders before acting", async () => {
  const t = sample();
  const id = String((await t.show()).data?.ask);
  routineRuns(t.ctx, "1111111111111111");
  await expect(t.reply(id)).rejects.toThrow(/routine/);
  time += 60_000;
  t.status.orders.push("order");
  await expect(t.reply(id)).resolves.toMatchObject({ error: "gone", message: expect.stringContaining("1 order") });
  expect(t.changes).toEqual([]);
});

it("warns about possible fees if a waiting hire prevents retirement after pausing listings", async () => {
  const t = sample();
  const id = String((await t.show()).data?.ask);
  t.run.mockRejectedValueOnce(new WalletClientError("NOT_ALLOWED", "Someone hired Bot and is waiting for the work. Switch on Earns until it is done and paid, then switch it off and try again."));
  const result = await t.reply(id);
  expect(result).toMatchObject({ error: "failed", message: expect.stringContaining("Network fees may still apply") });
  if (!result.ok) expect(result.message).not.toContain("Nothing was sent");
  await t.reply(id);
  expect(t.run).toHaveBeenCalledTimes(1);
});

it("does not promise a fee-free failure when the reply was lost", async () => {
  const t = sample();
  const id = String((await t.show()).data?.ask);
  t.run.mockRejectedValueOnce(new Error("sample lost reply"));
  await expect(t.reply(id)).resolves.toMatchObject({ data: { state: "unknown" } });
  await t.desk.settle(t.ctx);
  expect(t.book.get(id)).toMatchObject({ state: "failed", outcome: expect.stringContaining("Network fees may still apply") });
  expect(t.book.get(id)?.outcome).not.toContain("Nothing was lost");
  expect(t.run).toHaveBeenCalledTimes(1);
});

it("keeps a fee visible in the budget even when the sample balance rose", async () => {
  // A single hypothetical refund of 0.01 SOL. This exercises the ledger directly,
  // since restricted homes have no stop method that could reserve the fee.
  const row = { account: "sample-bot", signature: "sample-return", kind: "other" as const, failed: false,
    at: now(), delta: "9945000", payerFee: "55000", externalSender: null };
  expect(movesOf(row, row.account)).toEqual([{ asset: "SOL", what: "unknown", units: 9_945_000n }]);
  expect(BigInt(row.delta) + BigInt(row.payerFee)).toBe(10_000_000n);
  expect(BigInt(row.payerFee)).toBe(MOST_FEE);
  const hold = (id: string, units: bigint) => withMoneyLock({ home }, () =>
    reserveMoney({ home }, { ask: id, quote: "quote-" + id, at: now(), costs: [sol(units)] }, "finish"));
  await hold("prior", 49_945_000n);
  await expect(hold("over", MOST_FEE + 1n)).rejects.toMatchObject({ error: "over_limit" });
  await hold("one-fee", MOST_FEE);
  await expect(hold("extra", 1n)).rejects.toMatchObject({ error: "over_limit" });
});
