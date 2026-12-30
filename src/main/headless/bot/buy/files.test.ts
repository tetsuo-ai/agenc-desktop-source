/** A delivery that lacks the files it should have: AgenC sends it back by itself, and the person hears once what happened. */
import { afterEach, describe, expect, it } from "vitest";
import { startBot, stopBots, type RunningBot } from "../testing/bot.js";
import { eventually, startWorld, worldMissing, type BotHome, type World } from "../testing/world.js";
import { forgetDesks, module } from "./module.js";
import { said, shown } from "./testing.js";

let world: World, home: BotHome, bot: RunningBot;
afterEach(async () => { await stopBots(); forgetDesks(); await world?.close(); }, 30_000);

describe.skipIf(worldMissing)("a delivery without its files", { timeout: 240_000 }, () => {
  it("goes back by itself and is told once, and nobody is asked", async () => {
    world = await startWorld();
    home = await world.enrolledHome({ sol: 1 });
    // The house provider sends its text and never a file.
    const service = await world.market.addService({ name: "Cat names", category: "writing", summary: "Names for a cat.", priceLamports: 50_000_000n, replyPrefix: "Smoke, Ash." });
    bot = await startBot(world, home, [module]);
    const asked = await bot.tool("market_buy", { action: "hire", service, request: "Ten names for a grey cat, with notes.", files: ["names.csv", "notes.md"] });
    expect((await shown(bot, asked.data.ask as string)).line("Files")).toBe("names.csv, notes.md");
    await bot.yes(asked.data.ask as string);
    const order = asked.data.order as string;
    await eventually(async () => (await world.market.workOnce()) > 0, "the provider", 60_000);
    const back = () => said(bot).filter(text => text.includes("AgenC sent it back"));
    await eventually(() => back().length > 0, "the word that it went back", 60_000);
    const read = await bot.tool("market_buy", { action: "read", order });
    expect(read).toMatchObject({ data: { state: "changes" } });
    expect(back()).toEqual([expect.stringMatching(/^"Cat names" came back\. The delivery had no file names\.csv, notes\.md\. AgenC sent it back\. The worker was not paid\. Network fees may apply\. 0\.05 SOL stays held\./)]);
    expect(said(bot).some(text => /was delivered/.test(text))).toBe(false);
    expect((await bot.ask("asks.list")).asks.filter(ask => ask.state === "open")).toEqual([]);
    expect(await world.market.count("RequestChanges", "bot")).toBe(1);
    expect(await world.market.count("AcceptTaskResult")).toBe(0);
  });
});
