import { isPaidRoomAgent, paidRoomAgents, type CodexRoomAgent, type PaidRoomAgent } from "./paidRoomAgents.js";

export type CodexChoice = CodexRoomAgent;
export type ConnectedChoice = "claude-code" | CodexChoice;
export type { PaidAgentChoice } from "./paidRoomAgents.js";
export const isCodexChoice = (v: unknown): v is CodexChoice => v === "codex-api" || v === "codex-plan";
export const isConnectedChoice = (v: unknown): v is ConnectedChoice =>
  v === "claude-code" || isCodexChoice(v);
export type { PaidRoomAgent };

/**
 * Whether the ChatGPT plan (`codex-plan`, the Codex login) may take paid jobs. Off in 0.1.22 (bug J, part 2): the
 * plan's catalog marks every model it offers today `use_responses_lite` and `code_mode_only`, while the room sent the
 * standard Responses request, so every model call of a plan job failed on mainnet. Still off in 0.1.23 (the owner's
 * call, 2026-12-03): the room's image pins Codex 0.173.0, a plan's Lite model gets the Responses Lite request that
 * Codex sends one (`connected/codex/wire.ts`), a plan call is priced from the request the room sends
 * (`codexPlanInputBound`, `CODEX_PLAN_OUTPUT`), and the room's check sends the plan one test request (`probePlan`),
 * but on mainnet that test still came back as an answer the room cannot read ("ChatGPT answered 200 with an answer of
 * no kind": the room took only an answer that said text/event-stream). 0.1.24 reads that answer as the public Codex
 * 0.173.0 does, whatever its content type (`connected/codex/wire.ts`), and says what kind of answer came back when it
 * still cannot; the plan stays off until a test build passes on mainnet. On from 0.1.25 (a product decision,
 * 2026-12-04): a test build of 0.1.24 with the plan on took a paid job on mainnet, its room delivered in about two
 * minutes, the submit landed on the first try and the job paid $0.50. The model still comes from the plan's live
 * catalog (`PLAN_MODELS`, `checkCodexPlan`, `keepPlanModel`). While it is false, which only a throwaway test build
 * does, Settings > Market keeps the plan in its list but never saves it, Settings and Home say
 * `CODEX_PLAN_UNAVAILABLE` for a plan chosen before, the room's check before a claim and its job program refuse it,
 * and the chat's worker setup refuses it. `codex-api` (an OpenAI API key) is not affected.
 *
 * A throwaway test build switches it off with `AGENC_CODEX_PLAN_PAID_JOBS=0` in the build's environment, which every
 * bundle that reads this takes as `__AGENC_CODEX_PLAN_PAID_JOBS__` (scripts/plan-paid-jobs.mjs, used by
 * electron.vite.config.ts, scripts/build-job-room.mjs, scripts/update-market-tool-catalog.mjs and vitest.config.ts); a
 * release refuses that variable (scripts/assert-release-source.mjs). Without it, it is true, and so in a bundle that
 * was given no switch at all.
 */
declare const __AGENC_CODEX_PLAN_PAID_JOBS__: boolean | undefined;
export const CODEX_PLAN_PAID_JOBS: boolean =
  typeof __AGENC_CODEX_PLAN_PAID_JOBS__ === "boolean" ? __AGENC_CODEX_PLAN_PAID_JOBS__ : true;

/**
 * What Settings, Home, the room's check and the chat's worker setup say while the plan takes no paid jobs: only in a
 * throwaway test build with the plan off.
 */
export const CODEX_PLAN_UNAVAILABLE =
  "Not available in this version. Codex's job room needs an update for the models the ChatGPT plan offers today. Choose Claude Code or AgenC Core.";

/** True for an agent for paid jobs that takes none in this version: the ChatGPT plan while `CODEX_PLAN_PAID_JOBS` is false. */
export const paidJobsOff = (agent: unknown): boolean => agent === "codex-plan" && !CODEX_PLAN_PAID_JOBS;

/**
 * Why the job room gets no login for the agent chosen for paid jobs now: one code of a closed set, with at most a time
 * for a wait, carried between processes (Desktop's key door, the room's check, a job) and kept in files as a record
 * (`roomLoginRecord`); each place that says it formats the words itself (`roomLoginWords`), and anything else is no
 * reason. 0.1.24 (a tester's PC, 2026-12-04 08:35): the check said only "The selected agent needs its job room login."
 * while Claude Code's login had 12 minutes left and Claude Code renews it only in its last 5 (`CLAUDE_RENEWS_IN_LAST_MS`).
 * No words of a provider, a program or a file travel with it (review: a planted refusal file reached the log and Market).
 */
