/**
 * `gather`: all the money of its person's own purse comes into the bot's wallet, with one yes (beside.ts). No data, the
 * subject is "beside". The USDC goes first, the SOL there pays its way.
 */
import { createHash } from "node:crypto";
import type { TransferQuote } from "../../../../vendor/agenc-wallet/money-operations.js";
import { messagesRestricted, transferCosts } from "../money-policy.js";
import { nothingSent } from "../background/asks.js";
import { BotFailure, type Amount, type AskEnd, type AskHandler, type BotContext, type Quote } from "../contract.js";
import { amountOf, refusedWords, sum, sumWords, words } from "../money.js";
import { beside } from "./beside.js";

const move = (ctx: BotContext, { asset, units }: Amount, all = false): Promise<TransferQuote> => ctx.reader.call("wallet.transferQuote", asset === "USDC"
  ? { kind: "fund", agentId: ctx.agentId, asset, amount: { units } } : { kind: "fund", agentId: ctx.agentId, asset, amount: all ? "all" : { lamports: units } });
const costsOf = (quote: TransferQuote): Amount[] => quote.asset === "USDC" ? [amountOf(quote.credit), amountOf(quote.fee), amountOf(quote.rent)] : [amountOf(quote.maximumDebit)];
/** The moves behind the figures that were shown. */
const moves = new WeakMap<Quote, readonly TransferQuote[]>();
const came = (what: readonly string[], rest = ""): AskEnd => ({ state: "done", outcome: `${what.join(" and ")} came into the bot's wallet.${rest}` });
const ON_ITS_WAY: AskEnd = { state: "unknown", outcome: "It is on its way. AgenC looks after it and does not send it again." };

export const gather: AskHandler<null> = {
  kind: "gather",
  async quote(ctx) {
    const there = beside(await ctx.reader.call("overview", { fresh: true }));
    if (there === null) throw new BotFailure("offline", "The money there could not be read. Nothing was sent. Try again in a minute.", "later");
    const quotes: TransferQuote[] = [];
    const limited = messagesRestricted(ctx.paths);
    // Each asset is a separate debit and receives a new, priced decision.
    for (const amount of limited ? there.slice(0, 1) : there) {
      // A little SOL beside the USDC can be just enough for its way.
      try { quotes.push(await move(ctx, amount, true)); } catch (error) { if (!quotes.length || !nothingSent(error)) throw error; }
    }
    if (!quotes.length) return { gone: "Nothing is left there. All of it is in the bot's wallet." };
    const last = quotes.at(-1)!;
    if (limited && (last.kind !== "fund" || last.recipient !== ctx.bot))
      throw new BotFailure("changed", "The receiving wallet changed. Nothing was sent.");
    const costs = limited ? transferCosts(ctx.paths, last) : sum(quotes.flatMap(costsOf));
    const quote: Quote = {
      quoteId: quotes.map(({ id }) => id).join(" "), expiresAt: Math.min(...quotes.map(({ expiresAt }) => expiresAt)), heading: limited ? "Bring money into the bot's wallet" : "Bring all money from the person's own wallet into the bot's wallet",
      lines: [
        ...(limited ? [{ label: "To", value: last.recipient }] : []),
        { label: "Comes over", value: sumWords(quotes.map(({ credit }) => amountOf(credit))) },
        { label: "Network", value: sumWords(quotes.flatMap(quote => [amountOf(quote.fee), ...(quote.asset === "USDC" ? [amountOf(quote.rent)] : [])])) },
        { label: "Stays there", value: `at most ${words(amountOf(last.asset === "USDC" ? last.retainedSol : last.retained))}, for the network` },
      ],
      total: sumWords(costs), costs, paidBy: "owner", warning: "What the bot's wallet holds is the most your bot can ever lose.",
      // All of it stays the same wish when more came in meanwhile.
      fingerprint: createHash("sha256").update(JSON.stringify(quotes.map(({ asset, payer, recipient }) => [asset, payer, recipient]))).digest("hex").slice(0, 32),
    };
    moves.set(quote, quotes);
    return quote;
  },
  async approve(ctx, ask, quote, run): Promise<AskEnd> {
    const done: string[] = [];
    const plan = moves.get(quote);
    if (!plan?.length || (messagesRestricted(ctx.paths) && (plan.length !== 1 || plan[0]!.kind !== "fund" ||
        plan[0]!.recipient !== ctx.bot || plan[0]!.id !== quote.quoteId)))
      throw new BotFailure("changed", "The transfer changed. Ask again. Nothing was sent.");
    for (const shown of plan) {
      const amount = amountOf(shown.credit), what = `bring over ${words(amount)}`;
      let { id } = shown, key = "", begun = false;
      try {
        // The move before this one changed what is left there, so the same amount gets figures of its own.
        if (done.length) ({ id } = await move(ctx, amount));
        ctx.events.add(key = `step:gather:${ask.id}:${id}`, { type: "step", op: id, what, state: "begun" });
        begun = true;
        const outcome = await run("wallet.confirmTransfer", { id });
        if (outcome.state === "pending") return ON_ITS_WAY;
        ctx.events.add(`${key}:end`, { type: "step", op: id, what, state: outcome.state === "confirmed" ? "done" : "failed", ref: outcome.signature });
        if (outcome.state === "failed") return done.length ? came(done, ` The rest is where it was. ${refusedWords(outcome)}`) : { state: "failed", outcome: refusedWords(outcome), ref: outcome.signature };
        done.push(words(amount));
      } catch (error) {
        if (begun && nothingSent(error)) ctx.events.add(`${key}:end`, { type: "step", op: id, what, state: "failed" });
        // What came over before stays said. Whether this one went out is found out like every other.
        if (!done.length) throw error;
        return begun && !nothingSent(error) ? ON_ITS_WAY : came(done, " The rest is where it was.");
      }
    }
    return came(done);
  },
  decline: async () => ({ state: "declined", outcome: "Nothing was sent. That money stays where it is." }),
  async settle(ctx, ask): Promise<AskEnd | null> {
    const done: string[] = [];
    for (const { key, op, what } of ctx.events.last("step", 200).filter(event => event.state === "begun" && event.key.startsWith(`step:gather:${ask.id}:`)).reverse()) {
      const outcome = await ctx.reader.call("wallet.operationOutcome", { id: op });
      if (outcome?.state === "pending") return null;
      ctx.events.add(`${key}:end`, { type: "step", op, what, state: outcome?.state === "confirmed" ? "done" : "failed", ...(outcome && { ref: outcome.signature }) });
      if (outcome?.state === "confirmed") done.push(what.replace(/^bring over /, ""));
    }
    return done.length ? came(done) : { state: "failed", outcome: "Nothing was sent." };
  },
};
