/** From an ask to what became of it. The passphrase secret passes through once and is not kept. */
import { WalletClientError } from "../../../../vendor/agenc-wallet/socket-client.js";
import { BotFailure, NoAnswer, type Ask, type AskEnd, type AskHandler, type BotContext, type BotModule, type OwnerRun, type Quote } from "../contract.js";
import type { AskFile } from "../store/asks.js";
import { answerOf } from "../answers.js";
import { messagesRestricted } from "../money-policy.js";
import { approvedRun, checkDecision, questionId, requireSupported, restrictedQuote, type Decision } from "./money.js";
import { plain, quoted } from "../words.js";

/** Checks the secret first. A wrong one throws before anything is asked of a module. */
export type RunAsOwner = (secret: string) => Promise<OwnerRun>;

/** The wallet service refused before it signed anything. Any other error leaves open whether a send went out. */
export function nothingSent(error: unknown): boolean {
  if (error instanceof BotFailure) return !["unknown_outcome", "offline", "busy", "starting"].includes(error.error);
  return error instanceof WalletClientError &&
    ["NOT_ALLOWED", "BAD_REQUEST", "NOT_ENOUGH_MONEY", "PRICE_CHANGED", "NOT_FOUND", "APPROVAL_REQUIRED", "NEEDS_APPROVAL"].includes(error.code);
}
/** Another job in hand is "busy" too, and it stays for hours. That one is said at once. */
const passes = (error: unknown) => error instanceof NoAnswer || (error instanceof WalletClientError && ["NETWORK", "BUSY", "INTERNAL"].includes(error.code));
export interface Shown { ask: Ask; quote: Quote | null; changed: boolean }
/** The longest line the owner types to somebody else. */
const MAX_WORDS = 300;
/**
 * A busy connection refuses a read at once and takes the same one a little later. Nobody should have to say yes again for
 * that, so the figures and a yes wait this long for a free moment, as long as nothing was sent.
 */
const PATIENCE = { figures: 40_000, yes: 60_000, again: 4_000 };

