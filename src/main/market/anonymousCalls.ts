/**
 * The call id of a hire or posted request from an outside harness that sent
 * no call id and no operation_id (Claude Code over the bridge).
 *
 * Before, such a harness had one slot per agent and tool: after the person
 * declined a first request, the next one, with other words, was refused
 * ("already sent a request without an operation ID"), and Claude Code ran
 * `uuidgen` in a shell to make one (rt5 bug 3). Now Desktop makes the key
 * itself, from what the call asks (`spendAsk`) and a generation:
 *
 *   - the same words asked again while their job stands (waiting for the
 *     person, taken, under way) are the same call: one job, never two, as a
 *     call delivered twice must be;
 *   - other words are another request, with a key of their own;
 *   - the same words after their request was declined, failed, refused with
 *     nothing spent, paid or refunded start a new generation, so an ended or
 *     answered request never blocks a new one.
 *
 * A call whose answer was lost, or one still being sent, keeps its key: it may
 * have made a job, so it is never asked again under a new one.
 */
import { callKey, type CallRecord, type MarketCallBook } from "./marketCalls.js";
import type { MarketNetwork } from "../../shared/market.js";

/** Where a job is over: a new request with the same words is a new one. */
const ENDED = new Set(["declined", "failed", "paid", "refunded"]);

/** The most generations looked through; the book's own size bounds them long before. */
const MAX_GENERATIONS = 10_000;

interface Answer { readonly ok?: unknown; readonly outcome?: unknown; readonly job?: { readonly status?: unknown } | null }

/** An answer that says its request is over with nothing left to send again. A lost or unknown one never is. */
export function endedAnswer(result: unknown): boolean {
  if (result === null || typeof result !== "object") return false;
  const answer = result as Answer;
  if (answer.outcome === "unknown") return false;
  if (answer.ok === false) return true;
  return typeof answer.job?.status === "string" && ENDED.has(answer.job.status);
}

export function anonymousBase(tool: "market_hire" | "market_post", ask: string): string {
  return `anonymous:${tool}:${ask}`;
}

/**
 * The call id to use. `readJob` reads the job a kept call made, by its key,
 * and gives null when Market's answer is not sure; `running` says whether a
 * call with that key is under way in this process.
 */
export async function anonymousCallId(input: {
  readonly book: MarketCallBook;
  readonly network: MarketNetwork;
  readonly agentId: string;
  readonly tool: "market_hire" | "market_post";
  readonly ask: string;
  readonly running: (key: string) => boolean;
  readonly readJob: (callId: string) => Promise<unknown | null>;
}): Promise<string> {
  const base = anonymousBase(input.tool, input.ask);
  for (let generation = 0; generation < MAX_GENERATIONS; generation += 1) {
    const callId = generation === 0 ? base : `${base}:${generation}`;
    const key = callKey(input.network, input.agentId, callId);
    if (input.running(key)) return callId;
    const record: CallRecord | undefined = input.book.get(key);
    if (record === undefined) return callId;
    if (record.tool !== input.tool) continue;
    if (record.state === "final" && record.compacted !== true && endedAnswer(record.result)) continue;
    if (record.state === "sent") {
      const read = await input.readJob(callId);
      if (read !== null && endedAnswer(read)) {
        // Over: kept as its answer, and the same words go out anew under the next key.
        input.book.put(record, { state: "final", result: read });
        continue;
      }
    }
    return callId;
  }
  return `${base}:${MAX_GENERATIONS}`;
}
