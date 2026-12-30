/**
 * A delivery the buyer turned down, as Market says it (revision 9).
 *
 * A turn-down holds the price. The provider then has 72 hours to dispute it,
 * putting up a bond. If it does not, the buyer gets the price back when that
 * time ends. If it does, the marketplace's reviewers rule within 72 hours
 * more; if nobody rules, the buyer gets the price back and the provider's
 * bond comes back. A turn-down made before revision 9 keeps its old rule: if
 * nobody rules by its review time, the provider is paid. The wallet says
 * which one a job is under (`JobView.turnDown`); nothing here guesses.
 *
 * Also here: what a buyer's first cancel or turn-down costs. It starts the
 * marketplace's record of that buyer's cancels and turn-downs, paid once and
 * never returned, and the wallet names the amount (`JobView.firstRecordCost`).
 */

import { formatWait } from "../../../../vendor/agenc-wallet/format.js";
import type { ReviewRecord } from "../../../../vendor/agenc-wallet/reviews.js";
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";
import { autoTurnedDownText } from "../../../../shared/deliveryUnread.js";
import { MarketError, marketDollars, marketMessage } from "../../market.js";
import { reviewMoneyText } from "./reviewMoney.js";
import { whenWords } from "./JobTerms.js";

/** Where a turned-down job stands. */
export type TurnDownStage =
  /** Revision 9: the provider may still dispute it. */
  | "dispute_open"
  /**
   * Revision 9: nobody disputed it in time, so the buyer is being refunded.
   * On the provider's side also a turn-down its agent cannot dispute, because
   * the marketplace suspended it: the price goes back when the time ends.
   */
  | "refund_due"
  /** Revision 9: the provider disputed it, and the marketplace's reviewers rule. */
  | "disputed"
  /** Made before revision 9: if nobody rules in time, the provider is paid. */
  | "legacy";

/**
 * A turn-down the person just made, before the wallet read the freeze back
 * from the marketplace: it has no clock at all, which a turn-down the wallet
 * has read always has. It is a revision 9 one. The wallet reads the freeze
 * back before it answers, and when that read lags it says what it knows
 * (disputable, no clock). A wallet build before that answered first, in the
 * old rule's shape (not disputable, no clock), for up to 15 seconds. Both
 * read the same here.
 */
export function justTurnedDown(job: JobView): boolean {
  const turnDown = job.turnDown ?? null;
  return (
    job.role === "buying" &&
    job.status === "in_review" &&
    turnDown !== null &&
    !turnDown.disputed &&
    turnDown.disputeEndsAt === null &&
    job.reviewEndsAt === null
  );
}

/**
 * A revision 9 turn-down nobody can dispute: the marketplace suspended the
 * provider's agent, and it refuses a suspended agent's dispute. The wallet
 * says so on both sides (`turnDown.providerSuspended`).
 */
export function providerSuspended(job: JobView): boolean {
  const turnDown = job.status === "in_review" ? (job.turnDown ?? null) : null;
  return turnDown !== null && turnDown.disputable && !turnDown.disputed && turnDown.providerSuspended === true;
}

/** The time to dispute a turn-down is still running. */
function disputeTimeRuns(job: JobView, now: number): boolean {
  const ends = job.turnDown?.disputeEndsAt ?? null;
  return ends !== null && now <= ends;
}

/**
 * Why the person's agent cannot dispute a turn-down whose time is still
 * running, said where "Dispute this turn-down" would be. Null otherwise.
 */
export function suspendedNote(job: JobView, now: number): string | null {
  if (job.role !== "working" || !providerSuspended(job) || !disputeTimeRuns(job, now)) return null;
  return "Your agent cannot dispute this: the marketplace has suspended it.";
}

/** Where a job in review stands, or null for a job that is not turned down. */
export function turnDownStage(job: JobView, now: number): TurnDownStage | null {
  if (job.status !== "in_review") return null;
  // A wallet older than revision 9 sends no turn-down at all: its old rule holds.
  const turnDown = job.turnDown ?? null;
  if (turnDown === null) return "legacy";
  if (justTurnedDown(job)) return "dispute_open";
  if (!turnDown.disputable) return "legacy";
  if (turnDown.disputed) return "disputed";
  // The provider's own wallet says whether it may dispute now, by the
  // marketplace's clock: not once the time is over, and never while the
  // marketplace has its agent suspended. The buyer's side reads the end it was given.
  if (job.role === "working") return job.canDispute === true ? "dispute_open" : "refund_due";
  return disputeTimeRuns(job, now) ? "dispute_open" : "refund_due";
}

/** The word on a turned-down job's line. */
export function turnDownLabel(stage: TurnDownStage): string {
  return stage === "disputed" ? "disputed" : stage === "legacy" ? "in review" : "turned down";
}

