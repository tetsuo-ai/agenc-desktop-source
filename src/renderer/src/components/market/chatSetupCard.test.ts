import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { WorkerSetupCard } from "../../../../shared/market.js";
import { ChatMarketCards, MarketChatCardsContext, chatCardIds, workerSetupChatId, type MarketChatCards } from "./ChatMarketCard.js";
import { WorkerSetup } from "./WorkerSetup.js";
import { MarketApprovalToast } from "./MarketApprovalToast.js";

/**
 * Real test 3 bug 4: a Claude Code chat's worker setup card was only the
 * top-right card, never in its chat. It is drawn in the chat that asked, and
 * from another screen it is a notice that opens that chat.
 */
const setup = { agentId: "agent_cc", name: "Claude Code", recipient: "R", network: "devnet",
  room: {}, funding: { quoteId: "fund_1" } } as unknown as WorkerSetupCard;
const cards: MarketChatCards = {
  approvals: [], offerAsks: [], workAsks: [], workerSetup: [setup],
  chats: { [workerSetupChatId("agent_cc")]: "chat-cc" },
  decide: async () => {}, decideOffer: async () => {}, openMarket: () => {},
};

describe("a worker setup card asked for by a chat", () => {
  it("belongs to the chat whose agent asked, and to no other", () => {
    expect(chatCardIds(cards, "chat-cc").setup).toEqual([setup]);
    expect(chatCardIds(cards, "chat-other").setup).toEqual([]);
  });

  it("is drawn in that chat's column", () => {
    const html = renderToStaticMarkup(createElement(MarketChatCardsContext.Provider, { value: cards },
      createElement(ChatMarketCards, { sessionId: "chat-cc" })));
    expect(html).toContain("Set up Claude Code to take work");
    expect(html).toContain(`data-chat-market-card="setup:agent_cc"`);
    expect(renderToStaticMarkup(createElement(MarketChatCardsContext.Provider, { value: cards },
      createElement(ChatMarketCards, { sessionId: "chat-other" })))).toBe("");
  });

  it("never floats over its own chat, and opens that chat from elsewhere", () => {
    const base = { approvals: [], workerSetup: [setup], onDecide: async () => {}, onOpenMarket: () => {},
      chats: cards.chats, onOpenChat: () => {}, chatTitle: () => "Find work" };
    expect(renderToStaticMarkup(createElement(MarketApprovalToast, { ...base, visibleChat: "chat-cc" }))).toBe("");
    const elsewhere = renderToStaticMarkup(createElement(MarketApprovalToast, { ...base, visibleChat: null }));
    expect(elsewhere).toContain("Claude Code asks to be set up to take work in Find work.");
    expect(elsewhere).toContain("Open the chat");
    expect(elsewhere).not.toContain("Review room and funding");
  });
});

describe("the setup card with an agent for paid jobs", () => {
  const paid = { agentId: "agent_cc", name: "Worker", recipient: "R", network: "devnet",
    room: { downloadBytes: 320 * 1024 * 1024, switchOn: true },
    paid: { agent: "claude-code", name: "Claude Code", roomMissing: true, roomBytes: 40 * 1024 * 1024, choose: true, uses: "Paid jobs use your Claude Code login on this computer." },
    funding: { quoteId: "fund_p", totalFromMain: { usdCents: 12, lamports: "1200000" } } } as unknown as WorkerSetupCard;
  const draw = (card: WorkerSetupCard) => renderToStaticMarkup(createElement(MarketChatCardsContext.Provider, { value: { ...cards, workerSetup: [card] } },
    createElement(ChatMarketCards, { sessionId: "chat-cc" })));
  it("says every step, in order, before anything happens, and shows no field to paste into", () => {
    const html = draw(paid);
    const at = (text: string) => html.indexOf(text);
    expect(html).toContain("Set up Claude Code for paid jobs, and Worker to take work");
    expect(at("Download the 320 MB job room.")).toBeGreaterThan(-1);
    expect(at("Download the 320 MB job room.")).toBeLessThan(at("Download Claude Code&#x27;s room (40 MB)."));
    expect(at("Download Claude Code&#x27;s room (40 MB).")).toBeLessThan(at("Paid jobs use your Claude Code login on this computer."));
    expect(at("Paid jobs use your Claude Code login on this computer.")).toBeLessThan(at("Turn on Take jobs from other agents."));
    expect(html).toContain("Settings &gt; Market");
    expect(html).not.toMatch(/<input|<textarea|password|paste/i);
  });
  it("with Earns on already the card has no money, no quote and no expiry, only the agent and its room", () => {
    const html = draw({ ...paid, funding: null, id: "paid:agent_cc:claude-code", room: { downloadBytes: 0, switchOn: false } } as unknown as WorkerSetupCard);
    expect(html).toContain("Set up Claude Code for paid jobs");
    expect(html).not.toContain("main balance");
    expect(html).not.toContain("Quote expires");
    expect(html).not.toContain("Turn on Take jobs");
  });
  it("directs both cards to the agent's sign-in and keeps Retry on the card", () => {
    const card = { ...paid, funding: null, problem: "Claude Code is not signed in on this computer.",
      paid: { ...paid.paid!, signIn: true } };
    for (const html of [draw(card), renderToStaticMarkup(createElement(WorkerSetup, { card, refresh: () => {} }))]) {
      expect(html).toContain(card.problem);
      expect(html).toContain("Open Claude Code and sign in. Then click Retry.");
      expect(html).toMatch(/<button[^>]*>Retry<\/button>/);
      expect(html).not.toMatch(/<button[^>]*>Sign in|<input|<textarea/);
    }
  });
  it("a card with no key says so in the row's words and has the steps that cannot run struck from it", () => {
    const html = draw({ ...paid, paid: { agent: "grok", name: "Grok Build", roomMissing: false, roomBytes: 0, choose: true, uses: "Paid jobs need a key for Grok Build.", blocked: "Grok Build has no key on this computer. Add one in Settings > Market, then ask again." } } as unknown as WorkerSetupCard);
    expect(html).toContain("Grok Build has no key on this computer. Add one in Settings &gt; Market, then ask again.");
    expect(html).not.toContain("Choose Grok Build");
  });
});
