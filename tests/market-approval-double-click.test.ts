// A card that takes a yes for a payment is replaced by the next waiting one in the same place: the card
// over a chat shows one at a time, and in Market the next card moves up. The second click of a double
// click, or an impatient second click as the first answer lands, must not approve the next, different
// payment. A card answers only after it has been on screen for a moment, and not right after another
// card took an answer.
import { beforeAll, expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page";

type Decided = Array<[string, boolean]>;
interface Result {
  readonly moved: { distances: number[]; early: Decided; later: Decided };
  readonly toastDouble: Decided; readonly toastSlow: Decided; readonly listDouble: Decided; readonly declineDouble: Decided;
  readonly offerDouble: Decided; readonly afterAMoment: Decided; readonly underPointer: Decided; readonly sameSpot: boolean;
}
let result: Result;

beforeAll(async () => {
  const { dark } = await measureInLook<Result>(`
    import React, { useState } from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    // The floating card's own stylesheet, which the app always loads: fixed over the page and 360px wide.
    import "./src/renderer/market.css";
    import { MarketApprovalToast } from "./src/renderer/src/components/market/MarketApprovalToast";
    import { WaitingList } from "./src/renderer/src/components/market/WaitingForYou";
    import { ApprovalCard } from "./src/renderer/src/components/market/parts";
    window.measure = async () => {
      const usd = n => ({ lamports: String(n * 100000), usdCents: n });
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const wait = async f => { for (let i = 0; i < 150; i++) { if (f()) return; await sleep(20); } throw Error("timeout: " + document.body.innerText.slice(-600)); };
      const service = { listing: "Listing1111", provider: "Seller1111", version: "3", name: "Editing", summary: null, description: null, category: null, rating: null,
        ratingCount: 0, jobsDone: 0, inputs: [], outputs: [], terms: [], tags: [], details: "ready", price: usd(20), record: "unavailable", deliverySecs: 600 };
      // Two hires of the same shape, the second told apart by its short request. In the 360px card a longer price
      // wraps the quote's line and moves the next card's buttons down, so a second click would land on nothing.
      const at = Date.now();
      const approval = (id, request) => ({ id, agentId: "a1", agentName: "Agent", request, terms: { deadline: Math.floor(at / 1000) + 600, reviewWindowSecs: 60, listingDurationSecs: 600 },
        service, price: usd(500), fees: usd(1), deposits: usd(2), fromMain: usd(0), expiresAt: at + 600000 });
      const ask = id => ({ id, agentId: "a1", agentName: "Agent", network: "mainnet", kind: "pause", name: "Editing " + id, description: "Edits text.", priceCents: 100, charged: false,
        cost: null, funding: null, note: null, createdAt: 1, expiresAt: Date.now() + 600000 });
      const button = text => [...document.querySelectorAll("button")].find(b => b.textContent.trim().startsWith(text));
      // A click where the pointer is, on whatever is there now, as a mouse does it.
      const clickAt = point => { const hit = document.elementFromPoint(point.x, point.y)?.closest("button"); if (hit && !hit.disabled) hit.click(); return hit ? hit.textContent.trim() : null; };
      const centre = element => { const box = element.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; };

      async function scenario(kind, steps, { decideMs = 0, yes = "Approve" } = {}) {
        document.getElementById("root").innerHTML = "<div></div>";
        const decided = [];
        function Host() {
          const [waiting, setWaiting] = useState(kind === "offers" ? [ask("s1"), ask("s2")] : [approval("pay_1", "Edit this."), approval("pay_2", "Edit that.")]);
          const onDecide = async (id, approve) => { decided.push([id, approve]); if (decideMs) await sleep(decideMs); setWaiting(list => list.filter(entry => entry.id !== id)); };
          if (kind === "list") return <div>{waiting.map(entry => <ApprovalCard key={entry.id} approval={entry} onDecide={approve => onDecide(entry.id, approve)} />)}</div>;
          return kind === "offers"
            ? <MarketApprovalToast approvals={[]} offerAsks={waiting} onDecide={onDecide} onDecideOffer={onDecide} onOpenMarket={() => {}} />
            : <MarketApprovalToast approvals={waiting} onDecide={onDecide} onOpenMarket={() => {}} />;
        }
        const root = createRoot(document.getElementById("root").firstChild);
        flushSync(() => root.render(<Host />));
        await wait(() => button(yes) && !button(yes).disabled);
        const out = await steps(decided);
        root.unmount();
        return out;
      }
      const out = {};
      // The second click of a double click, 150 ms after the first, at the same place.
      const double = (label, gap = 150) => async decided => {
        const point = centre(button(label));
        clickAt(point);
        await sleep(gap);
        clickAt(point);
        await sleep(100);
        return [...decided];
      };
      out.toastDouble = await scenario("toast", double("Approve"));
      out.listDouble = await scenario("list", double("Approve"));
      out.declineDouble = await scenario("toast", double("No thanks"));
      out.offerDouble = await scenario("offers", double("Take it off offer"), { yes: "Take it off offer" });
      // The first answer takes a while; an impatient click lands just as the next card takes its place.
      out.toastSlow = await scenario("toast", double("Approve", 350), { decideMs: 300 });
      // The next card sits where the first one's button was.
      out.sameSpot = await scenario("toast", async () => {
        const point = centre(button("Approve"));
        clickAt(point);
        await sleep(50);
        const hit = document.elementFromPoint(point.x, point.y)?.closest("button");
        return !!hit && hit.textContent.trim().startsWith("Approve");
      });
      // Control: once the next card has been on screen for a moment, its own yes is taken.
      out.afterAMoment = await scenario("toast", async decided => {
        const point = centre(button("Approve"));
        clickAt(point);
        await sleep(50);
        await wait(() => document.body.innerText.includes("Edit that.") && button("Approve") && !button("Approve").disabled);
        clickAt(centre(button("Approve")));
        await sleep(100);
        return [...decided];
      });
      // A card that has only just appeared (under a pointer already on its way down) takes no answer yet.
      {
        document.getElementById("root").innerHTML = "<div></div>";
        const decided = [];
        const root = createRoot(document.getElementById("root").firstChild);
        flushSync(() => root.render(<MarketApprovalToast approvals={[approval("pay_1", "Edit this.")]} onDecide={async (id, approve) => { decided.push([id, approve]); }} onOpenMarket={() => {}} />));
        await sleep(30);
        const yes = button("Approve");
        if (yes && !yes.disabled) yes.click();
        await sleep(50);
        out.underPointer = [...decided];
        root.unmount();
      }
      // Three arrivals, then the first card is answered elsewhere. Press before ResizeObserver can run.
      {
        const root = createRoot(document.getElementById("root"));
        const decisions = [];
        const draw = ids => flushSync(() => root.render(<div className="market-workspace" style={{ overflowAnchor: "none" }}><WaitingList rows={ids.map(id => ({
          key: id, title: id, meta: [], note: null, action: { label: "Review", details:
            <ApprovalCard approval={approval(id, id)} onDecide={async yes => { decisions.push([id, yes]); }} /> }
        }))} /></div>));
        const ids = ["first", "keep"];
        draw(ids);
        flushSync(() => document.querySelectorAll(".market-wait-more")[1].click());
        await sleep(900);
        const yes = document.querySelector(".market-wait-row.open .market-purchase-decision");
        const no = yes.nextElementSibling;
        const distances = [];
        for (const id of ["one", "two", "three", null]) {
          const before = centre(yes);
          if (id) ids.unshift(id);
          else ids.splice(ids.indexOf("first"), 1);
          draw(ids);
          distances.push(Math.round(centre(yes).y - before.y));
          yes.click();
          no.focus({ preventScroll: true });
          no.click();
          await sleep(250);
        }
        const early = [...decisions];
        await sleep(550);
        no.click();
        await sleep(20);
        out.moved = { distances, early, later: decisions };
        root.unmount();
      }
      return out;
    };
  `, { dark: "theme-dark" });
  result = dark!;
}, 120000);

it("puts the next card's Approve where the first one's was (why this matters)", () => {
  expect(result.sameSpot).toBe(true);
});

it("a double click on Approve over a chat approves one payment, not the next one too", () => {
  expect(result.toastDouble).toEqual([["pay_1", true]]);
});

it("a second click as a slow first answer lands does not approve the next payment", () => {
  expect(result.toastSlow).toEqual([["pay_1", true]]);
});

it("a double click in Market's list of cards approves one payment", () => {
  expect(result.listDouble).toEqual([["pay_1", true]]);
});

it("a double click on No thanks, or on a service card's yes, answers one card", () => {
  expect(result.declineDouble).toEqual([["pay_1", false]]);
  expect(result.offerDouble).toEqual([["s1", true]]);
});

it("takes the next card's own yes once it has been on screen for a moment", () => {
  expect(result.afterAMoment).toEqual([["pay_1", true], ["pay_2", true]]);
});

it("a card that has only just appeared takes no answer yet", () => {
  expect(result.underPointer).toEqual([]);
});

it("takes neither answer while new rows or another answer move an open notification", () => {
  const { distances, early, later } = result.moved;
  expect(distances.every(d => Math.abs(d) > 20)).toBe(true);
  expect(early).toEqual([]);
  expect(later).toEqual([["keep", false]]);
});
