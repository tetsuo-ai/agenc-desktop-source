/** "The second one", "that one is spam", "none of them": the question about a contest. What a yes to it does is in contest.ts and desk.ts. */
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";
import { BotFailure, type AskHandler, type BotContext, type ToolAnswer } from "../contract.js";
import { sol, sumWords, words as amountText } from "../money.js";
import { asked, plain, quoted, when } from "../words.js";
import { split } from "./asks.js";
import { deliveriesOf, FILE_OWNER, singleFile, waits } from "./contest.js";
import { failure, FOR_A_DECISION, type Desk } from "./desk.js";
import { digestOf, type Choice, type Order } from "./orders.js";

export interface ChooseAsk extends Choice { order: string }

const several = (count: number, one: string, more: string) => `${count} ${count === 1 ? one : more}`;
const titleOf = (order: Order) => quoted(order.wish.title);
type Delivery = ReturnType<typeof deliveriesOf>[number];
interface About { won?: Delivery; rest: Delivery[] }
/** Whom a choice is about, as the contest stands now. Null: that delivery is not there any more. */
function about(there: Delivery[], { winner, out }: Choice): About | null {
  const won = there.find(({ id }) => id === winner), rest = there.filter(({ id }) => winner ? id !== winner : out.includes(id));
  return winner ? won ? { won, rest } : null : rest.length > 0 ? { rest } : null;
}
const printOf = (order: Order, { won, rest }: About) => digestOf("choose", order.id, won?.id ?? null, rest.map(({ id }) => id));
/** "delivery 2", "all 3 deliveries". */
const named = (rows: Delivery[], all: number): string => rows.length === 1 ? `delivery ${rows[0]!.number}` : `${rows.length === all ? "all " : ""}${rows.length} deliveries`;

/** "The second one", or with `out` "that one is spam" and "none of them": one question about it. `part` missing: the only one, or for `out` all. */
export async function choose(desk: Desk, id: string, part: number | undefined, out = false): Promise<ToolAnswer> {
  const { order, job } = await desk.lookAt(id), title = titleOf(order), no = (message: string) => new BotFailure("bad_input", message, "now");
  if (order.state !== "delivered" || order.payBy! <= desk.ctx.now()) return { ok: true, text: desk.say(order), data: desk.data(order) };
  const all = deliveriesOf(order, job ?? await desk.job(order)), there = all.filter(waits), one = part === undefined ? there.length === 1 ? there[0] : undefined : all.find(({ number }) => number === part);
  if (part !== undefined && !one) throw no(`${title} has no delivery ${part}. Read it once more.`);
  if (one && !waits(one)) throw no(`Delivery ${one.number} of ${title} was turned down.`);
  if (!out && one && singleFile(one)) throw new BotFailure("failed", FILE_OWNER);
  if (!one && !out) throw no(`${title} has ${there.length} deliveries. Say with part which one the person chose, ${there.map(({ number }) => number).join(" or ")}.`);
  const choice = out ? { out: (one ? [one] : there).map(row => row.id) } : { winner: one!.id, out: [] }, it = about(there, choice);
  if (!it) throw new BotFailure("gone", desk.say(order));
  const ask = desk.ctx.asks.open<ChooseAsk>({ kind: "choose", subject: order.id, title: out ? `Turn down ${named(it.rest, there.length)} of ${quoted(order.wish.title, 26)}` : `Prize of ${quoted(order.wish.title, 34)} to delivery ${one!.number}`,
    reason: "", by: order.by, data: { order: order.id, ...choice }, until: order.payBy, fingerprint: printOf(order, it), replaces: true });
  return asked(ask, "", desk.data(order));
}