/** The last of a turned-down job's steps. */
export function turnDownStep(stage: TurnDownStage): string {
  return stage === "disputed" ? "Disputed" : stage === "legacy" ? "In review" : "Turned down";
}

/** "Nov 29, 2:18 PM, in 3 days": when a clock that matters ends, in Market's one way of saying a time (`whenWords`, rt14-a). */
export function deadlineText(at: number, now: number): string {
  return `${whenWords(at, now)}, ${formatWait(at, now)}`;
}

/**
 * The facts of a turned-down job, under the sentence the wallet gives: the
 * clock that is running and the bond. What happens at the end of it is that
 * sentence's to say.
 */
export function turnDownFacts(job: JobView, now: number): readonly (readonly [string, string])[] {
  const stage = turnDownStage(job, now);
  if (stage === null) return [];
  const turnDown = job.turnDown ?? null;
  const bond = reviewMoneyText(turnDown?.bond ?? null);
  const disputeEnds = turnDown?.disputeEndsAt ?? null;
  const rulingEnds = job.reviewEndsAt;
  const working = job.role === "working";
  const facts: (readonly [string, string])[] = [];
  switch (stage) {
    case "dispute_open":
      if (disputeEnds !== null) {
        const label = working
          ? "You can dispute it until"
          : providerSuspended(job)
            ? "The time to dispute ends"
            : job.kind === "request"
              ? "It can be disputed until"
              : "The provider can dispute it until";
        facts.push([label, deadlineText(disputeEnds, now)]);
      }
      if (working && bond !== null) facts.push(["Bond to dispute it", bond]);
      // rt12-a 3: the buyer reads the bond too, what a dispute would put up.
      if (!working && bond !== null && !providerSuspended(job)) facts.push([job.kind === "request" ? "Their bond to dispute it" : "The provider's bond to dispute it", bond]);
      break;
    case "disputed":
      if (rulingEnds !== null) facts.push(["The reviewers rule by", deadlineText(rulingEnds, now)]);
      if (bond !== null) facts.push([working ? "Your agent's bond" : job.kind === "request" ? "Their bond" : "The provider's bond", bond]);
      break;
    case "legacy":
      if (rulingEnds !== null) facts.push(["Under review until", deadlineText(rulingEnds, now)]);
      break;
    case "refund_due":
      // Nobody can dispute a suspended provider's turn-down, but its time still runs.
      if (disputeEnds !== null && providerSuspended(job) && disputeTimeRuns(job, now)) {
        facts.push(["The time to dispute ends", deadlineText(disputeEnds, now)]);
      }
      break;
  }
  return facts;
}

/** "the price", or "the reward" of a request the person posted. */
function what(job: JobView): "price" | "reward" {
  return job.role === "buying" && job.kind === "request" ? "reward" : "price";
}

/**
 * The buyer's turn-down as its review record has it. The wallet looks at a turned-down job only every 15 minutes, so
 * the opened card has the provider's dispute long before the jobs list. Words only, the wallet's own for a dispute.
 */
export function disputedView(job: JobView, record: ReviewRecord | null | undefined, now: number): JobView {
  const turnDown = job.status === "in_review" ? (job.turnDown ?? null) : null;
  const last = record?.entries.at(-1);
  if (job.role !== "buying" || turnDown === null || !turnDown.disputable || turnDown.disputed || last?.action !== "dispute") return job;
  const ends = last.deadline === null ? "" : ` The reviewers' time to rule ends ${formatWait(last.deadline, now)}.`;
  return {
    ...job,
    statusText: `Your turn-down was disputed.${ends} If they rule for you, the ${what(job)} comes back with the bond. If nobody rules, the ${what(job)} comes back.`,
    reviewEndsAt: last.deadline,
    turnDown: { ...turnDown, disputed: true, bond: last.bond ?? turnDown.bond },
  };
}

/** The first turn-down or cancel of the money that pays starts its record: the sentence that says so, or null. */
export function firstRecordSentence(job: JobView, action: "turn-down" | "cancel" | "either"): string | null {
  const cost = marketDollars(job.firstRecordCost ?? null);
  if (job.role !== "buying" || cost === null) return null;
  const first = action === "turn-down" ? "turn-down" : action === "cancel" ? "cancel" : "cancel or turn-down";
  return `Your first ${first} also starts your marketplace record, which costs ${cost} once and does not come back.`;
}

