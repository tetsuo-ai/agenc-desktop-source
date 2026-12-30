/**
 * Worker decisions after enabling Messages. The only writer
 * passed in is askDesk's approvedRun. Never use ctx.chat.run or a worker tool here.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { isDeepStrictEqual as same } from "node:util";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import type { MethodParams, MethodResult } from "../../../../vendor/agenc-wallet/protocol.js";
import type { ReviewEntry, ReviewPublication, ReviewQuote, ReviewRecord } from "../../../../vendor/agenc-wallet/reviews.js";
import { WalletClientError } from "../../../../vendor/agenc-wallet/socket-client.js";
import type { JobView, Money } from "../../../../vendor/agenc-wallet/types.js";
import { calculateAllowance, DAY } from "../allowance.js";
import { BotFailure, type Amount, type Ask, type AskEnd, type AskHandler, type BotContext, type Quote } from "../contract.js";
import { shortId } from "../ids.js";
import { sol, sumWords, usdc, words } from "../money.js";
import { MESSAGES_WARNING, messagesRestricted, retireUnsentDispute, unsupported, withMoneyLock } from "../money-policy.js";
import { requirePerson } from "../routine.js";
import { readWhole } from "../store/lines.js";
import { plain } from "../words.js";
import type { WorkAsk } from "./asks.js";
import type { Row } from "./journal.js";
import { PLEA_MAX, walletJob, type Keeper } from "./keeper.js";
import { bytesOf } from "./link.js";

type Kind = "dispute" | "accept_turn_down";
type Waiver = NonNullable<MethodResult<"jobs.turnDownQuote">>;
type KeeperOf = (ctx: BotContext) => Keeper;

// 7ea22ad3: chain.transferFeeLamports includes priority. maxRetries: 0 in collectTurnDowns
// applies to one send. A later upkeep pass can try again, including after a restart.
const FEE = 55_000n;
export const HOUSEKEEPING_WARNING = import.meta.agencMarketOnly ? "" : "Pre-approved housekeeping fees stay outside each reservation and the 24-hour chat limit, even after you disconnect Messages. " +
  "Automatic settlement can retry, costing up to " + words(sol(FEE)) + " per attempt with no total cap.";
const changed = () => new BotFailure("changed", "The job or its terms changed. Read the new question first.", "now");
const unavailable = () => unsupported("The wallet could not verify this turn-down and its costs. Nothing was sent.");
const ended = { gone: "This turn-down is no longer open for that decision." };
const uncertain: AskEnd = { state: "unknown", outcome: "The wallet has not confirmed this decision. A fee may apply. Do not send it again." };
const fundsShort: AskEnd = { state: "unknown", outcome: "The wallet reported insufficient funds. This can happen before sending or after a network fee. " +
  "The full amount still counts against the 24-hour chat limit. Both choices stay blocked until the wallet can prove the outcome." };
const digest = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const address = (s: unknown) => typeof s === "string" && bytesOf(s) === 32;
const hash = (s: unknown) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s) && !/^0+$/.test(s);
const time = (ms: number) => Number.isSafeInteger(ms) && ms > 0 && Number.isFinite(new Date(ms).getTime());
const uint = (s: unknown): s is string => typeof s === "string" && /^(0|[1-9]\d{0,19})$/.test(s) && BigInt(s) <= 0xffffffffffffffffn;

/** Read the pin's exact Money fields. Never use a dollar estimate or infer a token from the title. */
function amount(m: Money | null): Amount {
  if (!m || !uint(m.lamports) || m.units !== m.lamports) throw unavailable();
  if (m.mint === null && m.decimals === 9) return sol(m.lamports);
  if (m.mint === USDC_MINT && m.decimals === 6) return usdc(m.lamports);
  throw unavailable();
}

function lamports(m: Money): bigint {
  const value = amount(m);
  if (value.asset !== "SOL") throw unavailable();
  return BigInt(value.units);
}

