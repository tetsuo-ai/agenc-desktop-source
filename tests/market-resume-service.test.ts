import { expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page.js";

it("puts the same paused service back through its funding review and shows refusals beside it", async () => {
  const { dark } = await measureInLook<{
    refused: string;
    quote: { agentId: string; offerId: string; offer: unknown };
    confirmed: boolean;
    blocked: boolean;
  }>(String.raw`
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import { MarketHome } from "./src/renderer/src/components/market/MarketHome";
    import { createMockMarket } from "./src/renderer/src/devMockMarket";
    window.measure = async () => {
      const wallet = createMockMarket();
      Object.assign(window.agenc, wallet, {
        marketConnections: async () => ({ enabled: false, agents: [] }),
        onMarketConnectionsChanged: () => () => {},
      });
      const agentId = "agent_1";
      const draft = { name: "Proofread", summary: "Send a paragraph.", price: { usdCents: 50 } };
      async function call(method, params = {}) {
        const answer = await wallet.marketCall(method, params);
        if (!answer.ok) throw Error(answer.error.message);
        return answer.result;
      }
      await call("earn.set", { agentId, enabled: true });
      const agent = await call("earn.offer", { agentId, offer: draft });
      const saved = agent.earn.offers.find(offer => offer.name === draft.name);
      let refuse = true;
      const quotes = [];
      const changes = [];
      window.agenc.marketCall = async (method, params) => {
        if (method === "earn.quote" && params.offerId === saved.id) {
          quotes.push(params);
          if (refuse) return { ok: false, error: { code: "NOT_AVAILABLE", message: "The job room is offline." } };
        }
        if (method === "earn.offer") changes.push(params);
        return wallet.marketCall(method, params);
      };
      let renderError;
      const root = createRoot(document.getElementById("root"), { onUncaughtError: error => { renderError = error; } });
      const draw = (overview) => root.render(<MarketHome data={{overview, approvals:[], workAsks:[], offerAsks:[], buying:[], working:[], activity:[]}}
        practice practiceAvailable chatAgentId={agentId} projects={[]} fee={null} onWantFee={()=>{}} onNotice={()=>{}} refresh={refresh}/>);
      async function refresh() { draw(await call("overview")); }
      const overview = await call("overview");
      flushSync(() => draw(overview));
      const button = (text, area = document) => [...area.querySelectorAll("button")].find(b => b.textContent.trim() === text);
      const waitFor = async (test, step) => {
        for (let i=0; i<100 && !test(); i++) {
          if (renderError) throw renderError;
          await new Promise(resolve => setTimeout(resolve, 20));
        }
        if (!test()) throw Error(step + ": " + document.body.innerText);
      };
      button("More", document.querySelector(".market-agents")).click();
      await waitFor(() => button("Take it off offer"), "Read service");
      const row = () => document.querySelector('[aria-label="What the buyer of Proofread gets"]').closest('.market-setting');
      button("Take it off offer", row()).click();
      await waitFor(() => button("Put back on offer", row()), "Find resume button");
      await call("earn.set", { agentId, enabled: false });
      await refresh();
      await waitFor(() => !document.querySelector('[aria-label="Take jobs while idle"]').checked, "Switch off Earns");
      const resume = () => button("Put back on offer", row());
      const words = row().querySelector('[aria-label="What the buyer of Proofread gets"]');
      const setWords = (value) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(words, value);
        flushSync(() => words.dispatchEvent(new Event("input", { bubbles: true })));
      };
      setWords("");
      const blocked = resume().disabled && row().textContent.includes("Say what the buyer gets.");
      setWords(draft.summary);
      resume().click();
      await waitFor(() => row().querySelector('[role="alert"]'), "Read refusal");
      const refused = row().querySelector('[role="alert"]').textContent;
      refuse = false;
      resume().click();
      await waitFor(() => button("Approve and continue"), "Read review");
      if (changes.length !== 1) throw Error("Resumed without confirmation");
      button("Approve and continue").click();
      await waitFor(() => button("Take it off offer", row()), "Confirm resume");
      const confirmed = changes.length === 2 && changes[1].offerId === saved.id && changes[1].fundingQuoteId &&
        changes[1].offer.price.lamports === saved.price.lamports && document.querySelector('[aria-label="Take jobs while idle"]').checked;
      root.unmount();
      return { refused, quote: quotes.at(-1), confirmed: Boolean(confirmed), blocked };
    };
  `, { dark: "platform-mac theme-dark tl-look" });
  expect(dark!.refused).toBe("The job room is offline.");
  expect(dark!.quote).toMatchObject({ agentId: "agent_1", offerId: expect.any(String), offer: { enableEarns: true, name: "Proofread", summary: "Send a paragraph." } });
  expect(dark!.confirmed).toBe(true);
  expect(dark!.blocked).toBe(true);
}, 40_000);

it("asks about a new service and refuses it under its own form, and forgets the refusal once the words change", async () => {
  const { dark } = await measureInLook<{
    asked: { after: boolean; seen: boolean; closed: boolean };
    refused: { here: string; all: number; seen: boolean };
    changed: number;
    closedOnce: number;
  }>(String.raw`
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import "./src/renderer/market.css";
    import { MarketHome } from "./src/renderer/src/components/market/MarketHome";
    import { createMockMarket } from "./src/renderer/src/devMockMarket";
    window.measure = async () => {
      const wallet = createMockMarket(), agentId = "agent_1", words = "Market can't accept this service.";
      Object.assign(window.agenc, wallet, {
        marketConnections: async () => ({ enabled: false, agents: [] }),
        onMarketConnectionsChanged: () => () => {},
      });
      window.agenc.marketCall = async (method, params) => method === "earn.offer" || method === "earn.set"
        ? { ok: false, error: { code: "NOT_AVAILABLE", message: words } } : wallet.marketCall(method, params);
      const host = document.getElementById("root");
      Object.assign(host.style, { height: "560px", overflowY: "auto" });
      const root = createRoot(host), overview = (await wallet.marketCall("overview", {})).result;
      flushSync(() => root.render(<MarketHome data={{overview, approvals:[], workAsks:[], offerAsks:[], buying:[], working:[], activity:[]}}
        practice practiceAvailable chatAgentId={agentId} projects={[]} fee={null} onWantFee={()=>{}} onNotice={()=>{}} refresh={()=>{}}/>));
      const agent = document.querySelector(".market-agent");
      const button = text => [...agent.querySelectorAll("button")].find(b => b.textContent.trim() === text);
      const until = async (test, step) => {
        for (let i = 0; i < 100 && !test(); i++) await new Promise(done => setTimeout(done, 20));
        if (!test()) throw Error(step + ": " + document.body.innerText.slice(-600));
      };
      const write = (label, value) => {
        const field = agent.querySelector('[aria-label="' + label + '"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, value);
        flushSync(() => field.dispatchEvent(new Event("input", { bubbles: true })));
      };
      const card = () => agent.querySelector(".market-seller-review");
      const seen = node => { const a = node.getBoundingClientRect(), b = host.getBoundingClientRect(); return a.top >= b.top - 1 && a.top < b.bottom; };
      const said = () => [...agent.querySelectorAll('[role="alert"]')].filter(line => line.textContent === words);
      button("More").click();
      await until(() => button("Offer it"), "Open the section");
      write("Service name", "Garden notes"); write("What the buyer gets", "One page of notes.");
      const form = button("Offer it").closest(".market-setting");
      button("Offer it").scrollIntoView({ block: "end" });
      button("Offer it").click();
      await until(card, "Read the question");
      const asked = { after: form.nextElementSibling === card(), seen: seen(card()), closed: false };
      button("Done").click(); await until(() => card() && !button("Offer it"), "Close the section");
      asked.closed = agent.querySelector(".market-agent-row").nextElementSibling === card();
      button("More").click(); await until(() => button("Offer it") && card(), "Open it again");
      write("Service name", "Garden notes"); write("What the buyer gets", "One page of notes.");
      button("Approve and continue").click();
      await until(() => said().length, "Read the refusal");
      const place = button("Offer it").closest(".market-setting");
      const refused = { here: place.querySelector('[role="alert"]')?.textContent ?? "", all: said().length, seen: seen(said()[0]) };
      write("What the buyer gets", "One page of notes by season.");
      await new Promise(done => setTimeout(done, 60));
      const changed = said().length;
      button("Done").click(); await until(() => !button("Offer it"), "Close it again");
      agent.querySelector('[aria-label="Take jobs while idle"]').click();
      await until(card, "Ask about Earns");
      if (button("Done")) button("Done").click();
      button("Approve and continue").click();
      await until(() => said().length, "Read the refusal of Earns");
      const closedOnce = said().length;
      root.unmount();
      return { asked, refused, changed, closedOnce };
    };
  `, { dark: "platform-mac theme-dark tl-look" });
  expect(dark).toEqual({
    asked: { after: true, seen: true, closed: true },
    refused: { here: "Market can't accept this service.", all: 1, seen: true },
    changed: 0,
    closedOnce: 1,
  });
}, 40_000);