export function chooseAsk(deskOf: (ctx: BotContext) => Desk): AskHandler<ChooseAsk> {
  async function look(ctx: BotContext, data: ChooseAsk): Promise<About & { desk: Desk; order: Order; job: JobView; all: number } | { gone: string }> {
    const desk = deskOf(ctx), { order, job: now } = await desk.lookAt(data.order);
    if (order.state !== "delivered") return { gone: desk.say(order) };
    const job = now ?? await desk.job(order), there = deliveriesOf(order, job).filter(waits), it = about(there, data);
    return it ? { desk, order, job, all: there.length, ...it } : { gone: `That delivery is not there any more. ${desk.say(order)}` };
  }
  return {
    kind: "choose",
    async quote(ctx, { data }) {
      const seen = await look(ctx, data);
      if ("gone" in seen) return seen;
      const { desk, order, job, all, won, rest } = seen, title = quoted(order.wish.title, 60), { price } = order.wish, fingerprint = printOf(order, seen), one = rest.length === 1;
      const delivery = won && await desk.delivery(order, job, won.id);
      const { contestQuote: first } = (await ctx.reader.call("jobs.quoteContest", { jobId: job.id, entryId: (rest[0] ?? won!).id, action: rest.length ? "reject" : "winner", reason: "-" }).catch(error => { throw failure(error); })).job;
      // The record that the marketplace keeps of whoever turns something down is paid once, with the first. What each step costs moves a little.
      const cost = BigInt(first!.recordCost.lamports) + 2n * BigInt(first!.networkFee.lamports) * BigInt(rest.length + (won ? 1 : 0)), lacks = await desk.lacks([sol(cost)], FOR_A_DECISION);
      const early = order.due && order.due > ctx.now() ? order.due : null;
      return {
        quoteId: `choose:${fingerprint}`, expiresAt: Math.min(ctx.now() + 5 * 60_000, order.payBy!), fingerprint,
        heading: won ? `Give the prize of ${title} to delivery ${won.number}` : `Turn down ${named(rest, all)} of ${title}`,
        lines: [
          ...(won ? [{ label: "Worker", value: won.recipient }, { label: "Of that", value: split(price, order.feeBps)! }].filter(({ value }) => value) : []),
          ...(won && rest.length ? [{ label: "The others", value: `${several(rest.length, "other delivery gets", "other deliveries get")} nothing.` }] : []),
          { label: "What follows", value: won ? `The money goes out at once and cannot come back. The contest is over then${early ? ", also for anybody who still works on it" : ""}.`
            : `${one ? "It gets" : "They get"} nothing, for good.${early ? ` ${one ? "Its place is" : "Their places are"} free for somebody else until ${when(early)}.` : rest.length === all ? " The prize comes back to the bot's wallet." : ""}` },
          { label: "Network", value: `up to ${amountText(sol(cost))}` },
          ...(delivery?.files.length ? [{ label: "Files", value: delivery.files.map(file => `${plain(file.name, 64)} (${file.bytes.toLocaleString("en-US")} bytes)`).join(", "), theirs: true as const }] : []),
        ],
        ...(delivery && { text: plain(delivery.text, 300_000) }),
        total: `${won ? `${amountText(price)} and ` : ""}up to ${sumWords([sol(cost)])}`, costs: won ? [price, sol(cost)] : [sol(cost)], paidBy: "bot", ...(lacks && { warning: lacks }),
      };
    },
    async approve(ctx, { data }, { fingerprint, costs }, run) {
      const seen = await look(ctx, data);
      if ("gone" in seen) return { state: "gone", outcome: seen.gone };
      const { desk, order, won, rest } = seen;
      if (printOf(order, seen) !== fingerprint) throw new BotFailure("changed", "The deliveries changed. Nothing was sent.", "now");
      return desk.turn(order.id, open => desk.choose(open, { ...(won && { winner: won.id }), out: rest.map(row => row.id), most: costs.at(-1)!.units }, run));
    },
    decline: async (ctx, { data }) => ({ state: "declined", outcome: `Nothing was sent. ${deskOf(ctx).say(deskOf(ctx).order(data.order))}` }),
    settle: (ctx, { data }) => deskOf(ctx).turn(data.order, order => deskOf(ctx).chosen(order, data)),
  };
}