/** What the person reads before saying yes to a turn-down. */
export function turnDownWarning(job: JobView): readonly string[] {
  const thing = what(job);
  const request = thing === "reward";
  return [
    `The ${thing} stays on hold.`,
    request
      ? "Whoever did it has 72 hours to dispute the turn-down. If they do not, the reward comes back to you."
      : "The provider has 72 hours to dispute the turn-down. If it does not, the price comes back to you.",
    "If it is disputed, the marketplace's reviewers decide.",
    `If they do not rule in time, the ${thing} comes back to you.`,
    ...(job.turnDownRecorded === true ? [request ? "The turn-down also goes on their record." : "The turn-down also goes on the provider's record."] : []),
    ...[firstRecordSentence(job, "turn-down")].filter((line): line is string => line !== null),
    ...(job.canAskChanges ? ["If the work only needs fixing, ask for changes instead."] : []),
  ];
}

/** What the person reads before saying yes to a dispute of a turn-down of their agent's work. */
export function disputeWarning(job: JobView, agentName: string | null): readonly string[] {
  const bond = reviewMoneyText(job.turnDown?.bond ?? null);
  const who = agentName ?? "Your agent";
  return [
    bond === null
      ? `${who}'s own money puts up a bond, with a small deposit that comes back.`
      : `${who}'s own money puts up a bond of ${bond}, with a small deposit that comes back.`,
    "The marketplace's reviewers then rule within 72 hours.",
    "If they rule for your agent, it is paid and the bond comes back.",
    "If they rule for the buyer, the buyer gets the bond.",
    "If nobody rules, the price goes back to the buyer and the bond comes back.",
  ];
}

/** A provider's turn-down that waits for the person: a line above every place. */
export function disputeNeed(job: JobView, now: number): string | null {
  if (job.role !== "working" || turnDownStage(job, now) !== "dispute_open") return null;
  const bond = reviewMoneyText(job.turnDown?.bond ?? null);
  const ends = job.turnDown?.disputeEndsAt ?? null;
  const offer = bond === null ? "You can dispute it" : `You can dispute it for a bond of ${bond}`;
  return `${offer}${ends === null ? "" : ` until ${deadlineText(ends, now)}`}. If you do not, the ${job.kind === "request" ? "reward" : "price"} goes back to the buyer.`;
}

/**
 * The sentence under a job's title. The wallet writes it, and Market shows it
 * without a SOL amount. One wallet sentence is about little else: a refund
 * that is due and cannot be paid yet because the first cancel starts the
 * buyer's record. The wallet names what to add in dollars when it knows the
 * rate, and that is shown as it is; in SOL, it is said here without the
 * figure. And a wallet build that words a turn-down it has not read back yet
 * by the old rule (`justTurnedDown`, not disputable) gets only what is sure.
 */
export function jobStatusText(job: JobView): string {
  if (justTurnedDown(job) && job.turnDown?.disputable === false) return autoTurnedDownText(job, `You turned this down. The ${what(job)} is on hold.`);
  if (typeof job.statusText !== "string") return "";
  // The exact SOL gap can be smaller than a cent, even with no record rent.
  if (job.role === "buying" && job.statusText.endsWith("for the refund fee and any record rent.")) return job.statusText;
  const shown = autoTurnedDownText(job, marketMessage(job.statusText));
  if (job.role === "buying" && shown !== job.statusText && job.statusText.startsWith("This job is due for its refund")) {
    const cost = marketDollars(job.firstRecordCost ?? null);
    const thing = what(job);
    return cost === null
      ? `This job is due for its refund. Its first cancel starts your marketplace record, and there is not enough money for that yet. Add money and the ${thing} comes back.`
      : `This job is due for its refund. Its first cancel starts your marketplace record, which costs ${cost} once, and there is not enough money for that yet. Add money and the ${thing} comes back.`;
  }
  return shown;
}

/**
 * The sentence for a turn-down, cancel or dispute the money could not pay
 * for. The wallet names the shortfall in SOL, which Market leaves out; this
 * says it with the dollar amounts the job carries. Any other failure is
 * shown as the wallet said it.
 */
export function moneyShortText(error: unknown, job: JobView, action: "turn-down" | "cancel" | "dispute", agentName: string | null): unknown {
  if (!(error instanceof MarketError) || error.code !== "NOT_ENOUGH_MONEY" || !error.cut) return error;
  if (action === "dispute") {
    const bond = reviewMoneyText(job.turnDown?.bond ?? null);
    const who = agentName ?? "your agent";
    return new MarketError(
      error.code,
      `There is not enough in ${who}'s own money to dispute this.${bond === null ? "" : ` It needs the bond of ${bond}, a small deposit that comes back and the network fees.`} Give it more and try again. ${error.message}`,
    );
  }
  const record = firstRecordSentence(job, action);
  return new MarketError(
    error.code,
    `There is not enough money to ${action === "cancel" ? "cancel this job" : "turn this down"}.${record === null ? "" : ` ${record}`} Add money and try again. ${error.message}`,
  );
}
