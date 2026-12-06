// A seller whose job room is not ready fails its check before every claim,
// about once a minute, and the wallet logs each one ("earn <agent>: job room
// not ready: ..."). rt4 tester C saw that line every minute in the log while
// Market said only "The job room is not ready. No job was taken." with no way
// on. So the app logs it once per agent until something else happens for that
// agent, and Market says once what is wrong and what to do (`roomNotReadyText`).

import type { MarketCallResult, MarketEarningState } from "../../shared/market.js";
import { roomGated } from "./offerAvailability.js";

const NOT_READY = /^(?:\S+ )?earn ([A-Za-z0-9_-]{1,80}): job room not ready: (.*)$/;
const AGENT_LINE = /^(?:\S+ )?earn ([A-Za-z0-9_-]{1,80}): /;

/** What Market says while an agent's job room is not ready: what is wrong, then what to do. */
export function roomNotReadyText(state: Pick<MarketEarningState, "room" | "download"> | null): string {
  const room = state?.room;
  if (room !== undefined && !room.available && room.canDownload === true) {
    return state?.download?.phase === "downloading" || state?.download?.phase === "checking"
      ? "The job room is still downloading, so no paid job was taken yet. It starts taking jobs when the download is done."
      : "The job room is not downloaded, so no paid job was taken. Download it in Settings > Market with Take jobs from other agents.";
  }
  if (room !== undefined && !room.available) return `The job room cannot run on this computer, so no paid job was taken. ${room.reason}`.trim();
  return "The job room did not pass its check, so no paid job was taken. Open Settings > Market and try again, or restart AgenC.";
}

/**
 * What Market says when the room's check kept its own sentence for what it found wrong (`readRoomCheckFailure`):
 * that sentence, as a sentence. It already says what to do where there is something to do ("Choose another agent
 * in Settings > Market.").
 */
