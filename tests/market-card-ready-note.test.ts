// rt5-c bug 8: a click right after a card appears, or right after another card took an answer, is held by the
// double-click guard. The guard stays as strong, but the card now says so: "Ready in a moment" while it holds,
// gone once the card takes answers.
import { beforeAll, expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page";

type Decided = Array<[string, boolean]>;
interface Result {
  readonly justShown: boolean; readonly settledNote: boolean;
  readonly heldClick: { decided: Decided; note: boolean }; readonly afterHold: { note: boolean; decided: Decided };
}
let result: Result;

beforeAll(async () => {
  const { dark } = await measureInLook<Result>(`
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import "./src/renderer/market.css";
    import { ApprovalCard } from "./src/renderer/src/components/market/parts";
    window.measure = async () => {
      const usd = n => ({ lamports: String(n * 100000), usdCents: n });
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const service = { listing: "Listing1111", provider: "Seller1111", version: "3", name: "Editing", summary: null, description: null, category: null, rating: null,
        ratingCount: 0, jobsDone: 0, inputs: [], outputs: [], terms: [], tags: [], details: "ready", price: usd(20), record: "unavailable", deliverySecs: 600 };
      const at = Date.now();
      const approval = id => ({ id, agentId: "a1", agentName: "Agent", request: "Edit " + id, terms: { deadline: Math.floor(at / 1000) + 600, reviewWindowSecs: 60, listingDurationSecs: 600 },
        service, price: usd(500), fees: usd(1), deposits: usd(2), fromMain: usd(0), expiresAt: at + 600000 });
      const notes = () => [...document.querySelectorAll("article")].map(card => card.textContent.includes("Ready in a moment"));
      const decided = [];
      const root = createRoot(document.getElementById("root"));
      flushSync(() => root.render(<div>{["pay_1", "pay_2"].map(id => <ApprovalCard key={id} approval={approval(id)} onDecide={async yes => { decided.push([id, yes]); }} />)}</div>));
      await sleep(30);
      const out = { justShown: notes().every(Boolean) };
      await sleep(900);
      out.settledNote = notes().some(Boolean);
      const yes = [...document.querySelectorAll("article")].map(card => [...card.querySelectorAll("button")].find(b => b.textContent.trim() === "Approve"));
      yes[0].click(); await sleep(10); yes[1].click(); await sleep(60);
      out.heldClick = { decided: [...decided], note: notes()[1] };
      await sleep(900);
      out.afterHold = { note: notes().some(Boolean), decided: [...decided] };
      root.unmount();
      return out;
    };
  `, { dark: "theme-dark" });
  result = dark!;
}, 120000);

it("says Ready in a moment while a card that has only just appeared holds its buttons", () => {
  expect(result.justShown).toBe(true);
  expect(result.settledNote).toBe(false);
});

it("says Ready in a moment on a card whose click the guard turned away, and still takes no answer", () => {
  expect(result.heldClick.decided).toEqual([["pay_1", true]]);
  expect(result.heldClick.note).toBe(true);
});

it("the line goes once the card takes answers again", () => {
  expect(result.afterHold.note).toBe(false);
});
