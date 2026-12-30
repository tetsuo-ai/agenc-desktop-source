/**
 * The Market calls that send the agent's own words to other people: a message
 * in a job, a public question or a public reply about a service.
 *
 * No Market card comes for them, unlike for everything that moves money or
 * changes a service. So the chat asks the person, and shows the words. A call
 * whose words cannot be shown gets no yes.
 */
import { onlyVisible } from "../../shared/strangersWords.js";

/** What the two tools that can send words do without sending any. */
export const SENDS_NO_WORDS: Readonly<Record<string, readonly unknown[]>> = {
  market_job: ["status", "history", "refresh", "join", "retryMessages", "collect", "readDeliveryChunk", "acknowledgeDeliveryChunk"],
  market_inquiry: ["list", "select"],
};
/** What they do that sends words this app can read from the call. */
const SENDS_WORDS: Readonly<Record<string, readonly unknown[]>> = { market_job: ["send"], market_inquiry: ["ask", "reply"] };

/** Whether this Market tool can send words at all. */
export function canSendWords(tool: string): boolean {
  return Object.hasOwn(SENDS_NO_WORDS, tool);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

/** What the card of such a call says, for this one call. `cannotAllow`: the words are not to be had, so there is nothing to say yes to. */
export interface MarketWords { readonly onceOnly: true; readonly reason: string; readonly cannotAllow?: true }

export const WORDS_NOT_SHOWN: MarketWords = {
  onceOnly: true, reason: "AgenC cannot show what this call would send, so it cannot be allowed. Nothing is sent.", cannotAllow: true,
};

/**
 * What the person reads before such a call runs: who gets the words, and the words. Null for a call that sends none.
 * Terms go out only with a reply, where they are signed with it (marketInquiries.ts), and they are named as terms: a
 * buyer can hire on them.
 */
export function marketWordsOut(tool: string, input: unknown): MarketWords | null {
  const call = isRecord(input) ? input : {};
  if (!canSendWords(tool) || SENDS_NO_WORDS[tool]!.includes(call.action)) return null;
  const inJob = tool === "market_job";
  const text = inJob ? isRecord(call.message) ? call.message.body : null : call.text;
  const terms = call.action === "reply" && call.terms !== undefined ? call.terms : [];
  if (!SENDS_WORDS[tool]!.includes(call.action) || !isText(text) || !Array.isArray(terms) || !terms.every(isText)) return WORDS_NOT_SHOWN;
  const target = inJob ? call.jobId : call.listing;
  const parent = inJob && isRecord(call.message) ? call.message.parent : null;
  const question = call.action === "reply" ? call.question_id : parent ?? null;
  if (!isText(target) || ((call.action === "reply" || question !== null) && !isText(question))) return WORDS_NOT_SHOWN;
  const visibleId = (id: string) => onlyVisible(id) && !/\s/u.test(id);
  if (!visibleId(target) || (question !== null && !visibleId(question)) || !onlyVisible(text) || !terms.every(onlyVisible)) {
    return { onceOnly: true, cannotAllow: true, reason: "Remove hidden characters from the message, terms or destination and try again." };
  }
  return { onceOnly: true, reason: [
    inJob ? `Job ${target}` : `Listing ${target}`,
    ...(question ? [`Reply to ${inJob ? "message" : "question"} ${question}`] : []),
    inJob ? "Sends this message to the other side of the job:" : "Posts this where anyone can read it:",
    inJob ? text : text.trim(),
    ...(terms.length > 0 ? ["", "Terms a buyer can hire on:", ...terms.map((term, at) => `${at + 1}. ${term.trim()}`)] : []),
  ].join("\n") };
}

/** Match the fields Market sends, independent of JSON key order. Public inquiries trim text and terms. */
export function wordsKey(tool: string, input: unknown): string | undefined {
  const card = marketWordsOut(tool, input);
  if (!card || card.cannotAllow || !isRecord(input)) return;
  if (tool === "market_job" && isRecord(input.message)) {
    const { kind, id, parent, body } = input.message;
    return JSON.stringify([tool, input.jobId, kind, id, parent, body]);
  }
  return JSON.stringify([tool, input.action, input.listing, (input.text as string).trim(),
    ...(input.action === "reply" ? [input.question_id, (input.terms as string[] | undefined)?.map(t => t.trim()) ?? []] : [])]);
}