export function askDesk(modules: readonly BotModule[], book: AskFile, runAs: RunAsOwner, patience = PATIENCE) {
  const handlers = new Map(modules.flatMap(module => (module.asks ?? []) as unknown as AskHandler[]).map(handler => [handler.kind, handler]));
  /** The quote the screen showed last, per ask. A restart or a sleep forgets it: then it is made again. */
  const shown = new Map<string, Quote>();
  /** A replaced ask the screen still knows, and the ask it was shown in its stead. */
  const shownFor = new Map<string, string>();
  /** Requests whose answer is being carried out here and now. How they end is said by that, and by nobody else meanwhile. */
  const inHand = new Set<string>();
  /** The last wish counts: the open ask that took the place of a replaced one. */
  function current(id: string): string {
    // After a sleep the next look at all of them can be a while away. A request whose time is over is not shown and not answered until then.
    book.expire();
    const ask = book.get(id);
    return (ask?.state === "replaced" ? book.list("open").filter(other => other.subject === ask.subject).at(-1)?.id : undefined) ?? id;
  }
  const of = (id: string) => {
    const ask = book.get(id);
    if (!ask) throw new BotFailure("gone", "That request is gone.");
    const handler = handlers.get(ask.kind);
    if (!handler) throw new BotFailure("failed", "This version of AgenC cannot answer that request.");
    return { ask, handler };
  };
  async function whenFree<T>(ms: number, step: () => Promise<T>, untouched = () => true): Promise<T> {
    for (const until = performance.now() + ms;;) {
      try { return await step(); }
      catch (error) {
        if (!passes(error) || !untouched() || performance.now() + patience.again > until) throw error;
      }
      await new Promise(resolve => setTimeout(resolve, patience.again));
    }
  }
  function end(id: string, result: AskEnd): Ask {
    // Other ways out are for after a no only.
    const ended = book.patch(id, { state: result.state, outcome: result.outcome, next: result.next, ...(result.state !== "declined" && { instead: undefined }) });
    // The same thing is decided now, so nothing is left to choose after a no that came before.
    if (result.state === "done")
      for (const other of book.list("declined")) if (other.subject === ended.subject && other.instead) book.patch(other.id, { instead: undefined });
    return ended;
  }

  async function quote(ctx: BotContext, asked: string): Promise<Shown> {
    const id = current(asked);
    const { ask, handler } = of(id);
    if (ask.state !== "open") return { ask, quote: null, changed: false };
    const restricted = messagesRestricted(ctx.paths);
    if (restricted) requireSupported(ask.kind);
    let fresh = await whenFree(patience.figures, () => handler.quote(ctx, ask), () => book.get(id)?.state === "open");
    // It was answered, or another one took its place, while the figures were read.
    if (book.get(id)?.state !== "open") return quote(ctx, asked);
    if ("gone" in fresh) return { ask: end(id, { state: "gone", outcome: fresh.gone }), quote: null, changed: false };
    if (!restricted && messagesRestricted(ctx.paths)) return quote(ctx, asked);
    if (restricted) {
      fresh = restrictedQuote(ask.kind, fresh);
      fresh.question = questionId(ask, fresh);
    }
    const before = ask.fingerprint;
    shown.set(id, fresh);
    if (id !== asked) shownFor.set(asked, id);
    return { ask: book.patch(id, { quoteId: fresh.quoteId, fingerprint: fresh.fingerprint, instead: fresh.instead }), quote: fresh,
      changed: id !== asked || (before !== null && before !== fresh.fingerprint) };
  }

  return {
    book,
    quote,
    /** Everything shown before a sleep or a restart of the wallet service is void. */
    forget: () => { shown.clear(); shownFor.clear(); },
    /** A yes is for the quote that was on the screen. When another ask took its place, that one is shown and nothing is sent. */
    async approve(ctx: BotContext, asked: string, quoteId: string, secret: string, decision: Decision = "automatic"): Promise<Shown> {
      const id = current(asked);
      const { ask, handler } = of(id);
      if (ask.state !== "open") return { ask, quote: null, changed: false };
      const seen = shown.get(id);
      const again = async (): Promise<Shown> => ({ ...await quote(ctx, id), changed: true });
      if (!seen || seen.quoteId !== quoteId || seen.expiresAt <= ctx.now()) return again();
      if (messagesRestricted(ctx.paths)) {
        if (!seen.messages || decision !== "automatic" && "screen" in decision && decision.screen !== seen.question) return again();
        checkDecision(ctx, ask, seen, decision);
      }
      const run = await runAs(secret);
      // A no, another wish or the end of its time can have come while the passphrase was checked.
      if (book.get(id)?.state !== "open" || inHand.has(id)) return again();
      if (messagesRestricted(ctx.paths) && (shown.get(id) !== seen || !seen.messages)) return again();
      shown.delete(id);
      inHand.add(id);
      let sent = false;
      try {
        // Written before anything can be sent: after a crash this ask is looked up, not answered again.
        book.patch(id, { state: "approved" });
        const result = await whenFree(patience.yes, () => {
          // The computer slept, or the wait took too long. The yes was for figures that count no more.
          if (seen.expiresAt <= ctx.now()) throw new BotFailure("expired", "These figures ran out. Nothing was sent.", "now");
          return handler.approve(ctx, ask, seen, approvedRun(ctx, ask, seen, decision, run, () => { sent = true; }));
        }, () => !sent);
        return { ask: end(id, result), quote: null, changed: false };
      } catch (error) {
        const { error: word, message } = answerOf(error);
        if (sent && !nothingSent(error))
          return { ask: end(id, { state: "unknown", outcome: "AgenC is finding out whether this went through. It is not sent again." }), quote: null, changed: false };
        if (word === "gone" || word === "taken") return { ask: end(id, { state: "gone", outcome: message }), quote: null, changed: false };
        if (sent && word === "failed") return { ask: end(id, { state: "failed", outcome: `${message} Nothing was sent.` }), quote: null, changed: false };
        // The figures moved, or the money is short: open again, with fresh figures or with the reason.
        book.patch(id, { state: "open" });
        if (word === "changed" || word === "expired") return again();
        throw error;
      } finally { inHand.delete(id); }
    },
    async decline(ctx: BotContext, asked: string): Promise<Ask> {
      // A no has no quote with it. It is for the new question only once that was on the screen.
      const id = shownFor.get(asked) === current(asked) ? current(asked) : asked;
      const { ask, handler } = of(id);
      if (ask.state !== "open") return ask;
      shown.delete(id);
      inHand.add(id);
      try { return end(id, await handler.decline(ctx, ask)); } finally { inHand.delete(id); }
    },
    /** After a no: the owner chose another way out. It becomes a request of its own, nothing is sent here. */
    async instead(ctx: BotContext, id: string, choice: string, words: string): Promise<Ask> {
      const { ask, handler } = of(id);
      const way = ask.instead?.find(row => row.choice === choice);
      if (!way || !handler.instead || ask.state !== "declined" || ask.until <= ctx.now()) throw new BotFailure("gone", "That is not possible any more.");
      return handler.instead(ctx, ask, choice, way.question === undefined ? "" : plain(words, MAX_WORDS));
    },
    /** After a restart, and while anything is unknown. */
    async settle(ctx: BotContext): Promise<void> {
      for (const ask of [...book.list("unknown"), ...book.list("approved")]) {
        if (inHand.has(ask.id)) continue;
        const result = await handlers.get(ask.kind)?.settle?.(ctx, ask);
        if (book.get(ask.id)?.state !== ask.state) continue;
        if (result) end(ask.id, result);
        else if (ask.state === "approved") book.patch(ask.id, { state: "unknown" });
      }
    },
    /** What the chat hears once about an answered ask. `next` is for the person at the screen, so it is left out here. */
    said(ask: Ask): string | null {
      const words: Partial<Record<Ask["state"], string>> = { done: "You said yes", declined: "You said no", expired: "You did not answer in time",
        gone: "No longer possible", failed: "You said yes, but it did not go through" };
      // The time to decide about a delivery is over: what follows from that is said with the order (buy/desk.ts).
      if (ask.state === "expired" && ["pay", "changes", "turn_down"].includes(ask.kind)) return null;
      return words[ask.state] ? `${words[ask.state]}: ${quoted(ask.title, 60)}. ${ask.outcome ?? ""}`.trim() : null;
    },
  };
}
