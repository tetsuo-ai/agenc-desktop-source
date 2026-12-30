/** A contest from the chat alone: several deliver, the person chooses one, and nothing of it is done twice or left behind. */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { WalletClientError } from "../../../../vendor/agenc-wallet/socket-client.js";
import { startBot, stopBots } from "../testing/bot.js";
import { MODULES } from "../registry.js";
import { chatWith, newBot, wordsOf, type Answer } from "../testing/chat.js";
import { eventually, startWorld, worldMissing, type Party, type World } from "../testing/world.js";
import { words as amountText } from "../money.js";
import { decideInChat, RUN_ONLY_THERE } from "../words.js";
import { runDelivery } from "../work/rooms.js";
import type { BotContext, OwnerRun } from "../contract.js";
import { choose } from "./choose.js";
import { contestStep } from "./contest.js";
import { Desk } from "./desk.js";
import { deskOf, forgetDesks, module } from "./module.js";
import type { Choice, Order } from "./orders.js";
import { hand, said, take, worker } from "./testing.js";

const POST = { action: "post", title: "Haiku about snow", request: "Write a haiku about snow. Hand it in as text.", deliver: "Three lines of text.", reward_sol: "0.05", deliver_hours: 6 };
const HOUR = 3_600_000, PRIZE = 50_000_000n, FOR_THE_WINNER = 47_500_000n;

