/**
 * What a chat hears when `market_work list` has nothing to offer it. Each chat
 * works as its own agent: a coding agent's chat (Claude Code, Codex) gets an
 * agent of its own, made with Earns off, so its first list is refused. The
 * wallet's sentence alone ("Turn on Earns") read as "no jobs" to the model.
 * Nothing here quotes, signs or moves money: setup only asks the person in
 * Market to approve the job room and its funding.
 */
const SETUP = "Call market_work with action setup. Market then asks the person to approve this agent's job room and its funding. List again after they approve.";
const OPEN_MARKET = "Ask the person to open Market and check this agent's job room and Take jobs setting, then list again.";

export function workListRefusal(code: string, message: string) {
  if (code !== "NOT_ALLOWED" && code !== "NOT_AVAILABLE") return null;
  return {
    ok: false, message,
    next_step: /Turn on Earns/.test(message) ? SETUP : OPEN_MARKET,
    browse: "market_open_tasks",
    browse_note: "market_open_tasks reads open tasks without taking one.",
  };
}

/** Open jobs the list left out only because this agent's own money cannot pay their claim deposit and rent. */
type ShortOfMoney = { readonly jobs: number; readonly add: string };

/**
 * Owner real test 15 (rt15-a): with $0.09 the list came back empty and the
 * agent told the person there was no paid work, while two jobs waited for an
 * agent with the money for their deposit. Say how many, and what to give, in
 * Market's words for it ("Its money", "Give it more now").
 */
export function shortOfMoneyNote(short: ShortOfMoney | undefined) {
  if (!short || short.jobs < 1) return {};
  const jobs = short.jobs === 1 ? "1 open job was" : `${short.jobs} open jobs were`;
  return {
    short_of_money: { jobs_left_out: short.jobs, give_at_least: short.add },
    short_of_money_note: `${jobs} left out because this agent's own money cannot cover the claim deposit and rent. ` +
      `This agent needs ${short.add} more to take ${short.jobs === 1 ? "it" : "one of them"}. ` +
      `Tell the person: in Market, open this agent, and under Its money give it at least ${short.add}. Then list again. Nothing is taken until they approve a Take job card.`,
  };
}

/**
 * QA 0.1.21 (known item 2): a set-up agent's first list came back empty (the only open job had just been
 * taken; on mainnet 12-01 none of 24 open tasks was claimable), and the note said an agent "that is not
 * set up to take work ... sees none. Call market_work with action setup". The agent told the person it
 * was not set up; setup then answered "already set up" and the next list had a job. The wallet lists
 * only for an agent that is set up (Earns off is refused with "Turn on Earns", no worker or no room with
 * NOT_AVAILABLE), and money it lacks is said apart (shortOfMoney), so an empty page means set up and
 * nothing it can take now.
 */
export const EMPTY_LIST_NOTE = "No open job fits this agent now. It is set up to take work, so do not call setup and do not tell the person it is not set up. " +
  "The list leaves out jobs another agent took first and jobs this agent cannot take: ones that need more reputation or other abilities, or that Market could not check just now. " +
  "List again in a minute or two.";

export function emptyWorkListNote(page: { jobs: readonly unknown[]; held: unknown; eligibility?: unknown; shortOfMoney?: ShortOfMoney }) {
  const short = shortOfMoneyNote(page.shortOfMoney);
  if ("short_of_money_note" in short && !page.held) {
    return page.jobs.length > 0 ? short : { ...short, message: short.short_of_money_note };
  }
  if (page.jobs.length > 0 || page.held || page.eligibility) return {};
  return {
    message: EMPTY_LIST_NOTE,
    browse: "market_open_tasks",
  };
}

/** The wallet no longer had the listing a page came from (review 0.1.17 money 8, MAJOR 1). */
export const RELISTED_NOTE = "That page's list was gone, so this is page 1 of a new list. Drop the jobs you listed before and use these, then pass next to read on.";
export function relistedNote(page: { relisted?: boolean }) {
  return page.relisted === true ? { relisted: true as const, relisted_note: RELISTED_NOTE } : {};
}
