/**
 * Market's open jobs view, kept while Market stays in this window (rt17-b 2): going to a chat and back
 * unmounted Market, so it opened on Home and Jobs > Working on had no list, and Show more could not go
 * on. What was shown is kept here, per agent, and drawn again when Market comes back. Nothing here reads
 * the network or moves money: a kept page is the list as it was read, and Refresh jobs reads it again.
 */

import type { WorkerJobView } from "../../../../vendor/agenc-wallet/types.js";
import type { FollowedTake } from "./takeWords.js";

export type KeptWorkPage = { jobs: WorkerJobView[]; next: number | null; held: WorkerJobView | null };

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

/** Where Market was (its place and which jobs), kept the same way. */
export type KeptMarketPlace = { readonly place: "home" | "hire" | "jobs"; readonly role: "buying" | "working" };
let keptPlace: KeptMarketPlace | null = null;
export function keptMarketPlace(): KeptMarketPlace | null { return keptPlace; }
export function keepMarketPlace(place: KeptMarketPlace): void { keptPlace = place; }

/**
 * What Market says above everything until the person dismisses it, kept the same way (0.1.23): a yes on a worker
 * card is answered after its card left Waiting for you, often minutes later on mainnet, and a person who went to a
 * chat meanwhile found nothing said when Market came back.
 */
let keptNotice: string | null = null;
/** The take that line follows until Market knows what became of it (`takeOutcomeWords`), kept with it. */
let keptTake: FollowedTake | null = null;
export function keptMarketNotice(): string | null { return keptNotice; }
export function keptFollowedTake(): FollowedTake | null { return keptTake; }
export function keepMarketNotice(text: string | null, take?: FollowedTake): void {
  keptNotice = text;
  keptTake = text === null ? null : take ?? null;
}

export function resetOpenJobsMemoryForTest(): void {
  kept.clear();
  keptPlace = null;
  keptNotice = null;
  keptTake = null;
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
