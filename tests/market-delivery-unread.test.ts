// 0.1.23 (mainnet test of 0.1.22), on a tester's Mac, deliveries from workers outside the owner's
// computers (T2, T5) showed no delivery text in the job, only a fingerprint. The wallet now says why such a delivery
// cannot be read (`JobView.deliveryUnread`), and the job says so where the delivery would be, offers only the buttons
// that can work for it (no "Approve and pay" for what cannot be read), and keeps the fingerprint behind Details.
import { beforeAll, expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page";

/** The reason that stands in the field when a decision opens, the part of it that is selected, and whether it can be sent so. */
interface Begins { readonly note: string; readonly selected: string; readonly ready: boolean }

interface Shown {
  readonly text: string;
  readonly buttons: readonly string[];
  /** The buttons that stand out. */
  readonly first: readonly string[];
  /** With a reason written: whether "Yes, turn it down" and Ask for changes' "Send" can be pressed, and what the job said. */
  readonly turnDown?: { readonly disabled: boolean; readonly text: string; readonly buttons: readonly string[]; readonly begins: Begins };
  readonly change?: { readonly disabled: boolean; readonly text: string; readonly begins: Begins };
  /** What the wallet was asked to send. */
  readonly sent?: readonly unknown[];
}

interface Result {
  readonly failed?: string;
  readonly unread?: Shown;
  readonly mismatch?: Shown;
  readonly readable?: Shown;
  readonly otherDelivery?: Shown;
  readonly unreachable?: Shown;
  readonly declined?: Shown;
  readonly noPullRequest?: Shown;
}

let result: Result;
beforeAll(async () => {
  const { light } = await measureInLook<Result>(`
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import { MarketJobs } from "./src/renderer/src/components/market/MarketJobs";
    window.measure = async () => {
      const usd = n => ({ lamports: String(n * 100000), usdCents: n });
      const wait = async (f, ms = 6000, what = "") => { for (let i = 0; i < ms / 20; i++) { if (f()) return; await new Promise(r => setTimeout(r, 20)); } throw Error("timeout " + what + ": " + (document.querySelector("#root") || document.body).textContent.slice(-800)); };
      const hash = "40".repeat(32);
      // One deadline for every read, as the wallet answers: one that moves between two reads is a changed offer.
      const deadline = Date.now() + 15 * 3600000;
      const job = (result, extra) => ({ id: "job_cat", kind: "request", role: "buying", status: "delivered",
        statusText: "Delivered. Approve it to pay the provider. If nobody reviews it, it is paid in 15 hours.",
        title: "Write a limerick about a cat", agentId: "", task: "Task1111111111111111111111111111111", price: usd(47), request: "Write a limerick about a cat.",
        acceptance: [], rating: null, ratingCost: null, canApprove: true, canRefund: true, canAskChanges: true, canRate: false, canDispute: false,
        approvalInMarket: true, autoApproveAt: deadline, autoRefundAt: null, reviewEndsAt: null, updatedAt: 1, createdAt: 1, error: null, turnDown: null,
        result, ...extra });
      const sent = [];
      const errors = [];
      const said = console.error;
      console.error = (...parts) => { errors.push(parts.map(String).join(" ").slice(0, 400)); said(...parts); };
      window.addEventListener("error", (event) => errors.push(String(event.error && event.error.stack || event.message).slice(0, 600)));
      const write = (field, value) => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      };
      const button = (label) => [...document.querySelector(".market-job-panel").querySelectorAll("button")].find(b => b.textContent.trim() === label);
      // Opens a decision, writes its reason, and reads whether it can be sent; sends the turn-down when asked to.
      const decide = async (open, yes, send, own = true) => {
        button(open).click();
        await wait(() => document.querySelector(".market-job-panel textarea"), 6000, open);
        await new Promise(r => setTimeout(r, 300));
        const field = document.querySelector(".market-job-panel textarea");
        const begins = { note: field.value, selected: field.value.slice(field.selectionStart, field.selectionEnd), ready: !button(yes).disabled };
        if (own) write(field, "Nothing was uploaded for this delivery.");
        await new Promise(r => setTimeout(r, 300));
        const panel = document.querySelector(".market-job-panel");
        const out = { disabled: button(yes).disabled, text: panel.innerText, buttons: [...panel.querySelectorAll("button")].map(b => b.textContent.trim()), begins };
        if (send && !out.disabled) { button(yes).click(); await wait(() => sent.length > 0, 6000, "sent"); }
        else { button("Never mind").click(); await new Promise(r => setTimeout(r, 100)); }
        return out;
      };
      const show = async (shown, send = false, own = true) => {
        sent.length = 0;
        window.agenc.marketCall = async (method, params) => {
          if (method === "jobs.reviewRecord") return { ok: true, result: { quote: { id: "review_q", canPay: true, deliveryHash: hash, submissionCount: 1,
            submissionBound: true, actions: ["reject", "change"], fee: usd(1), rejectionTotal: usd(1), disputeTotal: usd(83), rejectionRent: usd(0),
            disputeRent: usd(11), bond: usd(71), reviewEndsAt: deadline, reviewWindowSeconds: 86400, estimatedResubmitBy: null,
            costs: [], total: usd(1) }, termsAvailable: true, entries: [], historyAvailable: true, resubmitBy: null, draft: null } };
          if (method === "jobs.get") return { ok: true, result: { job: shown } };
          if (method === "jobs.confirmReview") { sent.push(params); return { ok: true, result: { job: shown } }; }
          return { ok: true, result: null };
        };
        document.getElementById("root").innerHTML = "<div></div>";
        const root = createRoot(document.getElementById("root").firstChild);
        flushSync(() => root.render(<MarketJobs data={{ overview: { capabilities: ["money-operations"], agents: [] },
          approvals: [], buying: [shown], working: [], activity: [] }} role="buying" onRole={() => {}} focusJobId={shown.id} onFocused={() => {}} onFindSomeone={() => {}} refresh={() => {}} />));
        const panel = () => document.querySelector(".market-job-panel");
        await wait(() => panel() && [...panel().querySelectorAll("button")].some(b => b.textContent.trim() === "Turn it down"), 6000, "shown");
        await new Promise(r => setTimeout(r, 300));
        const words = (which) => [...panel().querySelectorAll(which)].map(b => b.textContent.trim());
        const out = { text: panel().innerText, buttons: words("button"), first: words(".market-button-primary") };
        out.change = await decide("Ask for changes", "Send", false);
        out.turnDown = await decide("Turn it down", "Yes, turn it down", send, own);
        out.sent = sent.slice();
        root.unmount();
        return out;
      };
      try {
        const unread = await show(job(null, { deliveryUnread: "unpublished" }), true);
        const mismatch = await show(job(null, { deliveryUnread: "mismatch" }));
        const readable = await show(job({ text: "A cat on a mat in the sun", uri: null, hash, verified: true, files: [], textTruncated: false }));
        const otherDelivery = await show(job({ text: "A cat on a mat in the sun", uri: null, hash: "41".repeat(32), verified: true, files: [], textTruncated: false }));
        const unreachable = await show(job(null, { deliveryUnread: "unreachable" }));
        const declined = await show(job({ text: "I'm sorry, but I can't assist with that request.", uri: null, hash, verified: true, files: [], textTruncated: false }, { deliveryLack: "declined" }), true, false);
        const noPullRequest = await show(job({ text: "The change is described here.", uri: null, hash, verified: true, files: [], textTruncated: false }, { deliveryLack: "no_pull_request" }), true);
        return { unread, mismatch, readable, otherDelivery, unreachable, declined, noPullRequest };
      } catch (error) {
        return { failed: (String(error).slice(0, 800) + " " + errors.join(" | ")).slice(0, 2000) };
      }
    };
  `, { light: "platform-mac tl-motion tl-look" });
  result = light!;
}, 120000);

it("says why an outside worker's delivery cannot be read, what to do, and when it is paid by itself", () => {
  expect(result.failed).toBeUndefined();
  const { text } = result.unread!;
  expect(text).toContain("The provider did not publish this delivery where Market can read it, so it cannot be shown here.");
  expect(text).toContain("Nothing can be read for this delivery: only its fingerprint was recorded. You can turn it down or ask for changes without reading it.");
  expect(text).toMatch(/If nobody reviews it, it is paid in 1[45] hours\./);
  // The fingerprint is never the delivery: it shows nowhere in the job's text.
  expect(text).not.toContain("40".repeat(32));
  expect(text).not.toMatch(/[–—]/);
});

it("offers no Approve and pay for a delivery that cannot be read, and keeps the other decisions", () => {
  expect(result.unread!.buttons.some(label => label.startsWith("Approve and pay"))).toBe(false);
  expect(result.unread!.buttons).toEqual(expect.arrayContaining(["Turn it down", "Ask for changes"]));
  // A delivery that can be read shows its text and can be approved as before.
  expect(result.readable!.text).toContain("A cat on a mat in the sun");
  expect(result.readable!.text).not.toContain("cannot be shown here");
  expect(result.readable!.buttons.some(label => label.startsWith("Approve and pay"))).toBe(true);
});

// 12-25, seven requests on mainnet were answered with "I'm sorry, but I can't assist with that request." alone.
it("lets Turn it down stand out, not the payment, for a delivery that only declines the work", () => {
  const declined = result.declined!;
  expect(declined.text).toContain("This delivery only says that the work was not done. Turn it down before ");
  expect(declined.first).toEqual(["Turn it down"]);
  // Paying stays the person's choice.
  expect(declined.buttons.some(label => label.startsWith("Approve and pay"))).toBe(true);
  expect(result.readable!.first).toEqual([expect.stringMatching(/^Approve and pay/)]);
});

// Market read the delivery and knows what it lacks, so nobody has to type it.
it("begins the turn-down with what the delivery lacks, and lets the person's own words take its place", () => {
  const reason = "This delivery only says that the work was not done.";
  expect(result.declined!.turnDown!.begins).toEqual({ note: reason, selected: reason, ready: true });
  expect(result.declined!.sent).toEqual([{ jobId: "job_cat", review: { action: "reject", quoteId: "review_q", note: reason, attachments: [], files: [] } }]);
  const link = "I asked for a GitHub pull request. This delivery has no link to one.";
  expect(result.noPullRequest!.turnDown!.begins).toEqual({ note: link, selected: link, ready: true });
  expect(result.noPullRequest!.sent).toEqual([{ jobId: "job_cat", review: { action: "reject", quoteId: "review_q", note: "Nothing was uploaded for this delivery.", attachments: [], files: [] } }]);
  // Any other delivery, and a request for changes, begin with an empty reason as before.
  const empty = { note: "", selected: "", ready: false };
  for (const shown of [result.unread!, result.mismatch!, result.readable!]) expect(shown.turnDown!.begins).toEqual(empty);
  for (const shown of [result.declined!, result.noPullRequest!, result.readable!]) expect(shown.change!.begins).toEqual(empty);
});

// 0.1.23, the same jobs on a tester's Mac: "Turn it down" opened, a reason was written, and "Yes, turn it down" stayed
// disabled, so the review deadline would pay the outside workers for nothing.
it("turns down or sends back a delivery nothing can be read for, with a reason, without reading it", () => {
  for (const shown of [result.unread!, result.mismatch!]) {
    expect(shown.turnDown).toMatchObject({ disabled: false });
    expect(shown.change).toMatchObject({ disabled: false });
    expect(shown.buttons.some(label => label.startsWith("Approve and pay"))).toBe(false);
  }
  // What goes is the turn-down of the delivery the costs are for, with the person's reason.
  expect(result.unread!.sent).toEqual([{ jobId: "job_cat", review: { action: "reject", quoteId: "review_q", note: "Nothing was uploaded for this delivery.", attachments: [], files: [] } }]);
  expect(result.mismatch!.text).toContain("What was found for this delivery is not what the provider recorded, so it is not shown.");
});

it("keeps every rule for a delivery that can be read, and reads first one that could not be fetched", () => {
  expect(result.readable!.turnDown).toMatchObject({ disabled: false });
  expect(result.readable!.change).toMatchObject({ disabled: false });
  // The fingerprint still guards a readable delivery: one shown that the costs are not for is not decided on.
  expect(result.otherDelivery!.turnDown).toMatchObject({ disabled: true });
  expect(result.otherDelivery!.change).toMatchObject({ disabled: true });
  // Not reachable just now: not decided on yet, and the job says to try again and when it is paid by itself.
  const later = result.unreachable!;
  expect(later.turnDown).toMatchObject({ disabled: true });
  expect(later.change).toMatchObject({ disabled: true });
  expect(later.text).toContain("The delivery could not be fetched right now. Market tries again by itself.");
  expect(later.text).not.toContain("without reading it");
  expect(later.turnDown!.text).toMatch(/The delivery could not be read yet, so this cannot be sent\. Try again in a moment\. If nobody reviews it, it is paid in 1[45] hours\./);
  expect(later.turnDown!.buttons).toContain("Try again");
  expect(later.buttons.some(label => label.startsWith("Approve and pay"))).toBe(false);
});
