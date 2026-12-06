import { expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page.js";

it("explains a main balance approval when the agent keeps money for a live service", async () => {
  const { dark } = await measureInLook<{ chat: string[]; panel: string[] }>(`
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import { ChatApprovalCard } from "./src/renderer/src/components/market/ChatMarketCard";
    import { ApprovalCard } from "./src/renderer/src/components/market/parts";
    import { useMarketApprovals } from "./src/renderer/src/market";
    window.measure = async () => {
      const money = cents => ({ usdCents: cents, lamports: String(cents * 100000) });
      const approval = { id: "approval", jobId: "job", agentId: "claude", agentName: "Claude Code", kind: "request", service: null,
        request: "Write a welcome note.", price: money(100), deposits: money(50), fees: money(10), fromMain: money(150), createdAt: Date.now(), expiresAt: Date.now() + 60000 };
      const other = { ...approval, id: "other", agentId: "other", agentName: "Other assistant" };
      const own = { ...approval, id: "own", fromMain: money(0) };
      const agents = [
        { id: "claude", name: "Claude Code", budgetCents: 500, earn: { enabled: true, offers: [{ listed: true, status: "live" }] } },
        { id: "other", name: "Other assistant", budgetCents: 500, earn: { enabled: true, offers: [{ listed: true, status: "paused" }] } },
      ];
      const calls = [];
      Object.assign(window.agenc, {
        marketState: async () => ({ status: "ready", network: "sandbox" }),
        onMarketState: () => () => {}, onMarketEvent: () => () => {},
        marketCall: async method => { calls.push(method); return method === "approvals.page"
          ? { ok: false, error: { code: "BAD_REQUEST", message: "Read the approval list." } }
          : { ok: true, result: method === "overview" ? { agents }
            : method === "approvals.list" ? { approvals: [approval, other, own] } : { jobs: [] } }; },
        marketOfferAsks: async () => [],
        marketChatCards: async () => ({}),
      });
      function Fixture() {
        const { approvals } = useMarketApprovals(true);
        return approvals.map(current => <section key={current.id} data-fixture-id={current.id}>
          <ChatApprovalCard approval={current} waiting onDecide={async () => {}} onOpenMarket={() => {}} />
          <ApprovalCard approval={current} onDecide={async () => {}} />
        </section>);
      }
      let renderError;
      const root = createRoot(document.getElementById("root"), { onUncaughtError: error => { renderError = error; } });
      flushSync(() => root.render(<Fixture />));
      for (let i=0; i<100 && !document.querySelector('[data-fixture-id="own"]'); i++) await new Promise(resolve => setTimeout(resolve, 20));
      if (renderError) throw renderError;
      if (!document.querySelector('[data-fixture-id="own"]')) throw Error("No cards read. Calls: " + calls.join(", "));
      const read = selector => [...document.querySelectorAll(selector)].map(card =>
        [...card.querySelectorAll("p")].find(line => line.textContent.includes("service needs money set aside"))?.textContent ?? "");
      const result = { chat: read(".chat-market-card"), panel: read(".market-approval:not(.chat-market-card)") };
      root.unmount();
      return result;
    };
  `, { dark: "platform-mac theme-dark tl-look" });
  const expected = ["Paid from your main balance. Claude Code's service needs money set aside for its next job.", "", ""];
  expect(dark!.chat).toEqual(expected);
  expect(dark!.panel).toEqual(expected);
}, 40_000);
