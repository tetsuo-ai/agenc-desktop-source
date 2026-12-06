/**
 * rt14-c bug 4: a Claude Code chat's hire card came while Home was open and was approved in Market's Waiting for
 * you. The chat then had no card and no "Approved in Market. $1.86 moved." line, only an empty card slot after the
 * answer: a chat learned of its cards only while it was on screen. A card answered in Market keeps its place in the
 * chat, above the turn's answer, with that line.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ApprovalView } from "../src/vendor/agenc-wallet/types.js";
import type { WireChatTurn } from "../src/shared/chatTurn.js";
import { Transcript } from "../src/renderer/src/components/Transcript.js";
import { timelineStepTitle } from "../src/renderer/src/components/TimelineWork.js";
import { outsideTurnView } from "../src/renderer/src/outsideTurns.js";
import { ChatMarketCards, MarketChatCardsContext, keepChatCards, resetKeptChatCardsForTest, type MarketChatCards } from "../src/renderer/src/components/market/ChatMarketCard.js";
import { chatCardRecords, noteMarketAnswer, resetChatCardRecordsForTest } from "../src/renderer/src/components/market/chatCardRecords.js";

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return { get length() { return data.size; }, clear: () => data.clear(), getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null, removeItem: (key) => { data.delete(key); },
    setItem: (key, value) => { data.set(key, String(value)); } };
}

const usd = (amount: string, lamports: string) => ({ lamports, usdCents: Math.round(Number(amount) * 100), quotedUsd: amount });
const hire: ApprovalView = {
  id: "ap_h1", jobId: "job_h1", agentId: "cc", agentName: "Claude Code", kind: "hire", request: "One haiku about a lighthouse.",
  service: { id: "svc_1", name: "Sea haiku" }, price: usd("0.2", "2000000"), deposits: usd("1.66", "16600000"), fees: usd("0.26", "2600000"),
  fromMain: usd("1.86", "18600000"), total: usd("1.86", "18600000"), createdAt: Date.now(), expiresAt: Date.now() + 600_000, terms: { reviewWindowSecs: 86_400 },
} as unknown as ApprovalView;

function cardsValue(cards: Partial<MarketChatCards>): MarketChatCards {
  return { approvals: [], offerAsks: [], workAsks: [], workerSetup: [], chats: {},
    decide: async () => {}, decideOffer: async () => {}, openMarket: () => {}, ...cards };
}

const head = { id: "t1", source: "outside" as const, agent: { kind: "claude-code" }, startedAt: 1, usage: { mark: "missing" as const } };
const user = { type: "message" as const, id: "user-c1", role: "user" as const, text: "Hire the Sea haiku service on the Market for one haiku about a lighthouse.", final: true };
const step = { type: "step" as const, id: "s1", kind: "market" as const, tool: "mcp__agenc_market__market_hire", state: "done", input: { request: "One haiku." }, output: "waiting" };
const reply = { type: "message" as const, id: "a1", role: "agent" as const, text: "The hire card is waiting for your yes in Market.", final: true };
const turn = { ...head, endedAt: 9, end: { state: "done" }, parts: [user, step, reply] } as unknown as WireChatTurn;

function draw(cards: Partial<MarketChatCards>): string {
  const view = outsideTurnView([turn], false, timelineStepTitle);
  const userIds = view.items.filter((item) => item.kind === "user").map((item) => item.id);
  return renderToStaticMarkup(createElement(MarketChatCardsContext.Provider, { value: cardsValue(cards) },
    createElement(Transcript, { items: view.items, streaming: false, sessionKey: "oa-1", timeline: true, timelineTurns: view.turns,
      marketCardsAt: (at: string | null, last: boolean) => createElement(ChatMarketCards, { key: `cards-${at ?? ""}`, sessionId: "oa-1", at, last, userIds }) })));
}

beforeEach(() => { vi.stubGlobal("localStorage", memoryStorage()); resetChatCardRecordsForTest(); resetKeptChatCardsForTest(); });
afterEach(() => { vi.unstubAllGlobals(); resetChatCardRecordsForTest(); resetKeptChatCardsForTest(); });

describe("a card answered in Market while its chat was not on screen", () => {
  it("keeps its place in the chat, above the answer, with what Market did", () => {
    // The card waits while Home is open: the chat is not drawn, Desktop keeps the card for it.
    keepChatCards(cardsValue({ approvals: [hire], chats: { ap_h1: "oa-1" } }));
    // Approved in Market's Waiting for you: it leaves the queue.
    noteMarketAnswer("ap_h1", true);
    keepChatCards(cardsValue({}));
    const html = draw({});
    const line = html.indexOf("Sea haiku: Approved in Market. $1.86 moved.");
    expect(line).toBeGreaterThan(-1);
    expect(line).toBeGreaterThan(html.indexOf("Hire the Sea haiku service"));
    expect(line).toBeLessThan(html.indexOf("The hire card is waiting for your yes"));
    expect(html.split("data-chat-market-card=\"ap_h1\"").length).toBe(2);
    expect(chatCardRecords("oa-1").map((record) => record.id)).toEqual(["ap_h1"]);
  });

  it("does not put another chat's card in this chat", () => {
    keepChatCards(cardsValue({ approvals: [hire], chats: { ap_h1: "oa-2" } }));
    noteMarketAnswer("ap_h1", true);
    expect(draw({})).not.toContain("data-chat-market-card=\"ap_h1\"");
  });
});