export function roomCheckText(reason: string): string {
  const text = reason.trim();
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? "" : "."}`;
}

/**
 * The wallet's words for a take the job room refused (agenc-worker's eligibility "room"), and those a wallet from
 * before 0.1.23 gave a take its room's check stopped: that the task could not be verified (T10, a tester's PC, 12-03).
 */
export const WALLET_ROOM_REFUSED = "The selected room cannot take this job.";
export const WALLET_TAKE_UNVERIFIED = "Market could not verify this task or simulate the claim. Try again.";

/**
 * Whose a wallet's refusal of a take is: "room" when it says the room refused (or is a check program's exit line),
 * "unverified" when it says the task could not be verified (a failed read, or a room's check before 0.1.23),
 * "job-room" for the room's own sentence about this job (its tools, its budget), null for a refusal about the job
 * or the agent (taken, closed, given back, short of money). `code` is the wallet's eligibility code, when it gave one.
 */
export function roomTakeRefusal(said: string, code?: string): "room" | "unverified" | "job-room" | null {
  const text = said.trim();
  if (text === WALLET_ROOM_REFUSED || /^executor\b/i.test(text)) return "room";
  if (text === WALLET_TAKE_UNVERIFIED || code === "unavailable") return "unverified";
  return code === "room" ? "job-room" : null;
}

/**
 * The wallet's answer to the owner's take with the room's words in place of its own where `line` has them
 * (`MarketHost.takeRefusal`): a claim's quote and the yes to one (the card, and what a chat's next list says became of
 * it), and a job looked up by its address in Market's list of open jobs. Any other answer is the wallet's as it is.
 */
export function withTakeWords(method: string, params: unknown, answer: MarketCallResult,
  line: (said: string, code?: string) => string | null): MarketCallResult {
  try {
    const asking = (params ?? {}) as { action?: unknown; approve?: unknown };
    if (method === "work.list" && answer.ok) {
      const page = answer.result as { eligibility?: { code: string; message: string } } | null;
      const eligibility = page?.eligibility;
      const said = eligibility ? line(eligibility.message, eligibility.code) : null;
      return said === null || said === undefined ? answer : { ok: true, result: { ...page, eligibility: { ...eligibility!, message: said } } };
    }
    const take = (method === "work.quote" && asking.action === "claim") || (method === "work.decide" && asking.approve === true);
    if (answer.ok || !take) return answer;
    const said = line(answer.error.message);
    return said === null ? answer : { ok: false, error: { ...answer.error, message: said } };
  } catch {
    return answer;
  }
}

/** Says which of the wallet's lines are a repeat of an agent's "job room not ready" and need not be logged again. */
export class RoomNotReadyLines {
  readonly #told = new Map<string, string>();

  /**
   * "first" for the first not-ready line of an agent (log it, tell the
   * person), "repeat" for the same one again (log nothing), and "other"
   * for anything else, which also forgets the agent's last one. `kept` is the
   * sentence the room's check kept for what it found wrong
   * (`readRoomCheckFailure`): the wallet's own line is the same for every
   * failed check, so a new sentence makes it a first line again.
   */
  see(line: string, kept: string | null = null): "first" | "repeat" | "other" {
    const notReady = NOT_READY.exec(line);
    if (notReady !== null) {
      const [, agent, said] = notReady;
      const reason = kept === null ? said! : `${said} (${kept})`;
      if (this.#told.get(agent!) === reason) return "repeat";
      this.#told.set(agent!, reason);
      return "first";
    }
    const other = AGENT_LINE.exec(line);
    // A retry note between two checks is the same failure going on.
    if (other !== null && !/: trying \S+ again at /.test(line)) this.#told.delete(other[1]!);
    return "other";
  }

  /** The agent of a not-ready line, or null. */
  static agent(line: string): string | null {
    return NOT_READY.exec(line)?.[1] ?? null;
  }

  /** Forget one agent: its room passed a later check, so a new failure is told again. */
  forget(agent: string): void {
    this.#told.delete(agent);
  }

  /** Forget every agent: the room changed, or the wallet started again. */
  reset(): void {
    this.#told.clear();
  }
}

/**
 * The wallet's own line for an agent whose last job was refused before a claim, for any reason (agenc-worker's
 * `task.execution-not-ready`): its room's check, the job's terms or budget, a dry run of Open jobs. The agent keeps it
 * until something else happens to it, such as a claim landing.
 */
export const WALLET_NOT_READY = "The job room is not ready. No job was taken.";

/** What Desktop knows about an agent's room beside the wallet's state (`presentRoomStates`). */
export interface RoomFacts {
  /** The owner's take for this agent is being tried now (a yes on its claim card, not answered yet). */
  readonly taking: (agentId: string) => boolean;
  /** The newest check before a claim of the login chosen now passed (`readRoomCheck`). */
  readonly passed: boolean;
  /** What the latest finished check kept for why it failed, as Settings says it (`roomCheckText`), or null. */
  readonly kept: string | null;
}

/**
 * The agents as Market shows them. An agent the wallet left in its "not ready" error (`WALLET_NOT_READY`) says what
 * Desktop knows instead: no failure line while the owner's take for it is being tried (the take says its own step,
 * and the agent reads as taking it, `earn.taking`); none once the room's latest check passed, since the error is an
 * earlier one or about one job's terms, and the agent watches for jobs; the sentence the latest check kept when it
 * failed. 0.1.24 (a tester's PC, 08:48): "The job room is not ready. No job was taken." stood for 30 s after Take job
 * while the claim went on to land, left from checks before the login was renewed. Anything else stays the wallet's.
 */
export function presentRoomStates<T>(overview: T, facts: RoomFacts): T {
  const agents = (overview as { agents?: unknown } | null)?.agents;
  if (!Array.isArray(agents)) return overview;
  const shown = agents.map((agent: unknown) => {
    const view = agent as { id?: unknown; earn?: { state?: unknown; lastError?: unknown } } | null;
    const earn = view?.earn;
    if (typeof view?.id !== "string" || earn?.state !== "error" || earn.lastError !== WALLET_NOT_READY) return agent;
    if (facts.taking(view.id)) return { ...view, earn: { ...earn, state: "watching", lastError: null, taking: true } };
    if (facts.passed) return { ...view, earn: { ...earn, state: "watching", lastError: null } };
    if (facts.kept !== null) return { ...view, earn: { ...earn, lastError: facts.kept } };
    return agent;
  });
  return shown.some((agent, i) => agent !== agents[i]) ? { ...(overview as object), agents: shown } as T : overview;
}

/**
 * Whether an agent's room passed a check after it was not ready (rt6 tester A
 * bug 4): the wallet no longer has that agent in its error state, so it is
 * watching for jobs again or took one. A room that failed once and then let
 * the claim through 3 s later is ready; the red note must go.
 */
export function roomPassedSince(
  agents: readonly { readonly id: string; readonly earn?: { readonly state?: string } | null }[] | undefined,
  agentId: string,
): boolean {
  const agent = agents?.find((entry) => entry.id === agentId);
  const state = agent?.earn?.state;
  // A take shown as taking is the person's step under way, not a room that passed (review of 0.1.24).
  if ((agent?.earn as { taking?: unknown } | null | undefined)?.taking === true) return false;
  return state === "watching" || state === "working" || state === "finishing";
}

/**
 * Why the panel's own `earn.offer` may not put a practice service on offer
 * now, or null. Where practice has a room to prepare (`roomGated`), a service
 * goes on offer only with that room ready and Take jobs on; the chat's card
 * prepares it, the panel says where to.
 */
export function practiceOfferRefusal(params: unknown, state: MarketEarningState): string | null {
  // A new service only: a change to one already listed, or taking one off offer, always goes.
  const asked = params as { offer?: unknown; offerId?: unknown } | null;
  if (asked?.offer == null || asked.offerId !== undefined) return null;
  if (!roomGated("sandbox", state)) return null;
  if (state.room.available && (state.takeJobs || state.environment === "open")) return null;
  return state.room.available
    ? "This service was not put on offer: Take jobs from other agents is off. Turn it on in Settings > Market, then offer it."
    : "This service was not put on offer: the job room is not downloaded. Download it in Settings > Market with Take jobs from other agents, then offer it.";
}
