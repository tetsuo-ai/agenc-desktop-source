/**
 * How a line the wallet service writes goes into the app log. A line that
 * says a job cannot be funded names the address, what it holds, what the
 * claim needs and what to add (rt6-a: it stopped at "... fee headroom
 * 1000000. Fund "), so a line is kept up to a bound such a sentence fits in.
 * The caller has already taken the connection out of it.
 */
export const WALLET_LOG_LINE_MAX = 1500;

export function walletLogLine(safe: string): string {
  return `market: ${safe.slice(0, WALLET_LOG_LINE_MAX)}`;
}
