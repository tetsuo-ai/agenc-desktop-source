// rt5-c bug 6: answered Market cards must stay in their chat. the chat UI keeps each card in place and a record
// of it for after a relaunch, but a worker setup or work card's yes or no was never written to its record, so after a
// relaunch it read "It ended without an answer in this chat." The record now keeps the end, like the hire and offer cards.
import { beforeAll, describe, expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page";

interface Result { readonly records: Array<{ id: string; outcome: string; line: string }>; readonly onScreen: string }
let result: Result;

beforeAll(async () => {
  const { dark } = await measureInLook<Result>(`
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import "./src/renderer/market.css";
    import { ChatMarketCards, MarketChatCardsContext, workerSetupChatId } from "./src/renderer/src/components/market/ChatMarketCard";
    import { chatCardRecords, chatCardRecordWords } from "./src/renderer/src/components/market/chatCardRecords";
    window.measure = async () => {
      localStorage.clear();
      window.agenc = { ...(window.agenc ?? {}), marketCall: async () => ({ ok: true, result: {} }) };
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const money = (lamports, usdCents) => ({ lamports, usdCents });
      const job = { cleanup: false, brief: "", direct: false, selectionDeadline: null, buyer: "B", worker: "W", treasury: "T",
        futureRent: money("0", 0), task: "Task1", title: "Write one short sentence about the sea", request: "One sentence about the sea.",
        criteria: [], reward: money("1000000", 10), payout: money("900000", 9), deposit: money("5000000", 50),
        deadline: 2000000000, reviewSeconds: 86400, rent: money("1500000", 15), recordRent: money("0", 0), feeReserve: money("0", 0),
        modelBudgetCents: 19, networkFee: money("5000", 0.05), contest: false, depositReturns: true, releaseBy: null, releaseWindow: null,
        expiresAt: null, resultHash: null, resultBytes: null, preview: null, canSubmit: false, canRelease: false };
      const work = { flows: [], balances: [], id: "work_1", agentId: "agent_cc", action: "claim", job, expiresAt: Date.now() + 300000,
        charge: money("9000000", 90), dailyRemaining: money("100000000", 1000) };
      const setup = { agentId: "agent_cc", name: "Claude Code", recipient: "R", network: "devnet", room: { downloadBytes: 0, switchOn: false },
        funding: { quoteId: "fund_1", expiresAt: Date.now() + 300000, totalFromMain: { lamports: "18253520", usdCents: 183, quotedUsd: "1.825352" },
          fromMain: money("18000000", 180), transferFee: money("5000", 0.05), dailyRemaining: money("0", 0), networkReserve: money("0", 0) } };
      const value = (queue) => ({ approvals: [], offerAsks: [], workAsks: queue ? [work] : [], workerSetup: queue ? [setup] : [],
        chats: { work_1: "chat-cc", [workerSetupChatId("agent_cc")]: "chat-cc" }, decide: async () => {}, decideOffer: async () => {}, openMarket: () => {} });
      const root = createRoot(document.getElementById("root"));
      const draw = queue => flushSync(() => root.render(<MarketChatCardsContext.Provider value={value(queue)}><ChatMarketCards sessionId="chat-cc" /></MarketChatCardsContext.Provider>));
      draw(true);
      const button = text => [...document.querySelectorAll("button")].find(b => b.textContent.trim().startsWith(text));
      await sleep(900); button("Approve worker setup").click();
      await sleep(900); button("Take job").click();
      await sleep(200);
      draw(false); await sleep(100);
      const records = chatCardRecords("chat-cc").map(record => ({ id: record.id, outcome: record.outcome, line: chatCardRecordWords(record) }));
      const onScreen = document.body.innerText;
      root.unmount();
      return { records, onScreen };
    };
  `, { dark: "theme-dark" });
  result = dark!;
}, 120000);

it("keeps an answered worker setup card's yes in its record", () => {
  const setup = result.records.find(record => record.id === "setup:agent_cc");
  expect(setup?.outcome).toBe("answered");
  expect(setup?.line).toContain("Claude Code is set up to take work.");
  // Named as the other records are (real test 7), never "Your agent".
  expect(setup?.line).toContain("Claude Code asked to set up for paid jobs");
  expect(setup?.line).not.toContain("ended without an answer");
});

it("keeps an answered work card's yes in its record", () => {
  const work = result.records.find(record => record.id === "work_1");
  expect(work?.outcome).toBe("answered");
  expect(work?.line).toContain("Job taken.");
});

it("both answered cards stay in the chat after they leave the queue", () => {
  expect(result.onScreen).toContain("Claude Code is set up to take work.");
  expect(result.onScreen).toContain("Job taken.");
});

describe("a record whose title was cut short (rt15-b)", () => {
  it("adds no fourth dot after the cut", async () => {
    const { chatCardRecordWords } = await import("../src/renderer/src/components/market/chatCardRecords.js");
    const line = chatCardRecordWords({ title: "Claude Code asked to hire Sea haiku for $0.20: Write one short haiku about the sea, by the sea. Deliver...", outcome: "answered", words: "Approved in Market. $1.73 moved." } as never);
    expect(line).toContain("Deliver... Approved in Market.");
    expect(line).not.toContain("....");
    const plain = chatCardRecordWords({ title: "My assistant asked to post a request for $0.10", outcome: "answered", words: "Posted." } as never);
    expect(plain).toBe("My assistant asked to post a request for $0.10. Posted.");
  });
});
