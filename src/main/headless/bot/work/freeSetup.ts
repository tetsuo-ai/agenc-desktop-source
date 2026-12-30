import type { AskKind, Quote } from "../contract.js";

// Keep this exception local to a wallet quote for an already registered worker.
// Parsed tool arguments, saved questions and copies cannot authorize a free step.
type Setup = { id: string; fingerprint: string; agent: string; worker: string; task: string };
const setups = new WeakMap<Quote, Setup>();

export function rememberSetup(quote: Quote, agent: string, worker: string, task: string): Quote {
  setups.set(quote, { id: quote.quoteId, fingerprint: quote.fingerprint, agent, worker, task });
  return quote;
}

export function freeSetup(kind: AskKind, quote: Quote): boolean {
  const saved = setups.get(quote);
  return kind === "register" && quote.paidBy === "bot" && !quote.costs.length && quote.total === "nothing" &&
    !!saved && saved.id === quote.quoteId && saved.fingerprint === quote.fingerprint;
}

export function consumeSetup(quote: Quote, agent: string, worker: string, task: string): boolean {
  const saved = setups.get(quote);
  return !!saved && saved.agent === agent && saved.worker === worker && saved.task === task && setups.delete(quote);
}
