import { describe, expect, it } from "vitest";
import { runListingInquiry } from "./marketInquiries.js";
import { marketWordsOut, WORDS_NOT_SHOWN } from "./marketWordsOut.js";

/** What Market signs for a call, from a listing with one open question. */
async function signed(input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const later = Date.now() + 60_000;
  const posted: Record<string, unknown>[] = [];
  const view = { identity: { listing, provider: "provider" }, heartbeat: { message: { inquiries: true, expires: later } },
    threads: [{ question: { signature: "q1", message: { buyer: "buyer", expires: later } } }] };
  await runListingInquiry(input as never, { read: async () => view as never,
    agentAddress: async () => input.action === "reply" ? "provider" : "buyer", post: async message => { posted.push(message as never); } });
  return posted[0]!;
}

const listing = "L";

describe("the words of a public question or reply on its card", () => {
  it("are the ones Market signs: terms only with a reply, and named as terms", async () => {
    const terms = ["Two rounds of changes", "Files as PDF"];
    const asked = { action: "ask", listing, text: "When?", terms };
    expect(await signed(asked)).toMatchObject({ kind: "question", question: "When?" });
    expect(await signed(asked)).not.toHaveProperty("terms");
    expect(marketWordsOut("market_inquiry", asked)).toEqual({ onceOnly: true, reason: "Listing L\nPosts this where anyone can read it:\nWhen?" });
    const replied = { action: "reply", listing, question_id: "q1", text: "Tomorrow.", terms };
    expect(await signed(replied)).toMatchObject({ kind: "reply", reply: "Tomorrow.", terms });
    expect(marketWordsOut("market_inquiry", replied)).toEqual({ onceOnly: true, reason:
      "Listing L\nReply to question q1\nPosts this where anyone can read it:\nTomorrow.\n\nTerms a buyer can hire on:\n1. Two rounds of changes\n2. Files as PDF" });
    // A reply without terms names none.
    for (const none of [{}, { terms: [] }]) {
      const plain = { ...replied, terms: undefined, ...none };
      expect((await signed(plain)).terms).toEqual([]);
      expect(marketWordsOut("market_inquiry", plain)).toEqual({ onceOnly: true, reason: "Listing L\nReply to question q1\nPosts this where anyone can read it:\nTomorrow." });
    }
  });

  it("get no yes when a term cannot be shown", () => {
    for (const terms of ["Two rounds", ["Two rounds", 3], ["Two rounds", " "], null]) {
      expect(marketWordsOut("market_inquiry", { action: "reply", listing, question_id: "q1", text: "Tomorrow.", terms })).toEqual(WORDS_NOT_SHOWN);
    }
    // They say nothing on a question, so they stop none.
    expect(marketWordsOut("market_inquiry", { action: "ask", listing, text: "When?", terms: [3] })).toEqual({ onceOnly: true, reason: "Listing L\nPosts this where anyone can read it:\nWhen?" });
  });
});
