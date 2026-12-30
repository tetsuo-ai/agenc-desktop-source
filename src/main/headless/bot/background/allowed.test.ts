/** What the bot may do alone, decided in the chat. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Ask, AskHandler, BotContext, LimitsInput } from "../contract.js";
import { module as owner } from "../owner/module.js";
import { stopBots } from "../testing/bot.js";
import { chatWith, newBot, wordsOf } from "../testing/chat.js";
import { eventually, startWorld, worldMissing, type World } from "../testing/world.js";
import { decideInChat } from "../words.js";

let world: World;
afterEach(async () => { await stopBots(); await world?.close(); decideInChat(false); }, 40_000);

describe.skipIf(worldMissing)("limits from the chat", { timeout: 180_000 }, () => {
  it("change only in the figure that the person named, only with a yes, and off is free at any time", async () => {
    world = await startWorld();
    const buyer = await world.party("buyer", { sol: 3, usdc: 50 });
    await buyer.owner.call("agents.setBudget", { agentId: buyer.agentId, perDayCents: 10_000 });
    const { bot, talk, yes, no } = await newBot(world, { sol: 0.2, usdc: 5 });
    const limits = (args: Record<string, unknown> = {}) => talk("market_wallet", { action: "limits", ...args });
    const held = async () => { const { id: _, setAt: __, ...rest } = (await bot.ctx.limits()).limits!; return rest; };
    const first = await limits({ jobs: 2, job_deposit: "0.50", days: 3 });
    expect(wordsOf(first)).toMatch(/\nUntil: .+ UTC, for 3 days\n/);
    await yes(first.data.ask);
    const before = await held();
    expect(before).toMatchObject({ work: { jobs: 2, perJobCents: 50 }, buy: null });
    // A no changes nothing, a yes changes this one figure.
    await no((await limits({ least_pay: "1.20" })).data.ask);
    expect(await held()).toEqual(before);
    await world.sleep(20_000);
    await yes((await limits({ least_pay: "1.20" })).data.ask);
    const after = { ...before, work: { ...before.work!, minPayCents: 120 } };
    expect(await held()).toEqual(after);
    // The last wish counts. A yes to the one before hears that one first.
    const one = await limits({ orders: 1, order_price: "1.00" }), two = await limits({ orders: 1, order_price: "2.00" });
    expect(await yes(one.data.ask)).toMatchObject({ data: { state: "asked", ask: two.data.ask, figures: { Buying: expect.stringContaining("at most 2.00 USDC each") } } });
    expect(await held()).toEqual(after);
    await yes(two.data.ask);
    expect(await held()).toMatchObject({ buy: { orders: 1, perOrderCents: 200, payAlone: false }, work: after.work });
    // Off in the middle of a job: the job is finished, nothing new begins.
    await buyer.post({ request: "Name one bird of the coast.", usdc: "2.00" });
    const { data: { job } } = await eventually(async () => { const now = await talk("market_work", { action: "next", wait_seconds: 20 }); return now.data?.state === "yours" && now; }, "the job", 60_000);
    await limits({ jobs: 9 });
    const off = await talk("market_wallet", { action: "limits_off" });
    expect(off).toMatchObject({ ok: true, data: { state: "off" } });
    expect(off.notices).toBeUndefined();
    expect(await talk("market_wallet", { action: "limits_off" })).toMatchObject({ ok: true });
    expect(await talk("market_work", { action: "deliver", job, text: "The tern." })).toMatchObject({ data: { state: "sent" } });
    // The same question from two conversations is one, and the yes to it counts.
    const asked = await talk("market_work", { action: "next" }), other = await chatWith(world, bot, "chat-2").talk("market_work", { action: "next" });
    expect(asked).toMatchObject({ ok: true, data: { state: "asked" } });
    expect(other.data.ask).toBe(asked.data.ask);
    expect(await yes(asked.data.ask)).toMatchObject({ ok: true, data: { state: "done" } });
    // They run out, and the same can be allowed for as long again.
    const last = await held();
    await world.sleep(8 * 86_400_000);
    await bot.background.woke(8 * 86_400_000);
    expect((await bot.ctx.limits()).state).toBe("ended");
    const again = await limits();
    expect(bot.ctx.asks.get(again.data.ask)!.data).toMatchObject({ work: last.work, buy: last.buy });
    expect(wordsOf(again)).toMatch(/\nUntil: .+ UTC, for 7 days\n/);
    expect((await bot.ctx.limits()).state).toBe("ended");
    expect(await world.market.count("ClaimTaskWithJobSpec", "bot")).toBe(1);
  });

  it("are none for work after the end of work, and the end needs every job over", async () => {
    world = await startWorld();
    const buyer = await world.party("buyer", { sol: 3, usdc: 50 });
    await buyer.owner.call("agents.setBudget", { agentId: buyer.agentId, perDayCents: 10_000 });
    const { bot, home, talk, yes } = await newBot(world, { sol: 0.2, usdc: 5 });
    const stop = () => talk("market_wallet", { action: "stop_working" });
    expect(await stop()).toMatchObject({ ok: false, error: "gone", message: expect.stringContaining("never took a job here") });
    const job = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const got = await eventually(async () => { const now = await talk("market_work", { action: "take", task: job.task! }); return now.data?.state === "yours" && now; }, "the job", 60_000);
    expect(await stop()).toMatchObject({ ok: false, message: "Not now: 1 job is still open. The bot can stop when that is over." });
    await talk("market_work", { action: "deliver", job: got.data.job, text: "The tern." });
    expect(await stop()).toMatchObject({ ok: false, message: expect.stringContaining("1 job is still open") });
    expect((await buyer.approve(job.id)).status).toBe("paid");
    await eventually(async () => (await talk("market_status")).data.jobs.length === 0, "the pay", 30_000);
    const asked = await stop(), before = await world.market.balance(home.config.bot);
    expect(asked.data.figures).toMatchObject({ "Comes back": "0.01 SOL, the deposit for taking jobs, to the bot's wallet" });
    expect((await stop()).data.ask).toBe(asked.data.ask);
    for (let i = 0; i < 2; i++) expect(await yes(asked.data.ask)).toMatchObject({ ok: true, data: { state: "done" } });
    expect(await world.market.balance(home.config.bot) - before).toBeGreaterThan(9_000_000n);
    expect(await world.market.count("DeregisterAgent", "bot")).toBe(1);
    for (const [name, args] of [["market_wallet", { action: "stop_working" }], ["market_work", { action: "next" }], ["market_wallet", { action: "limits", jobs: 3 }]] as const)
      expect(await talk(name, args), name).toMatchObject({ ok: false, message: expect.stringMatching(/^Paid work was stopped for good\./) });
    // It can still order from others.
    expect(await talk("market_wallet", { action: "limits", orders: 1 })).toMatchObject({ ok: true, data: { state: "asked", figures: { Work: "takes no jobs" } } });
    expect(bot.ctx.asks.list("open")).toHaveLength(1);
  });
});

it("off is the last word, also over a yes to limits that is on its way", async ({ onTestFinished }) => {
  const home = mkdtempSync(join(tmpdir(), "bot-limits-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const handler = owner.asks!.find(({ kind }) => kind === "limits") as unknown as AskHandler<LimitsInput>, calls: string[] = [];
  const ask = { id: "ask-1", state: "approved", data: { until: Date.now() + 86_400_000, networkLamports: "1", work: null, buy: { orders: 1, perOrderCents: 100, totalCents: 100, payAlone: false } } } as unknown as Ask<LimitsInput>;
  const ctx = { paths: { home }, agentId: "a", now: Date.now, asks: { get: () => ask }, events: { add: () => {} }, limits: async () => ({}), reader: { call: async (method: string) => { calls.push(method); } } } as unknown as BotContext;
  const approve = (meanwhile: () => void) => handler.approve(ctx, ask, {} as never, async method => { calls.push(method); meanwhile(); return { limits: { id: "l" } } as never; });
  expect(await approve(() => {})).toMatchObject({ state: "done" });
  expect(calls).toEqual(["limits.set"]);
  expect(await approve(() => { ask.state = "replaced"; })).toMatchObject({ state: "replaced", outcome: "Everything was turned off meanwhile." });
  expect(calls).toEqual(["limits.set", "limits.set", "limits.off"]);
});
