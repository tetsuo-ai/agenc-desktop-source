/**
 * Two kinds of requests that belong to the owner's own money and word: more
 * money for the bot's wallet, and other limits. A bot can only have another
 * part ask. The tools are for a wallet that is looked after in the chat
 * (chat.ts).
 *
 * `top_up`: data is an Amount, subject its currency ("USDC" or "SOL").
 * `limits`: data is a LimitsInput, subject "limits".
 */
import { transferCosts } from "../money-policy.js";
import { createHash } from "node:crypto";
import type { PaymentOutcome, TransferRequest } from "../../../../vendor/agenc-wallet/money-operations.js";
import { nothingSent } from "../background/asks.js";
import type { Amount, Ask, AskEnd, AskHandler, BotContext, BotModule, LimitsInput, Quote } from "../contract.js";
import { BotFailure } from "../contract.js";
import { amountOf, refusedWords, sumWords, words } from "../money.js";
import { inChat, when } from "../words.js";
import { answer, chatAsks, wallet } from "./chat.js";
import { gather } from "./gather.js";
import { remind } from "./keeping.js";
import { collect, owedMoney } from "./owed.js";
import { limitsLines, limitsProblem, mostAtRisk, saveLimits } from "./limits.js";

const digest = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);
const no = async (): Promise<AskEnd> => ({ state: "declined", outcome: "Nothing was sent." });

const request = (ctx: BotContext, { asset, units }: Amount): TransferRequest => asset === "USDC"
  ? { kind: "fund", agentId: ctx.agentId, asset, amount: { units } }
  : { kind: "fund", agentId: ctx.agentId, asset, amount: { lamports: units } };

/** What leaves the owner's wallet at most. */
/** What became of a payment, by the wallet service's own record. */
function endOf(outcome: PaymentOutcome | null, amount: Amount): AskEnd {
  if (outcome === null) return { state: "failed", outcome: "Nothing was sent." };
  if (outcome.state === "confirmed") return { state: "done", outcome: `${words(amount)} went to the bot's wallet.`, ref: outcome.signature };
  if (outcome.state === "failed") return { state: "failed", outcome: refusedWords(outcome), ref: outcome.signature };
  return { state: "unknown", outcome: "It is on its way. AgenC looks after it and does not send it again.", ref: outcome.signature };
}

const topUp: AskHandler<Amount> = {
  kind: "top_up",
  async quote(ctx, ask): Promise<Quote> {
    const quote = await ctx.reader.call("wallet.transferQuote", request(ctx, ask.data));
    const costs = transferCosts(ctx.paths, quote);
    const rent = quote.asset === "USDC" && BigInt(quote.rent.lamports) > 0n ? amountOf(quote.rent) : null;
    return {
      quoteId: quote.id, expiresAt: quote.expiresAt, heading: `Send ${words(ask.data)} to your bot`,
      lines: [
        { label: "From", value: "your wallet" },
        { label: "To", value: "the bot's wallet" },
        { label: "Amount", value: words(amountOf(quote.credit)) },
        { label: "Network", value: words(amountOf(quote.fee)) + (rent ? `, and ${words(rent)} to open its USDC account` : "") },
        { label: "Then left", value: words(amountOf(quote.retained)) },
      ],
      total: sumWords(costs), costs, paidBy: "owner",
      warning: "What the bot's wallet holds is the most your bot can ever lose.",
      fingerprint: digest([ask.data, quote.payer, quote.recipient, quote.asset ?? "SOL"]),
    };
  },
  async approve(ctx, ask, quote, run): Promise<AskEnd> {
    const key = `step:top_up:${quote.quoteId}`;
    ctx.events.add(key, { type: "step", op: quote.quoteId, what: `top up ${words(ask.data)}`, state: "begun" });
    // Exactly this quote, once. The wallet service writes it down before it sends it.
    const end = endOf(await run("wallet.confirmTransfer", { id: quote.quoteId }).catch((error: unknown) => {
      // Refused before anything was signed, so this step is over. An update of AgenC waits for its end.
      if (nothingSent(error)) ctx.events.add(`${key}:end`, { type: "step", op: quote.quoteId, what: "top up", state: "failed" });
      throw error;
    }), ask.data);
    if (end.state !== "unknown") ctx.events.add(`${key}:end`, { type: "step", op: quote.quoteId, what: "top up", state: end.state === "done" ? "done" : "failed", ...(end.ref && { ref: end.ref }) });
    return end;
  },
  decline: no,
  async settle(ctx, ask): Promise<AskEnd | null> {
    if (ask.quoteId === null) return { state: "failed", outcome: "Nothing was sent." };
    const end = endOf(await ctx.reader.call("wallet.operationOutcome", { id: ask.quoteId }), ask.data);
    if (end.state === "unknown") return null;
    ctx.events.add(`step:top_up:${ask.quoteId}:end`, { type: "step", op: ask.quoteId, what: "top up", state: end.state === "done" ? "done" : "failed", ...(end.ref && { ref: end.ref }) });
    return end;
  },
};

const newLimits: AskHandler<LimitsInput> = {
  kind: "limits",
  async quote(ctx, ask: Ask<LimitsInput>) {
    const problem = limitsProblem(ask.data, ctx.now());
    if (problem !== null) return { gone: problem };
    const fingerprint = digest(ask.data), { state } = await ctx.limits();
    return {
      quoteId: `limits-${fingerprint}`, expiresAt: Math.min(ask.until, ask.data.until), heading: "Let your bot do this alone",
      // Where others hold now, a part that ends with these is news.
      lines: limitsLines(ask.data, ctx.now()).map(({ label, value, idle }) => ({ label, value, ...(idle && state !== "on" && { idle }) })),
      total: inChat() ? `at most ${mostAtRisk(ask.data)} at risk` : `nothing now, later at most ${mostAtRisk(ask.data)}`, costs: [], paidBy: "nobody",
      ...(state === "on" && { warning: "These limits take the place of the ones you have now. All counts start again." }), fingerprint,
    };
  },
  async approve(ctx, ask, _quote, run): Promise<AskEnd> {
    const problem = limitsProblem(ask.data, ctx.now());
    if (problem !== null) throw new BotFailure("expired", problem);
    return await saveLimits(ctx, run, ask.data, () => ctx.asks.get(ask.id)?.state === "replaced")
      ? { state: "done", outcome: `The new limits hold until ${when(ask.data.until)}.` } : { state: "replaced", outcome: "Everything was turned off meanwhile." };
  },
  decline: async () => ({ state: "declined", outcome: "The limits stay as they are." }),
  async settle(ctx, ask): Promise<AskEnd> {
    // Setting limits sends nothing, so what holds now is the whole answer.
    const { limits } = await ctx.limits();
    const set = limits !== null && limits.until === ask.data.until && limits.networkLamports === ask.data.networkLamports;
    return set ? { state: "done", outcome: `The new limits hold until ${when(ask.data.until)}.` } : { state: "failed", outcome: "The limits stay as they were." };
  },
};

export const module: BotModule = { name: "owner", tools: [answer, wallet], asks: [...[topUp, newLimits, gather, collect] as unknown as AskHandler<never>[], ...chatAsks],
  news: async ctx => { remind(ctx); return false; },
  tick: async ctx => { owedMoney(ctx, await ctx.reader.call("overview", { localOnly: true }), "AgenC"); } };
