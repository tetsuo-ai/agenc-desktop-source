/**
 * Stars for work that was paid. For a hired service they stand on the marketplace, alone. For a posted job they stand on
 * its public page together with a few words. Neither can be changed or taken back.
 */
import { nothingSent } from "../background/asks.js";
import { BotFailure, type AskEnd, type AskHandler, type BotContext, type ToolAnswer } from "../contract.js";
import { amountOf, shortSol, words as amountText } from "../money.js";
import { asked, inChat, plain, quoted } from "../words.js";
import { failure, FOR_A_DECISION, pageOf, type Desk } from "./desk.js";
import { digestOf, ENDED, isContest, type Order } from "./orders.js";

export interface RateAsk { order: string; stars: number; words: string }

/** A question to the person holds all of it. */
const MAX_WORDS = 300;
const count = (stars: number) => stars === 1 ? "1 star" : `${stars} stars`;
const titleOf = (order: Order) => quoted(order.wish.title);
const jobOf = (order: Order) => order.tries.at(-1)!.job!;
const already = (order: Order) => `${titleOf(order)} has ${count(order.rated!)} from you already. They stay.`;
/** Stars need the open order, and as long as it is open it holds a place of its service. So AgenC closes it soon. */
const late = (order: Order) => `${titleOf(order)} takes no stars any more. They count only within a minute after the payment, then the order is closed.`;
const stepOf = (quoteId: string) => ({ key: `step:rate:${quoteId}`, op: quoteId, what: "rate" });

export async function rate(desk: Desk, id: string, stars: number | undefined, said: string | undefined): Promise<ToolAnswer> {
  if (id.startsWith("job-")) throw new BotFailure("bad_input", "This bot did that job itself, and only its buyer can rate it.");
  const order = await desk.look(id), title = titleOf(order), words = plain(said, 2_000).replace(/\s+/g, " ");
  if (order.state !== "paid") throw new BotFailure("bad_input", `${title} ${ENDED.has(order.state) ? "was never paid" : "is not paid yet"}, and only paid work can be rated.`);
  if (isContest(order)) throw new BotFailure("bad_input", `${title} was a contest, and the marketplace takes no stars for one.`);
  // The marketplace's program counts stars only where its own fee came in SOL.
  if (order.wish.kind === "hire" && order.wish.price.asset !== "SOL") throw new BotFailure("bad_input", `${title} was paid in USDC, and the marketplace takes stars only for services paid in SOL.`);
  if (stars === undefined) throw new BotFailure("bad_input", "Say how many stars, 1 to 5, as the person named them.", "now");
  if (order.rated === stars) return { ok: true, text: already(order), data: desk.data(order) };
  if (order.rated) throw new BotFailure("gone", already(order));
  if (order.wish.kind === "post" && !words)
    throw new BotFailure("bad_input", "A posted job takes stars only together with a few words, and both are public. Write one short sentence from what the person said and call this again with words. It comes back as a question, so nothing is published before their yes.", "now");
  if (words.length > MAX_WORDS) throw new BotFailure("bad_input", `Write at most ${MAX_WORDS} letters.`, "now");
  const ask = desk.ctx.asks.open<RateAsk>({ kind: "rate", subject: `${order.id}:stars`, title: `Give ${quoted(order.wish.title, 34)} ${count(stars)}`, reason: "", by: order.by,
    data: { order: order.id, stars, words }, fingerprint: printOf(order, stars, words), replaces: true });
  // In the chat the question says all of it by itself.
  return asked(ask, inChat() ? "" : `${order.wish.kind === "post" ? "Words about" : "Stars for"} ${title} need a yes.`, desk.data(order));
}
const printOf = (order: Order, stars: number, words: string) => digestOf("rate", order.id, stars, words);

function done(desk: Desk, order: Order, { stars, words }: RateAsk, cost: string): AskEnd {
  order.rated = stars;
  desk.book.save(order);
  const title = titleOf(order), page = pageOf(order);
  return { state: "done", ref: order.id, outcome: order.wish.kind === "post"
    ? `The review of ${title} is public now: ${count(stars)}, "${words}"${page ? ` It stands at ${page}` : ""}`
    : `${title} has ${count(stars)} from you now, for everybody to see.${cost && ` That cost ${cost} for the network.`}${words && " A service gets stars alone, so the words were not published."}` };
}

