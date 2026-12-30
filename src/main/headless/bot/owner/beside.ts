/**
 * Money beside the bot's wallet. A wallet that was made on the AgenC screen has two purses, its person's own and the bot's.
 * Where the person decides in the chat there is only the bot's, and what lies in the other one would be seen by nobody. So
 * one request asks whether all of it comes over (gather.ts).
 */
import { messagesRestricted } from "../money-policy.js";
import type { WalletOverview } from "../../../../vendor/agenc-wallet/types.js";
import { BotFailure, type Amount, type BotContext } from "../contract.js";
import { amountOf, shortSol, sumWords } from "../money.js";

/** Less is worth no question. */
const WORTH = { USDC: 10_000n, SOL: 5_000_000n };

/** What lies there and is worth its way, the USDC first: the SOL pays for both. Null: it could not be read. */
export function beside({ offline, main }: WalletOverview): Amount[] | null {
  if (offline || !main.balanceKnown || !main.usdcBalance) return null;
  return [amountOf(main.usdcBalance), amountOf(main.balance)].filter(({ asset, units }) => BigInt(units) >= WORTH[asset]);
}

/** What lies there, in words, and the request about it. After a no it comes back only when somebody asks about the wallet (`again`). */
export function moneyBeside(ctx: BotContext, view: WalletOverview, by: string, again = false): string {
  const there = ctx.chat && beside(view), what = { kind: "gather", subject: "beside" } as const;
  if (!there || !there.length || (!again && ctx.asks.find(what.kind, what.subject)?.state === "declined")) return "";
  const has = `In the wallet that was the person's own before the chat there is more: ${shortSol(sumWords(there))}.`;
  const limited = messagesRestricted(ctx.paths);
  try {
    const ask = ctx.asks.open({ ...what, title: `Bring over the person's ${sumWords(limited ? there.slice(0, 1) : there)}`, reason: "Where the person decides in the chat, the bot's wallet is the only one.", by, data: null });
    return `${has} Whether it comes into the bot's wallet waits for their yes: market_answer, ask ${ask.id}, answer show.`;
  } catch (error) {
    if (!(error instanceof BotFailure)) throw error;
    return error.error === "declined" ? `${has} It stays there, as they wanted.` : has;
  }
}
