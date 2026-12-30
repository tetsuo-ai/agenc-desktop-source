/**
 * The bot's jobs from the claim to the pay. One job in hand at a time.
 *
 * Two rules hold everywhere here. What became of a job is read from the wallet service, never guessed from an answer:
 * after every signed step, also one whose answer was lost, `look` says what is so now. And a step is noted before it is
 * sent and never sent again while its end is not known.
 */
import { messagesRestricted, requireUnrestricted, unsupported } from "../money-policy.js";
import type { MethodResult } from "../../../../vendor/agenc-wallet/protocol.js";
import type { JobView, WorkerJobView, WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import { OUTPUT_AGREEMENT_CRITERION } from "../../../../vendor/agenc-wallet/job-exchange.js";
import { BotFailure, MAX_TEXT, type Amount, type Ask, type AskKind, type BotContext, type GuardMethods, type ToolAnswer, type WorkEvent } from "../contract.js";
import { shortId } from "../ids.js";
import { amountOf, readUsdc, sol, usdc, words } from "../money.js";
import { inChat, namesAddress, NOT_OUTSIDE, others, plain, quoted, RUN_ONLY_THERE, when } from "../words.js";
import { Desk } from "./desk.js";
import { briefOf, finishWorkBy, Journal, orderDeadline, rememberBrief, type Row } from "./journal.js";
import type { WorkResult } from "./result.js";
import { lookThroughAll } from "./room.js";
import { agreedOutputs, currencyOf, unitsOf, wantsPullRequest, type OpenJob, type RefusedJob } from "./rules.js";
import { Runs } from "./runs.js";
import { workDeadline } from "../../../../shared/marketJobs.js";
import { FREE_RETURN_SECS, heldStep, returnIsFree } from "./times.js";

/** The longest job text the folder keeps. A chat gets its first part. */
const WHOLE = 400_000;
/** A job nobody opened is given back after this long, while the deposit still comes back. */
export const UNOPENED_MS = 40 * 60_000;
const ALONE_MS = 2 * 60_000;
/** So long after the claim a job whose text nobody could read is only looked at again. Then the bot hears of it. */
export const UNREAD_MS = 2 * 60_000;
const AWAKE_MS = 6 * 60_000;
const OPEN_AGAIN_MS = 60_000;
/** Another conversation that asked for its job so lately is still at work on it. */
export const AT_WORK_MS = 5 * 60_000;
/** How a job ended whose buyer paid. */
export const PAID = "Paid.";
/** The same, and the wallet's USDC account did not take it. */
const PAY_WAITS = "The buyer paid. The pay could not come into the bot's wallet and waits at the marketplace.";
/** The longest text the wallet service takes to the reviewers. */
export const PLEA_MAX = 2_000;
/** Asked for a delivered job, the wallet service reads the network for up to four seconds. After that it answers with what it knew before, and reads on. */
const READ_MS = 3_500;
/** So long it is asked again then, once a second. Such an answer costs nothing. */
export const READ_ON_MS = 15_000;
/** The buyer's words to a change are waited for so long. They are asked for again whenever the bot reads the job without them. */
const WISH_MS = 10_000;
/**
 * On a slow connection the scan alone takes up the time of a call. So a call that did not get to the end of its scan, or that
 * got no answer after it, leaves it to the next one for this long.
 * With a new one each time, no call would ever get to the exact look at an order, and its buyer would wait for nothing.
 */
const REST_MS = 2 * 60_000;
/** Without a signature to ask about, a claim the wallet service still holds after this long is final. */
const SURELY_FINAL_MS = 2 * 60_000;

type Op = NonNullable<Row["op"]>;
const PENDING = { claim: "taking", deliver: "sending", give_back: "returning" } as const;
const pending = (row: Row) => row.step === "taking" || row.step === "sending" || row.step === "returning";

/** The wallet service asked for the owner's yes. It signed nothing. */
export const needsOwner = (error: unknown): boolean => ["APPROVAL_REQUIRED", "NEEDS_APPROVAL"].includes((error as { code?: string })?.code ?? "");
export const noMoney = (error: unknown): boolean => (error as { code?: string })?.code === "NOT_ENOUGH_MONEY";

/** The wallet service signs nothing because the marketplace moves to another version. No other job helps then, and no waiting here. */
const updating = (message = "") => message.startsWith("The marketplace program ");

/**
 * A question to the wallet service's worker. After a registration and after every start it needs some seconds before it
 * answers, and its own words for that name settings of AgenC Desktop. It is waited for, then said in ours.
 */
export async function atWork<T>(ask: () => Promise<T>, waitMs = 15_000): Promise<T> {
  for (const end = performance.now() + waitMs;;) {
    try { return await ask(); }
    catch (error) {
      const { code, message } = error as { code?: string; message: string };
      if (code !== "NOT_AVAILABLE" || /no chosen claim/i.test(message) || updating(message)) throw error;
      if (performance.now() > end) throw new BotFailure("starting", "The bot is getting ready for work, that takes a few seconds after the registration and after a start. Call this again now.", "now");
    }
    await new Promise(resolve => setTimeout(resolve, 1_000));
  }
}
/** The last scan of all open jobs, by the home of the bot: when it began, by this computer's clock, and whether an order for a service of the bot was in it. */
const scans = new Map<string, { at: number; orders: boolean }>();
/** Null: none since this program started. */
export const lastScan = (ctx: BotContext): { at: number; orders: boolean } | null => scans.get(ctx.paths.home) ?? null;
/** All open jobs by one scan, or the `orders` for own services alone, which costs a quarter of it, or one named job looked at exactly, with the reason it cannot be taken. */
export function openPage(ctx: BotContext, which: { facts: true; orders?: true } | { task: string }): Promise<MethodResult<"work.list">> {
  return atWork(async () => {
    const at = ctx.now(), page = await ctx.wallet.call("work.list", { agentId: ctx.agentId, ...which });
    // The check of an own service said no a moment ago, because no bot was there. It is asked again now that one is.
    if (page.roomFailure) throw Object.assign(new Error(page.roomFailure), { code: "NOT_AVAILABLE" });
    if ("facts" in which) scans.set(ctx.paths.home, { at, orders: (page.open ?? []).some(job => job.own) });
    return page;
  });
}
/** A quote of the wallet service lives five minutes, and a sleep uses them up. Nothing was sent with it. */
export const ranOut = (error: unknown): boolean => {
  const { code, message } = error as { code?: string; message?: string };
  return ["NOT_ALLOWED", "PRICE_CHANGED"].includes(code ?? "") && /expired|new (?:job )?quote/i.test(message ?? "");
};
/** The wallet service says after a send that nothing of it landed. `lost`: it never reached the network and cost nothing. */
export function unlanded(error: unknown): { lost: boolean } | null {
  const { code, message } = error as { code?: string; message?: string };
  return code === "NOT_AVAILABLE" && !updating(message) ? { lost: /did not reach the network/i.test(message ?? "") } : null;
}
/** Nothing was sent with this quote, and the same step with a new one is right at once. */
export const unused = (error: unknown): boolean => ranOut(error) || unlanded(error)?.lost === true;
/** It read the job right before it would have signed, and another worker has it. */
export const faster = (error: unknown): boolean => /no longer available to take/i.test((error as Error | null)?.message ?? "");
export function apply(ctx: BotContext, id: string): Promise<GuardMethods["work.apply"]["result"]> {
  requireUnrestricted(ctx.paths);
  return (ctx.wallet.call as unknown as (method: string, params: object) => Promise<GuardMethods["work.apply"]["result"]>)("work.apply", { id });
}
export const walletJob = (ctx: BotContext, task: string) => `earn_${ctx.agentId}_${task}`;
export const seconds = (ms: number) => Math.floor(ms / 1000);
const amount = (money: Parameters<typeof currencyOf>[0] | undefined) => money && currencyOf(money) ? amountOf(money) : null;

/** What is missing in the bot's wallet, rounded up to sums a person adds: 0.10 USDC and 0.01 SOL. */
function missingIn({ shortOfMoney, shortOfUsdc }: Pick<MethodResult<"work.list">, "shortOfMoney" | "shortOfUsdc">): Amount[] {
  const up = (units: bigint, step: bigint) => (units + step - 1n) / step * step;
  const inUsdc = shortOfUsdc && readUsdc(shortOfUsdc.add), inSol = BigInt(shortOfMoney?.needs.lamports ?? "0");
  return [...(inUsdc ? [usdc(up(BigInt(inUsdc.units), 100_000n))] : []), ...(inSol > 0n ? [sol(up(inSol, 10_000_000n))] : [])];
}

/** An exact look at an open job, kept for a while: its terms, or why the wallet service refuses it, or the money it lacks. */
export interface Look { at: number; job: OpenJob | null; refused: RefusedJob | null; missing: Amount[]; /** To take it, when it was asked for with one. */ quote?: WorkerQuote }

/** What a bot does with the job it was given. The buyer knows nothing of the chat the work is made in. */
export const doItNow = (job: string): string =>
  `Do it now, in this turn: read the full request in data.text and every requirement in data.checks. Follow the buyer’s topic and requested language. If no language is specified, use the language of the request. Then call market_work with action deliver and job ${job}. ` +
  "The buyer reads it. Do not translate what you hand in into the language of this chat.";

/** For a job whose text names an address. No yes of the person sends money there (owner/chat.ts), so nobody is asked for one. */
export const nothingGoesThere = (text: string): string =>
  namesAddress(text) ? "An address stands in that text. Nothing is sent there, also not with a yes of the person, so do not ask for one. When the job needs that, give it back." : "";

/** "If it is yours, read it" made every second conversation read it, and both did the same work. */
export const takenElsewhere = ({ title, job }: Pick<Row, "title" | "job">): string =>
  `Another conversation took the job ${quoted(title)} and works on it now. This bot does one job at a time: leave it to that conversation and look at market_status again in five minutes. ` +
  `Only when you took ${job} earlier in this chat, or the person asks you to go on with it, call market_work with action read and job ${job}.`;

export class Keeper {
  readonly desk: Desk;
  readonly journal: Journal;
  /** Commands for the job in hand. */
  readonly runs = new Runs();
  readonly looks = new Map<string, Look>();
  /** Jobs whose text the bot was given to read before it takes them (`take`). */
  readonly toRead = new Set<string>();
  /** The last scan and when it came, as long as not all of it was used. `orders`: it named no other jobs. */
  rest: { at: number; page: Awaited<ReturnType<typeof openPage>>; orders: boolean } | null = null;
  /** When this computer, or this program, woke up last. */
  #wokeAt: number;
  #lookedAt: number;
  /** How far the marketplace's clock is ahead of this computer's, in ms. Every time of a job is by the marketplace's. Null: not asked yet. */
  #ahead: number | null = null;

  constructor(ctx: BotContext) {
    this.#wokeAt = this.#lookedAt = ctx.now();
    this.desk = new Desk(ctx.paths.jobs);
    lookThroughAll(ctx.paths.jobs);
    this.journal = new Journal(ctx.paths, ctx.log);
  }

  /** The marketplace's clock, unix seconds. */
  clock(ctx: BotContext): number { return seconds(ctx.now() + (this.#ahead ?? 0)); }
  /** A time of the marketplace, by this computer's clock (ms). */
  here(time: number): number { return time * 1000 - (this.#ahead ?? 0); }
  /** The open jobs. The answer also says what time it is on the marketplace. */
  async page(ctx: BotContext, which: Parameters<typeof openPage>[1]): ReturnType<typeof openPage> {
    const page = await openPage(ctx, which);
    this.#sync(ctx, page);
    return page;
  }
  /** One scan of what is open, or what the last one left. `orders`: for own services alone. One of those says nothing about other jobs. */
  async scan(ctx: BotContext, orders = false): Promise<NonNullable<Keeper["rest"]>> {
    const { rest } = this, now = ctx.now();
    this.rest = null;
    if (rest && now >= rest.at && now - rest.at < REST_MS && (orders || !rest.orders)) return rest;
    const page = await this.page(ctx, { facts: true, ...(orders && { orders: true as const }) });
    return { at: ctx.now(), page, orders };
  }
  #sync(ctx: BotContext, { now }: { now?: number }): void { if (now) this.#ahead = now * 1000 - ctx.now(); }

  /** One job looked at exactly: its terms, or why it cannot be taken. */
  async exactLook(ctx: BotContext, task: string): Promise<Look> {
    const page = await this.page(ctx, { task });
    return { at: ctx.now(), job: page.jobs[0] ?? null, missing: missingIn(page), refused: page.leftOut?.[0] ?? (page.eligibility && !page.jobs.length ? page.eligibility : null) };
  }
  /** The quote to take a job holds the same exact look. Where the job is most likely taken this saves the second one. */
  async quotedLook(ctx: BotContext, task: string): Promise<Look> {
    try {
      const quote = await this.quote(ctx, task, "claim");
      return { at: ctx.now(), job: quote.job, refused: null, missing: [], quote };
    } catch (error) {
      if (!["NOT_ALLOWED", "NOT_FOUND", "NOT_ENOUGH_MONEY", "PRICE_CHANGED"].includes((error as { code?: string }).code ?? "")) throw error;
      return this.exactLook(ctx, task);
    }
  }

  /**
   * The same, kept until it is used: over the end of a call, and for the yes that follows. A quote is good for five minutes, and
   * making one is a third of the way to the claim, while others take the job. Before the wallet service signs it reads
   * everything once more. On the AgenC screen, and beside another job in hand, the service is asked every time.
   */
  async toTake(ctx: BotContext, task: string): Promise<Look> {
    const kept = this.looks.get(task);
    if (!messagesRestricted(ctx.paths) && inChat() && !this.inHand() && kept?.quote && kept.quote.expiresAt - ctx.now() > 60_000) return kept;
    const look = await this.quotedLook(ctx, task);
    this.looks.set(task, look);
    return look;
  }

  /** The job that is being taken, done or handed in. There is one at most. */
  inHand(): Row | null {
    const open = this.journal.open();
    return open.find(row => pending(row)) ?? open.find(row => row.step === "held") ?? null;
  }

  // ------------------------------------------------------------ what is so

  /** Reads the wallet service's own list of jobs, and asks the network whether a new claim is final. Sends nothing. */
  async look(ctx: BotContext): Promise<void> {
    // With a job in hand somebody looks every five minutes. A longer gap was a sleep, whoever notices it first.
    if (ctx.now() - this.#lookedAt > AWAKE_MS) this.#wokeAt = ctx.now();
    this.#lookedAt = ctx.now();
    const restricted = messagesRestricted(ctx.paths);
    const { jobs } = await ctx.wallet.call("jobs.list", { role: "working", limit: 50, ...(restricted && { agentId: ctx.agentId }) });
    const seen = new Set<string>();
    for (const view of jobs) if (view.task) { seen.add(view.task); await this.#follow(ctx, view); }
    for (const row of this.journal.open()) {
      if (seen.has(row.task)) continue;
      // jobs.get on an unsettled delivery can send a frozen expiry. Absence from
      // the first page is not evidence that the earlier job went away.
      if (restricted || messagesRestricted(ctx.paths)) {
        if (jobs.length < 50) this.#gone(ctx, row);
        continue;
      }
      const view = await ctx.wallet.call("jobs.get", { jobId: walletJob(ctx, row.task) }).then(({ job }) => job,
        (error: { code?: string }) => { if (error?.code === "NOT_FOUND") return null; throw error; });
      if (view) await this.#follow(ctx, view);
      else this.#gone(ctx, row);
    }
  }

  /**
   * What the buyer of a delivered job did by now. The wallet service reads the network anew when it is asked for such a job by its
   * name. False: that is not known yet, the job stands here as it was known before.
   */
  async lookAt(ctx: BotContext, row: Row, until = performance.now() + READ_ON_MS): Promise<boolean> {
    if (messagesRestricted(ctx.paths)) {
      // Use the passive list. Opening a delivered job can invoke #scanFrozenWork.
      await this.look(ctx);
      return this.journal.get(row.job)?.step !== "delivered";
    }
    // `behind`: the wallet service says itself that the network knows more, or did not answer.
    const ask = async (): Promise<{ view: (JobView & { behind?: true }) | null; known: boolean }> => {
      const began = performance.now(), view = await ctx.wallet.call("jobs.get", { jobId: walletJob(ctx, row.task) }).then(({ job }) => job as JobView & { behind?: true }, () => null);
      return { view, known: view !== null && (view.status !== "delivered" || (!view.behind && performance.now() - began <= READ_MS)) };
    };
    let now = await ask();
    while (now.view && !now.known && performance.now() < until && !ctx.signal.aborted) {
      await new Promise(resolve => setTimeout(resolve, 1_000));
      now = await ask();
    }
    if (now.view?.task) await this.#follow(ctx, now.view);
    return now.known;
  }

  /** What the wallet service said of one job just now, for whoever asked for it. */
  saw(ctx: BotContext, view: JobView): Promise<void> {
    return this.#follow(ctx, view);
  }
  /** The turn-down was accepted, so the job is over with that very step. The wallet service lists it as delivered for a moment more, until it has read how it was settled. */
  accepted(ctx: BotContext, job: string): void {
    const row = this.journal.get(job);
    if (!row || row.step === "ended") return;
    this.#end(row, ctx.now(), "The buyer got the money back.");
    this.#closeAsks(ctx, row);
    this.journal.put({ ...row, accepted: true });
  }

  /** Jobs that were opened with the owner's reading connection, and when. */
  readonly #opened = new Map<string, number>();
  /**
   * The wallet service checks a payout in USDC once, when it sees the job settled. If the network is busy or the service
   * ends in that moment, the job stays a problem, and it checks again only when the owner opens the job. Here nobody
   * does. So the background part opens it, at most once a minute, until the pay is known and can be told.
   */
  async #openAsOwner(ctx: BotContext, jobId: string): Promise<JobView | null> {
    if (ctx.now() - (this.#opened.get(jobId) ?? -Infinity) < OPEN_AGAIN_MS) return null;
    this.#opened.set(jobId, ctx.now());
    return ctx.reader.call("jobs.get", { jobId }).then(({ job }) => job, (error: Error) => { ctx.log(`the pay of ${jobId} is not known yet: ${error.message}`); return null; });
  }

  #event(ctx: BotContext, row: Row, state: WorkEvent["state"], reason?: string): void {
    ctx.events.add(`work:${row.task}:${state}:${row.round}`, { type: "work", job: row.job, task: row.task, from: row.from, state, ...(reason && { reason }) });
  }
  #notice(ctx: BotContext, row: Row, what: string, text: string, kind: "attention" | "turned_down" = "attention"): void {
    ctx.notices.add({ id: `work:${row.task}:${what}:${row.round}`, kind, text });
  }

  #end(row: Row, now: number, outcome: string): void {
    row.step = "ended";
    row.outcome = outcome;
    row.endedAt = now;
    delete row.brief;
    void this.runs.stop(row.job, "the job is over").then(() => this.desk.sweep(row.job));
  }

  async #follow(ctx: BotContext, view: JobView): Promise<void> {
    const task = view.task!, now = ctx.now();
    const old = this.journal.get(shortId("job", task));
    if (messagesRestricted(ctx.paths) && (view.id !== walletJob(ctx, task) || view.agentId !== ctx.agentId || view.role !== "working" ||
        (view.parties?.workerWallet && view.parties.workerWallet !== ctx.bot) || (old && old.task !== task) ||
        (old?.agentId && old.agentId !== ctx.agentId) || (old?.worker && old.worker !== ctx.bot)))
      throw unsupported("The wallet returned a different job or worker.");
    if (old?.accepted) return;
    // A claim the wallet service holds has a round. A paid job can read as a problem too, for a moment before it is paid.
    const held = (view.status === "working" || view.status === "problem") && view.round !== undefined;
    if (!held && view.status === "problem") {
      const opened = old && old.step !== "ended" && !messagesRestricted(ctx.paths) ? await this.#openAsOwner(ctx, view.id) : null;
      // Opening it found the pay. The job is over now, not only at the next look.
      if (opened?.status === "paid") await this.#follow(ctx, opened);
      // Bringing the money in is a question of its own (owner/owed.ts), and nothing is left to do for this job.
      else if (old && old.step !== "ended" && (await ctx.reader.call("overview", { localOnly: true })).agents.some(agent => agent.usdcOwed?.some(owed => owed.task === task))) {
        this.#end(old, now, PAY_WAITS);
        this.#closeAsks(ctx, old);
        this.journal.put(old);
      }
      return;
    }
    if (!held && view.status !== "delivered" && view.status !== "in_review" && (!old || old.step === "ended")) return;
    const row: Row = old ?? { ...this.fresh(ctx, task, view.title, view.listing ? "service" : "open", ""), takenAt: view.parties?.claimedAt ?? now, step: "taking" };
    if (view.terms?.deadline) row.agreedBy = view.terms.deadline;
    if (held) {
      if (view.sending === "claim") row.step = "taking";
      else {
        const taken = row.step === "taking" || row.step === "ended";
        row.step = view.sending === "submit" ? "sending" : view.sending === "release" ? "returning" : "held";
        if (row.step === "held" && row.op?.what === "give_back") row.outcome = null;
        if (taken) {
          row.takenAt = view.parties?.claimedAt ?? row.takenAt;
          row.outcome = row.endedAt = null;
          this.#event(ctx, row, "claimed");
        }
        // Every job this bot took itself was noted before the step. One without a note is from before this folder came back.
        if (!old) this.#notice(ctx, row, "found", `The bot holds the job ${quoted(row.title)}, and this computer did not know it any more. That happens when its files came back from an earlier moment. The job is in hand again. To go on with it, call market_work with action read and job ${row.job}.`);
        if (view.round! > row.round) await this.#changes(ctx, row, view.round!);
        if (!row.final) row.final = await this.#isFinal(ctx, row, view);
        if (!row.times || (!row.claimId && messagesRestricted(ctx.paths)) || (row.times.deadline > 0 && this.clock(ctx) > row.times.deadline)) await this.#readTimes(ctx, row);
      }
    } else if (view.status === "delivered") {
      if (row.step !== "delivered") {
        row.step = "delivered";
        row.deliveredAt = now;
        this.desk.clear(row.job);
        this.#event(ctx, row, "delivered");
      }
    } else if (view.status === "in_review") {
      if (row.step !== "turned_down") {
        row.step = "turned_down";
        row.givenAt = null;
        this.desk.clear(row.job);
        this.#event(ctx, row, "turned_down");
        this.#notice(ctx, row, "turned_down", `The buyer turned down the work for ${quoted(row.title)}.${view.turnDown?.disputeEndsAt
          ? ` Until ${when(view.turnDown.disputeEndsAt)} it can be disputed.` : ""} Without a dispute the buyer gets the money back.`, "turned_down");
      }
      if (view.turnDown?.disputed) row.dispute = { until: view.reviewEndsAt ?? 0, bond: view.turnDown.bond && amount(view.turnDown.bond) };
      await this.#askDispute(ctx, row, view);
    } else if (view.status === "paid") {
      this.#end(row, now, PAID);
    } else if (view.status === "refunded") {
      this.#end(row, now, "The buyer got the money back.");
    } else if (row.step === "returning" || row.cannot !== null || row.op?.what === "give_back" || /gave this job back/.test(view.error ?? "")) {
      const outcome = row.outcome ?? "Given back.";
      this.#event(ctx, row, "given_back", outcome);
      this.#end(row, now, outcome);
    } else {
      this.#event(ctx, row, "lost", view.statusText);
      this.#notice(ctx, row, "lost", `The job ${quoted(row.title)} is over and was not delivered.${row.times?.depositOut && row.deposit ? ` The deposit of ${words(row.deposit)} went to the buyer.` : ""}`);
      this.#end(row, now, "Not delivered in time.");
    }
    this.#settleOp(ctx, row);
    if (row.step !== "held" && row.step !== "turned_down") this.#closeAsks(ctx, row);
    this.journal.put(row);
  }

  /** The wallet service does not know the job: a claim that never landed, or one from before a restore. */
  #gone(ctx: BotContext, row: Row): void {
    if (row.op) this.#opEvent(ctx, row, "failed");
    this.#closeAsks(ctx, row);
    if (row.step === "taking") return this.journal.drop(row.job);
    this.#event(ctx, row, "failed", "The wallet no longer knows this job.");
    this.#end(row, ctx.now(), "The wallet no longer knows this job.");
    row.op = null;
    this.journal.put(row);
  }

  async #isFinal(ctx: BotContext, row: Row, view: JobView): Promise<boolean> {
    if (view.round! > 0) return true;
    if (!view.claimSignature) return this.clock(ctx) * 1000 - row.takenAt > SURELY_FINAL_MS;
    return (await ctx.finality(view.claimSignature).catch(() => null))?.state === "finalized";
  }

  async #readTimes(ctx: BotContext, row: Row): Promise<void> {
    const page = await atWork(() => ctx.wallet.call("work.list", { agentId: ctx.agentId, task: row.task })), { held } = page;
    this.#sync(ctx, page);
    if (!held) return;
    if (messagesRestricted(ctx.paths) && (held.task !== row.task || !ctx.bot || held.worker !== ctx.bot || !held.buyer ||
        (row.buyer && row.buyer !== held.buyer) || (row.claimId && row.claimId !== held.claimId) ||
        (row.pay && row.pay.asset !== amount(held.payout)?.asset) ||
        (row.deposit && (row.deposit.asset !== amount(held.deposit)?.asset || (!row.round && row.deposit.units !== held.deposit.lamports)))))
      throw unsupported("The wallet returned a different claim or worker.");
    if (held.task !== row.task) return;
    row.agentId = ctx.agentId;
    row.worker = held.worker;
    row.buyer = held.buyer;
    row.claimId = held.claimId;
    row.times = { releaseBy: held.canRelease ? held.releaseBy : null, deadline: held.deadline, depositOut: unitsOf(held.deposit) > 0n, expired: held.cleanup === true };
    row.exact = true;
    row.pay = amount(held.payout);
    row.deposit = amount(held.deposit);
    row.reviewSecs = held.reviewSeconds;
  }

  /** The buyer's words to the last change. Null: they could not be read. */
  async #wish(ctx: BotContext, row: Row): Promise<string | null> {
    const record = await ctx.wallet.call("jobs.reviewRecord", { jobId: walletJob(ctx, row.task) }, { signal: AbortSignal.timeout(WISH_MS) }).catch(() => null);
    return record?.entries.filter(entry => entry.action === "change").sort((a, b) => b.at - a.at)[0]?.note ?? null;
  }
  async #changes(ctx: BotContext, row: Row, round: number): Promise<void> {
    row.note = await this.#wish(ctx, row);
    row.round = round;
    delete row.claimId;
    row.final = true;
    row.givenAt = row.times = row.cannot = null;
    row.exact = false;
    row.tries = 0;
    this.#event(ctx, row, "changes");
    this.#notice(ctx, row, "changes", `The buyer wants changes to ${quoted(row.title)}. The job is in hand again. To go on with it, call market_work with action read and job ${row.job}.`);
  }

  // --------------------------------------------------------- signed steps

  #opEvent(ctx: BotContext, row: Row, state: "begun" | "done" | "unknown" | "failed"): void {
    const { id, what } = row.op!;
    ctx.events.add(`step:${id}:${state}`, { type: "step", op: id, what, state, ref: row.task });
  }
  /** Closes the note on a step once its end is known. */
  #settleOp(ctx: BotContext, row: Row): void {
    if (!row.op || pending(row)) return;
    const done = row.op.what === "claim" || (row.op.what === "deliver" ? row.step !== "held" : row.step === "ended");
    this.#opEvent(ctx, row, done ? "done" : "failed");
    row.op = null;
  }

  /**
   * Sends exactly one quote. Answers with the job as it stands afterwards, or throws why nothing changed. A job that is
   * still on its way is answered as such: the wallet service finds out, and `look` hears of it.
   */
  async sign(ctx: BotContext, row: Row, what: Op["what"], quoteId: string, send?: () => Promise<unknown>): Promise<Row | null> {
    if (!send) requireUnrestricted(ctx.paths);
    const before = this.journal.get(row.job);
    // The service forgets every quote for a job once the bot has one.
    if (what === "claim") this.looks.clear();
    row.op = { id: `${what}:${quoteId}`, what };
    row.step = PENDING[what];
    this.journal.put(row);
    this.#opEvent(ctx, row, "begun");
    let error: unknown = null;
    try { await (send ? send() : apply(ctx, quoteId)); } catch (thrown) { error = thrown ?? new Error("The step failed."); }
    if (needsOwner(error) || error instanceof BotFailure && ["off", "over_limit", "failed", "expired"].includes(error.error)) {
      this.#opEvent(ctx, row, "failed");
      if (before) this.journal.put({ ...before, op: null }); else this.journal.drop(row.job);
      throw error;
    }
    // The step may have landed whatever the answer was. When nobody can say now, the job stays on its way.
    await this.look(ctx).catch(unread => ctx.log(`after ${what}: ${(unread as Error)?.message}`));
    const now = this.journal.get(row.job);
    if (now && pending(now)) { this.#opEvent(ctx, now, "unknown"); ctx.log(`${what}: ${(error as Error | null)?.message ?? "not confirmed yet"}`); }
    else if (error && (!now || now.step === "held") && !(what === "claim" && now)) throw error;
    return now;
  }

  fresh(ctx: BotContext, task: string, title: string, from: Row["from"], session: string): Row {
    return { job: shortId("job", task), task, from, title: plain(title, 120), pay: null, deposit: null, step: "taking", round: 0, session, seenAt: ctx.now(),
      takenAt: ctx.now(), final: false, givenAt: null, times: null, exact: false, reviewSecs: null, deliveredAt: null, cannot: null, acceptance: [], note: null, plea: null, pullRequest: false, tries: 0, op: null, outcome: null, endedAt: null };
  }
  rowOf(ctx: BotContext, job: OpenJob | WorkerJobView, session: string): Row {
    return { ...this.fresh(ctx, job.task, job.title, (job as OpenJob).listing ? "service" : "open", session), pay: amount(job.payout), deposit: amount(job.deposit),
      ...(job.listing && { agreedBy: workDeadline(job) }),
      agentId: ctx.agentId, worker: job.worker, buyer: job.buyer,
      reviewSecs: job.reviewSeconds, pullRequest: wantsPullRequest(job), brief: { request: job.request, acceptance: [...job.criteria] },
      // Enough to start with, and never later than the truth: the claim lands after this. A bot gets its job without another
      // dozen requests, the next tick reads the exact times.
      times: job.contest ? null : { releaseBy: this.clock(ctx) + FREE_RETURN_SECS, deadline: job.deadline, depositOut: unitsOf(job.deposit) > 0n, expired: false } };
  }

  quote(ctx: BotContext, task: string, action: "claim" | "release"): Promise<WorkerQuote> {
    return atWork(() => ctx.wallet.call("work.quote", { agentId: ctx.agentId, task, action }));
  }

  /** Takes a job inside the owner's limits. Null: the claim did not land and nothing says why. */
  async claim(ctx: BotContext, job: OpenJob, session: string, kept?: WorkerQuote): Promise<Row | null> {
    const quote = kept && kept.expiresAt - ctx.now() > 60_000 ? kept : await this.quote(ctx, job.task, "claim");
    return this.sign(ctx, this.rowOf(ctx, job, session), "claim", quote.id);
  }

  /** Puts exactly what was checked into the wallet service and asks what sending it costs. */
  async quoteDelivery(ctx: BotContext, row: Row, result: WorkResult): Promise<WorkerQuote> {
    const restricted = messagesRestricted(ctx.paths);
    if (restricted && (row.agentId !== ctx.agentId || row.worker !== ctx.bot || !row.claimId || row.reviewSecs == null))
      throw unsupported("Read this job again to verify its claim before handing in work.");
    const { hash } = await atWork(() => ctx.wallet.call("work.write", { agentId: ctx.agentId, task: row.task, text: result.text,
      ...(restricted && { claimId: row.claimId }),
      ...(result.files.length > 0 && { files: result.files.map(file => ({ name: file.name, base64: file.bytes.toString("base64") })) }) }));
    if (restricted && !/^[0-9a-f]{64}$/.test(hash)) throw unsupported("The wallet could not verify the delivery.");
    const quote = await atWork(() => ctx.wallet.call("work.quote", { agentId: ctx.agentId, task: row.task, action: "submit", expectedResultHash: hash }));
    if (restricted && (quote.job.resultHash !== hash || quote.job.proposal !== true))
      throw unsupported("The wallet quoted a different delivery. Nothing was sent.");
    return quote;
  }
  /** Sends what the bot handed in for this round. */
  async deliver(ctx: BotContext, row: Row): Promise<Row | null> {
    const result = this.desk.handed(row.job, row.round);
    if (!result) throw new BotFailure("bad_input", "Nothing was handed in for this job yet.", "now");
    const quote = await this.quoteDelivery(ctx, row, result);
    return this.sign(ctx, row, "deliver", quote.id);
  }

  /** Gives the job back. With a deposit that would not come back it only happens when `costs` says that this is meant. */
  async giveBack(ctx: BotContext, row: Row, { costs = false } = {}): Promise<Row | null> {
    const quote = await this.quote(ctx, row.task, "release");
    const lost = unitsOf(quote.job.deposit) > 0n && quote.job.depositReturns !== true;
    if (lost && !costs) throw new BotFailure("over_limit", "The first hour is over. The deposit would go to the buyer.");
    row.outcome = this.returnWords(row, lost);
    return this.sign(ctx, row, "give_back", quote.id);
  }
  returnWords(row: Row, lost: boolean): string {
    if (!row.deposit || row.deposit.units === "0") return "Given back.";
    return lost ? `Given back. The deposit of ${words(row.deposit)} went to the buyer.` : `Given back. The deposit of ${words(row.deposit)} came back.`;
  }

  /** Asks the owner for a step the wallet service does not take alone, or throws why it cannot be asked. */
  askOwner(ctx: BotContext, kind: "claim" | "deliver" | "give_back", row: Row, reason: string): Ask {
    const what = { claim: "Take", deliver: "Hand in", give_back: "Give back" }[kind];
    return ctx.asks.open({ kind, subject: row.task, title: `${what} ${quoted(row.title, 40)}`, reason, by: row.session || "AgenC", data: { job: row.job, task: row.task },
      // Handed in once more is a new question, also after a no.
      ...(kind === "deliver" && { fingerprint: `${row.round}:${row.seenAt}` }), ...(row.times?.deadline && !(kind === "give_back" && messagesRestricted(ctx.paths)) && { until: row.times.deadline * 1000 }) }) as Ask;
  }

  /** What is due for the job in hand by the marketplace's clock: send what is ready, or give it back in time. */
  async act(ctx: BotContext): Promise<void> {
    if (messagesRestricted(ctx.paths)) return;
    const row = this.journal.open().find(entry => entry.step === "held");
    // After a start this program does not know yet what time it is on the marketplace.
    if (row && (!row.exact || this.#ahead === null)) {
      await this.#readTimes(ctx, row);
      this.journal.put(row);
    }
    if (!row?.times) return;
    // What waits for the owner is not sent beside them, nor while their yes is being carried out.
    const asked = ctx.asks.find("deliver", row.task)?.state ?? "";
    const ready = this.desk.handed(row.job, row.round) !== null && !["open", "approved", "unknown", "declined"].includes(asked);
    // A buyer who has the work of an earlier round gets the price back only with the owner's yes.
    const due = () => heldStep({ times: row.times!, ready, cannot: row.cannot !== null && row.round === 0 }, this.clock(ctx));
    let next = due();
    if (next.do === "close" || (next.do === "give_back" && next.why !== "cannot")) {
      // Only the marketplace knows that a time is over. This computer's clock can be wrong.
      await this.#readTimes(ctx, row);
      this.journal.put(row);
      next = due();
    }
    const free = returnIsFree(row.times, this.clock(ctx));
    if (next.do === "send") {
      this.journal.put({ ...row, tries: row.tries + 1 });
      try { await this.deliver(ctx, { ...row, tries: row.tries + 1 }); }
      catch (error) { if (!needsOwner(error)) throw error; this.askOwner(ctx, "deliver", row, (error as Error).message); }
      return;
    }
    if (next.do === "close" || next.do === "give_back") {
      // A claim that ran out while the computer slept costs the same as one closed after its deadline, and is told the same.
      const why = next.do === "close" ? "deadline_over" : next.why;
      const done = await this.giveBack(ctx, row, { costs: why === "deadline_over" });
      if (done?.step === "ended") this.#notice(ctx, row, "given_back", why === "cannot" ? `The job ${quoted(row.title)} was given back.`
        : `The job ${quoted(row.title)} was not handed in in time. ${done.outcome}`);
      return;
    }
    // Somebody who woke the computer a moment ago gets the chance to ask for the job first.
    const alone = ctx.now() - Math.max(this.#wokeAt, ctx.presence.seen() ?? 0) > ALONE_MS;
    if (row.round === 0 && row.givenAt === null && free && alone && this.clock(ctx) * 1000 - row.takenAt > UNOPENED_MS) {
      row.cannot = "No bot opened it.";
      const done = await this.giveBack(ctx, row);
      if (done?.step === "ended") this.#notice(ctx, row, "given_back", `No bot opened the job ${quoted(row.title)}. ${done.outcome}`);
      return;
    }
    if (row.times.depositOut && !free && row.deposit)
      this.#notice(ctx, row, "late", `The first hour of the job ${quoted(row.title)} is over, probably while this computer slept. The deposit of ${words(row.deposit)} now comes back only with the delivery${
        row.times.deadline ? `${orderDeadline(row) ? ". The escrow accepts it" : ","} until ${when(row.times.deadline * 1000)}` : ""}.`);
  }

  // ------------------------------------------------------------- the bot

  /** Hands a job to the bot of this conversation. Null while its claim is not final, or while nobody has read what it wants. */
  async give(ctx: BotContext, row: Row, session: string, { asked = false } = {}): Promise<ToolAnswer | null> {
    if (row.step !== "held" || !row.final) return null;
    const now = ctx.now();
    if (!asked && row.session && row.session !== session && now - row.seenAt < AT_WORK_MS)
      throw new BotFailure("busy", takenElsewhere(row), "later", { job: row.job });
    const view = await this.heldView(ctx, row), brief = briefOf(row, view);
    if (!brief) return now - row.takenAt < UNREAD_MS ? null : { ok: true, text: `${quoted(row.title)} is yours, but what it wants cannot be read right now. Do not guess it from the title. Call market_work with action read and job ${row.job} again in a minute. When that does not help, give it back with action give_back.`,
      data: { state: "unread", job: row.job, task: row.task } };
    const checks = brief.acceptance.filter(line => !line.startsWith(OUTPUT_AGREEMENT_CRITERION)).map(line => plain(line, 500));
    const files = [...agreedOutputs(brief.acceptance)?.requiredFiles ?? []];
    // An order has only the buyer's words. What the bot's own service promises stands in the service, and a new conversation has never read it.
    const offer = view.listing ? await ctx.reader.call("overview", { localOnly: true }).then(({ agents }) => agents.flatMap(agent => agent.earn.offers).find(one => one.listing === view.listing), () => undefined) : undefined;
    // The network can have been away in the moment of the change.
    if (row.round > 0 && row.note === null) row.note = await this.#wish(ctx, row);
    if (view.terms?.deadline) row.agreedBy = view.terms.deadline;
    const due = orderDeadline(row), until = finishWorkBy(row, this.clock(ctx));
    const deliverBy = due || until;
    const folder = this.desk.open({ task: row.task, round: row.round, title: plain(row.title, 120), text: plain(brief.request, WHOLE), checks, files, note: row.note && plain(row.note), deliverBy: until });
    row.session = session;
    row.seenAt = now;
    rememberBrief(row, brief);
    if (brief === view) delete row.brief;
    if (row.givenAt === null) {
      row.givenAt = now;
      this.#event(ctx, row, "given");
    }
    this.journal.put(row);
    const left = until && Math.max(0, Math.floor((until - this.clock(ctx)) / 60));
    // The rule for its code stands in data in any case. Nothing else of this text may be cut for it.
    const say = (rule: string) => [row.round > 0 ? `The buyer wants changes to ${quoted(row.title)}. ${row.note ? "data.changes says what." : "Their words could not be read just now. Call market_work with action read once more before you change anything."}` : `${quoted(row.title)} is yours.`,
      offer && "It is an order for your own service, so hand in exactly what data.service promises.",
      row.pay && `It pays ${words(row.pay)}.`,
      row.taskInText && "Include the full task address from data.task in the delivery text.",
      doItNow(row.job),
      rule,
      files.length > 0 && "Make the files named in data.files with action run, in /job/out.",
      due ? `Delivery is due ${when(due * 1000)}.` : "",
      until && `${due ? "To leave time to send it or return the job, finish" : "Hand it in"} by ${when(until * 1000)}, ${left} minutes from now.`,
      row.round > 0 ? "The buyer keeps the work you handed in before and gets the whole price back when this job is given back. So action give_back asks the person first."
        : "If you cannot do it, give it back at once with action give_back.",
      nothingGoesThere(`${brief.request} ${row.note ?? ""}`)].filter(Boolean).join(" ");
    const whole = say(RUN_ONLY_THERE), text = whole.length <= MAX_TEXT ? whole : say("");
    // What is ours stands before the words of the buyer, so that nobody takes it for theirs.
    return { ok: true, text, data: { state: "yours", job: row.job, task: row.task, round: row.round,
      deliver_by: deliverBy ? new Date(deliverBy * 1000).toISOString() : null, ...(due && until && { finish_by: new Date(until * 1000).toISOString() }), minutes_left: left,
      run_code: `${RUN_ONLY_THERE} Give it job ${row.job} and command. There data.folder is /job: a command starts in /job/work, what came with the job is in /job/in, and files for the buyer go into /job/out. ${NOT_OUTSIDE}`,
      folder, files, ...(offer && { service: { name: offer.name, summary: offer.summary, gives: offer.terms?.outputs ?? [] } }),
      ...others({ title: row.title, text: brief.request, checks, ...(row.note && { changes: row.note }) }) } };
  }

  /** Only a confirmed, held claim can be opened for the full brief in Messages.
   * Never request a delivered review here. The wallet can settle it while opening it. */
  async heldView(ctx: BotContext, row: Row): Promise<JobView> {
    const id = walletJob(ctx, row.task);
    if (messagesRestricted(ctx.paths) && (row.step !== "held" || !row.final || row.reviewSecs == null ||
        !row.claimId || row.worker !== ctx.bot || row.agentId !== ctx.agentId))
      throw unsupported("The wallet could not verify the current claim for this job.");
    const { job } = await ctx.wallet.call("jobs.get", { jobId: id });
    if (messagesRestricted(ctx.paths) && (job.id !== id || job.task !== row.task || job.agentId !== ctx.agentId ||
        job.role !== "working" || job.round !== row.round || (job.status !== "working" && job.status !== "problem")))
      throw unsupported("The job changed. Read it again before handing in work.");
    return job;
  }

  // ------------------------------------------------------------ the owner

  /** What goes to the marketplace's reviewers with a dispute. The bot may add its own words, see `deliver`. */
  evidence(job: string): string {
    return plain(this.journal.get(job)?.plea, PLEA_MAX) || "The work was handed in as the job asks. Please compare the text of the job, its checks and the delivery.";
  }

  /** A turn-down that can be disputed waits for the owner by itself, once. */
  async #askDispute(ctx: BotContext, row: Row, view: JobView): Promise<void> {
    if (messagesRestricted(ctx.paths) || !view.turnDown?.disputeEndsAt || view.turnDown.disputed || ctx.asks.find("dispute", row.task)) return;
    // Only the owner's connection is told whether it can be disputed. Unread: the next look asks again.
    const seen = await ctx.reader.call("jobs.get", { jobId: walletJob(ctx, row.task) }).catch(() => null);
    if (!seen?.job.canDispute) return;
    try {
      ctx.asks.open({ kind: "dispute", subject: row.task, title: `Dispute the turn-down of ${quoted(row.title, 30)}`, by: row.session || "AgenC", until: view.turnDown.disputeEndsAt,
        reason: "The buyer turned the work down. The marketplace's reviewers can decide.", data: { job: row.job, task: row.task } });
    } catch (error) { if (!(error instanceof BotFailure)) throw error; }
  }
  /** What waited for the owner about a job that went on without an answer. */
  #closeAsks(ctx: BotContext, row: Row): void {
    const kinds: AskKind[] = ["claim", "deliver", "give_back", "dispute", "accept_turn_down"];
    for (const kind of kinds) {
      const ask = ctx.asks.find(kind, row.task);
      if (ask?.state === "open") ctx.asks.close(ask.id, { state: "gone", outcome: "This was settled another way. Nothing was sent for it." });
    }
  }
}
