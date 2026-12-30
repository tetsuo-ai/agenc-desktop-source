/** A yes counts for the figures that the person was told, in this conversation, and once. */
import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BotFailure, type Amount, type AskHandler, type BotContext, type Quote, type ToolCall } from "../contract.js";
import { sol, sumWords, usdc } from "../money.js";
import { openAsks, type AskFile } from "../store/asks.js";
import { askDesk } from "./asks.js";
import { DECIDE_MS, mostOf, openChat, SOON_MS } from "./chat.js";

describe("restricted payment in the original conversation", () => {
  let dir: string, now: number, figures: { fingerprint: string; costs: Amount[] }, sent: number, fails: Error[], slow: Promise<void> | null;
  let ask: string, book: AskFile, chat: ReturnType<typeof openChat>, notices: string[], reads: Promise<void> | null;
  const ctx = { now: () => now, paths: { home: "" }, events: { has: () => false, last: () => [], add: () => {} }, notices: { add: ({ text }: { text: string }) => notices.push(text) } } as unknown as BotContext, signal = new AbortController().signal;
  let delivery: Quote["lines"] = [];
  const wordsOf = (reply: {ok:boolean; text?:string}) => reply.text ?? "";
  const handler: AskHandler = {
    kind: "pay",
    quote: async () => { await reads; return { quoteId: `q-${Math.random()}`, expiresAt: now + 60_000, heading: "Hire", lines: delivery, total: sumWords(figures.costs), paidBy: "bot", ...figures } satisfies Quote; },
    async approve(_ctx, _ask, _quote, run) {
      await slow;
      const failed = fails.shift();
      if (failed) throw failed;
      await run("jobs.approve", {} as never);
      return { state: "done", outcome: "Ordered." };
    },
    decline: async () => ({ state: "declined", outcome: "Nothing was sent." }),
  };
  const says = (answer: "yes" | "no" | "show", session = "1111111111111111", more: Partial<ToolCall> = {}) => chat.answer(ctx, { ask, answer }, { session, call: "", signal, ...more });
  beforeEach(async () => {
    delivery = [];
    dir = mkdtempSync(join(tmpdir(), "bot-yes-"));
    ctx.paths.home = dir;
    mkdirSync(join(dir,"messages"),{mode:0o700});
    writeFileSync(join(dir,"messages","restricted"),"1",{mode:0o600});
    [now, figures, sent, fails, slow, notices, reads] = [Date.now(), { fingerprint: "a", costs: [usdc(1_000_000n), sol(5_000n)] }, 0, [], null, [], null];
    book = openAsks(join(dir, "asks.json"), () => {}, () => now);
    const desk = askDesk([{ name: "m", tools: [], asks: [handler as never] }], book, async () => async () => { sent++; return {} as never; });
    let lane: Promise<unknown> = Promise.resolve();
    chat = openChat({ desk, now: () => now, secret: async () => "", alone: work => { const next = lane.then(work, work); lane = next.catch(() => {}); return next; } });
    ask = book.open({ kind: "pay", subject: "s", title: "Hire", reason: "", by: "1111111111111111", data: null }).id;
    await says("show");
    now += SOON_MS + 1;
  });
  afterEach(() => rmSync(dir, { recursive:true, force:true }));
  it("uses a separate priced question, keeps the wallet silent until the foreground reply, then charges exactly once", async () => {
    const reply = await says("show");
    expect(wordsOf(reply)).toContain("This chat reads messages from other agents.");
    expect(wordsOf(reply)).toContain("USDC");
    expect(wordsOf(reply)).toContain("SOL");
    expect(sent).toBe(0);
    await Promise.all([says("yes"), says("yes")]);
    expect(sent).toBe(1);
  });
  it("does not accept an unrelated reply, another amount or a card-only response in words", async () => {
    await says("yes","2222222222222222");
    expect(sent).toBe(0);
    await says("yes","1111111111111111",{ cards:"tapped" });
    expect(sent).toBe(0);
    now += SOON_MS + 5;
    figures.costs = [usdc(2_000_000n), sol(5_000n)];
    await says("yes");
    expect(sent).toBe(0);
  });
  it("waits again after a premature yes", async () => {
    await expect(says("yes","1111111111111111",{told:10})).rejects.toThrow(/sooner/);
    await expect(says("yes")).rejects.toThrow(/sooner/);
    expect(sent).toBe(0);
  });
  it("a routine cannot authorize the approved figures", async () => {
    vi.spyOn(ctx.events,"last").mockReturnValueOnce([{what:"routine_goes",key:"routine_goes:1111111111111111:"+Math.ceil((now+60000)/60000)}] as never);
    await expect(says("yes")).rejects.toThrow(/routine/);
    expect(sent).toBe(0);
  });
});
