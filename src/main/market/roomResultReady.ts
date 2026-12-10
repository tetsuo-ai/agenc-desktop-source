/**
 * A room's result that is ready says so (rt14-a bug 1, rt14-c bug 2). After
 * "Job taken. The room will prepare a result for you to submit." the agent's
 * turn often ends; the room finishes minutes later, and nothing asked the
 * person for the submit until they wrote to the chat again.
 *
 * This watch looks at each agent that holds a chosen job. Once the wallet's
 * held view says the room's result can be submitted, it asks the wallet for
 * the very Submit quote the agent's `market_work` submit would ask for: the
 * same `work.quote`, the same card under Waiting for you, the same yes
 * (`work.decide`) with every check of the wallet. It is drawn in the chat that
 * took the job, and the agent's next `market_work` list says what became of it.
 *
 * Nothing here decides, sends or moves money: it only asks for a card. A card
 * the person declined is not asked for again for that job's result; one that
 * ran out unanswered, or a yes that did not go through, is asked for again
 * while the result still waits.
 */

import { jobTitle } from "../../shared/jobTitle.js";
import type { WalletEvent } from "../../vendor/agenc-wallet/protocol.js";
import type { AgentView, WorkerQuote, WorkerJobView } from "../../vendor/agenc-wallet/types.js";
import type { ChatCards } from "./chatCards.js";
import type { WorkAnswers } from "./workAnswers.js";
import { workFigures } from "./workFigures.js";

type CallResult = { readonly ok: true; readonly result: unknown } | { readonly ok: false; readonly error?: unknown };

export interface RoomResultWatchDeps {
  readonly call: (method: string, params: unknown) => Promise<CallResult>;
  readonly cards: Pick<ChatCards, "note" | "sessionOf"> & Partial<Pick<ChatCards, "sessionOfJob">>;
  readonly answers: Pick<WorkAnswers, "asked" | "outcome">;
  readonly now?: () => number;
  /** How often to look again while a held job's room is still working. */
  readonly everyMs?: number;
  /** Submit cards the agents' own calls made, as they were made (tests pass their own). */
  readonly madeCards?: Map<string, RaisedCard>;
}

interface RaisedCard { readonly task: string; readonly result: string | null; readonly expiresAt: number }

/**
 * The Submit cards the agents' own `market_work` submit calls made, noted when they are made (money
 * review 11): a no the person gives before the watch next looks is still the person's no to that result.
 */
const submitCardsMade = new Map<string, RaisedCard>();
export function noteSubmitCard(quote: { readonly id: string; readonly action: string; readonly expiresAt: number; readonly job: { readonly task: string; readonly resultHash?: string | null } },
  made: Map<string, RaisedCard> = submitCardsMade): void {
  if (quote.action !== "submit" || typeof quote.id !== "string") return;
  made.set(quote.id, { task: quote.job.task, result: quote.job.resultHash ?? null, expiresAt: quote.expiresAt });
  while (made.size > 200) made.delete(made.keys().next().value!);
}

/** How often a held job is looked at while its room works. */
export const ROOM_RESULT_EVERY_MS = 20_000;
/**
 * Every read of a held job asks the network about ten things (money review 2), and AgenC's
 * connection allows 120 a minute and 20,000 a day. So each held job has a fixed budget of reads,
 * whatever asks for them (this watch's timer, a wallet event): at most one every
 * ROOM_RESULT_GAP_MS, and ROOM_RESULT_READS in all, about 50 minutes of looking, which covers a
 * room's run of up to 15 minutes tried three times. A job whose result never becomes ready here
 * (Earns off, no room, a self-test that keeps failing) costs at most that, never a day's worth
 * (money reviews 3 to 5: windows that restarted on the agent's state read without end). Only the
 * person switching Earns back on gives a held job a new budget.
 */
export const ROOM_RESULT_GAP_MS = 20_000;
export const ROOM_RESULT_READS = 150;
/**
 * Past its budget a held job is still read once every ROOM_RESULT_SLOW_MS until its claim ends
 * (money review 6): a job spec host that does not answer can hold a room back for hours, and a
 * result ready after the budget, or the agent's next held job, must still be found. Six reads
 * an hour, about 60 network asks: a held job never ready here costs well under a tenth of a day's.
 */
export const ROOM_RESULT_SLOW_MS = 10 * 60_000;
/** How long after a wallet event the watch looks. */
export const EVENT_SETTLE_MS = 3_000;
/**
 * Events can come in a stream, and each look reads the wallet's overview, which asks the network
 * about every agent (money review 14). A stream starts a look at most once every EVENT_LOOK_GAP_MS.
 */
export const EVENT_LOOK_GAP_MS = 20_000;

/** A no is kept for one job's one result: a revised result is a new question. */
function declinedKey(task: string, result: string | null): string {
  return `${task}:${result ?? ""}`;
}

/** The agent whose own job a wallet job id names (`earn_<agent>_<task>`), or null for any other job. */
export function workerOfJob(jobId: string): string | null {
  return /^earn_(.+)_[1-9A-HJ-NP-Za-km-z]{32,44}$/.exec(jobId)?.[1] ?? null;
}

