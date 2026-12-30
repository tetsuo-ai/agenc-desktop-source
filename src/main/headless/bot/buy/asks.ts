import { messagesRestricted } from "../money-policy.js";
/**
 * What the owner decides about orders: hire, post, pay, ask for changes, turn down.
 *
 * Every figure on the screen comes from the wallet at the moment the ask is opened. A yes sends exactly that quote,
 * and the wallet service checks it once more together with the passphrase. Nothing in this file can approve anything.
 */
import type { ReviewQuote } from "../../../../vendor/agenc-wallet/reviews.js";
import type { ApprovalView, JobResult, JobView } from "../../../../vendor/agenc-wallet/types.js";
import { BotFailure, NoAnswer, type Amount, type Ask, type AskHandler, type BotContext, type Quote, type QuoteAnswer } from "../contract.js";
import { amountOf, sol, sumWords, words as amountText } from "../money.js";
import { plain, quoted, when } from "../words.js";
import { ASKED, providerFile, requireTextReview, brief, costsOf, FOR_A_DECISION, FOR_AN_ORDER, failure, moreSol, needsMore, orderPrint, reviewPrint, whenIn, type Desk, type ReviewKind } from "./desk.js";
import { digestOf, isContest, type Order } from "./orders.js";

export interface OrderAsk { order: string }
export interface ReviewAsk extends OrderAsk {
  reason?: string;
  /** Sets it apart from one with the same words that got a no. */
  again?: number;
  /** What waited about this delivery until now. */
  after?: ReviewKind;
}
type DeskOf = (ctx: BotContext) => Desk;
type Line = Quote["lines"][number];

const line = (label: string, value: string | null | undefined): Line[] => value ? [{ label, value }] : [];
/** The wallet writes this one itself. The files stand on their own line. */
const own = (checks: readonly string[] | undefined): string[] => (checks ?? []).filter(check => !check.startsWith("Agreed outputs v1: ")).map(check => plain(check, 300));
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function split(price: Amount, bps: number | undefined): string | null {
  if (bps === undefined) return null;
  const fee = BigInt(price.units) * BigInt(bps) / 10_000n;
  return `${amountText({ ...price, units: (BigInt(price.units) - fee).toString() })} to the worker, ${amountText({ ...price, units: fee.toString() })} to the marketplace`;
}

/** "24 hours", "7 days". */
function span(seconds: number): string {
  const hours = Math.round(seconds / 3_600);
  return hours >= 72 && hours % 24 === 0 ? `${hours / 24} days` : count(hours, "hour", "hours");
}

function record(service: NonNullable<ApprovalView["service"]>): string {
  const jobs = service.jobsDone === 0 ? "no paid job yet" : `${count(service.jobsDone, "paid job", "paid jobs")} for ${count(service.buyers, "buyer", "buyers")}`;
  return service.rating === null ? jobs : `${service.rating.toFixed(1)} of 5 from ${count(service.ratingCount, "rating", "ratings")}, ${jobs}`;
}

// Restricted questions include what was shown in their approval identity.
// Preserve seconds and the year. A relative countdown changes while the person reads.
function deadline(ctx: BotContext, ms: number) {
  if (!messagesRestricted(ctx.paths)) return whenIn(ms, ctx.now());
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > 8_640_000_000_000_000)
    throw new BotFailure("changed", "Check the deadline again before approving.");
  return new Date(ms).toISOString().replace("T", " ").replace(/(\.000)?Z$/, " UTC");
}

