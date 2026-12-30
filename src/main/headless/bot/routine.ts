/**
 * Routines of the chat app. Nothing here runs while the computer sleeps, so whoever leaves while something goes on is asked
 * whether the bot shall look by itself. AgenC sees none of the app's routines: a run says that it is one (market_status).
 */
import { join } from "node:path";
import { readPrivate, writeWhole } from "./store/lines.js";
import type { BotContext } from "./contract.js";
import { messagesRestricted, unsupported } from "./money-policy.js";
import { inChat } from "./words.js";

const DAY_MS = 86_400_000;

/**
 * The app may give a run the conversation of the chat in which the routine was made, and nobody hears it end. The calls of
 * a run follow each other within seconds. Whoever calls later than that is the person, who has read what the run told them.
 * It is short on purpose: a person who is in the chat while a routine runs must not have to say yes twice. A run that has a
 * job to do needs longer.
 */
const QUIET_MS = 20_000;
export const WORK_MS = 10 * 60_000;

/** When a run was given a job first. One that stays in hand for hours, such as a print, must not take the person's yes away after every run. */
const given = new Map<string, number>();
/** Conversations that are a run, with the time at which it is over without another call, and the last one that was asked. For as long as this process lives, the rest stands in the events. */
const runs = new Map<string, number>();
/** To the minute it stands in the events too, because this program can start again in the middle of a run. */
function goes(ctx: BotContext, session: string, until: number): void {
  runs.set(nameOf(ctx, session), until);
  ctx.events.add(`routine_goes:${session}:${Math.ceil(until / 60_000)}`, { type: "run", what: "routine_goes" });
}
/** Until when this conversation is a run. */
function untilOf(ctx: BotContext, session: string): number {
  // The last minute of the longest run that can still go on.
  const last = Math.floor(ctx.now() / 60_000) + WORK_MS / 60_000 + 1;
  const known = runs.get(nameOf(ctx, session));
  if (known !== undefined && known <= ctx.now() + WORK_MS) return known;
  return (Array.from({ length: WORK_MS / 60_000 + 1 }, (_, back) => last - back).find(end => ctx.events.has(`routine_goes:${session}:${end}`)) ?? 0) * 60_000;
}
const nameOf = (ctx: BotContext, session: string) => `${ctx.paths.home} ${session}`;
/** Today or yesterday. */
const lately = (ctx: BotContext, what: string) => [0, 1].some(ago => ctx.events.has(`${what}:${Math.floor(ctx.now() / DAY_MS) - ago}`));
const note = (ctx: BotContext, what: "routine_ran" | "routine_offered") => ctx.events.add(`${what}:${Math.floor(ctx.now() / DAY_MS)}`, { type: "run", what });

/** What one run is told. It knows nothing of the conversation in which the routine was made. */
export const ROUTINE = "\"This is a run of a routine that is set up already. Ask AgenC Market for market_status with routine true. Go on with work in hand, do an order that it names, and start no other job. Tell me about payments and about what waits for me, and how I answer it. This is no yes to a payment. When nothing is new, say only: Nothing new. Answer in <language>.\"";

export function routineRuns(ctx: BotContext, session: string): void {
  goes(ctx, session, ctx.now() + QUIET_MS);
  note(ctx, "routine_ran");
}
/** A run got an answer. A job that it was given just now is work until it is handed in or given back. `begun`: when it called. A call that takes long, such as one that waits for a command, is no pause of the run. */
export function runGoesOn(ctx: BotContext, session: string, { state, job, round }: Record<string, unknown> = {}, begun = ctx.now()): void {
  const until = untilOf(ctx, session), now = ctx.now();
  if (begun >= until) return;
  const name = `${nameOf(ctx, session)} ${String(job)} ${String(round)}`, since = given.get(name) ?? now;
  if (state === "yours") given.set(name, since);
  goes(ctx, session, state === "yours" && now - since <= WORK_MS ? now + WORK_MS : state === "sent" || state === "given_back" ? now + QUIET_MS : Math.max(until, now + QUIET_MS));
}
/** Whether this conversation is a run right now. A run ends with its answer: it waits for no orders and looks for nothing new. */
export const inRun = (ctx: BotContext, session: string): boolean => ctx.now() < untilOf(ctx, session);
export function recentRoutine(path: string, now: number): boolean {
  const text = readPrivate(path);
  if (text === undefined) return false;
  let at: unknown;
  try { at = JSON.parse(text); } catch { /* Treat corrupt content like a fresh routine. */ }
  if (typeof at !== "number" || !Number.isSafeInteger(at) || at < 0 || at > now) {
    writeWhole(path, JSON.stringify(now));
    return true;
  }
  return now - at < QUIET_MS;
}

