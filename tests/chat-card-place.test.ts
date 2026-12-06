/**
 * Real test 5, tester B bug 4: each new turn drew all of a chat's earlier Market cards again under the newest
 * message, and after a relaunch the chat showed none. A card stays after the turn that asked for it, and after
 * a relaunch the chat's past cards read as plain lines with how they ended, never as buttons.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ApprovalView } from "../src/vendor/agenc-wallet/types.js";
import type { MarketOfferAsk } from "../src/shared/market.js";
import type { TranscriptItem } from "../src/renderer/src/store.js";
import { Transcript } from "../src/renderer/src/components/Transcript.js";
import { ChatMarketCards, MarketChatCardsContext, type MarketChatCards } from "../src/renderer/src/components/market/ChatMarketCard.js";
import { chatCardRecords, noteChatCardOutcome, resetChatCardRecordsForTest } from "../src/renderer/src/components/market/chatCardRecords.js";

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return { get length() { return data.size; }, clear: () => data.clear(), getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null, removeItem: (key) => { data.delete(key); },
    setItem: (key, value) => { data.set(key, String(value)); } };
}

const usd = (amount: string, lamports: string) => ({ lamports, usdCents: Number(amount) * 100, quotedUsd: amount });
const post = (id: string, request: string): ApprovalView => ({
  id, jobId: `job_${id}`, agentId: "a1", agentName: "Claude Code", kind: "post", request, service: null,
  price: usd("0.1", "1000000"), deposits: usd("0", "0"), fees: usd("0.001", "10000"), fromMain: usd("0.101", "1010000"),
  createdAt: Date.now(), expiresAt: Date.now() + 600_000, terms: { reviewWindowSecs: 86_400 },
} as unknown as ApprovalView);
const offer = (id: string): MarketOfferAsk => ({
  id, kind: "new", agentId: "a1", agentName: "Claude Code", name: "Sea haiku", description: "One haiku about the sea.",
  priceCents: 20, createdAt: Date.now(), funding: null, quote: null, note: null, chatSessionId: "chat-1",
} as unknown as MarketOfferAsk);

const u1: TranscriptItem = { kind: "user", id: "u1", text: "Offer a sea haiku service at 20 cents.", delivery: "committed" };
const a1: TranscriptItem = { kind: "assistant", id: "a1", text: "The card is in this chat." } as TranscriptItem;
const r1: TranscriptItem = { kind: "turn-result", id: "r1", ok: true, text: "", turnId: "t1", stopReason: "completed" };
const u2: TranscriptItem = { kind: "user", id: "u2", text: "Post a request for a bakery slogan at 10 cents.", delivery: "committed" };
const a2: TranscriptItem = { kind: "assistant", id: "a2", text: "Its card is in this chat." } as TranscriptItem;
const r2: TranscriptItem = { kind: "turn-result", id: "r2", ok: true, text: "", turnId: "t2", stopReason: "completed" };

function render(items: readonly TranscriptItem[], cards: Partial<MarketChatCards>): string {
  const value: MarketChatCards = { approvals: [], offerAsks: [], workAsks: [], workerSetup: [], chats: {},
    decide: async () => {}, decideOffer: async () => {}, openMarket: () => {}, ...cards };
  const userIds = items.filter((item) => item.kind === "user").map((item) => item.id);
  return renderToStaticMarkup(createElement(MarketChatCardsContext.Provider, { value }, createElement(Transcript, {
    items, streaming: false, timeline: true,
    marketCards: createElement(ChatMarketCards, { sessionId: "chat-1" }),
    marketCardsAt: (at: string | null, last: boolean) => createElement(ChatMarketCards, { key: `cards-${at ?? ""}`, sessionId: "chat-1", at, last, userIds }),
  })));
}

beforeEach(() => { vi.stubGlobal("localStorage", memoryStorage()); resetChatCardRecordsForTest(); });
afterEach(() => { vi.unstubAllGlobals(); resetChatCardRecordsForTest(); });

describe("a chat's Market cards stay where they were asked", () => {
  it("keeps the first turn's card under the first turn when a second turn asks for another", () => {
    const haiku = offer("offer_1");
    // Turn 1 asks for the offer: the card shows under it.
    expect(render([u1, a1, r1], { offerAsks: [haiku] })).toContain("data-chat-market-card=\"offer_1\"");
    // Turn 2 asks for a post: the offer card stays before turn 2's message, the post card comes after it.
    const bakery = post("ap_2", "One short slogan for a bakery.");
    const html = render([u1, a1, r1, u2, a2, r2], { offerAsks: [haiku], approvals: [bakery], chats: { ap_2: "chat-1" } });
    const offerAt = html.indexOf("data-chat-market-card=\"offer_1\"");
    const secondTurn = html.indexOf("Post a request for a bakery slogan");
    const postAt = html.indexOf("data-chat-market-card=\"ap_2\"");
    expect(offerAt).toBeGreaterThan(-1);
    expect(postAt).toBeGreaterThan(-1);
    expect(offerAt).toBeLessThan(secondTurn);
    expect(postAt).toBeGreaterThan(secondTurn);
    // Each card is drawn once.
    expect(html.split("data-chat-market-card=\"offer_1\"").length).toBe(2);
    expect(html.split("data-chat-market-card=\"ap_2\"").length).toBe(2);
  });

  it("after a relaunch shows the chat's past cards as lines with how they ended, never as buttons", () => {
    const haiku = offer("offer_1");
    const bakery = post("ap_2", "One short slogan for a bakery.");
    render([u1, a1, r1], { offerAsks: [haiku] });
    render([u1, a1, r1, u2, a2, r2], { offerAsks: [haiku], approvals: [bakery], chats: { ap_2: "chat-1" } });
    noteChatCardOutcome("offer_1", "live", "Live. Anyone can hire it now.");
    noteChatCardOutcome("ap_2", "declined", "You said no. Nothing was paid.");
    // Relaunch: the queue is empty (Practice reset), the app read its records again.
    resetChatCardRecordsForTest();
    const html = render([u1, a1, r1, u2, a2, r2], {});
    expect(html).toContain("Claude Code asked to offer Sea haiku at $0.20. Live. Anyone can hire it now.");
    expect(html).toContain("Claude Code asked to post a request for $0.10: One short slogan for a bakery. You said no. Nothing was paid.");
    expect(html).not.toContain("<button type=\"button\" class=\"market-button");
    expect(html.indexOf("asked to offer Sea haiku")).toBeLessThan(html.indexOf("Post a request for a bakery slogan"));
    expect(html.indexOf("asked to post a request")).toBeGreaterThan(html.indexOf("Post a request for a bakery slogan"));
  });

  it("after a relaunch two posts of the same price read apart: each record says what was asked and its amount (rt14-b)", () => {
    const sea = post("ap_1", "One short sentence about the sea.");
    const bakery = post("ap_2", "One short slogan for a bakery.");
    render([u1, a1, r1], { approvals: [sea], chats: { ap_1: "chat-1" } });
    render([u1, a1, r1, u2, a2, r2], { approvals: [sea, bakery], chats: { ap_1: "chat-1", ap_2: "chat-1" } });
    noteChatCardOutcome("ap_1", "answered", "Posted. Anyone can take it now.");
    noteChatCardOutcome("ap_2", "answered", "Posted. Anyone can take it now.");
    resetChatCardRecordsForTest();
    const html = render([u1, a1, r1, u2, a2, r2], {});
    expect(html).toContain("Claude Code asked to post a request for $0.10: One short sentence about the sea. Posted. Anyone can take it now.");
    expect(html).toContain("Claude Code asked to post a request for $0.10: One short slogan for a bakery. Posted. Anyone can take it now.");
  });

  it("keeps a long request short in its record", () => {
    const long = post("ap_1", "Write one very short sentence about the sea at night, with the moon and the waves in it, please.");
    render([u1, a1, r1], { approvals: [long], chats: { ap_1: "chat-1" } });
    expect(chatCardRecords("chat-1")[0]?.title).toBe("Claude Code asked to post a request for $0.10: Write one very short sentence about the sea at night, with the...");
  });

  it("keeps each record under its own turn when the relaunched chat names its messages message-<id> (real test 6 B 1)", () => {
    const haiku = offer("offer_1");
    const bakery = post("ap_2", "One short slogan for a bakery.");
    // Live, Desktop's own copy of each sent message is user-<id>.
    const live1 = { ...u1, id: "user-c1" } as TranscriptItem;
    const live2 = { ...u2, id: "user-c2" } as TranscriptItem;
    render([live1, a1, r1], { offerAsks: [haiku] });
    render([live1, a1, r1, live2, a2, r2], { offerAsks: [haiku], approvals: [bakery], chats: { ap_2: "chat-1" } });
    noteChatCardOutcome("offer_1", "live", "Live. Anyone can hire it now.");
    noteChatCardOutcome("ap_2", "declined", "You said no. Nothing was paid.");
    resetChatCardRecordsForTest();
    // After a relaunch Core reads the same messages back as message-<id>.
    const read1 = { ...u1, id: "message-c1" } as TranscriptItem;
    const read2 = { ...u2, id: "message-c2" } as TranscriptItem;
    const u3 = { kind: "user", id: "message-c3", text: "Reply with the single word: done", delivery: "committed" } as TranscriptItem;
    const html = render([read1, a1, r1, read2, a2, r2, u3], {});
    const secondTurn = html.indexOf("Post a request for a bakery slogan");
    const thirdTurn = html.indexOf("Reply with the single word: done");
    expect(html.indexOf("asked to offer Sea haiku")).toBeLessThan(secondTurn);
    expect(html.indexOf("asked to post a request")).toBeGreaterThan(secondTurn);
    expect(html.indexOf("asked to post a request")).toBeLessThan(thirdTurn);
  });

  it("reads a card that was never answered as lapsed once its time ran out", () => {
    const old = { ...post("ap_3", "A slogan."), expiresAt: Date.now() - 1 } as ApprovalView;
    render([u1, a1, r1], { approvals: [old], chats: { ap_3: "chat-1" } });
    resetChatCardRecordsForTest();
    expect(chatCardRecords("chat-1")[0]?.outcome).toBe("waiting");
    expect(render([u1, a1, r1], {})).toContain("It lapsed with no answer. Nothing was sent.");
  });
});