async function orderQuote(ctx: BotContext, desk: Desk, order: Order, approval: ApprovalView): Promise<Quote> {
  const { wish } = order;
  const { service, terms } = approval;
  const price = amountOf(approval.price);
  const costs = costsOf(approval), total = costs.at(-1)!;
  const beside = sol(BigInt(total.units) - (price.asset === "SOL" ? BigInt(price.units) : 0n));
  // The pinned wallet includes creation, pinning, moderation, settlement or
  // cancellation, and cleanup in deposits. Do not count those fees twice.
  if (messagesRestricted(ctx.paths)) {
    const deposit = BigInt(approval.deposits.lamports);
    if (approval.terms?.contest || approval.contestCosts ||
        !approval.total || deposit !== BigInt(beside.units) || deposit <= 0n ||
        !approval.networkFees || BigInt(approval.networkFees.lamports) <= 0n ||
        BigInt(approval.networkFees.lamports) > deposit || BigInt(price.units) <= 0n)
      throw new BotFailure("off", "No complete job quote including later network fees. Nothing was sent.");
  }
  const back = BigInt(approval.refundableDeposit?.lamports ?? "0");
  const checks = own(approval.acceptance);
  const lacks = await desk.lacks(costs, FOR_AN_ORDER);
  const contest = terms?.contest, once = BigInt(approval.contestCosts?.registrationRent.lamports ?? 0) + BigInt(approval.contestCosts?.registrationStake.lamports ?? 0);
  return {
    quoteId: approval.id, expiresAt: approval.expiresAt, fingerprint: orderPrint(order, approval),
    heading: wish.kind === "hire" ? `Hire ${quoted(service?.name ?? wish.title)}` : contest ? `Hold the contest ${quoted(wish.title, 60)}` : `Post ${quoted(wish.title, 60)} as a public job`,
    lines: [
      ...line("Contest", contest && `up to ${contest.maxEntries} can deliver until ${when(terms.deadline * 1_000)}. The one you choose gets the prize. Without a choice until ${when(contest.releaseAt * 1_000)} everybody who delivered gets an equal share of it.`),
      // The screen repeats this one right above the passphrase.
      ...line("To", contest ? null : wish.kind === "hire" ? `the provider of ${quoted(service?.name ?? wish.title)}, once you accept the delivery`
        : "whoever takes the job, once you accept the delivery"),
      // Anybody can give a service any name. The address is only its provider's.
      ...line("Provider", wish.kind === "hire" ? service?.provider : null),
      ...line(wish.kind === "hire" ? "Price" : "Reward", amountText(price)),
      ...line("Of that", split(price, approval.marketFee?.bps)),
      ...line("Operator", terms?.hire && terms.hire.operatorFeeBps > 0 ? `up to ${amountText(amountOf(terms.hire.operatorFee))} of the price` : null),
      ...line("Network", `up to ${amountText(sol(approval.fees.lamports))} for fees and for the job's record, not returned`),
      ...line("Registration", once > 0n ? `${amountText(sol(once))} once, the same that the bot needs for paid work` : null),
      ...line("Deposit", back > 0n ? `${amountText(sol(back))}, comes back when the ${contest ? "contest is over" : "job is done"}` : null),
      ...line("Deliver by", terms && deadline(ctx, terms.deadline * 1_000)),
      ...line("Your review", contest ? null : `${span(wish.reviewSecs)} after the delivery. Then it is paid by itself.`),
      ...line("Files", wish.files.join(", ")),
      ...line("Public", wish.kind === "post" ? "Everybody can read the text and take the job." : null),
      ...line("Its record", service && (service.record === "ready" ? record(service) : "could not be read just now")),
    ],
    text: [plain(approval.request), checks.length > 0 ? `Checks:\n${checks.map(check => `- ${check}`).join("\n")}` : ""].filter(Boolean).join("\n\n"),
    total: `${amountText(price)} and up to ${amountText(beside)}`, costs,
    paidBy: BigInt(approval.fromMain.lamports) > 0n ? "owner" : "bot",
    ...(lacks && { warning: lacks }),
    // The bot wrote it, and everybody can read it once it is sent.
    ...({ textBy: "bot" } as const),
  };
}

export function cancelAsk(deskOf: DeskOf): AskHandler<{ order: string; job: string }> {
  return {
    kind: "cancel",
    quote: (ctx, ask) => deskOf(ctx).turn(ask.data.order, async order => {
      const unavailable = { gone: "This job is no longer waiting for a worker. Nothing was cancelled." };
      if (order.state !== "placed" || isContest(order) || order.tries.at(-1)?.job !== ask.data.job) return unavailable;
      const job = await deskOf(ctx).job(order);
      if (job.id !== ask.data.job || job.status !== "waiting") return unavailable;
      const back = job.refund;
      if (!job.canRefund || !job.refundQuote || job.refundUnread || !back ||
          back.fees.mint || back.record?.mint || BigInt(back.fees.lamports) <= 0n ||
          BigInt(back.record?.lamports ?? 0) < 0n || !["agent", "main"].includes(back.to))
        throw new BotFailure("off", "No confirmed refund and cancellation costs. Nothing was cancelled.");
      const amount = amountOf(back.back);
      if (amount.asset !== order.wish.price.asset || amount.units !== order.wish.price.units)
        throw new BotFailure("changed", "The refund changed. Nothing was cancelled.");
      const costs = [sol(BigInt(back.fees.lamports) + BigInt(back.record?.lamports ?? 0))];
      return {
        heading: "Cancel " + quoted(order.wish.title) + "?",
        quoteId: digestOf(ask.id, job.id, back.to, amount, costs), expiresAt: ctx.now() + 60_000,
        fingerprint: digestOf("cancel", order.id, job.id, amount, back.to, back.record?.lamports),
        lines: [{ label: "Order", value: order.id }, { label: "Job", value: job.id },
          { label: "Back", value: amountText(amount) + (back.to === "main" ? " to the main balance" : " to the paying agent") },
          { label: "Network", value: "up to " + amountText(amountOf(back.fees)) + " to cancel and close" },
          ...line("Record", back.record && amountText(amountOf(back.record)))],
        costs, total: sumWords(costs), paidBy: "bot" as const,
      };
    }),
    approve: (ctx, ask, _quote, run) => deskOf(ctx).turn(ask.data.order, order =>
      deskOf(ctx).cancelApproved(order, ask.data.job, run)),
    decline: async () => ({ state: "declined", outcome: "The order was left open." }),
    settle: async (ctx, ask) => {
      const desk = deskOf(ctx), order = desk.order(ask.data.order);
      if (order.tries.at(-1)?.job !== ask.data.job) return null;
      const job = await desk.job(order);
      return job.id === ask.data.job && job.status === "refunded" ? { state: "done", outcome: "Refund confirmed." } : null;
    },
  };
}

