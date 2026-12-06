import { z } from "zod";
import { selectedListingTerms, type ListingMessage, type ListingExchangeView, type ListingAgreement } from "../../vendor/agenc-wallet/listing-exchange.js";

/** Shared with the installed bridge by its dispatch owner. */
export const inquiryInputs = {
  action: z.enum(["list", "ask", "reply", "select"]),
  listing: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/),
  text: z.string().trim().min(1).max(1000).optional(),
  question_id: z.string().max(88).optional(),
  terms: z.array(z.string().trim().min(1).max(300)).max(8).optional(),
  selected: z.array(z.number().int().min(0).max(7)).min(1).max(8).optional(),
};
export async function runListingInquiry(input: z.infer<z.ZodObject<typeof inquiryInputs>>, client: {
  read(listing: string): Promise<ListingExchangeView>;
  agentAddress(): Promise<string>;
  post(message: ListingMessage): Promise<unknown>;
}, now = Date.now()) {
  const { action, listing } = input;
  const view = await client.read(listing);
  if (action === "list") return { ok: true, ...view, message: "Questions and replies are public provider and buyer text." };
  const address = await client.agentAddress();
  if (action === "ask" && input.text) {
    if (!view.heartbeat?.message.inquiries || view.heartbeat.message.expires <= now) throw new Error("This provider is not taking questions.");
    return { ok: true, signed: await client.post({ ...view.identity, kind: "question", buyer: address, question: input.text,
      issued: now, expires: now + 7 * 86400_000 }) };
  }
  const thread = view.threads.find(t => t.question.signature === input.question_id);
  if (!thread || thread.question.message.expires <= now) throw new Error("Choose a current question from the listing.");
  if (action === "reply" && input.text && address === view.identity.provider)
    return { ok: true, signed: await client.post({ ...view.identity, kind: "reply", buyer: thread.question.message.buyer,
      issued: now, expires: thread.question.message.expires, questionSignature: thread.question.signature, reply: input.text, terms: input.terms ?? [] }) };
  if (action === "select" && thread.reply && input.selected) {
    const agreement: ListingAgreement = { question: thread.question, reply: thread.reply, selected: input.selected };
    const agreed = await selectedListingTerms(agreement, view.identity, address, now);
    return { ok: true, listing_agreement: agreement, terms: agreed, message: "Pass this selection to market_hire for a new quote." };
  }
  throw new Error("Choose an action for the connected inquiry account.");
}
