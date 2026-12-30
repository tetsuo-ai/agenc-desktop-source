/**
 * Moving money by hand on a local chain with the genuine wallet service: more money for the bot, some of it back, some of it
 * out. With a wrong passphrase, too little money, a lost answer and a service that is killed. What left which wallet is
 * counted on the chain, never read from the page.
 */
import { generateKeyPairSync } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MODULES } from "../registry.js";
import { startBot, stopBots, type RunningBot } from "../testing/bot.js";
import { eventually, guard, sampleLimits, startWorld, TEST_PASSPHRASE, worldMissing, type BotHome, type World } from "../testing/world.js";
import { decisions } from "./asks.js";
import { Home } from "./home.js";
import { limitsPage } from "./limits.js";
import { Ui, type Status } from "./pages.js";
import { bringBack, purse } from "./purse.js";
import { Talk } from "./talk.js";
import { channelOf } from "./testing/desk.js";
import { Seat } from "./testing/person.js";
import type { App } from "./yes.js";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

const ADDRESS = /(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-HJ-NP-Za-km-z])/g;
const USDC = 1_000_000n;
const LETTERS = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** Somebody's wallet somewhere else. */
function newAddress(): string {
  const { publicKey } = generateKeyPairSync("ed25519");
  const bytes = publicKey.export({ type: "spki", format: "der" }).subarray(-32);
  let number = BigInt(`0x${bytes.toString("hex")}`);
  let text = "";
  for (; number > 0n; number /= 58n) text = LETTERS[Number(number % 58n)]! + text;
  // A key that begins with zero bytes, one in 256, begins with as many ones.
  return "1".repeat(bytes.findIndex(byte => byte !== 0)) + text;
}

