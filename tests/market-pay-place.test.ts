// "Approve and pay" is taken only when the button has stood in its place for a moment. A card before it that grows, or a
// longer line over the list, slides it under a pointer that was on its way to another button. The person's own scroll does not count.
import { beforeAll, expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page";

/** How far the button went on the screen, what the press right then paid, what the card said, and what a later press paid. */
interface Press { readonly went: number; readonly paid: readonly string[]; readonly note: boolean; readonly later: readonly string[] }
let result: Record<"still" | "scrolled" | "grown" | "grownBefore" | "line" | "lineBefore", Press>;
beforeAll(async () => {
  const { dark } = await measureInLook<typeof result>(`
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import { MarketJobs } from "./src/renderer/src/components/market/MarketJobs";
    import "./src/renderer/market.css";
    window.measure = async () => {
      const usd = n => ({ lamports: String(n * 100000), usdCents: n });
      const rest = ms => new Promise(r => setTimeout(r, ms));
      const wait = async f => { for (let i = 0; i < 100; i++) { if (f()) return; await rest(20); } throw Error("timeout: " + document.body.innerText.slice(-1500)); };
      const hash = "ab".repeat(32), long = "The provider sent a new delivery. ".repeat(12);
      const job = (id, words) => ({ id, kind: "hire", role: "buying", status: "delivered", statusText: "Delivered.", title: "Job " + id, agentId: "a1", request: words,
        task: "Task" + id, price: usd(500), provider: "p", canApprove: true, canRefund: true, canAskChanges: true, canRate: false, canDispute: false, approvalInMarket: true,
        autoApproveAt: null, autoRefundAt: null, reviewEndsAt: null, updatedAt: 1, createdAt: 1, error: null, turnDown: null, receiptUrl: null, rating: null,
        result: { text: "Done.", uri: null, hash, verified: true, files: [], textTruncated: false } });
      const press = async (change, after = 0) => {
        const paid = [];
        window.agenc.marketCall = async (method, params) => {
          if (method === "jobs.reviewRecord") return { ok: true, result: { quote: { id: "q-" + params.jobId, canPay: true, deliveryHash: hash,
            submissionCount: 1, submissionBound: true, actions: ["change", "reject"], fee: usd(1), costs: [], total: usd(1) }, termsAvailable: true, entries: [], historyAvailable: true } };
          if (method === "jobs.approve") { paid.push(params.jobId); return new Promise(() => {}); }
          return { ok: true, result: null };
        };
        document.getElementById("root").innerHTML = '<section class="market-workspace-panel" style="height: 420px"><div class="market-workspace"><p class="market-subtitle">Hire agents.</p><div></div></div></section>';
        const panel = document.querySelector(".market-workspace-panel");
        const root = createRoot(panel.querySelector("div > div"));
        const draw = words => flushSync(() => root.render(<MarketJobs data={{ overview: { capabilities: ["money-operations"], agents: [{ id: "a1", name: "Agent" }] },
          approvals: [], buying: [job("one", words), job("two", "A poem.")], working: [], activity: [] }} role="buying" onRole={() => {}} focusJobId={null} onFocused={() => {}} onFindSomeone={() => {}} refresh={() => {}} />));
        draw("A poem.");
        const pay = () => document.querySelectorAll("[data-market-pay]")[1];
        await wait(() => pay() && !pay().disabled);
        await rest(900);
        const before = pay().getBoundingClientRect().top;
        change({ panel, grow: () => draw(long), say: () => { panel.querySelector(".market-subtitle").textContent = long; } });
        if (after) await rest(after);
        const went = Math.round(pay().getBoundingClientRect().top - before);
        pay().click();
        await rest(60);
        const now = [...paid];
        const note = document.body.innerText.includes("Ready in a moment");
        await rest(800);
        if (!paid.length) pay().click();
        await rest(20);
        root.unmount();
        return { went, paid: now, note, later: [...paid] };
      };
      return {
        still: await press(() => {}),
        scrolled: await press(({ panel }) => { panel.scrollTop += 60; }),
        grown: await press(({ grow }) => grow()),
        grownBefore: await press(({ grow }) => grow(), 200),
        line: await press(({ say }) => say()),
        lineBefore: await press(({ say }) => say(), 200),
      };
    };
  `, { dark: "theme-dark" });
  result = dark!;
}, 60_000);

it("pays at once when the button stood still, also after the person scrolled", () => {
  expect(result.still).toEqual({ went: 0, paid: ["two"], note: false, later: ["two"] });
  expect(result.scrolled).toEqual({ went: -60, paid: ["two"], note: false, later: ["two"] });
});

it.each(["grown", "grownBefore", "line", "lineBefore"] as const)("does not take a press right after the button slid down: %s", how => {
  const { went, ...press } = result[how];
  expect(went).toBeGreaterThan(20);
  expect(press).toEqual({ paid: [], note: true, later: ["two"] });
});