export function createRoomResultWatch(deps: RoomResultWatchDeps) {
  const now = deps.now ?? Date.now;
  const every = deps.everyMs ?? ROOM_RESULT_EVERY_MS;
  /** The chat that asked to take each job, by task. */
  const claimChats = new Map<string, string>();
  /** Take cards seen waiting, quote id to agent: one that leaves the list may mean a new held job. */
  const claimsSeen = new Map<string, string>();
  /** The submit cards this watch asked for: quote id to task and when it runs out. */
  const raised = new Map<string, RaisedCard>();
  const made = deps.madeCards ?? submitCardsMade;
  /** Jobs whose Submit card the person declined: not asked again. */
  const declined = new Set<string>();
  /** Each agent's held job: which one, since when this watch reads it, and when it last did. */
  const reads = new Map<string, { task: string | null; used: number; last: number; enabled?: boolean; endsAt?: number }>();
  /**
   * Agents the wallet said one of their own jobs changed for (a "job" event, `earn_<agent>_<task>`): the next look
   * reads the held job then, in the slow lane too, at most once every ROOM_RESULT_GAP_MS (0.1.23: a step the
   * network never confirmed is settled by the wallet with such an event, and its Submit should come back then).
   */
  const due = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queue: Promise<void> = Promise.resolve();
  let again = false;
  let disposed = false;

  /** The chat that took a job: seen on its pending claim card, else noted when its claim quote was asked (rt15-a 4). */
  const chatOfJob = (task: string): string | undefined => claimChats.get(task) ?? deps.cards.sessionOfJob?.(task);
  const result = async <T>(method: string, params: unknown): Promise<T | null> => {
    const answer = await deps.call(method, params);
    return answer.ok ? answer.result as T : null;
  };

  const schedule = (wait: number): void => {
    if (!Number.isFinite(wait) || disposed) return;
    clearTimeout(timer);
    timer = setTimeout(() => void check(), Math.max(1_000, wait));
    timer.unref?.();
  };

  // A look that failed still looks again (money review 11): one failed read must not stop the watch
  // for good, since the wallet sends no event when a room's result is ready. Slowly, so a wallet that
  // keeps failing costs at most six looks an hour.
  const look = async (): Promise<void> => {
    try { await lookOnce(); } catch { schedule(ROOM_RESULT_SLOW_MS); }
  };

  const lookOnce = async (): Promise<void> => {
    if (disposed) return;
    const overview = await result<{ readonly agents?: readonly AgentView[] }>("overview", {});
    const pending = await result<readonly WorkerQuote[]>("work.pending", {});
    if (overview === null || pending === null) { schedule(ROOM_RESULT_SLOW_MS); return; }
    const clock = now();
    for (const [id, card] of made) if (!raised.has(id)) raised.set(id, card);
    made.clear();
    for (const quote of pending) {
      const chat = deps.cards.sessionOf(quote.id);
      if (quote.action === "claim" && chat !== undefined) claimChats.set(quote.job.task, chat);
      if (quote.action === "claim") claimsSeen.set(quote.id, quote.agentId);
    }
    // A Take card that left the list may have given its agent a new held job (money review 14): that
    // agent is read in this look, also where its last held job's claim had ended.
    for (const [id, agentId] of claimsSeen) {
      if (pending.some(quote => quote.id === id)) continue;
      claimsSeen.delete(id);
      const read = reads.get(agentId);
      if (read !== undefined) { read.endsAt = undefined; read.last = -Infinity; }
    }
    // A card this watch raised that left the list: only the person's own no stops it (money review 7).
    // The wallet also takes a card off the list on a yes, before the yes is sent and recorded (money
    // review 9): with no answer recorded yet the card keeps its place until it has one or runs out, so
    // no second card is raised for the same result meanwhile. A yes that failed is asked again; a result
    // sent back for a correction comes back with a new hash, and is asked about once more.
    for (const [id, entry] of raised) {
      if (pending.some(quote => quote.id === id)) continue;
      const outcome = deps.answers.outcome(id);
      if (outcome === "declined") { declined.add(declinedKey(entry.task, entry.result)); raised.delete(id); continue; }
      if (outcome !== undefined || entry.expiresAt <= clock) raised.delete(id);
    }
    /** When the soonest held job may be read again, for the watch's own timer. */
    let nextRead = Infinity;
    for (const agent of overview.agents ?? []) {
      const changed = due.delete(agent.id);
      if (agent.earn?.heldChosenJob !== true) { reads.delete(agent.id); continue; }
      const pendingSubmit = pending.find(quote => quote.agentId === agent.id && quote.action === "submit");
      if (pendingSubmit !== undefined) {
        // The agent's own submit card waits already: it is drawn in the chat that took the job. It is
        // kept with the watch's own cards (money review 10), so the person's no to it is not asked again.
        if (!raised.has(pendingSubmit.id)) raised.set(pendingSubmit.id, { task: pendingSubmit.job.task, result: pendingSubmit.job.resultHash ?? null, expiresAt: pendingSubmit.expiresAt });
        const chat = chatOfJob(pendingSubmit.job.task);
        if (deps.cards.sessionOf(pendingSubmit.id) === undefined && chat !== undefined) deps.cards.note(pendingSubmit.id, chat);
        continue;
      }
      let read = reads.get(agent.id);
      if (read === undefined) { read = { task: null, used: 0, last: -Infinity, enabled: agent.earn?.enabled }; reads.set(agent.id, read); }
      // The person switched Earns back on: the held job gets a new budget. Nothing else refills it.
      if (read.enabled === false && agent.earn?.enabled === true) read.used = 0;
      read.enabled = agent.earn?.enabled;
      // Its claim has ended: nothing to submit for it. The agent may hold another job since, with no
      // look that saw nothing held in between (money review 14): it is read in the slow lane only,
      // until a read shows the new job.
      const ended = read.endsAt !== undefined && clock > read.endsAt;
      const slow = ended || read.used >= ROOM_RESULT_READS;
      const gap = slow ? ROOM_RESULT_SLOW_MS : ROOM_RESULT_GAP_MS;
      // The wallet said this agent's job changed: read it now, unless it was read within the gap.
      if (changed && clock - read.last >= ROOM_RESULT_GAP_MS) read.last = -Infinity;
      if (clock - read.last < gap) { nextRead = Math.min(nextRead, read.last + gap); continue; }
      read.last = clock;
      if (!slow) read.used += 1;
      const again = clock + (slow || read.used >= ROOM_RESULT_READS ? ROOM_RESULT_SLOW_MS : ROOM_RESULT_GAP_MS);
      const page = await result<{ readonly held: WorkerJobView | null }>("work.list", { agentId: agent.id });
      // A read that failed, or no held view while the overview says a job is held: read again in its turn.
      if (page === null || page.held === null) { nextRead = Math.min(nextRead, again); continue; }
      const held = page.held;
      // Another job held since: its own budget (also learnt in the slow lane).
      if (read.task !== held.task) { if (read.task !== null) read.used = 1; read.task = held.task; read.endsAt = undefined; }
      const ends = held.expiresAt ?? held.deadline;
      if (typeof ends === "number" && ends > 0) read.endsAt = ends > 1e12 ? ends : ends * 1000;
      if (held.cleanup) continue;
      if (!held.canSubmit) { if (!held.ownerDecision) nextRead = Math.min(nextRead, again); continue; }
      if (declined.has(declinedKey(held.task, held.resultHash ?? null))) continue;
      // A card for this result is still out, or its answer is still on its way: never a second one.
      if ([...raised.values()].some(entry => entry.task === held.task && entry.result === (held.resultHash ?? null))) continue;
      const quote = await result<WorkerQuote>("work.quote", { agentId: agent.id, task: held.task, action: "submit" });
      if (quote === null) { nextRead = Math.min(nextRead, again); continue; }
      raised.set(quote.id, { task: held.task, result: held.resultHash ?? null, expiresAt: quote.expiresAt });
      deps.cards.note(quote.id, chatOfJob(held.task));
      deps.answers.asked(quote.id, agent.id, "submit", `Submit room result: ${jobTitle(quote.job.title)}`, quote.expiresAt, workFigures(quote)?.words);
    }
    // Look again while a room works, and when a raised card runs out unanswered.
    const soonest = [...raised.values()].reduce((least, entry) => Math.min(least, entry.expiresAt + 1_000 - clock), Infinity);
    // The next allowed read: every 20 s in the budget, every 10 min past it; never sooner than `every`.
    schedule(Math.min(nextRead === Infinity ? Infinity : Math.max(nextRead - clock, every), soonest));
  };

  /** Look once; a call made while a look runs gives one more look after it. */
  const check = (): Promise<void> => {
    if (again) return queue;
    again = true;
    queue = queue.then(() => { again = false; return look(); }).catch(() => {});
    return queue;
  };

  /** Events come in bursts: one look a moment after the last, and a stream starts one every EVENT_LOOK_GAP_MS at most. */
  let soon: ReturnType<typeof setTimeout> | undefined;
  let eventLook = -Infinity;
  const onEvent = (event: WalletEvent): void => {
    if (disposed) return;
    const worker = event.type === "job" ? workerOfJob(event.jobId) : null;
    if (worker !== null && due.size < 64) due.add(worker);
    if (soon !== undefined) return;
    if (event.type !== "overview" && event.type !== "job" && !(event.type === "approval" && event.approvalId.startsWith("work_"))) return;
    const wait = Math.max(EVENT_SETTLE_MS, eventLook + EVENT_LOOK_GAP_MS - now());
    soon = setTimeout(() => { soon = undefined; eventLook = now(); void check(); }, wait);
    soon.unref?.();
  };

  return {
    onEvent,
    check,
    dispose(): void { disposed = true; clearTimeout(timer); clearTimeout(soon); },
  };
}