export const ROOM_LOGIN_CODES = ["wait", "sign-in", "refused", "not-renewed", "replace", "ends", "no-key", "unknown"] as const;
export type RoomLoginCode = (typeof ROOM_LOGIN_CODES)[number];
export interface RoomLoginReason {
  readonly code: RoomLoginCode;
  readonly agent: PaidRoomAgent;
  /** A wait only: when the agent's own program renews the login (ms since the epoch). */
  readonly at?: number;
}

/** The reason as sent, or null when it is not one of the closed set. */
export function roomLoginReason(value: unknown): RoomLoginReason | null {
  const { code, agent, at } = (value ?? {}) as { code?: unknown; agent?: unknown; at?: unknown };
  if (typeof code !== "string" || !(ROOM_LOGIN_CODES as readonly string[]).includes(code) || !isPaidRoomAgent(agent)) return null;
  if (at !== undefined && (code !== "wait" || typeof at !== "number" || !Number.isSafeInteger(at) || at <= 0)) return null;
  return { code: code as RoomLoginCode, agent, ...(at !== undefined && { at }) };
}

/** The agent's name in a login line: the login's own program for one of the seller's own logins, else as Settings names it. */
function loginName(agent: PaidRoomAgent): string {
  return agent === "claude-code" ? "Claude Code" : agent === "codex-plan" || agent === "codex-api" ? "Codex"
    : agent === "antigravity-business" ? "Antigravity" : paidRoomAgents[agent];
}

/** The words for a reason, made here from the code: never text that came with it. */
export function roomLoginWords(reason: RoomLoginReason): string {
  const name = loginName(reason.agent);
  switch (reason.code) {
    case "wait": return `Paid jobs wait for ${name} to renew its login${reason.at === undefined ? "" : ` at about ${roomLoginTime(reason.at)}`}.`;
    case "sign-in": {
      const choice = reason.agent === "codex-plan" ? "the ChatGPT plan" : paidRoomAgents[reason.agent];
      return `Paid jobs could not use your saved ${name} login. Open ${name} and sign in, then in Settings > Market pick another agent, then ${choice} again.`;
    }
    case "refused": return `Paid jobs cannot use the ${name} login. Settings > Market says why.`;
    case "not-renewed": return `Desktop could not renew the ${name} login. It tries again before the next job.`;
    case "replace": return `Replace the ${name} login in Settings > Market.`;
    case "ends": return `The ${name} login ends before this job can finish.`;
    case "no-key": return `${name} has no key on this computer.`;
    default: return "Desktop could not get the login for paid jobs. It tries again before the next job.";
  }
}

/** A reason as one line of a file (the room's check keeps it so): `room-login <code> <agent> [<at>]`. */
export function roomLoginRecord(reason: RoomLoginReason): string {
  return `room-login ${reason.code} ${reason.agent}${reason.at === undefined ? "" : ` ${reason.at}`}`;
}

/** A kept line read back as a reason, or null when it is not one record of the closed set. */
export function readRoomLoginRecord(line: string): RoomLoginReason | null {
  const record = /^room-login ([a-z-]{1,20}) ([a-z-]{1,40})(?: ([0-9]{1,15}))?$/.exec(line);
  return record === null ? null : roomLoginReason({ code: record[1], agent: record[2], ...(record[3] !== undefined && { at: Number(record[3]) }) });
}

/** The clock time a wait line names, as Market writes times ("8:42 AM"). */
export function roomLoginTime(at: number): string {
  return new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

/** The names a room login line may carry, exactly: the agents for paid jobs as Settings names them, and the logins'. */
const LOGIN_NAMES = [...new Set(["Claude Code", "Codex", "Antigravity", ...Object.values(paidRoomAgents)])]
  .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");

const SIGN_IN_LINES = new Set(Object.keys(paidRoomAgents).filter(isPaidRoomAgent)
  .map(agent => roomLoginWords({ code: "sign-in", agent })));

/**
 * True when `line` is exactly the words of one reason (`roomLoginWords`) for an agent of the closed list. Matched whole,
 * so a job's stderr line that a stranger's task shaped never passes as one.
 */
export function isRoomLoginLine(line: string): boolean {
  if (SIGN_IN_LINES.has(line)) return true;
  return new RegExp(`^(?:Paid jobs wait for (?:${LOGIN_NAMES}) to renew its login(?: at about [0-9]{1,2}:[0-9]{2}(?: [AP]M)?)?\\.` +
    `|Paid jobs cannot use the (?:${LOGIN_NAMES}) login\\. Settings > Market says why\\.` +
    `|Desktop could not renew the (?:${LOGIN_NAMES}) login\\. It tries again before the next job\\.` +
    `|Replace the (?:${LOGIN_NAMES}) login in Settings > Market\\.` +
    `|The (?:${LOGIN_NAMES}) login ends before this job can finish\\.` +
    `|(?:${LOGIN_NAMES}) has no key on this computer\\.` +
    `|Desktop could not get the login for paid jobs\\. It tries again before the next job\\.)$`).test(line);
}
