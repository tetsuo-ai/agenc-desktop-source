// "Approve and pay" on a delivered posted request always does something (a tester's real test of 0.1.16:
// three clicks, no state change, no error). When the wallet could not read the payment terms yet, the
// press says so on the card and reads them again; nothing is paid until a payable quote for the delivery
// shown is there, and then the same button pays.
import { beforeAll, expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page";

interface Result {
  readonly failed?: string;
  readonly disabledBefore: boolean;
  readonly saidBefore: boolean;
  readonly saidAfterPress: string;
  readonly approveAfterFirstPress: unknown;
  readonly termsReads: number;
  readonly approve: unknown;
}

let result: Result;
beforeAll(async () => {
  const { dark } = await measureInLook<Result>(`
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import { MarketJobs } from "./src/renderer/src/components/market/MarketJobs";
    window.measure = async () => {
      const usd = n => ({ lamports: String(n * 100000), usdCents: n });
      const wait = async (f, ms = 4000) => { for (let i = 0; i < ms / 20; i++) { if (f()) return; await new Promise(r => setTimeout(r, 20)); } throw Error("timeout: " + document.body.innerText.slice(-800)); };
      const button = text => [...document.querySelectorAll("button")].find(b => b.textContent.trim().startsWith(text));
      const state = { approve: null, termsReads: 0, payable: false };
      const job = () => ({ id: "job_moon", kind: "request", role: "buying", status: "delivered", statusText: "Delivered. Approve it to pay $0.10.",
        title: "Write one line about the moon", agentId: "", task: "Task1111111111111111111111111111111", price: usd(10), request: "Write one line about the moon.",
        acceptance: [], rating: null, ratingCost: null, canApprove: true, canRefund: true, canAskChanges: false, canRate: false, canDispute: false,
        approvalInMarket: true, autoApproveAt: null, autoRefundAt: null, reviewEndsAt: null, updatedAt: 1, createdAt: 1, error: null, turnDown: null,
        result: { text: "The moon keeps its own hours.", uri: null, hash: "cd".repeat(32), verified: true, files: [], textTruncated: false } });
      window.agenc.marketCall = async (method, params) => {
        if (method === "jobs.reviewRecord") {
          if (params.termsOnly) state.termsReads += 1;
          // A slow marketplace: the wallet's terms read timed out, so it answered without terms.
          if (!state.payable) return { ok: true, result: { quote: null, termsAvailable: false, entries: [], historyAvailable: false, resubmitBy: null, draft: null } };
          return { ok: true, result: { quote: { id: "review_q", canPay: true, deliveryHash: "cd".repeat(32), submissionCount: 1, submissionBound: true,
            actions: ["reject"], fee: usd(1), costs: [], total: usd(1) }, termsAvailable: true, entries: [], historyAvailable: true } };
        }
        if (method === "jobs.get") return { ok: true, result: { job: job() } };
        if (method === "jobs.approve") { state.approve = params; return { ok: true, result: { job: { ...job(), status: "paid" } } }; }
        return { ok: true, result: null };
      };
      document.getElementById("root").innerHTML = "<div></div>";
      const root = createRoot(document.getElementById("root").firstChild);
      flushSync(() => root.render(<MarketJobs data={{ overview: { capabilities: ["money-operations"], agents: [] },
        approvals: [], buying: [job()], working: [], activity: [] }} role="buying" onRole={() => {}} focusJobId={null} onFocused={() => {}} onFindSomeone={() => {}} refresh={() => {}} />));
      try {
        await wait(() => button("Approve and pay $0.10") && state.termsReads >= 1);
        await new Promise(r => setTimeout(r, 200));
        const disabledBefore = button("Approve and pay $0.10").disabled;
        const saidBefore = document.body.innerText.includes("The payment terms could not be read yet.");
        const readsBefore = state.termsReads;
        button("Approve and pay $0.10").click();
        await wait(() => document.querySelector(".market-job-panel [role=alert], .market-job-panel .market-error"));
        const saidAfterPress = document.querySelector(".market-job-panel [role=alert], .market-job-panel .market-error").textContent;
        await wait(() => state.termsReads > readsBefore);
        const approveAfterFirstPress = state.approve;
        state.payable = true;
        button("Approve and pay $0.10").click();
        await wait(() => state.termsReads > readsBefore + 1 || state.approve, 8000);
        await wait(() => { if (!state.approve && button("Approve and pay $0.10") && !button("Approve and pay $0.10").disabled) button("Approve and pay $0.10").click(); return state.approve; }, 8000);
        return { disabledBefore, saidBefore, saidAfterPress, approveAfterFirstPress, termsReads: state.termsReads, approve: state.approve };
      } catch (error) {
        return { failed: String(error).slice(0, 600), approve: state.approve, termsReads: state.termsReads };
      } finally { root.unmount(); }
    };
  `, { dark: "theme-dark" });
  result = dark!;
}, 120000);

it("keeps the button live and says why it cannot pay yet", () => {
  expect(result.failed).toBeUndefined();
  expect(result.disabledBefore).toBe(false);
  expect(result.saidBefore).toBe(true);
  expect(result.saidAfterPress).toMatch(/The payment terms could not be read\. Market is reading them again\./);
  expect(result.approveAfterFirstPress).toBeNull();
});

it("pays once the terms are read, with the quote for the delivery shown", () => {
  expect(result.termsReads).toBeGreaterThanOrEqual(2);
  expect(result.approve).toEqual({ jobId: "job_moon", quoteId: "review_q" });
});