function source(ctx: BotContext, ask: Ask<WorkAsk>): string {
  if (!ctx.chat || !messagesRestricted(ctx.paths) || ctx.network !== "mainnet" || !ctx.agentId ||
      !address(ctx.bot) || !address(ask.subject) || !time(ask.until) ||
      !same(ask.data, { job: shortId("job", ask.subject), task: ask.subject })) throw unavailable();
  return walletJob(ctx, ask.subject);
}

function identity(ctx: BotContext, ask: Ask<WorkAsk>, job: JobView) {
  const parties = job?.parties;
  if (job?.id !== source(ctx, ask) || job.task !== ask.subject || job.role !== "working" || job.agentId !== ctx.agentId ||
      job.behind || job.sending || job.terms?.contest || !parties || parties.workerWallet !== ctx.bot ||
      !address(parties.workerRegistration) || !address(parties.creatorWallet) || parties.creatorWallet === ctx.bot ||
      !uint(parties.claimGeneration) || parties.claimGeneration === "0" || !time(parties.claimedAt ?? 0) ||
      job.result?.verified !== true || !hash(job.result.hash)) throw unavailable();
  const price = amount(job.price);
  if (price.units === "0" || (job.price.mint ?? undefined) !== parties.rewardMint) throw unavailable();
  return { jobId: job.id, task: ask.subject, worker: ctx.bot, buyer: parties.creatorWallet, registration: parties.workerRegistration,
    generation: parties.claimGeneration, claimedAt: parties.claimedAt, delivery: job.result.hash, price };
}

function costsOf(q: ReviewQuote, bond: Amount): Amount[] {
  const rent = lamports(q.disputeRent), total = lamports(q.disputeTotal);
  if (!same(amount(q.bond), bond) || lamports(q.fee) !== FEE || !q.maximumPriorityFee ||
      lamports(q.maximumPriorityFee) !== FEE - 5_000n || lamports(q.rejectionRent) !== 0n || lamports(q.rejectionTotal) !== FEE ||
      total !== FEE + rent + (bond.asset === "SOL" ? BigInt(bond.units) : 0n)) throw unavailable();
  return bond.asset === "SOL" ? [sol(total)] : [bond, sol(total)];
}

const unsent = (p: ReviewPublication) => p.action === "dispute" && p.notSent === true &&
  p.confirmed === false && p.signature === undefined && !p.evidencePending;

// For display only. reserveMoney checks this again under the money lock.
function retryHold(ctx: BotContext, quote: string, deadline: number): string | null {
  const now = ctx.now();
  const ledger = readWhole<{ entries: { quote: string; at: number }[] }>(join(ctx.paths.home, "money-reservations.json"));
  if (!ledger || !calculateAllowance(ledger, now)) return null;
  const prior = ledger.entries.find(row => row.quote === quote && row.at + DAY > now);
  if (!prior) return null;
  const until = prior.at + DAY;
  return "The same quote cannot be used again for 24 hours, until " + new Date(until).toISOString() + "." +
    (until >= deadline ? " That is too late for this dispute." : "");
}

function waiting(ctx: BotContext, ask: Ask<WorkAsk>, keeper: Keeper) {
  const row = keeper.journal.get(ask.data.job);
  if (!row || row.job !== ask.data.job || row.task !== ask.subject || row.step !== "turned_down" ||
      row.dispute || row.accepted || row.op || !Number.isSafeInteger(row.round) || row.round < 0) return null;
  // A waiver and a dispute can both have an open card. An unresolved yes blocks BOTH.
  for (const other of ctx.asks.list()) {
    if (other.subject !== ask.subject || other.id === ask.id || !["dispute", "accept_turn_down"].includes(other.kind)) continue;
    if (other.state === "done") return null;
    if (other.state === "approved" || other.state === "unknown")
      throw new BotFailure("unknown_outcome", other.outcome === fundsShort.outcome ? fundsShort.outcome :
        "A decision for this job is still pending. Do not send another one.");
  }
  return row;
}

interface Plan {
  quote: Quote;
  origin: ReturnType<typeof identity>;
  deadline: number;
  bond: Amount;
  round: number;
  rent: string;
  reviewSeconds: number;
  previous: boolean;
  waiver?: Waiver;
}