export function rateAsk(deskOf: (ctx: BotContext) => Desk): AskHandler<RateAsk> {
  return {
    kind: "rate",
    async quote(ctx, { data }) {
      const desk = deskOf(ctx), order = desk.order(data.order), { stars, words } = data, title = quoted(order.wish.title, 60);
      if (order.rated) return { gone: already(order) };
      const fingerprint = printOf(order, stars, words), its = { fingerprint, paidBy: "bot" as const, reviewJob: jobOf(order) };
      if (order.wish.kind === "post") return { ...its, quoteId: `review:${fingerprint}`, expiresAt: ctx.now() + 5 * 60_000, heading: `Publish this about ${title}`,
        lines: [{ label: "Stars", value: `${stars} of 5` }, { label: "Words", value: `"${words}"` }, { label: "Public", value: "anybody can read it, and it stays" }], total: "nothing", costs: [] };
      const quote = await ctx.reader.call("jobs.ratingQuote", { jobId: jobOf(order), score: stars })
        .catch((error: unknown) => { if ((error as { code?: string }).code === "NOT_ALLOWED") return null; throw failure(error); });
      if (!quote) return { gone: late(order) };
      const cost = amountOf(quote.maximumDebit), lacks = await desk.lacks([cost], FOR_A_DECISION);
      if (lacks) throw new BotFailure("low_money", `${lacks} Nothing was sent.`, "later");
      return { ...its, quoteId: quote.id, expiresAt: quote.expiresAt, heading: `Give ${title} ${count(stars)}`,
        lines: [{ label: "Public", value: "Everybody can see it, and it stays." }, { label: "Network", value: `${amountText(cost)}, not returned` }], total: amountText(cost), costs: [cost] };
    },
    approve: (ctx, { data }, { quoteId, costs }, run) => deskOf(ctx).turn(data.order, async order => {
      const desk = deskOf(ctx), jobId = jobOf(order), { stars, words } = data;
      if (order.rated) return { state: "gone", outcome: already(order) };
      if (order.wish.kind === "post") {
        // It costs nothing, and the site takes the same review once however often it is sent.
        for (let left = 1; ; left--) try { await run("jobs.publishReview", { jobId, stars, text: words }); return done(desk, order, data, ""); }
        catch (error) {
          // Signed for another try whose answer never came. That one can be public by now, and there is one for each job.
          if ((error as { code?: string }).code === "BAD_REQUEST") return { state: "failed", outcome: "Nothing was published. Other words for this job are signed already and may stand there. Only the same stars and words as before can be sent again." };
          if (!left) return { state: "failed", outcome: "agenc.ag did not answer, so the review may not stand there yet. When the person still wants it, call this again with the same stars and words: nothing is published twice." };
        }
      }
      const { key, op, what } = stepOf(quoteId), end = (state: "done" | "failed") => { ctx.events.add(`${key}:end`, { type: "step", op, what, state, ref: order.id }); };
      ctx.events.add(key, { type: "step", op, what, state: "begun", ref: order.id });
      try { await run("jobs.rate", { jobId, score: stars, ratingQuoteId: quoteId }); }
      catch (error) {
        if (!nothingSent(error)) throw error;
        end("failed");
        if ((error as { code?: string }).code === "NOT_ALLOWED") return { state: "gone", outcome: late(order) };
        throw failure(error);
      }
      end("done");
      return done(desk, order, data, shortSol(amountText(costs[0]!)));
    }),
    decline: async () => ({ state: "declined", outcome: "Nothing was published." }),
    settle: (ctx, { data, quoteId }) => deskOf(ctx).turn(data.order, async order => {
      let given: boolean;
      if (order.wish.kind === "post") given = "creatorReview" in (await ctx.reader.call("jobs.get", { jobId: jobOf(order) })).job;
      else {
        const outcome = quoteId ? await ctx.reader.call("wallet.operationOutcome", { id: quoteId }) : null;
        if (outcome?.state === "pending") return null;
        given = outcome?.state === "confirmed";
        if (quoteId) ctx.events.add(`${stepOf(quoteId).key}:end`, { type: "step", op: quoteId, what: "rate", state: given ? "done" : "failed", ref: order.id });
      }
      return given ? done(deskOf(ctx), order, data, "") : { state: "failed", outcome: `The stars for ${titleOf(order)} did not arrive. Nothing was published.`, ref: order.id };
    }),
  };
}
