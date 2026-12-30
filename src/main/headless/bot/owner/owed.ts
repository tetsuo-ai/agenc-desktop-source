/**
 * Money that belongs to the bot's wallet and could not be paid into it, because the wallet's USDC account did not take it in
 * that moment. The marketplace keeps it, as long as it takes. It is told once, stands in the status and with the wallet, and
 * comes in with one yes (`collect`). Data is the task, the subject too.
 */
import type { CreditQuote } from "../../../../vendor/agenc-wallet/money-operations.js";
import type { WalletOverview } from "../../../../vendor/agenc-wallet/types.js";
import { nothingSent } from "../background/asks.js";
import { BotFailure, type AskEnd, type AskHandler, type BotContext } from "../contract.js";
import { amountOf, refusedWords, words } from "../money.js";
import { messagesRestricted, unsupported } from "../money-policy.js";
import { moneyComesIn, quoted } from "../words.js";

const CAME_MS = 10 * 60_000;
type Owed = NonNullable<WalletOverview["agents"][number]["usdcOwed"]>[number];
const owedIn = (view: WalletOverview, agentId: string): readonly Owed[] => view.agents.find(({ id }) => id === agentId)?.usdcOwed ?? [];
const forWhat = ({ title }: Owed) => title ? ` for ${quoted(title)}` : "";

/** What waits, in words, with the question about each of it. The person hears it once as news. After a no it comes back only when somebody asks about the wallet (`again`). */
export function owedMoney(ctx: BotContext, view: WalletOverview, by: string, again = false): string {
  return owedIn(view, ctx.agentId).flatMap(owed => {
    const amount = words(amountOf(owed.credit)), has = `${amount}${forWhat(owed)} waits for the bot's wallet at the marketplace, because the wallet's USDC account did not take it. It is not lost.`;
    const last = ctx.asks.find("collect", owed.task);
    // It came in a moment ago, and the records do not have that yet.
    if (last?.state === "done" && ctx.now() - (last.decidedAt ?? 0) < CAME_MS) return [];
    if (!again && last?.state === "declined") return [];
    try {
      const ask = ctx.asks.open<string>({ kind: "collect", subject: owed.task, title: `Bring in ${amount}`, reason: "It belongs to the bot's wallet.", by, data: owed.task });
      ctx.notices.add({ id: `owed:${owed.task}:${owed.credit.units}`, kind: "attention", text: `${has} One yes brings it in.` });
      return [`${has}${ctx.chat ? ` Whether it comes in waits for their yes: market_answer, ask ${ask.id}, answer show.` : ""}`];
    } catch (error) {
      if (!(error instanceof BotFailure)) throw error;
      return [has];
    }
  }).join(" ");
}

const HERE = "It is in the bot's wallet already.";
const step = (id: string) => `step:collect:${id}`;
function endOf(ctx: BotContext, id: string, outcome: { state: string; signature: string; actualFee?: CreditQuote["fee"] } | null, amount: string): AskEnd | null {
  if (outcome?.state === "pending") return null;
  const done = outcome?.state === "confirmed", ref = outcome?.signature;
  ctx.events.add(`${step(id)}:end`, { type: "step", op: id, what: "collect", state: done ? "done" : "failed", ...(ref && { ref }) });
  return { state: done ? "done" : "failed", outcome: done ? `${amount} came into the bot's wallet.` : outcome ? refusedWords(outcome as Parameters<typeof refusedWords>[0]) : "Nothing was sent.", ...(ref && { ref }) };
}

export const collect: AskHandler<string> = {
  kind: "collect",
  async quote(ctx, { data: task }) {
    const view = await ctx.reader.call("overview", {}), owed = owedIn(view, ctx.agentId).find(row => row.task === task);
    if (!owed) return { gone: HERE };
    const ask = (units: string) => ctx.reader.call("wallet.creditQuote", { task, recipient: ctx.bot, units });
    const quote = await ask(amountOf(owed.credit).units).catch(async (error: { code?: string }) => {
      if (error.code === "NOT_ENOUGH_MONEY") throw new BotFailure("low_money", `The bot's wallet has too little SOL to bring this in. 0.005 SOL is enough. ${moneyComesIn()}`, "later");
      if (error.code !== "PRICE_CHANGED") throw error;
      // The records are not the marketplace. One look at everything it keeps for this wallet says how much it is.
      const there = (await ctx.reader.call("wallet.usdcCredits", {})).find(row => row.task === task && row.recipient === ctx.bot);
      return there ? ask(amountOf(there.credit).units) : null;
    });
    if (!quote) return { gone: HERE };
    const amount = words(amountOf(quote.credit)), cost = amountOf(quote.maximumDebit);
    if (messagesRestricted(ctx.paths) && (cost.asset !== "SOL" || quote.fee.mint || quote.rent.mint ||
      BigInt(quote.fee.lamports) <= 0n || BigInt(quote.rent.lamports) < 0n ||
      BigInt(cost.units) !== BigInt(quote.fee.lamports) + BigInt(quote.rent.lamports)))
      throw unsupported("This credit has no verified network fee and rent.");
    return {
      quoteId: quote.id, expiresAt: quote.expiresAt, heading: `Bring ${amount}${forWhat(owed)} into the bot's wallet`,
      lines: [{ label: "Comes in", value: amount }, { label: "Network", value: `${words(amountOf(quote.fee))}${BigInt(quote.rent.lamports) > 0n ? `, and ${words(amountOf(quote.rent))} to open the wallet's USDC account` : ""}` }],
      total: words(cost), costs: [cost], paidBy: "bot", fingerprint: `collect-${task}-${amountOf(quote.credit).units}`,
    };
  },
  async approve(ctx, _ask, { quoteId, lines }, run): Promise<AskEnd> {
    ctx.events.add(step(quoteId), { type: "step", op: quoteId, what: "collect", state: "begun" });
    const outcome = await run("wallet.confirmTransfer", { id: quoteId }).catch((error: unknown) => {
      if (nothingSent(error)) endOf(ctx, quoteId, null, "");
      throw error;
    });
    return endOf(ctx, quoteId, outcome, lines[0]!.value) ?? { state: "unknown", outcome: "It is on its way. AgenC looks after it and does not send it again." };
  },
  decline: async () => ({ state: "declined", outcome: "Nothing was sent. The money waits at the marketplace as long as it takes." }),
  async settle(ctx, { quoteId, title }): Promise<AskEnd | null> {
    return quoteId === null ? { state: "failed", outcome: "Nothing was sent." } : endOf(ctx, quoteId, await ctx.reader.call("wallet.operationOutcome", { id: quoteId }), title.replace(/^Bring in /, ""));
  },
};