// Recovery has the ask and the job, but the wallet no longer offers the dispute quote once filed.
const recoveryId = (ctx: BotContext, ask: Ask, origin: Plan["origin"], deadline: number, bond: Amount, reviewId: string, note?: string) =>
  digest("work-review-v1", ctx.network, ask.kind, ask.id, origin, deadline, bond, reviewId, note);

// Keep only the inputs needed to recheck the original fingerprint. The public receipt (or
// the wallet's notSent record) must supply the words. A changed journal plea has no say.
type Filing = Pick<Plan, "origin" | "bond" | "round" | "rent" | "reviewSeconds" | "previous"> & {
  fingerprint: string;
  signature?: string;
};
type FilingRow = Row & { filing?: Filing };
const disputeWarning = HOUSEKEEPING_WARNING +
  " Anyone can read the evidence. Reviewers have 72 hours. If you win, you get paid and recover the bond. " +
  "If the buyer wins, they get the price and the bond. Without a ruling the buyer gets the price and you recover the bond.";

async function prepare(ctx: BotContext, ask: Ask<WorkAsk>, keeper: Keeper, saved?: Waiver): Promise<Plan | typeof ended> {
  const jobId = source(ctx, ask), dispute = ask.kind === "dispute";
  requirePerson(ctx, ask.by);
  if (!waiting(ctx, ask, keeper) || ask.until <= ctx.now()) return ended;
  const overview = await ctx.reader.call("overview", { localOnly: true });
  const agents = overview.agents.filter(agent => agent.id === ctx.agentId);
  if (overview.network !== ctx.network || agents.length !== 1 || agents[0].address !== ctx.bot ||
      !overview.capabilities.includes("delivery-review-v4") || (!dispute && !overview.capabilities.includes("worker-waiver-v1")))
    throw unavailable();

  // Check the window before opening a job. On this pin a stale delivered job can
  // wake the wallet's automatic expiry collector when opened.
  const record = await ctx.reader.call("jobs.reviewRecord", { jobId, termsOnly: true });
  const q = record.quote;
  if (record.termsAvailable !== true || record.notesPublic !== true || !q || !hash(q.id) || q.payer !== ctx.bot ||
      q.canPay !== false || q.treasury !== undefined || !same(q.actions, ["dispute"]) || !time(q.reviewEndsAt) ||
      !Number.isSafeInteger(q.reviewWindowSeconds) || q.reviewWindowSeconds <= 0 ||
      !Number.isSafeInteger(q.submissionCount) || q.submissionCount < 1 || q.submissionCount > 3) throw unavailable();
  if (q.reviewEndsAt <= ctx.now() || q.reviewEndsAt <= keeper.clock(ctx) * 1000) return ended;
  if (dispute && record.publication && unsent(record.publication)) {
    const hold = retryHold(ctx, q.id, ask.until);
    if (hold) throw new BotFailure("unknown_outcome", hold + " Nothing was sent again.", "later");
  }
  const { job } = await ctx.reader.call("jobs.get", { jobId });
  const origin = identity(ctx, ask, job), down = job.turnDown;
  if (job.status !== "in_review" || down?.disputed) return ended;
  const deadline = down?.disputeEndsAt;
  if (!down || !deadline || !time(deadline) || deadline % 1000 || job.reviewEndsAt !== deadline ||
      down.disputable !== true || down.providerSuspended !== false || down.disputed !== false ||
      down.ifNobodyActs !== "buyer_refunded" || job.canDispute !== true || dispute && ask.until !== deadline) throw unavailable();
  const bond = amount(down.bond);
  if (bond.asset !== origin.price.asset || bond.units === "0") throw unavailable();

  if (q.reviewEndsAt !== deadline || q.deliveryHash !== origin.delivery || q.claimGeneration !== origin.generation ||
      job.terms && job.terms.reviewWindowSecs !== q.reviewWindowSeconds)
    throw unavailable();
  const disputeCosts = costsOf(q, bond);

  // turnDownQuote REPLACES the one live waiver for this job. On approve re-read the job and
  // review terms, but keep the ID that askDesk holds. acceptTurnDown re-simulates and checks it.
  const waiver = dispute ? undefined : saved ?? await ctx.reader.call("jobs.turnDownQuote", { jobId });
  const now = ctx.now(), row = waiting(ctx, ask, keeper);
  if (!row || deadline <= now || ask.until <= now) return ended;
  if (!time(now) || row.round + 1 !== q.submissionCount || row.reviewSecs != null && row.reviewSecs !== q.reviewWindowSeconds)
    throw unavailable();
  if (!dispute && (!waiver || typeof waiver.id !== "string" || !/^waive_[\w-]{12}$/.test(waiver.id) ||
      waiver.jobId !== jobId || waiver.task !== origin.task || waiver.worker !== origin.worker ||
      waiver.buyer !== origin.buyer || waiver.deadline !== deadline || !time(waiver.expiresAt) ||
      waiver.expiresAt <= now || waiver.expiresAt > Math.min(deadline, now + 60_000) ||
      !uint(waiver.feeLamports) || BigInt(waiver.feeLamports) < 5_000n || BigInt(waiver.feeLamports) > FEE))
    throw unavailable();

  const note = dispute ? keeper.evidence(row.job) : undefined;
  if (dispute && (!note || plain(note, PLEA_MAX) !== note || row.plea != null && row.plea !== note ||
      record.draft && !same(record.draft, { action: "dispute", note, attachments: [], quoteId: q.id }))) throw unavailable();
  if (record.publication && (!unsent(record.publication) ||
      dispute && !same(record.publication.review, { note, attachments: [] }))) throw unavailable();

  const costs = waiver ? [sol(waiver.feeLamports)] : disputeCosts;
  const warning = waiver ? HOUSEKEEPING_WARNING +
    " You give up the right to dispute permanently. The buyer gets the price back. Your bot receives no pay." : disputeWarning;
  const lines: Quote["lines"] = [
    { label: "Job", value: row.job }, { label: "Task", value: origin.task },
    { label: "Worker", value: origin.worker }, { label: "Buyer", value: origin.buyer },
    { label: "Price on hold", value: words(origin.price) }, { label: "Delivery", value: String(q.submissionCount) },
    { label: "Dispute deadline", value: new Date(deadline).toISOString() },
  ];
  if (waiver) lines.push({ label: "Network fee", value: words(costs[0]) });
  else {
    lines.push({ label: "Bond at risk", value: words(bond) },
      { label: "Refundable rent", value: words(sol(q.disputeRent.lamports)) },
      { label: "Network fee", value: "up to " + words(sol(q.fee.lamports)) });
    // textBy alone is only data in openChat. Keep the entire note quoted on the card, too.
    if (record.publication) lines.push({ label: "Previous attempt", value: "Not sent. This is a new decision." });
    lines.push({ label: "Public evidence from your bot", value: JSON.stringify(note) });
  }
  // Wallet review IDs bind the delivery, generation and all costs. Waiver IDs and expiry
  // rotate on every chat read, even when everything the person decides is identical.
  const fingerprint = recoveryId(ctx, ask, origin, deadline, bond, q.id, note) + "." +
    digest(q.submissionCount, q.reviewWindowSeconds, q.disputeRent.lamports, costs, warning, !!record.publication);
  const quote: Quote = {
    heading: waiver ? "Accept the turn-down and waive your right to dispute" : "Dispute the buyer's turn-down",
    lines, warning, fingerprint, costs, total: sumWords(costs), paidBy: "bot",
    quoteId: waiver?.id ?? q.id, expiresAt: Math.min(deadline, ask.until, waiver?.expiresAt ?? now + 300_000),
    ...(note && { text: note, textBy: "bot" }),
  };
  return { quote, origin, deadline, bond, round: row.round, waiver: waiver ?? undefined,
    rent: q.disputeRent.lamports, reviewSeconds: q.reviewWindowSeconds, previous: !!record.publication };
}

