/**
 * The Hire tab's payer and button (rt16-b 5). The button said "Hire for $0.20" while $1.73 left the
 * main balance (the price, the deposit and the rent): it names what moves now, the form's Together
 * line. And "Hire for" took Claude Code by itself when the chats' own agent was the seller, so Lately
 * read "Claude Code hired Bay haiku." for a hire the person made: an agent the person did not pick is
 * never chosen for them; the form asks which agent hires.
 */

import type { AgentView, ApprovalView, Money } from "../../../../vendor/agenc-wallet/types.js";
import { marketDollars } from "../../market.js";
import { add, subtract } from "./parts.js";

/** The agent a new hire form starts with: the chats' own agent when it can pay, else none (the person picks). */
export function defaultHirePayer(payers: readonly Pick<AgentView, "id">[], chatAgentId: string | null): string {
  return payers.find((agent) => agent.id === chatAgentId)?.id ?? "";
}

/** The "Hire for" choices, with a first "Choose an agent" while none is picked. */
export function hirePayerOptions(payers: readonly Pick<AgentView, "id" | "name">[], agentId: string): { value: string; label: string }[] {
  return [...(agentId === "" ? [{ value: "", label: "Choose an agent" }] : []), ...payers.map((agent) => ({ value: agent.id, label: agent.name }))];
}

const isZero = (money: Money | undefined): boolean => money === undefined || /^0+$/u.test(money.lamports);

/** What moves now, as the form's Together line says: the total less the record cost paid only if needed. */
export function hireMovesNow(quote: Pick<ApprovalView, "total" | "price" | "deposits" | "networkFees" | "retainedRent" | "cancellationRent">): Money {
  const together = quote.total ?? add(quote.price, quote.deposits);
  const ifNeeded = quote.networkFees && quote.retainedRent && quote.cancellationRent && !isZero(quote.cancellationRent) ? quote.cancellationRent : null;
  return ifNeeded === null ? together : subtract(together, ifNeeded);
}

/** "Hire for $1.73 in all": the button names what leaves, not only the price. */
export function hireButtonLabel(quote: Parameters<typeof hireMovesNow>[0] | undefined, busy: boolean): string {
  if (busy) return "Hiring…";
  if (quote === undefined) return "Hire";
  const moves = hireMovesNow(quote);
  const words = marketDollars(moves);
  if (words !== null) return `Hire for ${words} in all`;
  const price = marketDollars(quote.price);
  return price === null ? "Hire" : `Hire for ${price} plus deposits and fees`;
}

/**
 * rt17-a 5, rt17-b 1: "Post for $0.15" while $1.47 left the main balance. The post button names what
 * leaves in all, the form's Together line, as the Hire button does.
 */
export function postButtonLabel(quote: Parameters<typeof hireMovesNow>[0] | undefined, busy: boolean): string {
  if (busy) return "Posting…";
  if (quote === undefined) return "Post";
  const words = marketDollars(hireMovesNow(quote));
  if (words !== null) return `Post for ${words} in all`;
  const reward = marketDollars(quote.price);
  return reward === null ? "Post" : `Post for ${reward} plus deposits and fees`;
}
