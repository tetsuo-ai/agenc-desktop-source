/**
 * How long Market waits for a funding quote (`earn.quote`, `work.quoteManual`)
 * before it says the wallet did not answer. A quote is many Solana reads, and
 * on AgenC's connection the wallet makes about 1.5 a second, with a pause of
 * 15 s that doubles up to 2 minutes after the connection turns calls away
 * (agenc-protocol `rpc-limit.ts`). On 0.1.21 mainnet one quote for a new
 * service took 15 s with nothing else running, and a chat's quote with service
 * terms ran past the 20 s it was given, so no chat could put a service on
 * offer (0.1.22 D). Still a bound: a wallet that never answers is said to.
 * While a chat waits, its ticker says the Market tool is working.
 */
export const FUNDING_QUOTE_MS = 3 * 60_000;

/**
 * The socket client's own sentences for an answer that never came (the
 * connection went, the call was stopped): they are not the wallet's words.
 */
const CLIENT_SENTENCE = /^(?:The wallet service |The request was cancelled\.)/;

/**
 * Whether a refused quote carries the wallet's own words, which are said as
 * they are, or only says that no answer came (the host's INTERNAL, or one of
 * the socket client's sentences).
 */
export function walletWords(error: { readonly code: string; readonly message: string }): boolean {
  return error.code !== "INTERNAL" && error.message.trim().length > 0 && !CLIENT_SENTENCE.test(error.message);
}