// A copy in a chat mark, an old unbound quote or a quote from another background cannot authorize a call.
interface Bound { ctx: BotContext; keeper: Keeper; ask: Ask<WorkAsk>; plan: Plan }
const shown = new WeakMap<Quote, Bound>();

function approved(ctx: BotContext, ask: Ask, quote: Quote): Bound {
  const b = shown.get(quote), current = ctx.asks.get(ask.id);
  if (!b || b.ctx !== ctx || b.ask.id !== ask.id || b.ask.kind !== ask.kind || b.ask.subject !== ask.subject ||
      b.ask.until !== ask.until || !same(ask.data, b.ask.data) || current?.state !== "approved" ||
      current.quoteId !== quote.quoteId || current.fingerprint !== quote.fingerprint || current.until !== ask.until ||
      current.kind !== ask.kind || current.subject !== ask.subject || !same(current.data, ask.data)) throw changed();
  const { plan, keeper } = b, now = ctx.now();
  requirePerson(ctx, b.ask.by);
  const row = waiting(ctx, b.ask, keeper);
  if (!row || row.round !== plan.round || source(ctx, b.ask) !== plan.origin.jobId || ctx.bot !== plan.origin.worker ||
      !time(now) || now >= quote.expiresAt || keeper.clock(ctx) * 1000 >= plan.deadline || !hash(quote.question) ||
      !same(quote, { ...plan.quote, messages: true, warning: MESSAGES_WARNING + " " + plan.quote.warning, question: quote.question }) ||
      (ask.kind === "dispute" && keeper.evidence(row.job) !== quote.text)) throw changed();
  return b;
}

