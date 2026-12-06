/**
 * Where an agent tells the person to answer: the card in this chat. The
 * vendored wallet's tool text still says "in the Market panel" (rt5 item 5:
 * agents repeated it while the card sat in their own chat), so Desktop words
 * every description, instruction and answer it passes on with the card in
 * this chat, and Market as the other place the person can answer it.
 */

/** The wallet's sentences, each with what Desktop says instead. */
const WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/waits for their approval in the Market panel\./g, "waits for their approval on its card in this chat (also in Market)."],
  [/this waits for them to approve it in the Market panel\./g, "this waits for them to approve it on its card in this chat (also in Market)."],
  // A hire's or a request's start, said so it stays true once the person answers (rt14-a bug 2, rt14-b, rt14-c bug 1):
  // a chat's call returns before they do, and no turn of the agent's follows to "check after they answer".
  [/^Waiting for the user to approve (.+?) in the Market panel\. Nothing has been spent\. Call market_status with this job_id after they answer\.$/,
    "Asked the user to approve $1, on its card in this chat (also in Market). The card shows what happens when they answer; nothing is spent before their yes. If they ask later, market_status with this job_id says what became of it."],
  [/ in the Market panel\. Nothing has been spent\./g, " on its card in this chat (also in Market). Nothing has been spent."],
  // "and wait" made agents say the card waits, and promise a later check (rt14-a bug 2).
  [/Say so plainly and wait; never ask/g, "Say plainly what you asked for and that its card in this chat shows what happens; never ask"],
  [/The user can open these files in the Market panel\./g, "The user can open these files in Market."],
  // Anything the wallet adds later that still names the panel.
  [/ in the Market panel\b/g, " on its card in this chat (also in Market)"],
  [/the Market panel/g, "Market"],
];

/** One text, said with the card in this chat. */
export function inChatCardWords(text: string): string {
  let said = text;
  for (const [from, to] of WORDS) said = said.replace(from, to);
  return said;
}

/**
 * A job that needs the person's yes, as a hire's or a request's answer gives it: its status words said so
 * they stay true once they answer (rt14 run on this PC: Claude Code read "Waiting for your approval" and
 * told the person "it is not live yet. It is waiting for your approval" under the card's "Posted.").
 */
export const ASKED_JOB_WORDS = "The user was asked for their yes on its card in this chat; the card shows what happens.";

function askedJobWords<T>(value: T): T {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  const job = (value as { job?: unknown }).job;
  if (job === null || typeof job !== "object" || (job as { status?: unknown }).status !== "needs_approval" || typeof (job as { status_text?: unknown }).status_text !== "string") return value;
  return { ...value, job: { ...job, status_text: ASKED_JOB_WORDS } } as T;
}

/** A wallet tool's answer, its words said the same way (message and every note inside it). Nothing else changes. */
export function inChatCardAnswer<T>(value: T): T {
  return askedJobWords(inChatCardValue(value));
}

function inChatCardValue<T>(value: T): T {
  if (typeof value === "string") return inChatCardWords(value) as T;
  if (Array.isArray(value)) {
    let changed = false;
    const items = value.map(item => { const said = inChatCardValue(item); if (said !== item) changed = true; return said; });
    return (changed ? items : value) as T;
  }
  if (value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const said = inChatCardValue(item);
      if (said !== item) changed = true;
      out[key] = said;
    }
    return (changed ? out : value) as T;
  }
  return value;
}