describe.skipIf(worldMissing)("a contest in the chat", { timeout: 300_000 }, () => {
  let world: World;
  afterEach(async () => { await stopBots(); await world?.close(); decideInChat(false); }, 40_000);

  const people = (...names: string[]): Promise<Party[]> => Promise.all(names.map(name => world.party(name, { sol: 1, usdc: 1 }).then(worker)));
  const has = (party: Party) => world.market.balance(party.address);
  const times = (step: string) => world.market.count(step, "bot");

  /** A contest that stands on the marketplace, for as many as are named. */
  async function contest(entries: number, ...names: string[]) {
    world = await startWorld();
    const those = await people(...names), chat = await newBot(world, { sol: 0.2 }), { bot } = chat;
    const asked = await chat.talk("market_buy", { ...POST, entries }), order = asked.data.order as string;
    const call = (action: string, more: object = {}) => chat.talk("market_buy", { action, order, ...more });
    const posted = await chat.yes(asked.data.ask), task = posted.data ? (await call("read")).data.task as string : "";
    return { ...chat, asked, posted, order, task, call, those, purse: () => world.market.balance(bot.ctx.bot),
      async deliver(party: Party, text: string) { await take(party, task); await hand(party, task, text); },
      /** Until so many deliveries are known here. */
      there: (count: number): Promise<Answer> => eventually(async () => { const read = await call("read"); return (read.data.deliveries as unknown[] | undefined)?.length === count && read; }, `${count} deliveries`, 60_000) as Promise<Answer>,
      /** By itself: nobody asks for it meanwhile. */
      async ends(state: string): Promise<Answer> { await eventually(() => deskOf(bot.ctx).order(order).state === state, `the contest to be ${state}`, 60_000); return call("read"); },
      /** The last of what was put down for it is back. */
      closed: () => eventually(async () => await times("CloseTask") === 1, "what was put down", 60_000) };
  }

  it("goes from the wish to the prize: two questions, one winner, and what was put down is back", async () => {
    const chat = await contest(3, "one", "two", "idle"), { asked, posted, call, yes, deliver, there, ends, closed, those: [one, two, idle], task, bot, purse, talk } = chat;
    expect(wordsOf(asked)).toMatch(/Hold the contest "Haiku about snow"\?\nContest: up to 3 can deliver until .+ UTC\. The one you choose gets the prize\. Without a choice until .+ UTC everybody who delivered gets an equal share of it\.\nTogether: 0\.05 SOL and up to 0\.03\d* SOL\. Of that 0\.01\d* SOL comes back when the contest is over/);
    expect(wordsOf(posted)).toMatch(/^"Haiku about snow" is open as a contest for 0\.05 SOL\. Everybody can see it at https:\/\/agenc\.ag\/tasks\//);
    expect(wordsOf(await call("read"))).toMatch(/^"Haiku about snow" is open for everybody as a contest for 0\.05 SOL\. Nobody delivered yet\. Up to 3 can deliver until .+ UTC, in .+\. If nobody does, the money comes back\./);
    expect(wordsOf(await call("pay", { part: 1 }))).toMatch(/^"Haiku about snow" is open for everybody as a contest/);

    await deliver(one!, "White on white.");
    expect(wordsOf(await there(1))).toMatch(/^"Haiku about snow" has 1 delivery\. The one the person chooses gets 0\.05 SOL, the others get nothing\. Up to 2 more can come until .+ UTC, in .+\. Without a choice everybody who delivered gets an equal share on .+ UTC, in 2 days\./);
    await deliver(two!, "Snow falls. The road is gone.");
    const read = await there(2);
    expect(read.data).not.toHaveProperty("no_more_changes");
    expect(read.data.deliveries).toMatchObject([{ delivery: 1, text: "White on white.", worker: one!.address }, { delivery: 2, text: "Snow falls. The road is gone.", worker: two!.address }]);
    // Each delivery was told, and nobody is asked about one before they named it.
    expect(said(bot).filter(text => /^"Haiku about snow" has \d deliver/.test(text))).toHaveLength(2);
    expect(bot.ctx.asks.list("open")).toEqual([]);
    expect(await call("pay")).toMatchObject({ ok: false, error: "bad_input", message: "\"Haiku about snow\" has 2 deliveries. Say with part which one the person chose, 1 or 2." });
    expect(await call("changes", { part: 1, reason: "Make it shorter." })).toMatchObject({ ok: false, error: "bad_input", message: "In a contest nobody is asked for changes. The person chooses one delivery with pay, or refuses one with turn_down." });
    expect(await call("pay", { part: 3 })).toMatchObject({ ok: false, error: "bad_input", message: "\"Haiku about snow\" has no delivery 3. Read it once more." });

    // Somebody still works on it when the prize goes out. Until that is off the marketplace nothing of what was put down can come back.
    await take(idle!, task);
    const [had, theirs, others] = [await purse(), await has(two!), await has(one!)];
    // Another one is more than the person said, and a no leaves the contest as it is.
    expect(await chat.no((await call("pay", { part: 1 })).data.ask)).toMatchObject({ ok: true, text: expect.stringMatching(/^Nothing was sent\. "Haiku about snow" has 2 deliveries\./) });
    const question = await call("pay", { part: 2 });
    expect(wordsOf(question)).toMatch(/^Give the prize of "Haiku about snow" to delivery 2\?\nThe others: 1 other delivery gets nothing\.\nWhat follows: The money goes out at once and cannot come back\. The contest is over then, also for anybody who still works on it\.\nTogether: 0\.05 SOL and up to 0\.00\d+ SOL\n/);
    expect(question.data).toMatchObject({ figures: { Worker: two!.address }, theirs: { text: "Snow falls. The road is gone." } });
    const done = await yes(question.data.ask);
    expect(done).toMatchObject({ ok: true, text: expect.stringMatching(/^"Haiku about snow" is paid with 0\.05 SOL\./), data: { state: "done" } });
    expect([await times("RejectTaskResult"), await times("AcceptTaskResult")]).toEqual([1, 1]);
    // The prize and the own deposit for the one, the own deposit for the other.
    expect(await has(two!) - theirs).toBeGreaterThan(FOR_THE_WINNER);
    expect(await has(two!) - theirs - FOR_THE_WINNER).toBe(await has(one!) - others);

    await closed();
    expect((await ends("paid")).data.deliveries).toMatchObject([{ delivery: 1, state: "turned down" }, { delivery: 2, state: "has the prize" }]);
    // What was put down is more than what the choice cost.
    expect(await purse()).toBeGreaterThan(had);
    // The price and every transaction of the contest are in what it cost, to the last unit.
    await eventually(async () => (await call("read")).data.network_cost === amountText({ asset: "SOL", units: String(200_000_000n - PRIZE - await purse()) }), "what it cost", 60_000);
    await eventually(() => said(bot).some(text => /^Payment sent: 0\.05 SOL/.test(text)), "the word about the payment", 60_000);
    const history = await talk("market_wallet", { action: "history" });
    expect(wordsOf(history)).toMatch(/Paid for orders: 0\.05 SOL for 1 order/);
    expect(history.data.missing).toBeUndefined();
    expect(wordsOf(history)).not.toMatch(/do not say/);
    // The question said it: what was paid once for holding a contest is what a first job needs too.
    expect((await bot.ctx.reader.call("work.quoteManual", { agentId: bot.ctx.agentId })).registration.lamports).toBe("0");
    expect(await call("rate", { stars: 5 })).toMatchObject({ ok: false, error: "bad_input", message: "\"Haiku about snow\" was a contest, and the marketplace takes no stars for one." });
    expect(bot.ctx.asks.list("open")).toEqual([]);
  });

  it("gives everybody an equal share when nobody chooses in time, and says so", async () => {
    const { call, yes, deliver, there, ends, closed, those, bot, talk } = await contest(2, "one", "two");
    for (const party of those) await deliver(party, `A haiku of ${party.name}.`);
    await there(2);
    const before = await Promise.all(those.map(has)), late = await call("pay", { part: 1 });
    // The time to deliver is over: that is said, and what happens without a choice.
    await world.sleep(6 * HOUR + 10 * 60_000);
    await eventually(() => said(bot).some(text => /^The person has not chosen yet: "Haiku about snow" has 2 deliveries, and no more can come\. .+ Without a choice everybody who delivered gets an equal share on /.test(text)), "the word at the end of the time to deliver", 60_000);
    expect((await talk("market_status")).data.orders).toMatchObject([{ state: expect.stringMatching(/^a contest, 2 deliveries to choose from until .+ UTC$/) }]);
    await world.sleep(48 * HOUR);
    await ends("paid");
    expect(await yes(late.data.ask)).toMatchObject({ ok: false, error: "gone" });
    const after = await Promise.all(those.map(has)), got = after.map((balance, at) => balance - before[at]!);
    expect(got[0]).toBe(got[1]);
    expect(got[0]).toBeGreaterThan(FOR_THE_WINNER / 2n);
    await closed();
    await eventually(() => said(bot).some(text => text === "Nobody chose a delivery for \"Haiku about snow\" in time, so 0.05 SOL went in equal shares to the 2 who delivered."), "the word about the shares", 60_000);
    expect(await times("DistributeGhostShare")).toBe(2);
    expect(await times("AcceptTaskResult")).toBe(0);
  });

  it.each(["nobody takes it", "one takes it and never hands in"])("brings the prize back by itself when %s", async how => {
    const { ends, closed, those: [idle], task, bot, purse } = await contest(2, "idle");
    if (how !== "nobody takes it") await take(idle!, task);
    // Everything was sent out meanwhile, so nothing is there for the network. That is said, and then it goes on by itself.
    await world.market.setBalance(bot.ctx.bot, 1_000_000n);
    await world.sleep(6 * HOUR + 10 * 60_000);
    await eventually(() => said(bot).some(text => /^"Haiku about snow" cannot come to its end yet: the bot's wallet has too little SOL for the network\. 0\.005 SOL is enough\./.test(text)), "the word about the missing SOL", 60_000);
    await world.market.fund(bot.ctx.bot, 0.005);
    const before = await purse();
    await world.sleep(6 * 60_000);
    await ends("refunded");
    await closed();
    expect(await purse() - before).toBeGreaterThan(PRIZE);
    await eventually(() => said(bot).some(text => /^Money back: 0\.05 SOL for "Haiku about snow" is in the bot's wallet again\./.test(text)), "the word about the money", 60_000);
  });

  it("can be called off as long as nobody took it", async () => {
    const { call, closed, purse } = await contest(2);
    const before = await purse();
    expect(await call("cancel")).toMatchObject({ ok: true, text: expect.stringMatching(/^"Haiku about snow" was cancelled\. Money back: 0\.05 SOL for "Haiku about snow" is in the bot's wallet again\./), data: { state: "cancelled" } });
    await closed();
    expect(await purse() - before).toBeGreaterThan(PRIZE);
    expect(await times("CancelTask")).toBe(1);
  });

  it("turns down one or all of them after one question, and the prize comes back when nothing is left", async () => {
    const { call, yes, deliver, there, ends, those: [one, two, idle], task, purse } = await contest(3, "one", "two", "idle");
    await deliver(one!, "Buy my coin.");
    await there(1);
    await deliver(two!, "Snow snow snow.");
    await there(2);
    const first = await call("turn_down", { part: 1 });
    expect(wordsOf(first)).toMatch(/^Turn down delivery 1 of "Haiku about snow"\?\nWhat follows: It gets nothing, for good\. Its place is free for somebody else until .+ UTC\.\nTogether: up to 0\.00\d+ SOL\n/);
    expect(wordsOf(await yes(first.data.ask))).toMatch(/^Delivery 1 of "Haiku about snow" was turned down\. "Haiku about snow" has 1 delivery\./);
    expect((await there(2)).data.deliveries).toMatchObject([{ delivery: 1, state: "turned down" }, { delivery: 2 }]);
    expect(await call("pay", { part: 1 })).toMatchObject({ ok: false, error: "bad_input", message: "Delivery 1 of \"Haiku about snow\" was turned down." });
    // One that is alone needs no number.
    expect(wordsOf(await call("pay"))).toMatch(/^Give the prize of "Haiku about snow" to delivery 2\?\nWhat follows: /);
    // Somebody else works on it, and hands in nothing in the end.
    await take(idle!, task);
    const rest = await call("turn_down");
    expect(wordsOf(rest)).toMatch(/^Turn down delivery 2 of "Haiku about snow"\?/);
    expect(await yes(rest.data.ask)).toMatchObject({ ok: true, data: { state: "done" } });
    expect(await call("read")).toMatchObject({ ok: true, text: expect.stringMatching(/^Somebody works on "Haiku about snow"\. 0\.05 SOL is held\./), data: { state: "taken" } });
    const before = await purse();
    await world.sleep(6 * HOUR + 10 * 60_000);
    await ends("refunded");
    expect(await purse() - before).toBeGreaterThan(PRIZE);
    expect([await times("RejectTaskResult"), await times("AcceptTaskResult")]).toEqual([2, 0]);
  });

  it("asks once more when another delivery came between the question and the yes", async () => {
    const { call, yes, deliver, there, those: [spam, one, two], bot, order } = await contest(3, "spam", "one", "two");
    // Turning somebody down costs much only the first time. From then on the sum of a choice hardly tells how many go without.
    await deliver(spam!, "Buy my coin.");
    await there(1);
    await yes((await call("turn_down")).data.ask);
    await deliver(one!, "White on white.");
    await there(2);
    const question = await call("pay", { part: 2 });
    await deliver(two!, "Snow falls. The road is gone.");
    await there(3);
    // The same in the very moment of the yes: what it did not say is not done.
    const desk = deskOf(bot.ctx), [, first] = desk.order(order).deliveries!;
    await expect(desk.turn(order, open => desk.choose(open, { winner: first!, out: [], most: "10000000" }, bot.ctx.chat!.run))).rejects.toMatchObject({ error: "changed" });
    expect(desk.order(order).choosing).toBeUndefined();
    const again = await yes(question.data.ask);
    expect(wordsOf(again)).toMatch(/^This changed since the question, so nothing was sent\.[^\n]*\nGive the prize of "Haiku about snow" to delivery 2\?\nThe others: 1 other delivery gets nothing/);
    expect([await times("RejectTaskResult"), await times("AcceptTaskResult")]).toEqual([1, 0]);
    expect(await yes(again.data.ask)).toMatchObject({ ok: true, data: { state: "done" } });
    expect([await times("RejectTaskResult"), await times("AcceptTaskResult")]).toEqual([2, 1]);
  });

  it("goes on with one yes after the network went away and after a restart, and does every step once", async () => {
    const { call, yes, deliver, there, closed, those: [one, two], home, bot } = await contest(2, "one", "two");
    await deliver(one!, "White on white.");
    await deliver(two!, "Snow falls. The road is gone.");
    await there(2);
    const question = await call("pay", { part: 2 });
    // The network is gone in the moment the first step lands: the other one is turned down, and the prize is not out.
    await world.market.cutOnSend();
    expect((await yes(question.data.ask)).data.state).toBe("unknown");
    expect(await times("AcceptTaskResult")).toBe(0);
    await bot.stop();
    forgetDesks();
    await world.market.cut(false);
    const next = await startBot(world, home, MODULES);
    await eventually(() => next.ctx.asks.list("done").some(ask => ask.kind === "choose"), "the end of the yes", 90_000);
    expect([await times("RejectTaskResult"), await times("AcceptTaskResult")]).toEqual([1, 1]);
    expect(next.ctx.asks.list("open")).toEqual([]);
    await closed();
  });

  it("is found again when this computer lost its notes, and shows a long delivery whole in a file", async () => {
    const { call, deliver, there, those: [one], home, bot } = await contest(2, "one");
    const long = Array.from({ length: 900 }, (_, line) => `Line ${line} is about snow.`).join("\n");
    await deliver(one!, long);
    await there(1);
    await bot.stop();
    forgetDesks();
    rmSync(join(home.paths.home, "state", "orders.json"));
    const again = await startBot(world, home, MODULES), chat = chatWith(world, again), order = (await eventually(() => deskOf(again.ctx).book.all()[0], "the contest", 60_000)).id;
    expect(said(again).at(-1)).toMatch(/^Found an order of this wallet on the marketplace: "Haiku about snow", 0\.05 SOL held\. "Haiku about snow" has 1 delivery\. The one the person chooses gets 0\.05 SOL/);
    const read = await chat.talk("market_buy", { action: "read", order, part: 1 }), [row] = read.data.deliveries as { text: string; cut: string[]; whole_text: string }[];
    expect(wordsOf(read)).toMatch(/ A text that is cut here is whole in its file\.$/);
    expect(row).toMatchObject({ delivery: 1, cut: ["text"] });
    expect(row!.text.length).toBeLessThanOrEqual(12_001);
    expect(readFileSync(row!.whole_text, "utf8")).toBe(long);
    const question = await chat.talk("market_buy", { action: "pay", order });
    expect(await chat.yes(question.data.ask)).toMatchObject({ ok: true, data: { state: "done" } });
    expect(await times("AcceptTaskResult")).toBe(1);
    void call;
  });

  it("is refused in one sentence where the marketplace has none", async () => {
    world = await startWorld();
    const { talk } = await newBot(world, { sol: 0.2, usdc: 5 });
    const { reward_sol: _sol, ...rest } = POST;
    expect(await talk("market_buy", { ...rest, reward_usdc: "2", entries: 3 })).toMatchObject({ ok: false, error: "bad_input", message: "The prize of a contest is paid in SOL. Ask the person how much SOL, and give reward_sol." });
    expect(await talk("market_buy", { ...POST, entries: 3, files: ["haiku.txt"] })).toMatchObject({ ok: false, error: "bad_input", message: "A contest cannot ask for files by name. Say in request what to hand in." });
    decideInChat(false);
    const screen = await startBot(world, await world.enrolledHome({ sol: 1 }, { name: "screen" }), [module]);
    expect(await screen.tool("market_buy", { ...POST, entries: 3 })).toMatchObject({ ok: false, error: "failed", message: "A contest needs a wallet that is decided about in the chat." });
  });
});

it("takes no step that costs more than the yes allowed", async () => {
  const sent: string[] = [], money = (lamports: string) => ({ lamports }), order = { tries: [{ job: "job_1" }] } as unknown as Order;
  const ctx = { reader: { call: async () => ({ job: { contestQuote: { id: "quote", networkFee: money("5000"), recordCost: money("1000") } } }) } };
  const step = (most: bigint) => contestStep({ ctx } as unknown as Desk, order, "reject", "delivery", (async (method: string) => { sent.push(method); return { job: {} }; }) as unknown as OwnerRun, most);
  await expect(step(5_999n)).rejects.toMatchObject({ error: "changed" });
  expect(sent).toEqual([]);
  expect(await step(6_000n)).toMatchObject({ cost: 6_000n });
  expect(sent).toEqual(["jobs.decideContest"]);
});

describe("a yes about a contest that is cut off or overtaken", () => {
  /** A wallet service that answers by itself, for moments that a chain does not give on demand. `during`: what happens while a step is on its way. */
  function scripted(...ids: string[]) {
    const folder = mkdtempSync(join(tmpdir(), "bot-contest-")), steps: string[] = [], now = 1_800_000_000_000, during: Record<string, () => void> = {};
    const entries = ids.map((id, at) => ({ id, status: "submitted", submittedAt: at, text: id }));
    let status = "delivered";
    const job = () => structuredClone({ id: "job_1", status, contestEntries: entries, terms: { contest: { releaseAt: now / 1_000 + 86_400 } } });
    const run = async (_method: string, { quoteId }: { quoteId: string }) => {
      const [action, id] = quoteId.split(" "), entry = entries.find(row => row.id === id)!;
      during[quoteId]?.();
      steps.push(quoteId);
      entry.status = action === "winner" ? "winner" : "rejected";
      status = action === "winner" ? "paid" : entries.some(row => row.status === "submitted") ? "delivered" : "working";
      return { job: job() };
    };
    const money = (lamports: string) => ({ lamports }), hash = (text: string) => createHash("sha256").update(text).digest("hex");
    const desk = new Desk({
      paths: { home: folder, asks: join(folder, "asks.json") }, agentId: "agent_1", now: () => now, signal: new AbortController().signal, log: () => {}, chat: { run },
      events: { add: () => {} }, notices: { add: () => {} }, asks: { find: () => undefined, list: () => [], close: () => {} },
      wallet: { call: async (method: string, { entryId = "" }: { entryId?: string }) => method === "jobs.get" ? { job: job() } : { result: { text: entryId, files: [], hash: hash(entryId), verified: true } } },
      reader: { call: async (_method: string, { action, entryId }: { action: string; entryId: string }) => ({ job: { ...job(), contestQuote: { id: `${action} ${entryId}`, networkFee: money("5000"), recordCost: money("0"), claim: "claim", claimGeneration: "1", submissionCount: 1 } } }) },
    } as unknown as BotContext);
    desk.book.save({ id: "order-1", operation: "one", state: "delivered", since: now, step: 1, sends: 1, by: "chat", deliveries: ids, there: ids.length, payBy: now + 86_400_000, tries: [{ key: "k", deadline: 0, at: now, job: "job_1" }],
      wish: { kind: "post", title: "Haiku", brief: "Haiku", price: { asset: "SOL", units: "50000000" }, reviewSecs: 172_800, files: [], entries: 3 } } as unknown as Order);
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
    return { desk, entries, during, steps, yes: (choice: Choice, most = "100000") => desk.choose(desk.order("order-1"), { ...choice, most }, run as unknown as OwnerRun) };
  }

  it.each(["winner", "release"] as const)("leaves a single file %s to the owner in Market", async action => {
    const { desk, steps, yes, entries } = scripted("a", "b");
    Object.assign(entries[1]!, { file: { kind: "zip", bytes: 1_474_673 }, text: null });
    const { wallet } = desk.ctx;
    desk.ctx = { ...desk.ctx, wallet: { call: async (method: string, params: never) => method !== "jobs.delivery" ?
      wallet.call(method as never, params) : { result: { ...entries[1], hash: "a".repeat(64), files: [], verified: true } } } } as unknown as BotContext;
    const order = desk.order("order-1");
    if (action === "winner") {
      desk.lookAt = async id => ({ order: desk.order(id) });
      await expect(choose(desk, order.id, 2)).rejects.toMatchObject({ message: expect.stringMatching(/owner.*check.*file.*Market/i) });
    }
    const decide = () => action === "winner" ? yes({ winner: "b", out: ["a"] }) :
      contestStep(desk, order, action, "b", desk.ctx.chat!.run);
    await expect(decide()).rejects.toMatchObject({ message: expect.stringMatching(/owner.*check.*file.*Market/i) });
    expect(steps).toEqual([]);
  });

  it("turns down also what came after its first step, and nothing that came before it", async () => {
    const { entries, during, steps, yes } = scripted("a", "b");
    during["reject a"] = () => void entries.push({ id: "c", status: "submitted", submittedAt: 9, text: "c" });
    expect(await yes({ winner: "b", out: ["a"] })).toMatchObject({ state: "done", outcome: "\"Haiku\" is paid with 0.05 SOL." });
    expect(steps).toEqual(["reject a", "reject c", "winner b"]);
    const early = scripted("a", "b", "c");
    await expect(early.yes({ winner: "b", out: ["a"] })).rejects.toMatchObject({ error: "changed" });
    expect(early.steps).toEqual([]);
  });

  it("goes on where the network went away, and takes no step twice", async () => {
    const { desk, during, steps, yes } = scripted("a", "b");
    during["winner b"] = () => { throw new WalletClientError("NETWORK", "The network could not be reached."); };
    await expect(yes({ winner: "b", out: ["a"] })).rejects.toMatchObject({ code: "NETWORK" });
    expect(desk.order("order-1")).toMatchObject({ choosing: { winner: "b", begun: true, most: "95000" }, op: { what: "pay" } });
    expect(await desk.chosen(desk.order("order-1"), { winner: "b", out: ["a"] })).toBeNull();
    delete during["winner b"];
    expect(await desk.chosen(desk.order("order-1"), { winner: "b", out: ["a"] })).toMatchObject({ state: "done" });
    expect(steps).toEqual(["reject a", "winner b"]);
    expect(desk.order("order-1")).not.toHaveProperty("choosing");
    expect(desk.order("order-1")).not.toHaveProperty("op");
  });

  it("is not carried out after a stop when its first step never went out", async () => {
    const { desk, steps } = scripted("a", "b"), choice = { winner: "b", out: ["a"] };
    desk.book.save({ ...desk.order("order-1"), choosing: { ...choice, most: "100000" }, op: { id: "buy:order-1:2:pay", what: "pay", at: 1 } });
    expect(await desk.chosen(desk.order("order-1"), choice)).toMatchObject({ state: "failed", outcome: expect.stringMatching(/^It did not go through\. "Haiku" has 2 deliveries/) });
    expect(steps).toEqual([]);
    expect(desk.order("order-1")).not.toHaveProperty("choosing");
    expect(desk.order("order-1")).not.toHaveProperty("op");
  });

  it("does not say that nothing was sent when a part of it is done", async () => {
    const { desk, during, steps, yes } = scripted("a", "b");
    during["winner b"] = () => { throw new WalletClientError("NOT_ALLOWED", "Selection ended. Only shares can be released now."); };
    expect(await yes({ winner: "b", out: ["a"] })).toMatchObject({ state: "failed", outcome: expect.stringMatching(/^Selection ended\. Only shares can be released now\. "Haiku" has 1 delivery/) });
    expect(steps).toEqual(["reject a"]);
    expect(desk.order("order-1")).not.toHaveProperty("choosing");
    // The first step alone is a part of nothing: then it is as if nobody had said yes.
    const none = scripted("a", "b");
    none.during["reject a"] = during["winner b"];
    await expect(none.yes({ winner: "b", out: ["a"] })).resolves.toMatchObject({ state: "failed" });
  });

  it("is asked for no more when the time to choose is over", async () => {
    const { desk } = scripted("a", "b");
    desk.book.save({ ...desk.order("order-1"), payBy: desk.ctx.now() - 1 });
    // It costs a moment until the shares are out. No question is opened in it.
    const { state, payBy } = desk.order("order-1");
    expect([state, payBy! < desk.ctx.now()]).toEqual(["delivered", true]);
    desk.lookAt = async id => ({ order: desk.order(id) });
    expect(await choose(desk, "order-1", 1)).toMatchObject({ ok: true, text: "\"Haiku\" has 2 deliveries, and no more can come. The time to choose is over, so everybody who delivered gets an equal share now." });
  });

  it("names a room of its own for each delivery with files, and says once where its code runs", async () => {
    const { desk } = scripted("a", "b"), { wallet } = desk.ctx, home = dirname(desk.ctx.paths.asks), body = "echo hello", sha256 = createHash("sha256").update(body).digest("hex");
    const files = [{ name: "hello.txt", type: "text/plain", bytes: body.length, sha256 }];
    desk.ctx = { ...desk.ctx, paths: { ...desk.ctx.paths, home }, reader: { call: async () => ({ file: { base64: Buffer.from(body).toString("base64") } }) },
      wallet: { call: async (method: string, params: never) => method !== "jobs.delivery" ? wallet.call(method as never, params) : { result: { text: "Here.", files: (params as { entryId: string }).entryId === "a" ? files : [], hash: "h", verified: (params as { entryId: string }).entryId === "a" } } } } as unknown as BotContext;
    desk.lookAt = async id => ({ order: desk.order(id), job: (await desk.ctx.wallet.call("jobs.get", { jobId: "job_1" })).job });
    const { text, data } = await desk.read("order-1", undefined, { session: "chat", call: "1", signal: new AbortController().signal }) as unknown as { text: string; data: { deliveries: Record<string, unknown>[] } };
    expect(data.deliveries[0]).toMatchObject({ delivery: 1, files: [{ name: "hello.txt", path: join(home, "orders", "order-1-1", "hello.txt") }], run_code: runDelivery(home, "order-1-1") });
    expect(data.deliveries[1]).not.toHaveProperty("run_code");
    expect(text.split(RUN_ONLY_THERE)).toHaveLength(2);
  });

  it("stops where the rest costs more than the yes was for", async () => {
    const { desk, steps, yes } = scripted("a", "b");
    await expect(yes({ winner: "b", out: ["a"] }, "9999")).rejects.toMatchObject({ error: "changed" });
    expect(steps).toEqual(["reject a"]);
    expect(desk.order("order-1")).toMatchObject({ state: "delivered", there: 1 });
  });
});