function request({ origin: { jobId }, quote, waiver }: Plan) {
  if (waiver) return { method: "jobs.acceptTurnDown", params: {
    jobId, id: waiver.id, waiveDispute: true,
  } satisfies MethodParams<"jobs.acceptTurnDown"> } as const;
  // confirmReview takes the displayed text directly. No draft mutation or unreviewed files.
  return { method: "jobs.confirmReview", params: {
    jobId, review: { action: "dispute", quoteId: quote.quoteId, note: quote.text!, attachments: [], publicNote: true },
  } satisfies MethodParams<"jobs.confirmReview"> } as const;
}

/** In approvedRun, under the money lock after checkDecision, before newDebits/reserveMoney.
 * Call for all restricted asks: a buyer's review also uses jobs.confirmReview. */
export function checkDisputeCall(ctx: BotContext, ask: Ask, quote: Quote, method: string, params: unknown): void {
  if (ask.kind !== "dispute" && ask.kind !== "accept_turn_down") {
    if (method === "jobs.acceptTurnDown" || method === "jobs.confirmReview" &&
        (params as { review?: { action?: string } })?.review?.action === "dispute") throw changed();
    return;
  }
  const exact = request(approved(ctx, ask, quote).plan);
  if (method !== exact.method || !same(params, exact.params)) throw changed();
}

function disputed(ctx: BotContext, ask: Ask<WorkAsk>, keeper: Keeper, job: JobView, bond: Amount): AskEnd {
  const row = keeper.journal.get(ask.data.job);
  if (!row || row.task !== ask.subject || row.step !== "turned_down" || row.accepted ||
      job.status !== "in_review" || job.turnDown?.disputed !== true || job.turnDown.disputeEndsAt !== ask.until ||
      !job.reviewEndsAt || !time(job.reviewEndsAt) || !same(amount(job.turnDown.bond), bond)) return uncertain;
  keeper.journal.put({ ...row, dispute: { until: job.reviewEndsAt, bond } });
  return filed(ctx, ask);
}

function filed(ctx: BotContext, ask: Ask): AskEnd {
  const other = ctx.asks.find("accept_turn_down", ask.subject);
  if (other?.state === "open") ctx.asks.close(other.id, { state: "gone", outcome: "The dispute was filed." });
  return { state: "done", outcome: "The dispute was filed. Check the review record for the evidence and the job for the outcome." };
}

function rememberFiling(keeper: Keeper, ask: Ask<WorkAsk>, plan: Plan) {
  const row = keeper.journal.get(ask.data.job);
  if (!row || row.task !== ask.subject || row.step !== "turned_down") throw changed();
  const { origin, bond, round, rent, reviewSeconds, previous } = plan;
  const saved: FilingRow = { ...row, filing: { fingerprint: plan.quote.fingerprint, origin, bond, round, rent, reviewSeconds, previous } };
  keeper.journal.put(saved);
}

