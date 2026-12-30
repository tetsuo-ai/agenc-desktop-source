/**
 * A contest: a posted job that up to four may do. The person chooses one delivery, which gets the prize, and the others get
 * nothing. When nobody chooses within two days after the time to deliver, everybody who delivered gets an equal share.
 *
 * On the marketplace each part of that is a step of its own: the others are turned down one by one, then the prize goes out,
 * then what was put down comes back. One yes is for all of a choice. The job itself says which steps are done, so what was cut
 * off goes on with the next look, and nothing is done twice. The question about a choice is in choose.ts.
 */
import type { ContestAction, ContestEntry, JobView } from "../../../../vendor/agenc-wallet/types.js";
import { BotFailure, type OwnerRun } from "../contract.js";
import type { Desk } from "./desk.js";
import { digestOf, type Order } from "./orders.js";

export const FILE_OWNER = "The owner must check this file in Market before paying.";
export const singleFile = (entry: ContestEntry): boolean => "file" in entry && !!entry.file;

export const waits = ({ status }: ContestEntry): boolean => status === "submitted";
/** Every delivery with the number it keeps. */
export const deliveriesOf = (order: Order, job: JobView): (ContestEntry & { number: number })[] => (order.deliveries ?? []).flatMap((id, at) => {
  const entry = job.contestEntries?.find(row => row.id === id);
  return entry ? [{ ...entry, number: at + 1 }] : [];
});

/**
 * What needs nobody's word, because the question at the beginning said it: a prize that nobody can get comes back, without a
 * choice everybody gets a share, and in the end what was put down comes back. One step, or null.
 */
export function leftToDo(job: JobView, now: number): { action: ContestAction; entry: string } | null {
  if (job.contestClaims?.length) return { action: "reclaim", entry: job.contestClaims[0]!.claim };
  if (job.contestCleanup) return { action: "cleanup", entry: "" };
  const share = job.contestReleaseOpen && job.contestEntries?.find(entry => waits(entry) && !singleFile(entry));
  if (share) return { action: "release", entry: share.id };
  return job.contestCancel && now > (job.marketplaceDeadline ?? Infinity) * 1_000 ? { action: "cancel", entry: "" } : null;
}

/** One step with exactly the figures that the wallet service names for it now, and for no more than `most`. */
export async function contestStep(desk: Desk, order: Order, action: ContestAction, entryId: string, run: OwnerRun, most?: bigint): Promise<{ job: JobView; cost: bigint }> {
  const jobId = order.tries.at(-1)!.job!;
  const { job: quoted } = await desk.ctx.reader.call("jobs.quoteContest", { jobId, entryId, action, ...(action === "reject" && { reason: "Another delivery was chosen, or this one is not what was asked for." }) });
  const quote = quoted.contestQuote!, cost = BigInt(quote.networkFee.lamports) + BigInt(quote.recordCost.lamports);
  if (most !== undefined && cost > most) throw new BotFailure("changed", "The network costs more now than the yes was for.", "now");
  let shown;
  if (action === "winner" || action === "release") {
    const { hash, text, files } = await desk.delivery(order, quoted, entryId);
    shown = { jobId, entryId, claim: quote.claim!, generation: quote.claimGeneration, round: quote.submissionCount!, hash: hash!, displayHash: digestOf(text, files.map(file => [file.name, file.type, file.bytes, file.sha256])) };
  }
  const { job } = await run("jobs.decideContest", { jobId, quoteId: quote.id, approve: true, ...(shown && { shown }) });
  return { job, cost };
}
