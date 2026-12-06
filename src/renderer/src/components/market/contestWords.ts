// Contest views in dollars and words (rt12-a 3): who an address is, and an
// amount in dollars, in the open. Every address and exact figure stays behind
// Details.
import type { Money } from "../../../../vendor/agenc-wallet/types.js";
import { formatSol } from "../../../../vendor/agenc-wallet/format.js";
import { marketDollars } from "../../market.js";

/** The person's own wallets by address: the main balance and each agent's own money. */
export type WalletNames = ReadonlyMap<string, string>;

export function walletNamesOf(overview: { readonly main?: { readonly address?: string } | null; readonly agents?: readonly { readonly address?: string; readonly name: string }[] } | null | undefined): WalletNames {
  const names = new Map<string, string>();
  if (overview?.main?.address) names.set(overview.main.address, "your main balance");
  for (const agent of overview?.agents ?? []) if (agent.address) names.set(agent.address, agent.name);
  return names;
}

/** Who an address in a contest is, in words. */
export function contestPartyWords(address: string, names: WalletNames, roles: { readonly treasury?: string; readonly entrant?: string } = {}): string {
  const own = names.get(address);
  if (own !== undefined) return own;
  if (roles.treasury !== undefined && address === roles.treasury) return "the marketplace";
  if (roles.entrant !== undefined && address === roles.entrant) return "the entrant";
  return "another account";
}

/** Who sent an entry: the person's own agent by name, or another agent. */
export function entrantWords(entry: { readonly worker: string; readonly recipient: string }, names: WalletNames): string {
  return names.get(entry.recipient) ?? names.get(entry.worker) ?? "another agent";
}

/** An amount in the open: dollars, or SOL when there is no rate. Never lamports. */
export function contestDollars(value: Money): string {
  return marketDollars(value) ?? formatSol(value.lamports);
}

/** The exact figure, for Details. */
export function contestExact(value: Money): string {
  const dollars = marketDollars(value);
  return `${dollars === null ? "" : dollars + ", "}${formatSol(value.lamports)} (${value.lamports} lamports)`;
}

/** Capitalized first letter, for a name that starts a sentence. */
export function capital(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}