/** A routine can be given another conversation id between calls. Include runs from before
 * Messages was enabled, including the last minute saved to disk before a restart. */
export function routineActive(ctx: BotContext, session: string): boolean {
  if (inRun(ctx, session)) return true;
  const now = ctx.now();
  // A Messages routine is stopped at the connector before it can read
  // Market status. Its report still counts if the next call changes chat.
  if (messagesRestricted(ctx.paths) && recentRoutine(join(ctx.paths.home, "messages", "routine.json"), now)) return true;
  const home = ctx.paths.home + " ";
  for (const [name, until] of runs) if (name.startsWith(home) && until > now && until <= now + WORK_MS) return true;
  return ctx.events.last("run", 10_000).some(event => {
    if (event.what !== "routine_goes" || !event.key.startsWith("routine_goes:")) return false;
    const at = event.key.lastIndexOf(":");
    const id = event.key.slice("routine_goes:".length, at);
    // The local record knows a worker finished sooner. The persisted
    // minute is a conservative fallback for an unfamiliar conversation.
    const until = Number(event.key.slice(at + 1)) * 60_000;
    const known = runs.get(nameOf(ctx, id));
    return (known === undefined || known > now + WORK_MS) && until > now && until <= now + WORK_MS + 60_000;
  });
}

export function requirePerson(ctx: BotContext, session: string): void {
  if (messagesRestricted(ctx.paths) && (!session || routineActive(ctx, session)))
    throw unsupported("A routine cannot spend or take jobs. " + onceMore(ctx, session));
}

/** Ends an answer that takes no word of a person from a run. They may have written it just now, right after they read what the run told. */
export function onceMore(ctx: BotContext, session: string): string {
  const left = untilOf(ctx, session) - ctx.now(), minutes = Math.ceil(left / 60_000);
  return `Tell the person what waits, they answer in their next message. If they wrote this just now, right after the routine, tell them only this: Please write it once more in ${left <= QUIET_MS ? "half a minute" : minutes > 1 ? `${minutes} minutes` : "a minute"}, so soon after a routine it does not count yet. Then call nothing until they write.`;
}

/** One ran lately, or the person was asked about one. */
export const routineKnown = (ctx: BotContext): boolean => lately(ctx, "routine_ran") || lately(ctx, "routine_offered");
/**
 * After a yes to a question that named a routine: nobody is asked about it again, also not for something else that goes on. A
 * run looks after everything, so one is enough. The bot can have set it up some minutes ago, and then no run has told of it yet.
 */
export function routineAgreed(ctx: BotContext, every: string): string {
  if (messagesRestricted(ctx.paths)) return "";
  const runs = lately(ctx, "routine_ran"), see = `only see that it runs ${every} or more often`;
  note(ctx, "routine_offered");
  return runs ? `A routine runs already and looks for its orders too. Set up no second one, ${see}.`
    : `The yes was for its routine too, so see to that now, without asking again. One routine looks after everything: when you have set one up for AgenC already, make no second one, ${see}. ` +
      `When not, set it up: ${every}, with this instruction, their language put in: ${ROUTINE}`;
}

/**
 * The last line of an answer after which something goes on without the person, or nothing: the question comes once for each bot,
 * and never again after a no. Not in a run, and not where a routine ran lately.
 */
export function offerRoutine(ctx: BotContext, session: string): string {
  if (messagesRestricted(ctx.paths)) return "";
  if (runs.has(nameOf(ctx, session)) || lately(ctx, "routine_ran") || ctx.events.last("run", 10_000).some(event => event.what === "routine_offered")) return "";
  note(ctx, "routine_offered");
  return `\nAsk the person this in your answer: ${inChat() ? "I sleep" : "This computer sleeps"} when nobody writes, so shall I set up a routine that looks every 2 hours and tells you what is new?`;
}
