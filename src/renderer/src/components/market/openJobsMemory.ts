/**
 * Market's open jobs view, kept while Market stays in this window (rt17-b 2): going to a chat and back
 * unmounted Market, so it opened on Home and Jobs > Working on had no list, and Show more could not go
 * on. What was shown is kept here, per agent, and drawn again when Market comes back. Nothing here reads
 * the network or moves money: a kept page is the list as it was read, and Refresh jobs reads it again.
 */

import type { MethodResult } from "../../../../vendor/agenc-wallet/protocol.js";
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";
import type { FollowedTake, MarketNotice } from "./takeWords.js";

export type KeptWorkPage = MethodResult<"work.list">;

export type KeptOpenJobs = {
  readonly page: KeptWorkPage | null;
  readonly eligibility: string;
  readonly short: unknown;
  readonly address: string;
  /** The agent's own money (lamports) when the list was last read: a change reads it again once (rt17-a 4). */
  readonly balanceRead: string | null;
};

const kept = new Map<string, KeptOpenJobs>();

/** One agent's kept view. The address is part of the key, so another network's agent never gets it. */
export function keptOpenJobs(agent: { readonly id: string; readonly address: string }): KeptOpenJobs | undefined {
  return kept.get(`${agent.id}\n${agent.address}`);
}

export function keepOpenJobs(agent: { readonly id: string; readonly address: string }, view: KeptOpenJobs): void {
  kept.set(`${agent.id}\n${agent.address}`, view);
}

/** A job in one of these states is over without a claim: given back, never taken, or not paid. It can be open again. */
const NOT_HELD: ReadonlySet<JobView["status"]> = new Set(["declined", "refunded", "failed"]);

/**
 * The jobs of a list as it was read, without the ones taken since: the list stayed as it was, so a job offered
 * "Review claim" long after this agent had done it and was paid. A contest goes on for the person's other agents.
 */
export function stillOpen(page: KeptWorkPage, agentId: string, working: readonly JobView[]): KeptWorkPage["jobs"] {
  const taken = new Map<string, Set<string>>();
  for (const job of working) {
    if (job.role !== "working" || job.task === null || NOT_HELD.has(job.status)) continue;
    taken.set(job.task, (taken.get(job.task) ?? new Set()).add(job.agentId));
  }
  return page.jobs.filter((job) => {
    const by = taken.get(job.task);
    return by === undefined || (job.contest && !by.has(agentId));
  });
}

/** Where Market was (its place and which jobs), kept the same way. */
export type KeptMarketPlace = { readonly place: "home" | "hire" | "jobs"; readonly role: "buying" | "working" };
let keptPlace: KeptMarketPlace | null = null;
export function keptMarketPlace(): KeptMarketPlace | null { return keptPlace; }
export function keepMarketPlace(place: KeptMarketPlace): void { keptPlace = place; }

/**
 * Cmd+K's "Post a request": Market opens on Hire with the request form open, the same form Hire's own
 * Post a request button opens. Only a flag: nothing is filled in or sent, and the form is used as usual.
 */
let postAsked = false;
export function askToPost(asked: boolean): void { postAsked = asked; }
export function postAskedFor(): boolean { return postAsked; }

/**
 * What Market says above everything until the person dismisses it, kept the same way (0.1.23): a yes on a worker
 * card is answered after its card left Waiting for you, often minutes later on mainnet, and a person who went to a
 * chat meanwhile found nothing said when Market came back.
 */
type KeptNotice = { readonly text: string; readonly take?: FollowedTake };
let keptNotice: KeptNotice | null = null;
const listeners = new Set<() => void>();
export function keptMarketNotice(): KeptNotice | null { return keptNotice; }
// A work decision can finish after the pane that started it unmounted and a new one opened.
export function subscribeMarketNotice(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export const keepMarketNotice: MarketNotice = (text, follow) => {
  const notice = text === null ? null : follow && follow !== "submitted" ? { text, take: follow } : { text };
  keptNotice = notice;
  for (const listener of listeners) listener();
  if (follow === "submitted" && notice) {
    // The timer belongs only to this confirmation, even across trips away from Market.
    setTimeout(() => { if (keptNotice === notice) keepMarketNotice(null); }, 8_000);
  }
};

export function resetOpenJobsMemoryForTest(): void {
  kept.clear();
  keptPlace = null;
  postAsked = false;
  keptNotice = null;
}

/**
 * rt17-a 4: a give from Home changed the agent's own money, yet the open jobs list kept its old shortfall
 * note and quote until Refresh jobs. When the money Market's overview reads differs from the money the
 * list was read with, and the list shows a shortfall, it is read again: once per change, never in a loop
 * (the read records the money it was read with).
 */
export function rereadForMoney(input: {
  readonly shown: boolean;
  readonly shortShown: boolean;
  readonly busy: boolean;
  readonly balanceKnown: boolean;
  readonly balance: string;
  readonly balanceRead: string | null;
}): boolean {
  return input.shown && input.shortShown && !input.busy && input.balanceKnown
    && input.balanceRead !== null && input.balance !== input.balanceRead;
}