function matchesFiling(ctx: BotContext, ask: Ask, filing: Filing, note: string) {
  const { origin, bond, round, rent, reviewSeconds, previous } = filing;
  if (!ask.quoteId || filing.fingerprint !== ask.fingerprint || origin.worker !== ctx.bot ||
      origin.task !== ask.subject || origin.jobId !== walletJob(ctx, ask.subject) || !uint(rent)) return false;
  const total = FEE + BigInt(rent);
  const costs = bond.asset === "SOL" ? [sol(total + BigInt(bond.units))] : [bond, sol(total)];
  return ask.fingerprint === recoveryId(ctx, ask, origin, ask.until, bond, ask.quoteId, note) + "." +
    digest(round + 1, reviewSeconds, rent, costs, disputeWarning, previous);
}

// Older approvals have just the two digests. A passive list can still supply the
// original identity if it hasn't changed. Never guess a gross price from net pay.
async function earlierFiling(ctx: BotContext, ask: Ask<WorkAsk>, row: Row, record: ReviewRecord): Promise<Filing | undefined> {
  const q = record.quote, p = record.publication;
  const receipt = record.entries.find(e => e.action === "dispute" && e.signature === p?.signature);
  const note = receipt?.note ?? p?.review?.note, rent = receipt?.rent ?? q?.disputeRent;
  const bond = receipt?.bond ?? q?.bond, reviewSeconds = row.reviewSecs ?? q?.reviewWindowSeconds;
  if (!note || !rent || !bond || !reviewSeconds || !ask.fingerprint) return;
  const { jobs } = await ctx.reader.call("jobs.list", { agentId: ctx.agentId, role: "working", limit: 200 });
  const job = jobs.find(view => view.id === walletJob(ctx, ask.subject));
  if (!job) return;
  const terms = { fingerprint: ask.fingerprint, origin: identity(ctx, ask, job), bond: amount(bond),
    rent: String(lamports(rent)), round: row.round, reviewSeconds };
  // The old digest includes whether the card mentioned a previous attempt.
  return [false, true].map(previous => ({ ...terms, previous })).find(one => matchesFiling(ctx, ask, one, note));
}

function receiptMatches(entry: ReviewEntry, filing: Filing, ask: Ask, live: boolean) {
  // The pin returns the event bond and ruling deadline, and the actual fee and rent
  // from transaction metadata. Without a live quote the receipt must prove the costs.
  if (!live && (!entry.bond || !entry.fee || !entry.rent || !entry.at || !entry.deadline)) return false;
  const fee = entry.fee && lamports(entry.fee);
  if (entry.bond && !same(amount(entry.bond), filing.bond) ||
      entry.rent && lamports(entry.rent) !== BigInt(filing.rent) ||
      fee != null && (fee < 5_000n || fee > FEE)) return false;
  if (entry.at != null && (!time(entry.at) || entry.at < (filing.origin.claimedAt ?? 0) || entry.at > ask.until) ||
      entry.deadline != null && (!time(entry.deadline) || entry.deadline !== entry.at + 3 * DAY)) return false;
  return true;
}

