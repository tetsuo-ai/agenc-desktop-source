// "Approve and pay" sends exactly what the job card shows. The stars paid with an approval and their
// rating quote have one home (the Jobs row); the rating control draws from it and gives it back when it
// leaves the screen. A card that shows "No rating" and no rating cost pays for no rating.
// The same holds for the files of a public note: the file field comes back empty, so nothing is sent.
import { beforeAll, expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page";

/** Where the pay button stands: before a choice, while the cost is read, with the cost, with other stars, and without any again. */
interface Places { readonly at: number[][]; readonly under: boolean }
interface Shot { readonly pressed: string | null; readonly costShown: boolean; readonly approve: Record<string, unknown> | null }
type Result = { readonly places: Places; readonly usdc: Shot & { readonly stars: boolean } } & Record<"direct" | "reopened" | "decisionPutAway" | "newDelivery" | "lateQuote" | "costNotReviewed" | "expired" | "changedScore" | "requoted", Shot>
  & { readonly files: { readonly chosenBefore: string; readonly chosenAfter: string; readonly sent: { files: unknown[]; note: string } | null };
      readonly filesKept: { readonly sent: { files: Array<{ name: string }> } | null } };

let result: Result;
beforeAll(async () => {
  const { dark } = await measureInLook<Result>(`
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import { MarketJobs } from "./src/renderer/src/components/market/MarketJobs";
    import "./src/renderer/market.css";
    window.measure = async () => {
      const usd = n => ({ lamports: String(n * 100000), usdCents: n });
      const wait = async f => { for (let i = 0; i < 100; i++) { if (f()) return; await new Promise(r => setTimeout(r, 20)); } throw Error("timeout: " + document.body.innerText.slice(-1500)); };
      // A star button's name is its aria-label ("4 stars"); it shows the stars themselves.
      const button = text => [...document.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") ?? b.textContent.trim()).startsWith(text) || b.textContent.trim().startsWith(text));
      const pressed = () => [...document.querySelectorAll('[aria-label="Rating with payment"] button[aria-pressed="true"]')].map(b => b.getAttribute("aria-label") ?? b.textContent.trim()).join(",") || null;
      const costShown = () => document.body.innerText.includes("In all, at most");
      const header = () => document.querySelector("button.market-job-row");
      const payable = () => button("Approve and pay") && !button("Approve and pay").disabled;
      async function scenario(steps, options = {}) {
        document.getElementById("root").innerHTML = "<div></div>";
        const state = { approve: null, review: null, quoteId: "review_q", updatedAt: 1, hash: "ab".repeat(32), releaseRating: null, ratingMs: options.ratingMs ?? 120000 };
        const job = () => ({ id: "job_1", kind: "hire", role: "buying", status: "delivered", statusText: "Delivered.", title: "Editing", agentId: "a1",
          task: "Task1111111111111111111111111111111", price: options.usdc ? { ...usd(500), mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6, units: "5000000", lamports: "5000000" } : usd(500), request: "Edit this.", acceptance: [], rating: null, ratingCost: usd(40),
          canApprove: true, canRefund: false, canAskChanges: true, canRate: false, canDispute: false, approvalInMarket: true,
          autoApproveAt: null, autoRefundAt: null, reviewEndsAt: null, updatedAt: state.updatedAt, createdAt: 1, error: null, turnDown: null,
          result: { text: "Done.", uri: null, hash: state.hash, verified: true, files: [], textTruncated: false } });
        window.agenc.marketCall = async (method, params) => {
          if (method === "jobs.reviewRecord") return { ok: true, result: { quote: { id: state.quoteId, canPay: true, deliveryHash: state.hash,
            submissionCount: 1, submissionBound: true, actions: ["change"], fee: usd(1), costs: [], total: usd(1) }, termsAvailable: true, entries: [], historyAvailable: true } };
          if (method === "jobs.get") return { ok: true, result: { job: job() } };
          if (method === "jobs.ratingQuote") {
            state.quotes = (state.quotes ?? 0) + 1;
            if (options.holdRating) await new Promise(done => { state.releaseRating = done; });
            return { ok: true, result: { id: "rating_q_" + params.score, jobId: "job_1", score: params.score, listing: "L", payer: "P",
              rent: usd(39), fee: usd(1), maximumDebit: usd(40), expiresAt: Date.now() + state.ratingMs } };
          }
          if (method === "jobs.approve") { state.approve = params; return { ok: true, result: { job: { ...job(), status: "paid" } } }; }
          if (method === "jobs.confirmReview") { state.review = params.review; return { ok: true, result: null }; }
          return { ok: true, result: null };
        };
        const root = createRoot(document.getElementById("root").firstChild);
        const draw = () => flushSync(() => root.render(<MarketJobs data={{ overview: { capabilities: ["money-operations"], agents: [{ id: "a1", name: "Agent" }] },
          approvals: [], buying: [job()], working: [], activity: [] }} role="buying" onRole={() => {}} focusJobId={null} onFocused={() => {}} onFindSomeone={() => {}} refresh={() => {}} />));
        draw();
        await wait(() => (options.usdc || button("5 stars")) && payable());
        // A scenario that cannot finish (a wait that never comes true) reports itself; the others still run.
        let out;
        try { out = await steps(state, draw); }
        catch (error) { out = { failed: String(error).slice(0, 300), pressed: pressed(), costShown: costShown(), approve: state.approve }; }
        root.unmount();
        return out;
      }
      // Picking stars reads their cost at once: no second step (a tester's real test 4 of 0.1.16).
      const reviewStars = async (stars = "5 stars") => {
        button(stars).click();
        await wait(costShown);
      };
      const pay = async state => {
        const shot = { pressed: pressed(), costShown: costShown() };
        button("Approve and pay").click();
        await wait(() => state.approve);
        return { ...shot, approve: state.approve };
      };
      const reopen = async () => {
        header().click();
        await wait(() => !button("Approve and pay"));
        header().click();
        await wait(() => payable() && button("No rating"));
      };
      const out = {};
      // Control: the card shows five stars and their cost, and the approval pays for exactly that quote.
      out.direct = await scenario(async state => { await reviewStars(); return pay(state); });
      // A price in USDC: no stars beside the button, for the marketplace would refuse them.
      out.usdc = await scenario(async state => ({ stars: !!document.querySelector('[aria-label="Rating with payment"]') || !!button("5 stars"), ...await pay(state) }), { usdc: true });
      out.reopened = await scenario(async state => { await reviewStars(); await reopen(); return pay(state); });
      out.decisionPutAway = await scenario(async state => {
        await reviewStars();
        button("Ask for changes").click();
        await wait(() => button("Never mind"));
        button("Never mind").click();
        await wait(() => payable() && button("No rating"));
        return pay(state);
      });
      out.newDelivery = await scenario(async (state, draw) => {
        await reviewStars();
        state.quoteId = "review_q2"; state.updatedAt = 2; state.hash = "cd".repeat(32);
        draw();
        await wait(() => payable() && !costShown());
        // The lines about the new delivery have just moved the button. This press was meant for the one before.
        button("Approve and pay").click();
        await new Promise(r => setTimeout(r, 750));
        return { early: state.approve, ...await pay(state) };
      });
      // rt8-a 4: the same delivery is read again (the job changed, a quiet re-read) and its review quote
      // renewed. The five stars stay picked, their cost is read again and the approval pays them.
      out.requoted = await scenario(async (state, draw) => {
        await reviewStars();
        state.quoteId = "review_q2"; state.updatedAt = 2;
        draw();
        await wait(() => payable() && costShown() && state.quotes === 2);
        return pay(state);
      });
      // The rating quote answers after the job was closed: nothing shows it, so nothing pays it.
      out.lateQuote = await scenario(async state => {
        button("4 stars").click();
        await wait(() => state.releaseRating);
        header().click();
        await wait(() => !button("Approve and pay"));
        state.releaseRating();
        await new Promise(r => setTimeout(r, 100));
        header().click();
        await wait(() => payable() && button("No rating"));
        return pay(state);
      }, { holdRating: true });
      // Stars picked and paid with no other step: their cost is on the card and they are paid.
      out.costNotReviewed = await scenario(async state => {
        button("3 stars").click();
        await wait(costShown);
        return await pay(state);
      });
      // An expired rating quote leaves the card and the approval together, and the same stars' cost is read again.
      out.expired = await scenario(async state => {
        await reviewStars();
        state.ratingMs = 120000;
        await wait(() => state.quotes === 2 && costShown());
        return pay(state);
      }, { ratingMs: 400 });
      // Another score after the cost was read: the old quote is not paid, the new stars' quote is.
      out.changedScore = await scenario(async state => {
        await reviewStars();
        button("2 stars").click();
        await wait(() => costShown() && document.body.innerText.includes("2 of 5 stars"));
        return pay(state);
      });
      // Stars add their cost, a Details and a longer button. The pointer is on its way to the button: it may not move.
      out.places = await scenario(async state => {
        await Promise.all(document.getAnimations().map(one => one.finished)); // The opened job slides in.
        const box = () => button("Approve and pay").getBoundingClientRect();
        const start = box(), at = [];
        const note = () => at.push([Math.round(box().left), Math.round(box().top)]);
        note();
        for (const stars of ["5 stars", "2 stars"]) {
          state.releaseRating = null;
          button(stars).click();
          await wait(() => state.releaseRating); note();
          state.releaseRating();
          await wait(() => document.body.innerText.includes(stars[0] + " of 5 stars")); note();
        }
        const under = document.elementFromPoint(start.left + start.width / 2, start.top + start.height / 2) === button("Approve and pay");
        button("No rating").click();
        await wait(() => !costShown()); note();
        return { at, under };
      }, { holdRating: true });
      const choose = names => {
        const input = document.querySelector('input[type="file"]');
        const transfer = new DataTransfer();
        for (const name of names) transfer.items.add(new File(["evidence"], name, { type: "text/plain" }));
        input.files = transfer.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      };
      const write = text => {
        const area = document.querySelector("textarea");
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(area, text);
        area.dispatchEvent(new Event("input", { bubbles: true }));
      };
      const chosen = () => String(document.querySelector('input[type="file"]').files.length);
      const send = async state => { await wait(() => button("Send") && !button("Send").disabled); button("Send").click(); await wait(() => state.review); return state.review; };
      // Control: files chosen and still in the field are sent.
      out.filesKept = await scenario(async state => {
        button("Ask for changes").click();
        await wait(() => document.querySelector('input[type="file"]'));
        choose(["notes.txt"]); write("Please fix the title.");
        return { sent: await send(state) };
      });
      // Closed and reopened, the file field is empty: the public note goes out without the files.
      out.files = await scenario(async state => {
        button("Ask for changes").click();
        await wait(() => document.querySelector('input[type="file"]'));
        choose(["private-notes.txt"]); write("Please fix the title.");
        await wait(() => button("Send") && !button("Send").disabled);
        const chosenBefore = chosen();
        header().click();
        await wait(() => !document.querySelector('input[type="file"]'));
        header().click();
        await wait(() => document.querySelector('input[type="file"]'));
        const chosenAfter = chosen();
        return { chosenBefore, chosenAfter, sent: await send(state) };
      });
      return out;
    };
  `, { dark: "theme-dark" });
  result = dark!;
}, 120000);

const plain = { jobId: "job_1", quoteId: "review_q" };

it("offers no stars for a service paid in USDC", () => {
  expect(result.usdc).toEqual({ stars: false, pressed: null, costShown: false, approve: plain });
});

it("pays for the stars and the rating quote the card shows", () => {
  expect(result.direct).toEqual({ pressed: "5 stars", costShown: true, approve: { ...plain, rating: 5, ratingQuoteId: "rating_q_5" } });
});

it("does not pay for stars the reopened card no longer shows", () => {
  expect(result.reopened).toEqual({ pressed: "No rating", costShown: false, approve: plain });
});

it("does not pay for stars chosen before a decision form was opened and put away", () => {
  expect(result.decisionPutAway).toEqual({ pressed: "No rating", costShown: false, approve: plain });
});

it("does not carry stars over to a new delivery's review quote", () => {
  expect(result.newDelivery).toEqual({ early: null, pressed: "No rating", costShown: false, approve: { jobId: "job_1", quoteId: "review_q2" } });
});

it("keeps the stars picked when the same delivery's review quote is renewed (rt8-a 4)", () => {
  expect(result.requoted).toEqual({ pressed: "5 stars", costShown: true, approve: { jobId: "job_1", quoteId: "review_q2", rating: 5, ratingQuoteId: "rating_q_5" } });
});

it("drops a rating quote that answers after the job was closed", () => {
  expect(result.lateQuote).toEqual({ pressed: "No rating", costShown: false, approve: plain });
});

it("pays the stars picked with no other step, a fresh quote after one expired, and only the last score picked", () => {
  expect(result.costNotReviewed).toMatchObject({ pressed: "3 stars", costShown: true, approve: { ...plain, rating: 3, ratingQuoteId: "rating_q_3" } });
  expect(result.expired).toEqual({ pressed: "5 stars", costShown: true, approve: { ...plain, rating: 5, ratingQuoteId: "rating_q_5" } });
  expect(result.changedScore).toEqual({ pressed: "2 stars", costShown: true, approve: { ...plain, rating: 2, ratingQuoteId: "rating_q_2" } });
});

it("keeps the pay button in its place while stars are chosen", () => {
  const { at, under } = result.places;
  expect(at).toEqual(Array(6).fill(at[0]));
  expect(under).toBe(true);
});

it("sends the files of a public note only while the file field shows them", () => {
  expect(result.filesKept.sent?.files.map(file => file.name)).toEqual(["notes.txt"]);
  expect(result.files.chosenBefore).toBe("1");
  expect(result.files.chosenAfter).toBe("0");
  expect(result.files.sent).toMatchObject({ note: "Please fix the title.", files: [] });
});
