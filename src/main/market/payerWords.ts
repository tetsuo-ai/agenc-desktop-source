/**
 * Which balance pays a hire or a posted request, said in the market_hire and
 * market_post answers (rt6 tester A bug 5: the agent said "paid from the
 * agent's own Market balance" while the card said "Moves $1.73 from your main
 * balance"). The wallet decides the payer with its quote: the approval's
 * `fromMain` says it while the person has not answered; a job placed at once,
 * with no approval, is paid from the agent's own money.
 */
import type { WalletClient } from "../../vendor/agenc-wallet/socket-client.js";
import type { ApprovalView, JobView } from "../../vendor/agenc-wallet/types.js";
import type { MarketToolResult } from "../../vendor/agenc-wallet/tools.js";

export interface Payer {
  /** True: the person's main balance pays. False: the agent's own money. */
  readonly main: boolean;
  readonly agentName: string | null;
}

const STARTS = new Set(["market.hire", "market.post", "market.postContest", "jobs.callOutcome"]);

function positive(lamports: string | undefined): boolean {
  try { return lamports !== undefined && BigInt(lamports) > 0n; } catch { return false; }
}

/** The payer a hire's or a request's start names, or null when it does not say. */
export function payerOf(answer: unknown): Payer | null {
  if (answer === null || typeof answer !== "object") return null;
  const { job, approval } = answer as { job?: JobView; approval?: ApprovalView | null };
  // An approval that does not say what comes from the main balance says nothing about the payer.
  if (approval !== undefined && approval !== null) return approval.fromMain === undefined ? null : { main: positive(approval.fromMain.lamports), agentName: approval.agentName ?? null };
  if (job === undefined || job === null || job.role !== "buying") return null;
  // No approval: placed at once from the agent's money, or decided before (the main balance pays one the person approved).
  if (job.approvalInMarket === false) return { main: false, agentName: null };
  if (job.approvalInMarket === true && job.status !== "declined" && job.status !== "failed") return { main: true, agentName: null };
  return null;
}

/** A connection that keeps the payer the last hire or request start named. */
export function watchingPayer(client: WalletClient): { readonly client: WalletClient; payer(): Payer | null } {
  let seen: Payer | null = null;
  return {
    payer: () => seen,
    client: {
      role: client.role,
      agentId: client.agentId,
      close: () => client.close(),
      call: (async (method: string, params: unknown, options?: { signal?: AbortSignal }) => {
        const result = await (client.call as (m: string, p: unknown, o?: { signal?: AbortSignal }) => Promise<unknown>)(method, params, options);
        if (STARTS.has(method)) seen = payerOf(result) ?? seen;
        return result;
      }) as WalletClient["call"],
    },
  };
}

/** The answer with the payer said: in its message, and as `paid_from`. A refusal or a no is left as it is. */
export function withPayer<T extends MarketToolResult>(answer: T, payer: Payer | null): T {
  if (payer === null || !answer.ok || typeof answer.message !== "string") return answer;
  const agent = payer.agentName ? `${payer.agentName}'s own money` : "this agent's own money";
  // The person's own words (rt13-a bug 4): agents repeated "the user's main balance" to them.
  const from = payer.main ? "the person's main balance, not from this agent's own money" : `${agent}, not from the person's main balance`;
  const waiting = /^(?:Waiting for|Asked) the user to approve\b/.test(answer.message);
  const said = (waiting ? `If they approve, it is paid from ${from}.` : `Paid from ${from}.`) +
    (payer.main ? ' To them it is "your main balance".' : ' To them, the person\'s main balance is "your main balance".');
  return { ...answer, message: `${answer.message} ${said}`, paid_from: payer.main ? "main_balance" : "agent_own_money" };
}