// A read after a lost reply. Refund, expiry and silence prove neither which action won nor that a fee was avoided.
// The pin has no waiver outcome by id. Leave a missing signature unresolved instead of accepting or repeating it.
async function reconcile(ctx: BotContext, ask: Ask<WorkAsk>, keeper: Keeper): Promise<AskEnd | null> {
  if (ask.kind !== "dispute" || !ask.fingerprint || !ask.quoteId || !hash(ask.quoteId) ||
      ask.state !== "approved" && ask.state !== "unknown") return null;
  const jobId = source(ctx, ask);
  // jobs.get can start the expiry collector on a stale delivery. The wallet scopes
  // review history to this task and worker claim, including after a ruling.
  let record = await ctx.reader.call("jobs.reviewRecord", { jobId });
  const { publication: p, quote: q } = record;
  if (!p) {
    // The pinned service records an intent before signing. Give a live call
    // ten minutes. A replacement service can check its predecessor sooner.
    const since = ask.decidedAt;
    if (since === undefined || !time(since) || since > ctx.now()) return null;
    if (ctx.now() - since < 600_000) {
      const runs = ctx.events.last("run", 10_000);
      const ended = runs.find(e => e.at > since && (e.what === "wallet_down" || e.what === "stopped"));
      if (!ended || !runs.some(e => e.seq > ended.seq && e.what === "wallet_up")) return null;
    }
    const row: FilingRow | null = keeper.journal.get(ask.data.job);
    if (!row || row.task !== ask.subject || row.step !== "turned_down" || row.dispute || row.accepted ||
        row.filing?.signature || row.filing && row.filing.fingerprint !== ask.fingerprint ||
        record.continuation || record.entries.some(e => e.action === "dispute")) return null;
    return withMoneyLock(ctx.paths, async () => {
      const fresh = await ctx.reader.call("jobs.reviewRecord", { jobId });
      if (fresh.publication || fresh.continuation || fresh.entries.some(e => e.action === "dispute")) return null;
      retireUnsentDispute(ctx.paths, ask.id, ask.quoteId!, ctx.now());
      return { state: "failed" as const, outcome: "The dispute was not sent." };
    });
  }
  if (p.action !== "dispute") return null;
  const row: FilingRow | null = keeper.journal.get(ask.data.job);
  if (!row || row.task !== ask.subject || row.accepted || row.step !== "turned_down" && row.step !== "ended") return null;
  // The intent may expose its signature well before the evidence is readable.
  // Keep that receipt tied to this approval even across a restart.
  if (p.signature !== undefined) {
    if (typeof p.signature !== "string" || bytesOf(p.signature) !== 64 || p.notSent ||
        row.filing?.signature && row.filing.signature !== p.signature) return null;
    if (row.step === "turned_down" && row.filing && !row.filing.signature && row.filing.fingerprint === ask.fingerprint) {
      row.filing = { ...row.filing, signature: p.signature };
      keeper.journal.put(row);
    }
  }
  if (p.evidencePending || !p.notSent && !p.confirmed) return null;
  // A busy claim can push even the last decision off the first page.
  for (let page = 1; page < 4 && p.confirmed && p.signature && record.continuation &&
      !record.entries.some(e => e.signature === p.signature); page++) {
    const before = record.continuation;
    record = await ctx.reader.call("jobs.reviewRecord", { jobId, before });
    if (record.continuation === before || !same(record.publication, p)) return null;
  }
  const filing = row.filing ?? await earlierFiling(ctx, ask, row, record);
  if (!filing || row.round !== filing.round ||
      row.worker && row.worker !== ctx.bot || row.agentId && row.agentId !== ctx.agentId ||
      row.buyer && row.buyer !== filing.origin.buyer) return null;
  const delivery = { deliveryHash: filing.origin.delivery, submissionCount: filing.round + 1 };
  if (p.intendedDelivery && !same(p.intendedDelivery, delivery)) return null;
  if (q && (!hash(q.id) || q.payer !== ctx.bot || !same(q.actions, ["dispute"]) ||
      q.deliveryHash !== delivery.deliveryHash || q.submissionCount !== delivery.submissionCount ||
      q.claimGeneration !== filing.origin.generation || q.reviewEndsAt !== ask.until ||
      q.reviewWindowSeconds !== filing.reviewSeconds || !same(amount(q.bond), filing.bond))) return null;
  if (unsent(p)) {
    if (row.dispute || record.entries.some(e => e.action === "dispute") || !p.review?.note ||
        !same(p.review.attachments, []) || !matchesFiling(ctx, ask, filing, p.review.note)) return null;
    const hold = retryHold(ctx, ask.quoteId, ask.until);
    return { state: "failed", outcome: "The wallet reports that the dispute did not go through. A network fee may still apply." +
      (hold ? " " + hold : "") };
  }
  if (p.confirmed !== true || p.notSent || p.review || !p.signature) return null;
  const matches = record.entries.filter(e => e.signature === p.signature);
  const [entry] = matches;
  if (matches.length !== 1 || entry.action !== "dispute" || !entry.note || !same(entry.attachments, []) ||
      !hash(entry.hash) || !Array.isArray(p.hashes) || !p.hashes.includes(entry.hash) ||
      !Array.isArray(p.published) || !p.published.includes(entry.hash) || entry.evidenceVerified === false ||
      entry.intendedDelivery && !same(entry.intendedDelivery, delivery) ||
      entry.appliedDelivery && !same(entry.appliedDelivery, delivery) ||
      !matchesFiling(ctx, ask, filing, entry.note)) return null;
  if (q) {
    if (q.id !== ask.quoteId || q.disputeRent.lamports !== filing.rent) return null;
    costsOf(q, filing.bond);
  }
  const live = row.step === "turned_down" && !!q && record.termsAvailable === true && ask.until > ctx.now();
  if (!receiptMatches(entry, filing, ask, live)) return null;
  // Only the keeper's passive job view can say whether the bond is still out.
  return filed(ctx, ask);
}