describe.skipIf(worldMissing !== null)("money moved by hand", () => {
  let world: World;
  let home: BotHome;
  let bot: RunningBot;
  let seat: Seat;
  let ui: Ui;
  let app: App;
  let count = 0;
  beforeAll(async () => { world = await startWorld(); });
  afterAll(async () => { await world?.close(); });
  beforeEach(async () => {
    home = await world.enrolledHome({ sol: 0.2, usdc: 3, mainSol: 1, mainUsdc: 20 }, { name: `bot${count += 1}` });
    bot = await startBot(world, home, MODULES);
    seat = new Seat(84, 24);
    ui = new Ui(seat.port, (): Status => app.status, world.now);
    app = { ui, now: world.now, log: vi.fn(), talk: new Talk(async () => channelOf(bot.ask), 30_000), config: home.config, home: new Home(home.paths), replace: null as never,
      status: { wallet: "saved", risk: null, canStop: true } };
  });
  afterEach(async () => {
    ui.close();
    await stopBots();
  });
  const usdc = async (): Promise<{ owner: bigint; bot: bigint }> => ({ owner: await world.market.usdc(home.config.owner), bot: await world.market.usdc(home.config.bot) });
  const sol = async (): Promise<{ owner: bigint; bot: bigint }> => ({ owner: await world.market.balance(home.config.owner), bot: await world.market.balance(home.config.bot) });
  /** Transactions of this home's two wallets since the start of the test. */
  const landed = async (): Promise<number> => (await world.market.landed()).filter(({ payer }) => payer === home.config.owner || payer === home.config.bot).length;
  /** To the page with the exact figures. */
  async function ask(key: "1" | "2" | "3", asset: "USDC" | "SOL", amount: string, to?: string): Promise<void> {
    await seat.see("What the bot's wallet holds");
    await seat.choose(key);
    await seat.see("Your bot needs USDC for deposits and orders");
    await seat.choose(asset === "USDC" ? "1" : "2");
    if (to !== undefined) {
      await seat.see("The Solana address the money goes to.");
      seat.send(`\x1b[200~${to}\x1b[201~\r`);
    }
    await seat.see(`How much ${asset}?`);
    await seat.enter(amount);
  }
  async function yes(): Promise<void> {
    await seat.see("Yes, go on to the passphrase");
    await seat.choose("y");
    await seat.see("Type your passphrase to send this once.");
  }
  async function end(done: Promise<void>): Promise<void> {
    await seat.choose(" ");
    await seat.see("What the bot's wallet holds");
    await seat.choose("b");
    await done;
  }

  it("sends the bot exactly what was typed, once, and only with the passphrase under the figures", async () => {
    const before = { usdc: await usdc(), sol: await sol(), landed: await landed() };
    const done = purse(app);
    await seat.see("Your wallet: 20.00 USDC and 1 SOL", 60_000);
    expect(seat.prose).toContain("Bot's wallet: 3.00 USDC and 0.2 SOL");
    await ask("1", "USDC", "5");
    await seat.see("Yes, go on to the passphrase");
    for (const words of ["From your wallet", "To the bot's wallet", "Amount 5.00 USDC", /At most 5\.00 USDC and 0\.0000\d+ SOL from your wallet/, "Then left 15.00 USDC in your wallet"]) expect(seat.prose).toMatch(words);
    expect(seat.glass.picked()).toBe("> N  No, send nothing");
    await yes();
    for (const words of ["From your wallet", "To the bot's wallet", "Amount 5.00 USDC"]) expect(seat.prose).toContain(words);
    await seat.enter("seven loud harbours 42");
    await seat.see("That is not your passphrase. Nothing was sent.", 60_000);
    expect(await usdc()).toEqual(before.usdc);
    await seat.enter(TEST_PASSPHRASE);
    await seat.see("5.00 USDC went to the bot's wallet.", 60_000);
    await end(done);
    expect(await usdc()).toEqual({ owner: before.usdc.owner - 5n * USDC, bot: before.usdc.bot + 5n * USDC });
    // The bot paid nothing for it, and there was one transaction.
    expect((await sol()).bot).toBe(before.sol.bot);
    expect(await landed()).toBe(before.landed + 1);
    // Money can only go to an address that the owner proved with the passphrase. These pages name none.
    expect(seat.raw.match(ADDRESS)).toBeNull();
  });

  it("brings money back from the bot, in SOL too, and says from which wallet the network is paid", async () => {
    const before = { usdc: await usdc(), sol: await sol() };
    const done = purse(app);
    await ask("2", "USDC", "1.5");
    await yes();
    expect(seat.prose).toContain("From the bot's wallet");
    expect(seat.prose).toContain("At most 1.50 USDC from the bot's wallet, and 0.00001 SOL from your wallet");
    await seat.enter(TEST_PASSPHRASE);
    await seat.see("1.50 USDC went to your wallet.", 60_000);
    // The chain says the same.
    expect(await sol()).toEqual({ owner: before.sol.owner - 10_000n, bot: before.sol.bot });
    await seat.choose(" ");
    await ask("2", "SOL", "0.05");
    await yes();
    expect(seat.prose).toContain("At most 0.050005 SOL from the bot's wallet");
    await seat.enter(TEST_PASSPHRASE);
    await seat.see("0.05 SOL went to your wallet.", 60_000);
    await end(done);
    expect(await usdc()).toEqual({ owner: before.usdc.owner + 1_500_000n, bot: before.usdc.bot - 1_500_000n });
    expect(await sol()).toEqual({ owner: before.sol.owner - 10_000n + 50_000_000n, bot: before.sol.bot - 50_005_000n });
  });

  it("says what stays in the bot's wallet for a job in hand, and lets no more than the rest go", async () => {
    await bot.mayWork(sampleLimits(world.now()));
    const buyer = await world.party(`buyer${count}`, { sol: 1, usdc: 5 });
    const { task } = await buyer.post({ request: "Name three colours of the sea.", usdc: "1.00" });
    const { wallet, agentId } = bot.ctx;
    await eventually(async () => (await wallet.call("work.list", { agentId, task: task!, scopedWork: true })).jobs.some((job) => job.task === task), "the job on the list");
    await guard(wallet, "work.apply", { id: (await wallet.call("work.quote", { agentId, task: task!, action: "claim", scopedWork: true })).id });
    await eventually(async () => (await bot.ask("status")).jobs.length === 1, "the job in hand");
    const before = await sol();
    const done = purse(app);
    await ask("2", "SOL", "0.01");
    await seat.see("Yes, go on to the passphrase", 60_000);
    expect(seat.prose).toMatch(/Then left 0\.\d+ SOL in the bot's wallet Of that 0\.00\d+ SOL for handing in the job in hand, or giving it back/);
    await seat.choose("n");
    // All but what the network itself keeps: the job in hand would be lost with its deposit.
    await ask("2", "SOL", `0.${String(before.bot - 1_000_000n).padStart(9, "0")}`);
    await seat.see(/At most 0\.\d+ SOL can go now, the rest when the job is over\. .*How much SOL\?/, 60_000);
    expect(await sol()).toEqual(before);
    seat.hangUp();
    await done.catch(() => undefined);
  });

  it("sends money out to the address that was pasted, shown whole above the passphrase", async () => {
    const to = newAddress();
    const done = purse(app);
    await seat.see("What the bot's wallet holds", 60_000);
    await seat.choose("3");
    await seat.see("Your bot needs USDC");
    await seat.choose("1");
    await seat.see("The Solana address the money goes to.");
    await seat.enter(to.slice(0, 30));
    await seat.see("That is not a Solana address.");
    seat.send(`\x1b[200~${home.config.owner}\x1b[201~\r`);
    await seat.see("That is your own wallet.");
    seat.send(`\x1b[200~${to}\x1b[201~\r`);
    await seat.see("How much USDC?");
    await seat.enter("2.25");
    await yes();
    expect(seat.prose).toContain(`To this address: ${to}`);
    expect(seat.prose).toContain("to open the USDC account there");
    await seat.enter(TEST_PASSPHRASE);
    await seat.see("2.25 USDC went to", 60_000);
    await end(done);
    expect(await world.market.usdc(to)).toBe(2_250_000n);
    expect((await usdc()).owner).toBe(17_750_000n);
  });

  it("says so when there is too little, before any passphrase, and nothing is sent", async () => {
    const before = await landed();
    const done = purse(app);
    await ask("1", "USDC", "500");
    // The wallet service's own words come back above the amount, with the name the wallet has on this screen.
    await seat.see("There is not enough USDC in your wallet.", 60_000);
    // And the way to more of it.
    expect(seat.prose).toContain("The page Money shows where to send more, after your passphrase.");
    expect(seat.prose).toContain("How much USDC?");
    expect(seat.prose).not.toContain("Passphrase:");
    await seat.enter("no idea");
    await seat.see("Please type an amount like the one in the example.");
    await seat.enter();
    await seat.see("What the bot's wallet holds");
    await seat.choose("b");
    await done;
    expect(await landed()).toBe(before);
  });

  it("sends nothing when the person goes back from the passphrase", async () => {
    const before = await landed();
    const done = purse(app);
    await ask("1", "SOL", "0.1");
    await yes();
    await seat.enter();
    await seat.see("What the bot's wallet holds", 60_000);
    await seat.choose("b");
    await done;
    expect(await landed()).toBe(before);
  });

  it("does not send twice when the network's answer is lost", async () => {
    const before = { usdc: await usdc(), landed: await landed() };
    const done = purse(app);
    await ask("1", "USDC", "4");
    await yes();
    await world.market.loseAnswers(1, home.name);
    await seat.enter(TEST_PASSPHRASE);
    await seat.see("4.00 USDC went to the bot's wallet.", 90_000);
    await end(done);
    expect(await usdc()).toEqual({ owner: before.usdc.owner - 4n * USDC, bot: before.usdc.bot + 4n * USDC });
    expect(await landed()).toBe(before.landed + 1);
  });

  it("looks up what became of it when the wallet service is killed under the yes", async () => {
    const before = { usdc: await usdc(), landed: await landed() };
    const done = purse(app);
    await ask("1", "USDC", "2");
    await yes();
    await seat.type(TEST_PASSPHRASE);
    // Making the secret takes a moment, then the yes goes out.
    seat.send("\r");
    await new Promise((resolve) => setTimeout(resolve, 700));
    await world.killWallet(home.paths);
    await seat.see(/2\.00 USDC went to the bot's wallet\.|The money is where it was\.|Nothing was sent|Still on its way/, 120_000);
    const sent = (await landed()) - before.landed;
    expect(sent).toBeLessThanOrEqual(1);
    const after = await usdc();
    expect(after.bot - before.usdc.bot).toBe(BigInt(sent) * 2n * USDC);
    // The page says what the chain says.
    if (seat.prose.includes("went to the bot's wallet.")) expect(sent).toBe(1);
    else if (!seat.prose.includes("Still on its way")) expect(sent).toBe(0);
    seat.hangUp();
    await done.catch(() => undefined);
  });

  it("asks nobody to say yes while the network is away", async () => {
    const before = await landed();
    await world.market.cut(true, home.name);
    const done = purse(app);
    await seat.see(/Your wallet: (USDC not known|20\.00 USDC) and 1 SOL/, 60_000);
    expect(seat.prose).toContain("The network does not answer now. These figures can be old.");
    await ask("1", "USDC", "1");
    // A failed quote says why. It leads to Try again and Back, or to the amount once more: that hangs on the word the wallet has for it.
    await seat.see(/(network|just now).* (Nothing was sent\. .*A Try again .*B Back|How much USDC\?)/i, 60_000);
    expect(seat.prose).not.toContain("assphrase");
    await world.market.cut(false, home.name);
    seat.hangUp();
    await done.catch(() => undefined);
    expect(await landed()).toBe(before);
  });

  it("does not say Done when the bot's money did not come back", async () => {
    const before = { usdc: await usdc(), landed: await landed() };
    const done = bringBack(app, []);
    await seat.see("The bot's wallet holds 3.00 USDC and 0.2 SOL.", 60_000);
    await seat.choose("y");
    await seat.see("Type your passphrase to send this once.");
    await world.market.cut(true, home.name);
    await seat.enter(TEST_PASSPHRASE);
    await seat.see(/The money is not all back yet 3\.00 USDC: Not sent\. .*Nothing was sent\./, 120_000);
    expect(seat.prose).not.toContain("Done");
    await world.market.cut(false, home.name);
    await seat.choose(" ");
    await done;
    expect(await usdc()).toEqual(before.usdc);
    expect(await landed()).toBe(before.landed);
  });

  it("pays a request of the bot from the owner's wallet beside one from the bot's own, with one passphrase", async () => {
    // One more order than the limits allow is paid by the bot, more money for the bot by the owner.
    const top = bot.ctx.asks.open({ kind: "top_up", subject: "USDC", title: "2.00 USDC more for the bot's wallet", reason: "For the next order.", by: "chat-1", data: { asset: "USDC", units: "2000000" } });
    const posted = await bot.tool("market_buy", { action: "post", title: "Ten names for a bakery", request: "Write ten names for a small bakery in Vienna.", deliver: "A list of ten names as text.", reward_usdc: "1.00" });
    expect(posted).toMatchObject({ ok: true });
    const open = (await bot.ask("asks.list")).asks.filter(({ state }) => state === "open");
    expect(open.map(({ kind }) => kind).sort()).toEqual(["post", "top_up"]);
    const before = await usdc();
    const done = decisions(app);
    for (const at of [1, 2]) {
      await seat.see(`${at} of 2: `, 60_000);
      await seat.see("Mark yes", 60_000);
      const parts = Number(/\(1\/(\d+)\)/.exec(seat.text)?.[1] ?? 1);
      for (let part = 2; part <= parts; part += 1) {
        await seat.choose(" ");
        await seat.see(`(${part}/${parts})`);
      }
      await seat.choose("y");
    }
    await seat.see("Your yes to 2 things", 60_000);
    expect(seat.prose).toMatch(/Send 2\.00 USDC to your bot, to the bot's wallet: .*, from your wallet/);
    expect(seat.prose).toMatch(/Post "Ten names for a bakery" as a public job, to whoever takes the job.*, from the bot's wallet/);
    expect(seat.prose).toMatch(/Together at most .*1\.00 USDC.* from the bot's wallet\./);
    expect(seat.prose).toMatch(/Together at most .*2\.00 USDC.* from your wallet\./);
    await seat.enter(TEST_PASSPHRASE);
    await seat.see("Done", 120_000);
    await seat.see("2.00 USDC went to the bot's wallet.");
    await seat.choose(" ");
    await done;
    expect((await usdc()).owner).toBe(before.owner - 2n * USDC);
    expect((await usdc()).bot).toBe(before.bot + 2n * USDC - 1n * USDC);
    expect(bot.ctx.asks.get(top.id)).toMatchObject({ state: "done" });
    expect((await bot.ask("asks.list")).asks.filter(({ state }) => state === "open")).toEqual([]);
  });

  it("sends the yeses whose figures still hold, shows the one whose deposit the first of them changed once more, and then sends it", async () => {
    await world.market.fundUsdc(home.config.bot, 5);
    await world.market.fund(home.config.bot, 0.3);
    await bot.tool("market_buy", { action: "post", title: "Ten names for a bakery", request: "Write ten names for a small bakery in Vienna.", deliver: "A list of ten names as text.", reward_usdc: "3.00" });
    const listing = await world.market.addService({ name: "Haiku writer", category: "writing", summary: "A haiku about your topic.", priceLamports: 10_000_000n, replyPrefix: "Quiet keys" });
    await bot.tool("market_buy", { action: "hire", service: listing, request: "A haiku about a pier in winter." });
    await bot.tool("market_sell", { action: "offer", name: "Names for shops", summary: "Ten names for your shop.", price_usdc: "3.00", needs: ["What the shop sells"], gives: ["Ten names as text"] });
    const open = async () => (await bot.ask("asks.list")).asks.filter(({ state }) => state === "open").map(({ kind }) => kind);
    expect((await open()).sort()).toEqual(["hire", "offer", "post"]);
    const markYes = async (): Promise<void> => {
      await seat.see("Mark yes", 60_000);
      const parts = Number(/\(1\/(\d+)\)/.exec(seat.text)?.[1] ?? 1);
      for (let part = 2; part <= parts; part += 1) {
        await seat.choose(" ");
        await seat.see(`(${part}/${parts})`);
      }
      await seat.choose("y");
    };
    const done = decisions(app);
    for (const at of [1, 2, 3]) {
      await seat.see(`${at} of 3: `, 60_000);
      await markYes();
    }
    await seat.see("Your yes to 3 things", 60_000);
    await seat.enter(TEST_PASSPHRASE);
    await seat.see("One was not sent. You see it next.", 150_000);
    expect(seat.prose).toContain('Post "Ten names for a bakery" as a public job');
    expect(seat.prose).toContain('Offer the service "Names for shops"');
    await seat.choose(" ");
    // The first order opened the bot's record as a buyer, so the hire costs less than it said.
    await seat.see('Hire "Haiku writer"', 60_000);
    await seat.see("This changed. Nothing was sent. Please look again.", 60_000);
    await markYes();
    await seat.see("Type your passphrase to say yes.", 60_000);
    await seat.enter(TEST_PASSPHRASE);
    await seat.see("Then close this window.", 150_000);
    expect(seat.prose).toContain("Done");
    await seat.choose(" ");
    await done;
    expect(await open()).toEqual([]);
  });

  it("ends its step when the owner's wallet holds too little by the time of the yes, because an update waits for the end of every step", async () => {
    const top = bot.ctx.asks.open({ kind: "top_up", subject: "USDC", title: "4.00 USDC more for the bot's wallet", reason: "", by: "chat-1", data: { asset: "USDC", units: "4000000" } });
    const before = await landed();
    const done = decisions(app);
    await seat.see("Mark yes", 60_000);
    await seat.choose("y");
    await seat.see("Type your passphrase to say yes.");
    await world.market.fundUsdc(home.config.owner, -Number((await usdc()).owner / USDC));
    await seat.enter(TEST_PASSPHRASE);
    await seat.see(/not enough|too little|Add /i, 60_000);
    seat.hangUp();
    await done.catch(() => undefined);
    const steps = bot.ctx.events.since(0, 1_000).flatMap((event) => event.type === "step" ? [event.state] : []);
    expect(steps).toEqual(["begun", "failed"]);
    expect(await landed()).toBe(before);
    expect(bot.ctx.asks.get(top.id)).toMatchObject({ state: "open" });
  });

  it("sets limits with the passphrase only, shows what is left, and turns them off without one", async () => {
    const done = limitsPage(app);
    await seat.see("Your bot may do nothing alone. You could allow this:", 60_000);
    await seat.choose("a");
    await seat.see("Let your bot do this alone");
    await seat.enter("not the passphrase");
    await seat.see("That is not your passphrase.", 60_000);
    expect((await bot.ask("limits.get")).state).toBe("off");
    await seat.enter(TEST_PASSPHRASE);
    await seat.see("Saved. The S key stops everything at any time.", 60_000);
    expect(await bot.ask("limits.get")).toMatchObject({ state: "on", limits: { work: { jobs: 3, perJobCents: 100, totalCents: 200 } } });
    await seat.choose("o");
    await seat.see(/may do nothing alone|Everything is off|Your bot takes no new job/, 60_000);
    expect((await bot.ask("limits.get")).state).toBe("off");
    seat.hangUp();
    await done.catch(() => undefined);
  });
});