export function orderAsk(kind: "hire" | "post", deskOf: DeskOf): AskHandler<OrderAsk> {
  return {
    kind,
    quote: (ctx, ask) => deskOf(ctx).turn(ask.data.order, async order => {
      const desk = deskOf(ctx);
      const approval = await desk.quote(order);
      return "gone" in approval ? approval : orderQuote(ctx, desk, desk.order(order.id), approval);
    }),
    approve: (ctx, ask, quote, run) => deskOf(ctx).turn(ask.data.order, order =>
      deskOf(ctx).approve(order, ask.id, quote.quoteId, quote.costs, () => run("approvals.decide", { approvalId: quote.quoteId, approve: true }))),
    decline: (ctx, ask) => deskOf(ctx).turn(ask.data.order, order => deskOf(ctx).decline(order, ask.id)),
    settle: (ctx, ask) => deskOf(ctx).settled(ask.data.order),
  };
}

/** One delivery with the terms the wallet decides on now. What was shown and what is sent are read the same way. */
interface Review { order: Order; job: JobView; terms: ReviewQuote; delivery: JobResult | null; unread: string | null }

/** A payment waits for the text of the delivery. A request that refuses it waits this long: whoever made the delivery can keep it at a place of their own, which answers when it likes. */
const TEXT_MS = 10_000;
function within<T>(ms: number, read: Promise<T>): Promise<T> {
  if (ms === Infinity) return read;
  let timer: NodeJS.Timeout | undefined;
  read.catch(() => { /* It came too late to be told. */ });
  const late = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new NoAnswer("The text of this delivery could not be read just now.")), ms); });
  return Promise.race([read, late]).finally(() => clearTimeout(timer));
}

/** `textMs`: how long the text of the delivery is waited for. 0: it is not read. */
async function review(ctx: BotContext, desk: Desk, id: string, textMs: number): Promise<Review | { gone: string }> {
  // This look takes its own turn, so a payment that happened meanwhile is known before anything is shown.
  const { order, job: now } = await desk.lookAt(id);
  if (order.state !== "delivered") return { gone: desk.say(order) };
  const jobId = order.tries.at(-1)!.job!;
  const [job, { quote }] = await Promise.all([now ?? desk.job(order), ctx.reader.call("jobs.reviewRecord", { jobId, termsOnly: true })]).catch(error => { throw failure(error); });
  if (!quote) throw new NoAnswer("The terms of this delivery could not be read. Try again in a minute.");
  let delivery: JobResult | null = null, unread: string | null = null;
  if (textMs > 0) try { delivery = await within(textMs, desk.delivery(order, job)); }
  catch (error) { unread = failure(error).message; }
  if (delivery && delivery.hash !== quote.deliveryHash) throw new BotFailure("busy", "A new delivery came in this moment. Look at it again.", "now");
  return { order, job, terms: quote, delivery, unread };
}

/** What the wallet wants to know about the screen: which delivery, and exactly which text and files were on it. */
function shown({ job, terms, delivery }: Review) {
  const files = delivery!.files.map(file => [file.name, file.type, file.bytes, file.sha256]);
  return { jobId: job.id, claim: terms.claim!, generation: terms.claimGeneration!, round: terms.submissionCount, hash: delivery!.hash!,
    displayHash: digestOf(delivery!.text, files) };
}
/**
 * A yes is for exactly this: the delivery with its round and the costs, the reason, and for a payment the text and files on
 * the screen. A request that refuses a delivery names it by its fingerprint, so it holds whether or not the text can be read in that moment.
 */