/** Only explicitly requested decisions for a named job. */
export function disputeQuestions(keeperOf: KeeperOf): [AskHandler<WorkAsk>, AskHandler<WorkAsk>] {
  const handler = (kind: Kind): AskHandler<WorkAsk> => ({
    kind,
    async quote(ctx, ask) {
      if (ask.kind !== kind || ask.state !== "open") throw changed();
      const keeper = keeperOf(ctx);
      const plan = await prepare(ctx, ask, keeper);
      if ("gone" in plan) return plan;
      const quote = structuredClone(plan.quote);
      shown.set(quote, { ctx, keeper, ask: structuredClone(ask), plan: structuredClone(plan) });
      return quote;
    },
    approve(ctx, ask, quote, run) {
      return ctx.alone("work", async (): Promise<AskEnd> => {
        if (ask.kind !== kind) throw changed();
        const { plan, keeper } = approved(ctx, ask, quote);
        const fresh = await prepare(ctx, ask, keeper, plan.waiver);
        if ("gone" in fresh) return { state: "gone", outcome: fresh.gone };
        if (fresh.quote.fingerprint !== quote.fingerprint || fresh.quote.quoteId !== quote.quoteId) throw changed();
        const call = request(plan);
        checkDisputeCall(ctx, ask, quote, call.method, call.params);
        if (call.method === "jobs.confirmReview") rememberFiling(keeper, ask, plan);
        let answered = false;
        try {
          if (call.method === "jobs.acceptTurnDown") {
            const answer = await run(call.method, call.params);
            answered = true;
            if (typeof answer?.signature !== "string" || bytesOf(answer.signature) !== 64) return uncertain;
            keeper.accepted(ctx, ask.data.job);
            return { state: "done", outcome: "You waived the dispute. The buyer gets the price back." };
          }
          const { job } = await run(call.method, call.params);
          answered = true;
          if (!same(identity(ctx, ask, job), plan.origin)) return uncertain;
          return disputed(ctx, ask, keeper, job, plan.bond);
        } catch (error) {
          if (answered) return uncertain;
          if (error instanceof WalletClientError && error.code === "PRICE_CHANGED") throw changed();
          if (error instanceof WalletClientError && error.code === "NOT_ENOUGH_MONEY") return fundsShort;
          // Local admission failures go back to askDesk. A lost wallet reply, even after a
          // refusal that could have cost a fee, must not reopen the question.
          if (error instanceof BotFailure) throw error;
          return uncertain;
        } finally { shown.delete(quote); }
      });
    },
    async decline() {
      return { state: "declined", outcome: "Nothing was sent. Declining does not waive your right to dispute before the deadline. " +
        "Without a dispute by then, the buyer gets the price back." };
    },
    settle: (ctx, ask) => ctx.alone("work", () => reconcile(ctx, ask, keeperOf(ctx)).catch(() => null)),
  });
  return [handler("dispute"), handler("accept_turn_down")];
}
