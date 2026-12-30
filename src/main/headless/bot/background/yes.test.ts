/** A yes counts for the figures that the person was told, in this conversation, and once. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BotFailure, type Amount, type AskHandler, type BotContext, type Quote, type ToolCall } from "../contract.js";
import { sol, sumWords, usdc } from "../money.js";
import { MODULES } from "../registry.js";
import { openAsks, type AskFile } from "../store/asks.js";
import { startBot, stopBots } from "../testing/bot.js";
import { chatWith, newBot, wordsOf } from "../testing/chat.js";
import { startWorld, worldMissing, type World } from "../testing/world.js";
import { decideInChat } from "../words.js";
import { askDesk } from "./asks.js";
import { DECIDE_MS, mostOf, openChat, SOON_MS } from "./chat.js";

describe("one question", () => {
  let dir: string, now: number, figures: { fingerprint: string; costs: Amount[] }, sent: number, fails: Error[], slow: Promise<void> | null;
  let ask: string, book: AskFile, chat: ReturnType<typeof openChat>, notices: string[], reads: Promise<void> | null;
  const ctx = { now: () => now, paths: { home: "" }, events: { has: () => false, add: () => {} }, notices: { add: ({ text }: { text: string }) => notices.push(text) } } as unknown as BotContext, signal = new AbortController().signal;
  let delivery: Quote["lines"] = [];
  const handler: AskHandler = {
    kind: "hire",
    quote: async () => { await reads; return { quoteId: `q-${Math.random()}`, expiresAt: now + 60_000, heading: "Hire", lines: delivery, total: sumWords(figures.costs), paidBy: "bot", ...figures } satisfies Quote; },
    async approve(_ctx, _ask, _quote, run) {
      await slow;
      const failed = fails.shift();
      if (failed) throw failed;
      await run("approvals.decide", {} as never);
      return { state: "done", outcome: "Ordered." };
    },
    decline: async () => ({ state: "declined", outcome: "Nothing was sent." }),
  };
  const says = (answer: "yes" | "no" | "show", session = "chat-1", more: Partial<ToolCall> = {}) => chat.answer(ctx, { ask, answer }, { session, call: "", signal, ...more });
  beforeEach(async () => {
    delivery = [];
    dir = mkdtempSync(join(tmpdir(), "bot-yes-"));
    ctx.paths.home = dir;
    [now, figures, sent, fails, slow, notices, reads] = [Date.now(), { fingerprint: "a", costs: [usdc(1_000_000n), sol(5_000n)] }, 0, [], null, [], null];
    book = openAsks(join(dir, "asks.json"), () => {}, () => now);
    const desk = askDesk([{ name: "m", tools: [], asks: [handler as never] }], book, async () => async () => { sent++; return {} as never; });
    let lane: Promise<unknown> = Promise.resolve();
    chat = openChat({ desk, now: () => now, secret: async () => "", alone: work => { const next = lane.then(work, work); lane = next.catch(() => {}); return next; } });
    ask = book.open({ kind: "hire", subject: "s", title: "Hire", reason: "", by: "chat-1", data: null }).id;
    await says("show");
    now += SOON_MS + 1;
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("keeps the hire open after a repeat and directs the answer to that same question", async () => {
    const repeated = await chat.follow(ctx, { ok: true, text: "Hire?", data: { state: "asked", ask } },
      { session: "chat-1", call: "repeat", signal }, performance.now() + 10_000, async () => { throw new Error("unexpected retry"); });
    await expect(says("yes")).rejects.toMatchObject({ error: "bad_input", again: "later", message: expect.stringContaining(`market_answer, ask ${ask}`) });
    expect(book.get(ask)?.state).toBe("open");
    now += 4_999;
    await expect(says("yes")).rejects.toMatchObject({ message: expect.stringMatching(/not answered it yet, end your turn here.*already wrote yes to these same figures, nobody is asked again/i) });
    expect(sent).toBe(0);
    now += 5_000;
    expect(await says("yes")).toMatchObject({ data: { state: "done", ask } });
    expect(sent).toBe(1);
    expect(wordsOf(repeated)).toContain("Do not call hire again");
    for (const name of ["market_answer", "market_buy"]) {
      const tool = MODULES.flatMap(m => m.tools).find(t => t.name === name)!;
      expect(tool.description).toMatch(/market_answer.*without.*quote/i);
    }
  });

  it("shows the delivery deadline in the hire question and on its card", async () => {
    delivery = [{ label: "Deliver by", value: "Dec 29, 10:00 UTC" }];
    const reply = await says("show", "chat-1", { cards: "shown" });
    expect(wordsOf(reply)).toContain("when delivery is due");
    for (const text of [wordsOf(reply), reply.card?.text]) expect(text).toContain("Deliver by: Dec 29, 10:00 UTC");
  });

  const MOVED: [string, () => void, boolean][] = [
    ["nothing moved", () => {}, true],
    ["the network costs a little more", () => { figures.costs = [usdc(1_000_000n), sol(95_000n)]; }, true],
    ["it costs the most that was told", () => { figures.costs = [usdc(1_000_000n), sol(200_000n)]; }, true],
    ["it costs less", () => { figures.costs = [usdc(900_000n)]; }, true],
    ["it costs more than the most that was told", () => { figures.costs = [usdc(1_000_000n), sol(200_001n)]; }, false],
    ["the network costs more", () => { figures.costs = [usdc(1_000_000n), sol(2_044_280n)]; }, false],
    ["the price is higher", () => { figures.costs = [usdc(1_000_001n), sol(5_000n)]; }, false],
    ["it is something else", () => { figures.fingerprint = "b"; }, false],
  ];
  it.each(MOVED)("when %s", async (_, move, goes) => {
    // The question keeps its few words, and the most it can cost is there for when they ask.
    expect(await says("show")).toMatchObject({ text: expect.stringMatching(/^Hire\?\nTogether: 1\.00 USDC\nThis question stands in this conversation already\. .+ If not: Put this /),
      data: { figures: { together: "1.00 USDC and 0.000005 SOL", most: "1.00 USDC and at most 0.0002 SOL" } } });
    now += SOON_MS + 1;
    move();
    const said = await says("yes");
    expect(said).toMatchObject({ ok: true, data: { state: goes ? "done" : "asked", ask } });
    expect(sent).toBe(Number(goes));
    if (goes) return;
    expect(wordsOf(said)).toMatch(/^This changed since the question, so nothing was sent\./);
    now += SOON_MS + 1;
    expect(await says("yes")).toMatchObject({ data: { state: "done" } });
    expect(sent).toBe(1);
  });
  it.each(MOVED)("on a card, when %s", async (_, move, goes) => {
    const { text, mark } = (await says("show", "chat-1", { cards: "shown" })).card!;
    expect(text).toBe("Hire?\nTogether: 1.00 USDC and at most 0.0002 SOL");
    move();
    const said = await says("yes", "chat-1", { cards: "tapped", tap: { mark, ms: 20_000 } });
    expect(said).toMatchObject({ ok: true, data: { state: goes ? "done" : "asked", ask } });
    expect(sent).toBe(Number(goes));
    if (goes) return;
    // What it costs now stands on another card, and a tap on that one is for that.
    expect(said.card!.mark).not.toBe(mark);
    expect(await says("yes", "chat-1", { cards: "tapped", tap: { mark: said.card!.mark, ms: 20_000 } })).toMatchObject({ data: { state: "done" } });
    expect(sent).toBe(1);
  });
  it.each<[string, Amount[], string, Amount[]]>([
    ["2.00 USDC and 0.00204428 SOL", [usdc(2_000_000n), sol(2_044_280n)], "2.00 USDC and at most 0.0022 SOL", [usdc(2_000_000n), sol(2_200_000n)]],
    ["10.000005 SOL", [sol(10_000_005_000n)], "at most 10.0002 SOL", [sol(10_000_200_000n)]],
    // The price in it is exact.
    ["0.02 SOL and up to 0.0129 SOL", [sol(32_900_000n)], "0.02 SOL and at most 0.013 SOL", [sol(33_000_000n)]],
    ["less than 0.001 SOL", [sol(1_000_000n)], "at most 0.0011 SOL", [sol(1_100_000n)]],
    // A deposit that is lost costs nothing more now.
    ["0.50 USDC and 0.000005 SOL", [sol(5_000n)], "0.50 USDC and at most 0.0002 SOL", [sol(200_000n)]],
    ["0.02005 SOL", [sol(5_000n)], "at most 0.0202 SOL", [sol(155_000n)]],
    ["1.00 USDC", [usdc(1_000_000n)], "1.00 USDC", [usdc(1_000_000n)]],
    ["nothing now, later at most 1.50 USDC and 0.05 SOL", [], "nothing now, later at most 1.50 USDC and 0.05 SOL", []],
  ])("says of %s the most it can cost", (total, costs, together, most) => { expect(mostOf({ total, costs })).toEqual({ together, costs: most }); });
  it("is carried out though its quote ran out on the way, and not when the figures moved with that", async () => {
    const ranOut = () => new BotFailure("expired", "These figures ran out. Nothing was sent.", "now");
    fails = [ranOut()];
    slow = new Promise(resolve => setTimeout(() => { figures.costs = [usdc(3_000_000n)]; resolve(); }, 200));
    expect(await says("yes")).toMatchObject({ data: { state: "asked" } });
    expect(sent).toBe(0);
    [fails, slow, now] = [[ranOut()], null, now + SOON_MS + 1];
    expect(await says("yes")).toMatchObject({ data: { state: "done" } });
    expect(sent).toBe(1);
  });
  it("is not carried out hours later: when the computer slept in the middle, the person is asked again", async () => {
    fails = [new BotFailure("expired", "These figures ran out. Nothing was sent.", "now")];
    slow = new Promise(resolve => setTimeout(() => { now += 3 * 3_600_000; resolve(); }, 200));
    const said = await says("yes");
    expect(said).toMatchObject({ data: { state: "asked" } });
    expect(wordsOf(said)).toMatch(/^This took too long, so nothing was sent\.\nHire\?/);
    expect(sent).toBe(0);
  });
  it("stays the person's yes when nothing could be sent, for the next try", async () => {
    fails = [new BotFailure("low_money", "The bot's wallet has too little. Nothing was sent.", "later")];
    await expect(says("yes")).rejects.toMatchObject({ error: "low_money" });
    expect(await says("yes")).toMatchObject({ data: { state: "done" } });
    expect(sent).toBe(1);
  });
  it("is given once, however many calls bring it, and a no that comes too late hears that", async () => {
    let go!: () => void;
    slow = new Promise(resolve => { go = resolve; });
    const all = Promise.all([says("yes"), says("yes"), says("yes")]);
    await vi.waitFor(() => expect(book.get(ask)!.state).toBe("approved"));
    expect(wordsOf(await says("no"))).toMatch(/^It was answered with yes and is being carried out now\./);
    // Whoever was not told the figures is not asked for a yes that is given already.
    for (const [answer, session] of [["show"], ["yes", "chat-2"]] as const) expect(await says(answer, session)).toMatchObject({ data: { state: "unknown", ask } });
    go();
    for (const said of await all) expect(said).toMatchObject({ ok: true, text: expect.stringMatching(/^Ordered\./), data: { state: "done", ask } });
    expect(await says("yes")).toMatchObject({ data: { state: "done" } });
    expect(sent).toBe(1);
  });
  it("is on its way for every call that brought it, when it takes longer than a call", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      let go!: () => void;
      slow = new Promise(resolve => { go = resolve; });
      const all = Promise.all([says("yes"), says("yes")]);
      await vi.advanceTimersByTimeAsync(DECIDE_MS + 1);
      for (const said of await all) expect(wordsOf(said)).toMatch(/^It was answered with yes and is being carried out now\./);
      go();
      await vi.advanceTimersByTimeAsync(1);
      expect([sent, book.get(ask)!.state, notices]).toEqual([1, "done", []]);
    } finally { vi.useRealTimers(); }
  });
  it.each<[string, () => void, string | null]>([
    ["its figures came late and were others", () => { figures.costs = [usdc(3_000_000n)]; }, "This changed since the question, so nothing was sent. It costs at most 3.00 USDC now, and it was at most 1.00 USDC and 0.0002 SOL."],
    ["it could not be sent", () => { fails = [new BotFailure("low_money", "The bot's wallet has too little. Nothing was sent.", "later")]; }, "The bot's wallet has too little. Nothing was sent."],
    ["it went through", () => {}, null],
  ])("that a call left on its way is followed by the word that %s", async (_, move, why) => {
    const { card } = await says("show", "chat-1", { cards: "shown" });
    reads = new Promise(resolve => setTimeout(() => { move(); resolve(); }, 300));
    expect(wordsOf(await says("yes", "chat-1", { cards: "shown", tap: { mark: card!.mark, ms: 50 } }))).toMatch(/^It was answered with yes and is being carried out now\./);
    await vi.waitFor(() => expect([sent, notices]).toEqual(why === null ? [1, []] : [0, [`You said yes, but it did not go through: "Hire". ${why} market_answer with ask ${ask} and answer show puts the question again.`]]));
    expect(book.get(ask)!.state).toBe(why === null ? "done" : "open");
  });
});

let world: World;
afterEach(async () => { await stopBots(); await world?.close(); decideInChat(false); }, 40_000);

describe.skipIf(worldMissing)("a yes to money out", { timeout: 120_000 }, () => {
  it("counts only from somebody who heard the figures: not unheard, not in another conversation, not in the same breath, not in a run, and once, also after a restart", async () => {
    world = await startWorld();
    const { main: to } = await world.party("somebody", { sol: 1 });
    const { home, bot, talk } = await newBot(world, { sol: 0.2, usdc: 5 });
    const other = chatWith(world, bot, "chat-2"), run = chatWith(world, bot, "run-1");
    const { data: { ask } } = await talk("market_wallet", { action: "send", to, amount: "2", asset: "USDC" });
    const gone = () => world.market.usdc(to);
    for (const early of [1, 2]) expect(await talk("market_answer", { ask, answer: "yes" }), String(early)).toMatchObject({ ok: false, error: "bad_input", message: expect.stringContaining("Ask the person, end your turn there") });
    // Another conversation hears the figures first. In a run nobody is there to hear them.
    expect(wordsOf(await other.yes(ask))).toMatch(/^The person was not told these figures in this conversation yet, so nothing was sent\.\nSend 2\.00 USDC/);
    await run.talk("market_status", { routine: true });
    expect(await run.talk("market_answer", { ask, answer: "show" })).toMatchObject({ ok: true, data: { state: "asked" } });
    expect(await run.yes(ask)).toMatchObject({ ok: false, error: "bad_input", message: expect.stringContaining("Tell the person what waits") });
    expect(await talk("market_answer", { ask: "ask-0000000000", answer: "yes" })).toMatchObject({ ok: false, error: "gone", message: expect.stringContaining("market_status names what waits") });
    await bot.stop();
    const again = chatWith(world, await startBot(world, home, MODULES));
    expect(await gone()).toBe(0n);
    expect(await again.yes(ask)).toMatchObject({ ok: true, data: { state: "done" } });
    expect(await again.yes(ask)).toMatchObject({ ok: true, data: { state: "done" } });
    expect(await gone()).toBe(2_000_000n);
  });

  it("asks again when all of it became more, and sends no more than was told", async () => {
    world = await startWorld();
    const { main: to } = await world.party("somebody", { sol: 1 });
    const { home, talk, yes } = await newBot(world, { sol: 0.2, usdc: 2 });
    const { data: { ask } } = await talk("market_wallet", { action: "send", to, amount: "all", asset: "USDC" });
    await world.market.fundUsdc(home.config.bot, 40);
    const more = await yes(ask);
    expect(more).toMatchObject({ ok: true, data: { state: "asked", figures: { Arrives: "42.00 USDC" } } });
    expect(await world.market.usdc(to)).toBe(0n);
    // The quote of before ran out long ago. The same figures need no other yes.
    await world.sleep(3 * 3_600_000);
    expect(await yes(ask)).toMatchObject({ ok: true, text: expect.stringMatching(/^42\.00 USDC went out/), data: { state: "done" } });
    expect(await world.market.usdc(to)).toBe(42_000_000n);
  });
});
