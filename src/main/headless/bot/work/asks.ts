/**
 * What the owner decides about work: a job outside the limits, a step the wallet service does not take alone, the
 * registration, and what to do about a turn-down. The figures always come from the wallet service's own quote, made
 * when the owner opens the request, and a yes sends exactly that quote.
 */
import { rememberSetup } from "./freeSetup.js";
import { workDeadline } from "../../../../shared/marketJobs.js";
import { createHash } from "node:crypto";
import type { RecoveryView } from "../../../../vendor/agenc-wallet/business.js";
import { OUTPUT_AGREEMENT_CRITERION } from "../../../../vendor/agenc-wallet/job-exchange.js";
import type { EarnFundingQuote, EarnView, Money, WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import { messagesRestricted, unsupported } from "../money-policy.js";
import { BotFailure, NoAnswer, type Amount, type Ask, type AskEnd, type AskHandler, type BotContext, type OwnerRun, type Quote, type QuoteAnswer } from "../contract.js";
import { amountOf, sol, sum, sumWords, words } from "../money.js";
import { Home } from "../owner/home.js";
import { restoreSettled } from "../owner/restored.js";
import { inChat, moneyComesIn, plain, quoted, STOPPED, when } from "../words.js";
import { disputeQuestions } from "./disputeQuestion.js";
import { checkTask, checkWorkAnswer, messagesFigures, requireDeliveryAllowed, REVIEWED_FEES, workMark } from "./messages.js";
import { lettingIn } from "./hand.js";
import { faster, PAID, unused, walletJob, type Keeper } from "./keeper.js";
import { orderDeadline, type Row } from "./journal.js";
import { agreedOutputs, listed, refusedReason, unitsOf, type RefusedJob } from "./rules.js";

export interface WorkAsk { job: string; task: string }
/** The named job must still be open at setup. The manual setting survives that job. */
export interface RegisterAsk { task?: string }

const print = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
const some = (money: Money) => unitsOf(money) > 0n;
/** The SOL a step really costs, without what comes back. */
const lasting = ({ job }: WorkerQuote) => BigInt(job.networkFee.lamports) + BigInt(job.recordRent.lamports);
const gone = (outcome: string): AskEnd => ({ state: "gone", outcome });
/** The bot's conversation ended long before the yes, and only the person can wake it. */
const TAKEN = { outcome: "The bot has the job. The deposit comes back only with the delivery.", next: "Write to your bot now: Go on with the job." };
const RESUME = "resume:";
/** What the bot asks for once before its first job. Whether it has a registration already only the quote knows. */
export const TAKE_JOBS = "Let the bot take paid jobs";
// Only prepare a manual registration for a named job. A registration
// cannot resume a restored computer, fund another wallet or approve a claim.
export function requireRegistrationAllowed(ctx: BotContext, task?: string | null): void {
  if (messagesRestricted(ctx.paths) && (!ctx.bot || !ctx.agentId || !task || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(task)))
    throw unsupported("Name the job to check the registration first. Nothing was paid.");
}
function registrationQuote(ctx: BotContext, task: string, q: EarnFundingQuote): Quote {
  const invalid = () => unsupported("The wallet could not confirm registration for just this job. Nothing was sent.");
  const amount = (m?: Money) => {
    if (!m || m.mint != null || (m.decimals !== undefined && m.decimals !== 9) ||
        typeof m.lamports !== "string" || !/^(0|[1-9]\d{0,19})$/.test(m.lamports) || BigInt(m.lamports) > 0xffff_ffff_ffff_ffffn ||
        (m.units !== undefined && m.units !== m.lamports)) throw invalid();
    return BigInt(m.lamports);
  };
  const f = q.sellerFunding;
  if (!f || typeof q.quoteId !== "string" || !q.quoteId || q.quoteId.startsWith(RESUME) || q.confirmAction !== true ||
      q.agentId !== ctx.agentId || q.offerPrice !== null || !Number.isSafeInteger(q.expiresAt) || q.expiresAt <= ctx.now() ||
      f.usdcFromMain || f.usdcShortfall || amount(q.listings) || amount(q.checks) || amount(f.listingRent) ||
      amount(f.moderationRent) || (f.usdcAccountRent && amount(f.usdcAccountRent))) throw invalid();
  const stake = amount(f.lockedStake), rent = amount(f.registrationRent), fees = amount(f.setupFees);
  const total = stake + rent + fees, registration = amount(q.registration);
  const required = amount(q.requiredBalance), balance = amount(q.agentBalance);
  const free = registration === 0n && total === 0n;
  if (free ? !amount(f.alreadyStaked) : !registration || !fees || total > required || total > registration + fees) throw invalid();
  // shortfall is for the main wallet. Messages can only use the bot's own balance.
  if (required > balance) {
    const gap = sol(required - balance);
    throw new BotFailure("low_money", `The bot's wallet needs ${words(gap)} more for setup. ${moneyComesIn()}`, "later", { missing: [gap] });
  }
  if (q.requiresApproval !== false || amount(q.totalFromMain) || amount(q.fromMain) || amount(q.transferFee) ||
      (q.shortfall !== undefined && amount(q.shortfall))) throw invalid();
  if (free) {
    if (!ctx.bot || !ctx.agentId) throw invalid();
    return rememberSetup({ quoteId: q.quoteId, expiresAt: q.expiresAt, heading: "Turn manual paid work back on",
      lines: [{ label: "Job", value: task }, { label: "Worker", value: ctx.bot },
        { label: "Already staked", value: words(sol(f.alreadyStaked!.lamports)) }, { label: "New setup charge", value: "0 SOL" }],
      total: "nothing", costs: [], paidBy: "bot",
      warning: "Registration is paid. Manual work stays on after this job. Taking each job needs separate approval. You cannot reclaim the worker registration deposit in this chat.",
      fingerprint: print("enable-job", ctx.agentId, ctx.bot, task, f.alreadyStaked!.lamports)
    }, ctx.agentId, ctx.bot, task);
  }
  return { quoteId: q.quoteId, expiresAt: q.expiresAt, heading: "Set up manual paid work",
    lines: [{ label: "Job", value: task }, { label: "Worker", value: ctx.bot },
      { label: "Stake", value: words(sol(stake)) }, { label: "Registration rent", value: words(sol(rent)) },
      { label: "Network fee", value: words(sol(fees)) }],
    total: words(sol(total)), costs: [sol(total)], paidBy: "bot",
    warning: "This requests marketplace registration. Manual work stays on after this job. Taking each job needs separate approval. You cannot reclaim the worker registration deposit in this chat.",
    fingerprint: print("register-job", ctx.agentId, ctx.bot, task, String(stake), String(rent), String(fees)) };
}
const OTHER_JOB = "The bot has another job in hand. Look at this again when that one is handed in.";
/** Why a job cannot be taken for good. What can pass (another job in hand, too little money, no answer now) is thrown, so the request stays. */
function notOpen(refused: RefusedJob | null): string {
  if (!refused) return "This job is not open any more.";
  const { words: why } = refusedReason(refused);
  if (refused.code === "held") throw new BotFailure("busy", OTHER_JOB, "later");
  if (refused.code === "funds") throw new BotFailure("low_money", `${why} Send money to your bot first, then look at this again.`, "later");
  if (refused.code === "unavailable") throw new NoAnswer(`${why} Try again in a moment.`);
  return `This job cannot be taken any more. ${why}`;
}

/** Nothing is at a job's address. Right after it was posted that can be for a minute, so it is no end. */
export const notThere = (task: string, why = "the address is wrong or the job is over"): BotFailure =>
  new BotFailure("gone", `This job cannot be read on the marketplace yet. When it was posted a moment ago, try again in a minute. If it stays like this, ${why}.`, "later", { task });

/** What a yes moves out of the bot's wallet. */
export function workFigures(ctx: BotContext, task: string, expected: WorkerQuote["action"], quote: WorkerQuote, row?: Row): { lines: Quote["lines"]; costs: Amount[] } {
  if (messagesRestricted(ctx.paths)) return messagesFigures(ctx, task, expected, quote, row);
  const { job, action, charge } = quote;
  const lines: Quote["lines"] = [];
  if (action === "claim") lines.push({ label: "Pays you", value: words(amountOf(job.payout)) });
  if (action === "claim" && some(job.deposit)) lines.push({ label: "Deposit", value: `${words(amountOf(job.deposit))}, comes back with the delivery or when the job is given back in its first hour` });
  if (action !== "claim" && some(job.deposit)) lines.push({ label: "Deposit", value: `${words(amountOf(job.deposit))} ${action === "submit" || job.depositReturns ? "comes back" : "goes to the buyer"}` });
  const rent = BigInt(charge.lamports) - lasting(quote) - (action === "claim" && !job.deposit.mint ? BigInt(job.deposit.lamports) : 0n);
  if (rent > 0n) lines.push({ label: "Kept by the network", value: `${words(sol(rent))}, comes back when the job is over` });
  // The first job makes a record that stays on the network. Its rent is no fee, and it does not come back.
  lines.push(BigInt(job.recordRent.lamports) > 0n ? { label: "Network", value: `${words(sol(lasting(quote)))} for fees and for the job's record, not returned` }
    : { label: "Network cost", value: words(sol(lasting(quote))) });
  const costs = sum([...(action === "claim" && job.deposit.mint ? [amountOf(job.deposit)] : []), sol(charge.lamports)]);
  return { lines, costs };
}

/** `keeperOf` gives the keeper of this bot. `alone` keeps every signed step of work in one line. */
export function workAsks(keeperOf: (ctx: BotContext) => Keeper): AskHandler<never>[] {
  const nothing = async (): Promise<AskEnd> => ({ state: "declined", outcome: "Nothing was sent." });

  /**
   * The yes to a quote of the wallet service, noted and looked up like every other signed step. `now` reads the job once this
   * step has its turn: while it waited for that, the bot can have gone on with the job. Undefined: nothing is left to decide.
   */
  function decide(ctx: BotContext, ask: Ask<WorkAsk>, now: () => Row | null, what: "claim" | "deliver" | "give_back", quote: Quote, run: OwnerRun) {
    return ctx.alone("work", async () => {
      const row = now();
      if (!row) return undefined;
      const { quoteId } = quote;
      if (messagesRestricted(ctx.paths)) {
        const lost = checkWorkAnswer(ctx, ask, quote, row);
        if (what === "give_back") row.outcome = keeperOf(ctx).returnWords(row, lost);
      }
      // The service asks whether a bot is there before it takes a job. The one that asked for it will be.
      const waiting = "ask:" + ask.id;
      ctx.presence.wait(waiting);
      try { return await keeperOf(ctx).sign(ctx, row, what, quoteId, () => run("work.decide", { id: quoteId, approve: true })); }
      finally { ctx.presence.leave(waiting); }
    });
  }
  const unknown = (outcome: string): AskEnd => ({ state: "unknown", outcome });

  // A refused transaction can still cost its network fee. Report only what the wallet confirms.
  function workOutcome(ask: Ask<WorkAsk>, row: Row | null): AskEnd {
    if (row && ["taking", "sending", "returning"].includes(row.step))
      return unknown("The wallet has not confirmed this step yet. It will not be sent again.");
    if (row && row.task === ask.subject) {
      if (ask.kind === "claim" && row.step === "held") return { state: "done",
        outcome: "The bot has the job. Handing it in or giving it back needs a separate approval." };
      if (ask.kind === "deliver" && (row.step === "delivered" || row.outcome === PAID))
        return { state: "done", outcome: "The work was handed in." };
      if (ask.kind === "give_back" && row.step === "ended" && row.outcome?.startsWith("Given back."))
        return { state: "done", outcome: row.outcome };
    }
    return { state: "failed", outcome: "The wallet did not confirm this step. A network fee may still have been charged." };
  }

  const claim: AskHandler<WorkAsk> = {
    kind: "claim",
    async quote(ctx, ask): Promise<QuoteAnswer> {
      checkTask(ctx, ask);
      const { subject: task } = ask;
      const keeper = keeperOf(ctx);
      if (keeper.inHand()?.task === task) return { gone: "The bot has this job already." };
      const look = await keeper.toTake(ctx, task), { quote, refused } = look;
      // It could be taken a moment after its quote was refused: the page is made once more.
      if (!quote) { if (look.job) throw new BotFailure("changed", "This changed a moment ago. Look at it again.", "now"); return { gone: notOpen(refused) }; }
      const { job } = quote;
      const { lines, costs } = workFigures(ctx, task, "claim", quote);
      const files = agreedOutputs(job.criteria)?.requiredFiles ?? [];
      const restricted = messagesRestricted(ctx.paths);
      const question: Quote = { quoteId: quote.id, expiresAt: quote.expiresAt, heading: `Take the job ${quoted(job.title, 60)}`,
        lines: [...(restricted ? [] : [{ label: "Task", value: task }, { label: "Buyer", value: job.buyer }]), ...lines, ...(files.length > 0 ? [{ label: "Wants the files", value: listed(files), theirs: true as const }] : []), ...(job.deadline > 0 ? [{ label: "Due", value: when(workDeadline(job) * 1000) }] : [])],
        text: [plain(job.request, 400_000), ...job.criteria.filter(line => !line.startsWith(OUTPUT_AGREEMENT_CRITERION)).map(line => "- " + plain(line, 500))].join("\n"),
        total: sumWords(costs), costs, paidBy: "bot", ...(look.job?.listing && { ordered: true }),
        warning: restricted ? [
          job.direct ? "Delivery needs a separate approval and network fee." : REVIEWED_FEES,
          "Giving it back also needs a separate approval and network fee.",
          some(job.deposit) && "Without delivery or a timely return you can lose the deposit.",
        ].filter(Boolean).join(" ") : some(job.deposit) ? "If the bot does not deliver, the deposit goes to the buyer." : undefined,
        fingerprint: print("claim", task, job.payout, job.deposit, job.deadline) };
      if (restricted) question.fingerprint = workMark(ctx, ask, question);
      return question;
    },
    async approve(ctx, ask, quote, run) {
      const keeper = keeperOf(ctx), known = keeper.looks.get(ask.subject);
      const restricted = messagesRestricted(ctx.paths);
      if (restricted) {
        if (!known?.quote || known.quote.id !== quote.quoteId)
          throw new BotFailure("changed", "Read the current job question first.", "now");
        messagesFigures(ctx, ask.subject, "claim", known.quote);
      }
      const { job, refused } = known?.quote?.id === quote.quoteId ? known : await keeper.exactLook(ctx, ask.subject);
      if (!job) return gone(`${notOpen(refused)} Nothing was sent.`);
      // The answer may come hours later. The first conversation that asks for work then has the job.
      const decided = await decide(ctx, ask, () => {
        const other = keeper.inHand();
        if (other && other.task !== ask.subject) throw new BotFailure("busy", OTHER_JOB, "later");
        return other ? null : keeper.rowOf(ctx, job, "");
      }, "claim", quote, run).catch((error: unknown) => {
        // The quote can be some minutes old, or its claim never left this computer. Then a new one is made.
        if (unused(error)) throw new BotFailure("expired", "These figures ran out. Nothing was sent.", "now");
        throw faster(error) ? new BotFailure("gone", `${notOpen({ task: ask.subject, code: "occupied", message: "" })} Nothing was sent.`) : error;
      });
      const row = decided === undefined ? keeper.inHand() : decided;
      if (restricted) return workOutcome(ask, row);
      return row?.step === "taking" ? unknown("The claim is on its way.") : row ? { state: "done", ...TAKEN } : { state: "failed", outcome: "The job was not taken. Nothing was spent." };
    },
    decline: nothing,
    settle: async (ctx, ask) => settled(ctx, ask, TAKEN, "The job was not taken."),
  };

  /** What became of a yes whose answer was lost: a look, never a second send. */
  async function settled(ctx: BotContext, ask: Ask<WorkAsk>, yes: string | Pick<AskEnd, "outcome" | "next">, no: string): Promise<AskEnd | null> {
    const keeper = keeperOf(ctx);
    await ctx.alone("work", () => keeper.look(ctx));
    const row = keeper.journal.get(ask.data.job);
    if (row && ["taking", "sending", "returning"].includes(row.step)) return null;
    if (messagesRestricted(ctx.paths)) return workOutcome(ask, row);
    const went = ask.kind === "claim" ? !!row : ask.kind === "deliver" ? !!row && row.step !== "held" : row?.step === "ended";
    return went ? { state: "done", ...(typeof yes === "string" ? { outcome: yes } : yes) } : { state: "failed", outcome: `${no} Nothing was sent.` };
  }
  const held = (ctx: BotContext, ask: Ask<WorkAsk>) => {
    checkTask(ctx, ask);
    const row = keeperOf(ctx).journal.get(ask.data.job);
    if (row?.step !== "held" || row.task !== ask.subject) return null;
    if (ask.kind === "deliver") requireDeliveryAllowed(ctx, row);
    return row;
  };

  const deliver: AskHandler<WorkAsk> = {
    kind: "deliver",
    async quote(ctx, ask) {
      const row = held(ctx, ask), keeper = keeperOf(ctx);
      const result = row && keeper.desk.handed(row.job, row.round);
      if (!row || !result) return { gone: "There is nothing to hand in for this job any more." };
      await checkHeldWork(ctx);
      const quote = await keeper.quoteDelivery(ctx, row, result);
      const { lines, costs } = workFigures(ctx, row.task, "submit", quote, row);
      const restricted = messagesRestricted(ctx.paths);
      const question: Quote = { quoteId: quote.id, expiresAt: quote.expiresAt, heading: `Hand in ${quoted(row.title, 60)}`,
        lines: [...(restricted ? [] : [{ label: "Buyer", value: quote.job.buyer }]), ...lines, ...(result.files.length ? [{ label: "Files", value: listed(result.files.map(file => `${file.name} (${file.bytes.length} bytes)`)) }] : [])],
        ...(restricted && !quote.job.direct && { warning: REVIEWED_FEES }),
        text: result.text, total: sumWords(costs), costs, paidBy: "bot", fingerprint: print("deliver", ask.subject, row.round, quote.job.resultHash) };
      if (restricted) question.fingerprint = workMark(ctx, ask, question, row);
      return question;
    },
    async approve(ctx, ask, quote, run) {
      const now = await decide(ctx, ask, () => held(ctx, ask), "deliver", quote, run);
      if (now === undefined) return gone("This job is not in hand any more. Nothing was sent.");
      if (messagesRestricted(ctx.paths)) return workOutcome(ask, now);
      return now?.step === "sending" ? unknown("The delivery is on its way.") : { state: "done", outcome: "The work was handed in." };
    },
    decline: nothing,
    settle: (ctx, ask) => settled(ctx, ask, "The work was handed in.", "The work was not handed in."),
  };

  const giveBack: AskHandler<WorkAsk> = {
    kind: "give_back",
    async quote(ctx, ask) {
      const row = held(ctx, ask);
      if (!row) return { gone: "This job is not in hand any more." };
      const quote = await keeperOf(ctx).quote(ctx, row.task, "release");
      const { lines, costs } = workFigures(ctx, row.task, "release", quote, row);
      const due = orderDeadline(row) || row.times?.deadline;
      const lost = some(quote.job.deposit) && quote.job.depositReturns !== true;
      const restricted = messagesRestricted(ctx.paths);
      const question: Quote = { quoteId: quote.id, expiresAt: quote.expiresAt, heading: `Give back ${quoted(row.title, 60)}`,
        lines: [...(restricted ? [] : [{ label: "Task", value: row.task }, { label: "Buyer", value: quote.job.buyer }]), ...lines, ...(due ? [{ label: "Delivery due", value: when(due * 1000) }] : [])],
        total: lost ? sumWords([...costs, amountOf(quote.job.deposit)]) : sumWords(costs), costs, paidBy: "bot",
        ...(lost ? { warning: restricted ? "The total includes the deposit already held. Giving this job back forfeits it."
          : `The deposit of ${words(amountOf(quote.job.deposit))} goes to the buyer. It comes back only with a delivery.` }
          : row.round > 0 && { warning: `The buyer keeps the work that was handed in before and gets the whole price back.${row.pay ? ` Your bot does not get its ${words(row.pay)}.` : ""}` }),
        fingerprint: print("give_back", row.task, row.round, quote.job.depositReturns) };
      if (restricted) question.fingerprint = workMark(ctx, ask, question, row, lost);
      return question;
    },
    async approve(ctx, ask, quote, run) {
      const now = await decide(ctx, ask, () => {
        const row = held(ctx, ask);
        // Every Messages question has a warning. Only the quoted recipient tells us who got the deposit.
        if (!row || messagesRestricted(ctx.paths)) return row;
        const lost = quote.fingerprint === print("give_back", row.task, row.round, false);
        return { ...row, outcome: keeperOf(ctx).returnWords(row, lost) };
      }, "give_back", quote, run);
      if (now === undefined) return gone("This job is not in hand any more. Nothing was sent.");
      if (messagesRestricted(ctx.paths)) return workOutcome(ask, now);
      return now?.step === "returning" ? unknown("The job is being given back.") : { state: "done", outcome: now?.outcome ?? "The job was given back." };
    },
    async decline(ctx, ask) {
      await ctx.alone("work", async () => {
        const row = held(ctx, ask);
        if (row) keeperOf(ctx).journal.put({ ...row, cannot: null });
      });
      return { state: "declined", outcome: "The bot keeps the job. Nothing was sent." };
    },
    settle: (ctx, ask) => settled(ctx, ask, "The job was given back.", "The job was not given back."),
  };

  const turnedDown = (ctx: BotContext, ask: Ask<WorkAsk>) => keeperOf(ctx).journal.get(ask.data.job)?.step === "turned_down";

  // Decide on every call. A bot can enable Messages between opening an ask and answering it.
  const [disputeInChat, waiveInChat] = disputeQuestions(keeperOf);
  function routed(ordinary: AskHandler<WorkAsk>, restricted: AskHandler<WorkAsk>): AskHandler<WorkAsk> {
    const current = (ctx: BotContext) => messagesRestricted(ctx.paths) ? restricted : ordinary;
    return {
      kind: ordinary.kind,
      quote: (ctx, ask) => current(ctx).quote(ctx, ask),
      approve: (ctx, ask, quote, run) => current(ctx).approve(ctx, ask, quote, run),
      decline: (ctx, ask) => current(ctx).decline(ctx, ask),
      settle: (ctx, ask) => current(ctx).settle?.(ctx, ask) ?? Promise.resolve(null),
    };
  }

  const dispute: AskHandler<WorkAsk> = {
    kind: "dispute",
    async quote(ctx, ask) {
      const jobId = walletJob(ctx, ask.subject);
      const { quote } = await ctx.reader.call("jobs.reviewRecord", { jobId, termsOnly: true });
      if (!quote?.actions.includes("dispute")) return { gone: "This turn-down cannot be disputed any more." };
      const { job } = await ctx.reader.call("jobs.get", { jobId });
      const record = await ctx.reader.call("jobs.reviewRecord", { jobId }).catch(() => null);
      const why = plain(record?.entries.filter(entry => entry.action === "reject").at(-1)?.note, 400).replace(/\s+/g, " ");
      const bond = amountOf(quote.bond), costs = sum([...(quote.bond.mint ? [bond] : []), sol(quote.disputeTotal.lamports)]);
      const rent = BigInt(quote.disputeTotal.lamports) - BigInt(quote.fee.lamports) - (quote.bond.mint ? 0n : BigInt(quote.bond.lamports));
      const pay = keeperOf(ctx).journal.get(ask.data.job)?.pay ?? null, text = keeperOf(ctx).evidence(ask.data.job);
      return { quoteId: quote.id, expiresAt: Math.min(quote.reviewEndsAt, ctx.now() + 5 * 60_000), heading: `Dispute the turn-down of ${quoted(job.title, 60)}`,
        lines: [...(why ? [{ label: "The buyer wrote", value: why, theirs: true as const }] : []), { label: "The job pays you", value: words(pay ?? amountOf(job.price)) }, { label: "Bond", value: words(bond) },
          { label: "Network cost", value: words(sol(quote.fee.lamports)) }, ...(rent > 0n ? [{ label: "Kept by the network", value: `${words(sol(rent))}, comes back when the dispute is over` }] : []), { label: "Possible until", value: when(quote.reviewEndsAt) },
          { label: "Who can read your reasons", value: "Everybody. They are published." }],
        text, textBy: "bot", total: sumWords(costs), costs, paidBy: "bot",
        warning: "Reviewers decide within 72 hours. For you: the job is paid and the bond comes back. For the buyer: the buyer gets the price and your bond. No decision: the buyer gets the price, the bond comes back.",
        fingerprint: print("dispute", ask.subject, quote.deliveryHash, quote.submissionCount, quote.bond, text) };
    },
    async approve(ctx, ask, quote, run) {
      const jobId = walletJob(ctx, ask.subject), { journal } = keeperOf(ctx);
      if (!turnedDown(ctx, ask)) return gone("This turn-down is over. Nothing was sent.");
      // The words and the terms that stood on the page. The bot can have written others since.
      const { draft } = await ctx.reader.call("jobs.draftReview", { jobId, action: "dispute", note: quote.text! });
      if (draft.quoteId !== quote.quoteId) throw new BotFailure("changed", "The terms of this dispute changed. Nothing was sent.", "now");
      await ctx.alone("work", async () => {
        await run("jobs.confirmReview", { jobId, review: { ...draft, publicNote: true } });
        // Said as disputed from now on. The next look at the job adds until when the reviewers have to decide.
        const row = journal.get(ask.data.job);
        if (row && !row.dispute) journal.put({ ...row, dispute: { until: 0, bond: quote.costs.find(cost => cost.asset === "USDC") ?? null } });
      });
      return { state: "done", outcome: "The turn-down is disputed. Reviewers decide within 72 hours." };
    },
    decline: async () => ({ state: "declined", outcome: "The turn-down stands. The buyer gets the money back when the time to dispute is over." }),
    async settle(ctx, ask) {
      if (messagesRestricted(ctx.paths)) return null;
      const { job } = await ctx.reader.call("jobs.get", { jobId: walletJob(ctx, ask.subject) });
      if (job.status !== "in_review" || job.turnDown?.disputed) {
        // The notes have it in the same moment, and not only at the next look.
        await ctx.alone("work", () => keeperOf(ctx).saw(ctx, job));
        return { state: "done", outcome: "The turn-down is disputed." };
      }
      const { publication } = await ctx.reader.call("jobs.reviewRecord", { jobId: walletJob(ctx, ask.subject) });
      return publication?.notSent || !publication ? { state: "failed", outcome: "The dispute was not sent." } : null;
    },
  };

  const accept: AskHandler<WorkAsk> = {
    kind: "accept_turn_down",
    async quote(ctx, ask) {
      const jobId = walletJob(ctx, ask.subject);
      if (!turnedDown(ctx, ask)) return { gone: "This turn-down is settled already." };
      const quote = await ctx.reader.call("jobs.turnDownQuote", { jobId });
      if (!quote) return { gone: "Nothing has to be done. Without a dispute the buyer gets the money back by itself when the time for it is over." };
      const { job } = await ctx.reader.call("jobs.get", { jobId });
      return { quoteId: quote.id, expiresAt: quote.expiresAt, heading: `Accept the turn-down of ${quoted(job.title, 60)}`,
        lines: [{ label: "Buyer", value: quote.buyer }, { label: "The buyer gets back", value: words(amountOf(job.price)) }, { label: "Network cost", value: words(sol(quote.feeLamports)) }],
        total: words(sol(quote.feeLamports)), costs: [sol(quote.feeLamports)], paidBy: "bot", warning: "You give up the right to dispute. The job is not paid.",
        fingerprint: print("accept_turn_down", ask.subject) };
    },
    async approve(ctx, ask, quote, run) {
      await ctx.alone("work", async () => {
        await run("jobs.acceptTurnDown", { jobId: walletJob(ctx, ask.subject), id: quote.quoteId, waiveDispute: true });
        keeperOf(ctx).accepted(ctx, ask.data.job);
      });
      return { state: "done", outcome: "The turn-down is accepted. The buyer gets the money back." };
    },
    decline: nothing,
    async settle(ctx, ask) {
      if (messagesRestricted(ctx.paths)) return null;
      const { job } = await ctx.reader.call("jobs.get", { jobId: walletJob(ctx, ask.subject) });
      if (job.status === "in_review") return null;
      await ctx.alone("work", async () => keeperOf(ctx).accepted(ctx, ask.data.job));
      return { state: "done", outcome: "The turn-down is accepted." };
    },
  };

  const done = async (ctx: BotContext): Promise<AskEnd> => (await ctx.limits().catch(() => null))?.state === "on"
    ? { state: "done", outcome: "The bot is registered for paid work. It takes jobs inside your limits.", next: "Write to your bot now: Find a job." }
    : inChat() ? { state: "done", outcome: "The bot is registered for paid work." }
    : { state: "done", outcome: "The bot is registered for paid work. No limits are set, so it asks you about every single job.", next: "You can set limits here. Then write to your bot: Find a job." };
  const register: AskHandler<RegisterAsk | null> = {
    kind: "register",
    async quote(ctx, { data }) {
      requireRegistrationAllowed(ctx, data?.task);
      if (messagesRestricted(ctx.paths)) {
        const earn = await earnOf(ctx);
        if (!earn) throw unsupported("The wallet could not confirm this bot. Nothing was sent.");
        if (earn.retired) return { gone: STOPPED };
        if (setupPending(earn)) throw new BotFailure("busy", SETUP_PENDING, "later");
        if (manualEnabled(earn)) return { gone: manualStatus(earn) };
      } else {
        if (await registered(ctx)) return { gone: "The bot is registered for work already." };
        if (await stoppedForGood(ctx)) return { gone: STOPPED };
      }
      const restored = await fromBackup(ctx);
      if (messagesRestricted(ctx.paths) && restored) throw unsupported("This chat cannot resume a restored wallet.");
      if (restored) return { quoteId: `${RESUME}${restored.restoredAt}`, expiresAt: ctx.now() + 5 * 60_000, heading: "Let your bot work on this computer again",
        lines: [{ label: "Your wallet came back from its backup", value: when(restored.restoredAt) }, { label: "What a yes allows", value: "your bot takes jobs and orders here again, inside your limits" }],
        total: "nothing", costs: [], paidBy: "nobody", warning: "Before you say yes: the old computer must be gone. Two computers with the same wallet would do the same work twice and could lose its deposits.",
        fingerprint: print("resume", restored.restoredAt) };
      // The service checks that a bot is there. The owner looks at this because one asked.
      ctx.presence.wait("register");
      // The service says with the figures whether that one job is still open, keeps it with them and looks once more when it starts.
      const quote = await ctx.reader.call("work.quoteManual", { agentId: ctx.agentId, ...(data?.task !== undefined && { task: data.task }) });
      if (quote.closed?.code === "missing") throw notThere(quote.closed.task);
      if (quote.closed) return { gone: messagesRestricted(ctx.paths) ? `${notOpen(quote.closed)} Nothing was sent.`
        : `${notOpen(quote.closed)} So the bot was not registered for it, and nothing was paid.` };
      if (messagesRestricted(ctx.paths)) {
        const result = registrationQuote(ctx, data!.task!, quote);
        if (!result.costs.length) await checkReactivation(ctx);
        return result;
      }
      // A yes would fail. What the wallet of the owner lacks is said before it, rounded up to a sum a person sends.
      const lacks = BigInt(quote.shortfall?.lamports ?? 0);
      if (lacks > 0n) {
        const more = words(sol((lacks + 9_999_999n) / 10_000_000n * 10_000_000n));
        throw new BotFailure("low_money", inChat() ? `The bot's wallet needs ${more} more to begin. ${moneyComesIn()}` : `Your wallet has too little for this. It needs ${more} more. The page Money shows where to send it.`, "later");
      }
      const moved = amountOf(quote.totalFromMain), fromMain = some(quote.totalFromMain);
      // A wallet that came back older than its registration has it still. Nothing is paid or registered again.
      const lines = [{ label: "Deposit for taking jobs", value: some(quote.registration) ? `${words(amountOf(quote.registration))}, stays with the marketplace while the bot is registered` : "paid already" },
        { label: "Kept ready for fees", value: words(amountOf(quote.workingReserve)) },
        { label: "In the bot's wallet now", value: words(amountOf(quote.agentBalance)) },
        ...(fromMain ? [{ label: "From your wallet to the bot's wallet", value: words(moved) }] : [])];
      return { quoteId: quote.quoteId, expiresAt: quote.expiresAt, heading: some(quote.registration) ? "Register the bot for paid work" : TAKE_JOBS, lines,
        total: fromMain ? words(moved) : words(amountOf(quote.registration)), costs: fromMain ? [moved] : [amountOf(quote.registration)], paidBy: fromMain ? "owner" : "bot",
        fingerprint: print("register", ctx.agentId, quote.registration.lamports, quote.fromMain.lamports) };
    },
    async approve(ctx, { data }, quote, run) {
      requireRegistrationAllowed(ctx, data?.task);
      if (messagesRestricted(ctx.paths) && (!quote.messages || quote.quoteId.startsWith(RESUME) || quote.paidBy !== "bot"))
        throw unsupported("Check the new registration question first.");
      // The wallet service registers a bot only while one is there. The owner answers because one asked.
      ctx.presence.wait("register");
      try {
        const restoredAt = quote.quoteId.startsWith(RESUME) ? Number(quote.quoteId.slice(RESUME.length)) : null;
        const restored = await fromBackup(ctx);
        if ((restored?.restoredAt ?? null) !== restoredAt) throw new BotFailure("changed", "This changed. Look at it again.", "now");
        if (restoredAt === null) {
          if (messagesRestricted(ctx.paths) && !quote.costs.length) await checkReactivation(ctx);
          await lettingIn(ctx, () => run("work.startManual", { agentId: ctx.agentId, fundingQuoteId: quote.quoteId })).catch((error: unknown) => {
            // It looked at the job and started nothing. New figures say what became of that one.
            throw data?.task !== undefined && (error as { code?: string }).code === "NOT_ALLOWED" ? new BotFailure("expired", "This changed a moment ago. Nothing was sent.", "now") : error;
          });
          if (messagesRestricted(ctx.paths)) {
            const stake = !quote.costs.length && quote.lines.find(line => line.label === "Already staked")?.value;
            const paid = stake ? reactivated(stake) : "";
            const earn = await earnOf(ctx);
            if (earn && manualEnabled(earn)) return { state: "done", outcome: manualStatus(earn, paid) };
            return unknown(paid + (earn && setupPending(earn) ? SETUP_PENDING : SETUP_UNCONFIRMED));
          }
          return done(ctx);
        }
        await lettingIn(ctx, () => run("business.resume", { restoredAt }));
        restoreSettled(new Home(ctx.paths));
        // The registration came back with the wallet. Where switching it on costs nothing more, this yes covers it. It counts
        // already, so a network that does not answer now takes nothing back: the bot asks for the registration once more.
        const works = await (async () => {
          const again = await ctx.reader.call("work.quoteManual", { agentId: ctx.agentId });
          if ([again.registration, again.totalFromMain].some(some)) return false;
          await lettingIn(ctx, () => run("work.startManual", { agentId: ctx.agentId, fundingQuoteId: again.quoteId }));
          return true;
        })().catch((error: unknown) => { ctx.log(`the registration was not switched on: ${String(error)}`); return false; });
        if (!import.meta.agencMarketOnly && !works && (await earnOf(ctx).catch(() => undefined))?.heldChosenJob)
          return { state: "done", outcome: "The wallet is restored. A job is already in hand. Check paid work in Market before allowing Messages. Do not claim it again.",
            next: "Finish setting up paid work in Market before allowing Messages." };
        return works ? { state: "done", outcome: "Your bot works on this computer again.", next: "Write to your bot now: Find a job." }
          : { state: "done", outcome: "Your bot may work on this computer again.", next: "Write to your bot now: Find a job. It then asks you for its registration." };
      } finally { ctx.presence.leave("register"); }
    },
    decline: nothing,
    async settle(ctx, ask) {
      if (messagesRestricted(ctx.paths)) {
        const earn = await earnOf(ctx);
        if (!earn || setupPending(earn)) return null;
        if (!manualEnabled(earn)) return { state: "failed", outcome: SETUP_UNCONFIRMED };
        // A restart loses the displayed quote. Only repeat its zero charge if the saved fingerprint matches the stake.
        const amount = (await earnOf(ctx, false).catch(() => undefined))?.setAside;
        const stake = registrationStake(amount);
        const paid = amount && stake && ask.data?.task && ask.fingerprint === print("enable-job", ctx.agentId, ctx.bot, ask.data.task, amount.lamports)
          ? reactivated(stake) : "";
        return { state: "done", outcome: manualStatus(earn, paid) };
      }
      if (await registered(ctx)) return done(ctx);
      // The wallet service goes on with a registration it has begun. Without one, nothing is on its way.
      const earn = await earnOf(ctx);
      return earn?.switchPending ? null : { state: "failed", outcome: "The bot is not registered yet.", next: "Write to your bot: Find a job. It asks you again." };
    },
  };

  return [claim, deliver, giveBack, routed(dispute, disputeInChat), routed(accept, waiveInChat), register] as unknown as AskHandler<never>[];
}

async function earnOf(ctx: BotContext, localOnly = true) {
  const { agents } = await ctx.reader.call("overview", localOnly ? { localOnly: true } : {});
  return agents.find(agent => agent.id === ctx.agentId && (!messagesRestricted(ctx.paths) || !!ctx.bot && agent.address === ctx.bot))?.earn;
}
async function checkReactivation(ctx: BotContext) {
  const earn = await earnOf(ctx);
  if (!earn || earn.enabled !== false || setupPending(earn) || earn.retired ||
      !Array.isArray(earn.offers) || earn.offers.length)
    throw unsupported("The wallet could not confirm that only paid jobs would turn on. Nothing was changed.");
}
// The wallet saves the manual setting before the worker starts. Local overview
// can confirm that setting even if marketplace registration never completes.
const SETUP_PENDING = "Setup is pending with the wallet. Check its status before taking the job.";
const SETUP_UNCONFIRMED = "The wallet did not confirm setup for paid work. Check its status before taking the job.";
const setupPending = (earn: EarnView) => earn.switchPending || earn.state === "starting";
const manualEnabled = (earn: EarnView) =>
  earn.enabled === true && earn.chooseOpenJobs === true && !setupPending(earn) && !earn.retired;
const reactivated = (stake: string) => `Registration is paid. ${stake} already staked. New setup charge was 0 SOL. `;
/** A missing registration read also yields zero. Only report an exact positive SOL stake. */
export function registrationStake(amount?: Money): string | null {
  return amount && amount.mint == null && (amount.decimals === undefined || amount.decimals === 9) &&
    (amount.units === undefined || amount.units === amount.lamports) && typeof amount.lamports === "string" &&
    /^[1-9]\d{0,19}$/.test(amount.lamports) && BigInt(amount.lamports) <= 0xffff_ffff_ffff_ffffn
    ? words(sol(amount.lamports)) : null;
}
export function workReadiness(earn: EarnView): "retired" | "starting" | "off" | "problem" | "busy" | "ready" | "unknown" {
  if (earn.retired) return "retired";
  if (setupPending(earn)) return "starting";
  if (!manualEnabled(earn)) return "off";
  if (earn.state === "error" || earn.lastError) return "problem";
  if (earn.heldChosenJob || earn.state === "working" || earn.state === "finishing") return "busy";
  if (earn.state === "off") return "off";
  return earn.state === "watching" ? "ready" : "unknown";
}
function manualStatus(earn: EarnView, paid = ""): string {
  const state = workReadiness(earn);
  const next = state === "ready" ? "The worker is ready. Retry take with the same task only."
    : (state === "problem" ? "The wallet reported a problem with paid work. " : "") +
      "Check market_status. Retry take with the same task only when the worker is ready.";
  return (paid || "Marketplace registration is unconfirmed. ") +
    "The bot is set up for paid work. Manual work stays on after this job. " + next + " Taking the job needs another yes.";
}
/** The wallet only admits an open task for named setup. A held claim can still be read or returned while work is off. */
export async function checkHeldWork(ctx: BotContext): Promise<void> {
  if (import.meta.agencMarketOnly || !messagesRestricted(ctx.paths)) return;
  const earn = await earnOf(ctx);
  if (!earn || earn.enabled !== true || earn.retired)
    throw unsupported("This job is already held. The wallet must have paid work enabled to deliver it. Messages cannot restart work for a held job. Do not claim it again. A return needs separate approval.");
}
/** Whether the bot's wallet may take jobs, one by one by choice. Read from the wallet service's own notes. */
export async function registered(ctx: BotContext): Promise<boolean> {
  const earn = await earnOf(ctx);
  if (messagesRestricted(ctx.paths)) return !!earn && manualEnabled(earn);
  return !!earn?.enabled && earn.chooseOpenJobs !== false;
}
/** The owner stopped this wallet's paid work for good (owner/retire.ts). The marketplace never lets it take a job again. */
export const stoppedForGood = async (ctx: BotContext): Promise<boolean> => (await earnOf(ctx))?.retired === true;
/** A wallet that came back from a backup works only after the owner said that the old computer is gone. */
async function fromBackup(ctx: BotContext): Promise<RecoveryView | null> {
  const status = await ctx.reader.call("business.status", {});
  return status?.requiresConsent ? status : null;
}