const reviewId = (kind: ReviewKind, seen: Review, reason: string) =>
  digestOf(kind, seen.terms.id, kind !== "pay" ? seen.terms.deliveryHash : seen.delivery ? shown(seen).displayHash : null, reason);

const FOLLOWS: Record<ReviewKind, string> = {
  pay: "The money goes to the worker at once and cannot come back.",
  changes: "The worker gets your words and delivers again. The money stays held.",
  turn_down: "The worker has 72 hours to dispute it with a bond. If nobody does, the money comes back then.",
};

/**
 * A yes counts only once all of its page was shown, and without a yes the delivery is paid by itself. How long a delivery is
 * decides whoever made it. So under a request that refuses it stands its beginning, never more than a few parts of a window.
 */
const BEGINNING = { lines: 12, letters: 1_200 };
function beginning(text: string): string {
  const first = plain(text.split("\n", BEGINNING.lines).join("\n"), BEGINNING.letters);
  return first === text || first.endsWith("…") ? first : `${first}\n…`;
}

/** The ways a delivery can go. Every request leads to the other two. What each of them costs stands in its own request. */
const WAYS: readonly ({ choice: ReviewKind } & NonNullable<Quote["instead"]>[number])[] = [
  { choice: "pay", label: "Pay for it after all" },
  { choice: "turn_down", label: "Turn it down and get the money back", question: "Why? The worker and everybody else can read it." },
  { choice: "changes", label: "Ask for changes", question: "What is missing? The worker and everybody else can read it." },
];

