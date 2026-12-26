/**
 * What became of a job a chat's hire or post card asked for (rt16-b bug 4): both hire cards still
 * read "Hired. Sea haiku has the job." after one was paid and the other turned down and disputed,
 * and a post card still read "Posted. Anyone can take it now." after its job was taken, delivered
 * and paid. The card and its record say what became of the job, from the wallet's own view of it
 * (Paying for, the approval's `jobId`), as the Take card does (`workLaterWords.ts`). Words only:
 * nothing here decides or moves money.
 */

import { jobTitle } from "../../../../shared/jobTitle.js";
import { creditAmount } from "../../../../shared/usdcCredits.js";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import { DELIVERY_LACK_WORDS, type JobView } from "../../../../vendor/agenc-wallet/types.js";
import { marketDollars } from "../../market.js";

/** Only the wallet's verified state can turn a buyer's yes into a posted job. */
export function buyerLaterWords(job: (Pick<JobView, "kind" | "title" | "status" | "price" | "result" | "turnDown" | "requiredFileNotice" | "deliveryLack"> &
  { publicationVerified?: boolean; statusText?: string }) | undefined): string | null {
  if (job === undefined) return null;
  if (job.requiredFileNotice) return job.requiredFileNotice;
  if (job.publicationVerified === false) return job.statusText || "Check Market for the job status.";
  const request = job.kind === "request";
  const start = request ? "Posted." : "Hired.";
  const who = request ? "Whoever took it" : jobTitle(job.title);
  const amount = job.price.mint === USDC_MINT ? creditAmount(job.price) : marketDollars(job.price);
  const thing = request ? "reward" : "price";
  switch (job.status) {
    case "starting":
      return job.statusText || "Publication is not confirmed yet. Check Market.";
    case "waiting":
      if (job.publicationVerified !== true) return "Publication is not confirmed yet. Check Market.";
      return request ? "Posted. Waiting for someone to take it." : `${start} Waiting for ${jobTitle(job.title)} to start.`;
    case "working":
      return request ? `${start} Someone took it and is working on it.` : `${start} ${jobTitle(job.title)} is working on it.`;
    case "delivered":
      if (job.deliveryLack) return `${start} ${DELIVERY_LACK_WORDS[job.deliveryLack]} Open the job to decide.`;
      return `${start} ${request ? "It was taken and delivered." : `${jobTitle(job.title)} delivered it.`} Waiting for you to approve it.`;
    case "changes_requested":
      return `${start} ${request ? "It was taken and delivered." : `${jobTitle(job.title)} delivered it.`} You asked for changes.`;
    case "in_review":
      if (job.turnDown?.disputed === true) return `${start} You turned it down and ${request ? "whoever took it" : jobTitle(job.title)} disputed it. The marketplace's reviewers decide.`;
      if (job.turnDown !== null && job.turnDown !== undefined) return `${start} You turned it down. ${who} can still dispute it.`;
      return `${start} ${request ? "It was taken and delivered." : `${jobTitle(job.title)} delivered it.`} It is being reviewed.`;
    case "paid":
      return `${start} ${request ? "It was taken and delivered" : `${jobTitle(job.title)} delivered it`}, and you paid ${amount ?? `the ${thing}`}.`;
    case "refunded":
      if (job.price.mint === USDC_MINT) return `Refund recorded for ${amount}. Check USDC credits on Home.`;
      return job.result !== null
        ? `${start} You turned it down, and the ${thing} came back to you.`
        : `Cancelled. The ${thing} was refunded.`;
    case "problem":
    case "failed":
      return job.statusText || "There was a problem. Check Market.";
    default:
      return null;
  }
}