export function reviewAsk(kind: ReviewKind, deskOf: DeskOf): AskHandler<ReviewAsk> {
  const reasonOf = (ask: Ask<ReviewAsk>) => kind === "pay" ? "" : ask.data.reason ?? "";

  async function quote(ctx: BotContext, ask: Ask<ReviewAsk>): Promise<QuoteAnswer> {
    const desk = deskOf(ctx);
    const seen = await review(ctx, desk, ask.data.order, kind === "pay" ? Infinity : TEXT_MS);
    if ("gone" in seen) return seen;
    const { order, job, terms, delivery, unread } = seen;
    const price = order.wish.price, reason = reasonOf(ask);
    const file = providerFile(delivery) ?? providerFile(job.result);
    if (kind === "pay") requireTextReview(file);
    if (kind === "pay" && (!delivery || terms.canPay !== true)) {
      const why = unread ?? (terms.missingRequiredFiles?.length ? `A required file is missing: ${terms.missingRequiredFiles.join(", ")}.` : terms.paymentBlockedReason ?? "The files of this delivery are still being checked.");
      throw new BotFailure(terms.canPay === null ? "busy" : "failed", `${why} It cannot be paid from here now. ${desk.payLine(order)}`, terms.canPay === null ? "later" : "never");
    }
    if (kind !== "pay" && !terms.actions.includes(kind === "changes" ? "change" : "reject")) return { gone: "This decision is not possible for this delivery any more." };
    const worker = job.parties?.workerWallet;
    const cost = sol((kind === "turn_down" ? terms.rejectionTotal : terms.fee).lamports);
    const files = delivery?.files ?? [];
    const possible = { pay: !file && delivery !== null && terms.canPay === true, turn_down: terms.actions.includes("reject"), changes: terms.actions.includes("change") };
    const instead = WAYS.filter(({ choice }) => choice !== kind && possible[choice]).map(way => ({ ...way }));
    const whole = delivery ? plain(delivery.text, 300_000) : "", text = kind === "pay" ? whole : beginning(whole);
    // With its terms the wallet service says what the bot's wallet lacks for each decision. An older one does not.
    const short = terms.missing?.[({ pay: "approve", changes: "change", turn_down: "reject" } as const)[kind]];
    const lacks = terms.missing ? short ? needsMore(moreSol(BigInt(short.lamports))) : null : await desk.lacks([cost], FOR_A_DECISION);
    const warning = lacks ?? (terms.textAsFile ? `The worker sent one text in place of the file.${text === whole ? " Read all of it." : ""}` : unread);
    return {
      quoteId: reviewId(kind, seen, reason), expiresAt: Math.min(ctx.now() + 5 * 60_000, terms.reviewEndsAt), fingerprint: reviewPrint(order, kind, reason, ask.data.again),
      heading: { pay: `Pay for ${quoted(order.wish.title, 60)}`, changes: `Ask for changes to ${quoted(order.wish.title, 60)}`, turn_down: `Turn down ${quoted(order.wish.title, 60)}` }[kind],
      lines: [
        // Said first: a person who was about to answer the other question must not take this one for it.
        ...line("Instead of", ask.data.after && `${ask.data.after === kind ? "the same request with other words" : ASKED[ask.data.after]}. Only the last wish counts.`),
        ...line("To", kind === "pay" ? `the worker ${worker ? brief(worker) : "who delivered this"}` : null),
        ...line("Worker", kind === "pay" ? worker : null),
        ...line("Price", `${amountText(price)}, held since the order`),
        ...line("Of that", kind === "pay" ? split(price, order.feeBps) : null),
        ...line("Network", `up to ${amountText(cost)}`),
        ...line("Your words", reason && `${reason} (Everybody can read this.)`),
        ...line("What follows", FOLLOWS[kind]),
        ...line("Without a decision", `${amountText(price)} is paid by itself on ${deadline(ctx, terms.reviewEndsAt)}`),
        // One text in place of a file is sent back by the wallet itself, if the owner does not take it.
        ...line("At a no", kind !== "pay" ? null : terms.textAsFile ? "Nothing is paid now. AgenC asks for the missing file by itself."
          : `Nothing is paid now. Without another decision it is paid by itself on ${when(terms.reviewEndsAt)}.`),
        ...(file ? [
          { label: "Provider file", value: file.kind + ", " + file.bytes.toLocaleString("en-US") + " bytes. AgenC did not open it." },
          { label: "Address", value: file.uri, theirs: true as const },
        ] : []),
        ...line("Delivery", terms.submissionCount > 1 ? `number ${terms.submissionCount}` : null),
        ...line("Below", text === whole ? null : "only the beginning of the delivery. Your bot can read you the rest."),
        ...line("Checks", own(job.acceptance).join(" | ")),
        // The worker chose these names.
        ...line("Files", files.map(file => `${plain(file.name, 64)} (${file.bytes.toLocaleString("en-US")} bytes)`).join(", ")).map(row => ({ ...row, theirs: true as const })),
      ],
      text,
      total: kind === "pay" ? `${amountText(price)} and up to ${amountText(cost)}` : `up to ${sumWords([cost])}`,
      costs: kind === "pay" ? [price, cost] : [cost], paidBy: "bot",
      ...(kind === "pay" && messagesRestricted(ctx.paths) && { fundedJob: seen.job.id }),
      ...(warning && { warning }), ...(instead.length > 0 && { instead }),
    };
  }

  return {
    kind, quote,
    async approve(ctx, ask, seenQuote, run) {
      const desk = deskOf(ctx);
      const seen = await review(ctx, desk, ask.data.order, kind === "pay" ? Infinity : 0);
      if ("gone" in seen) return { state: "gone", outcome: seen.gone };
      if (kind === "pay") requireTextReview(providerFile(seen.job.result) ?? providerFile(seen.delivery));
      const reason = reasonOf(ask);
      if (reviewId(kind, seen, reason) !== seenQuote.quoteId) throw new BotFailure("changed", "The delivery or its terms changed. Nothing was sent.", "now");
      const { terms, job: { id: jobId } } = seen;
      // A step before this one can have settled it while this one waited for its turn.
      return desk.turn(seen.order.id, async order => order.state !== "delivered" || order.payBy !== seen.order.payBy ? { state: "gone", outcome: desk.say(order) } : desk.decide(order, ask.id, kind, () => kind === "pay"
        ? run("jobs.approve", { jobId, quoteId: terms.id, shown: shown(seen) })
        : run("jobs.confirmReview", { jobId, review: { action: kind === "changes" ? "change" : "reject", quoteId: terms.id, note: reason, attachments: [],
          // The question said so (WAYS): the worker and everybody else can read the reason.
          publicNote: true } })));
    },
    async decline(ctx, ask) {
      const desk = deskOf(ctx);
      if (kind === "pay") return desk.turn(ask.data.order, async order => desk.refuse(order));
      return { state: "declined", outcome: ["Nothing was sent.", desk.payLine(desk.order(ask.data.order))].filter(Boolean).join(" ") };
    },
    instead: (ctx, ask, choice, words) => deskOf(ctx).otherwise(ask.data.order, choice, words),
    settle: (ctx, ask) => deskOf(ctx).turn(ask.data.order, async order => {
      const desk = deskOf(ctx);
      const known = await desk.reviewed(order, kind).catch(() => "open" as const);
      if (known === "open") return null;
      if (known) return { state: "done", outcome: desk.say(await desk.paid(desk.see(order, known), known)), ref: order.id };
      return { state: "failed", outcome: `The decision did not reach the network. Nothing was sent. ${desk.payLine(order)}`.trim(), ref: order.id };
    }),
  };
}
