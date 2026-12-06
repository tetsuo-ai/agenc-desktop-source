/**
 * rt13-a bug 3: a delivery showed raw Markdown in the buyer's and the seller's
 * job views ("#", "**", "*", "---", a backticked path). A delivery is shown as
 * plain text the way the submit card shows it: the words stay, the markers go,
 * an https link stays a link, an agenc:// link goes behind Details. It stays
 * text, never markup.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { plainPreview } from "../src/renderer/src/components/market/deliveryPreview.js";
import { DeliveryText } from "../src/renderer/src/components/market/DeliveryText.js";
import { JobDelivery } from "../src/renderer/src/components/market/MarketJobs.js";
import { DeliveryManifest } from "../src/renderer/src/components/market/DeliveryManifest.js";
import { ContestEntries } from "../src/renderer/src/components/market/ContestEntries.js";
import type { JobResult, JobView } from "../src/vendor/agenc-wallet/types.js";
import type { ReviewQuote } from "../src/vendor/agenc-wallet/reviews.js";
import { outputAgreementCriterion } from "../src/vendor/agenc-wallet/job-exchange.js";
import { measureInLook } from "./helpers/look-page.js";

const HAIKU = [
  "# Lighthouse",
  "",
  "**White light sweeps the dark,**",
  "*Syllables of salt and stone*",
  "* one more line",
  "- a dash line",
  "",
  "---",
  "",
  "Saved to `/work/outbox/sea-haiku.txt`. See [the notes](https://example.com/notes) or <https://example.com/raw>.",
  "Result file [sea-haiku.txt](agenc://artifact/sha256/abc123) and agenc://artifact/sha256/def456",
  "***",
  "<b>not markup</b>",
].join("\n");

const markers = /(^|\n)\s*(#|-{3,}|\*{3,}|\*\s)|\*\*|`|agenc:\/\//u;

describe("a delivery in plain words", () => {
  it("names only the required files still missing from the checked delivery", () => {
    const acceptance = [outputAgreementCriterion({ requiredFiles: ["welcome.txt", "report.csv"], allowTextOnly: false })];
    const job = { id: "job_1", role: "buying", status: "delivered", acceptance } as JobView;
    const report = { name: "report.csv", sha256: "1".repeat(64), type: "text/csv", bytes: 42 };
    const result = { text: HAIKU, uri: null, hash: "2".repeat(64), files: [report], verified: true };
    const show = (given = result, forJob = job) => renderToStaticMarkup(createElement(JobDelivery, { job: forJob, result: given, whole: "idle", onWhole: () => {} }));
    expect(show()).toContain("Missing: welcome.txt</p>");
    expect(show({ ...result, files: [...result.files, { ...report, name: "welcome.txt", sha256: "3".repeat(64) }] })).not.toContain("Missing:");
    expect(show({ ...result, verified: false })).not.toContain("Missing:");
    expect(show(result, { ...job, previewTruncated: true })).not.toContain("Missing:");
  });

  it("uses the wallet's file check only for the delivery under review", () => {
    const acceptance = [outputAgreementCriterion({ requiredFiles: ["report.csv"], allowTextOnly: false })];
    const job = { id: "job_1", role: "buying", status: "delivered", acceptance } as JobView;
    const result = { text: HAIKU, uri: null, hash: "2".repeat(64), files: [], verified: true };
    const show = (missingRequiredFiles: string[], deliveryHash = result.hash) => {
      const review = { deliveryHash, missingRequiredFiles } as ReviewQuote & { missingRequiredFiles: string[] };
      return renderToStaticMarkup(createElement(JobDelivery, { job, result, review, whole: "idle", onWhole: () => {} }));
    };
    expect(show(["welcome.txt"])).toContain("Missing: welcome.txt</p>");
    expect(show([])).not.toContain("Missing:");
    expect(show(["welcome.txt"], "stale")).toContain("Missing: report.csv</p>");
  });
  it("keeps the words and drops the markers", () => {
    const { text, links } = plainPreview(HAIKU);
    expect(text).not.toMatch(markers);
    expect(text).toContain("Lighthouse\n\nWhite light sweeps the dark,\nSyllables of salt and stone\n- one more line\n- a dash line");
    expect(text).toContain("Saved to /work/outbox/sea-haiku.txt. See the notes (https://example.com/notes) or https://example.com/raw.");
    expect(text).toContain("Result file sea-haiku.txt and");
    expect(text).toContain("<b>not markup</b>");
    expect(links).toEqual(["agenc://artifact/sha256/abc123", "agenc://artifact/sha256/def456"]);
  });

  it("shows text, https links as links and agenc:// links behind Details", () => {
    const html = renderToStaticMarkup(createElement(DeliveryText, { text: HAIKU }));
    const shown = html.replace(/<details[\s\S]*<\/details>/u, "");
    expect(shown).not.toMatch(/\*\*|`|# Lighthouse|---|agenc:\/\//u);
    expect(shown).toContain("&lt;b&gt;not markup&lt;/b&gt;");
    expect(shown).not.toContain("<b>");
    expect(shown).toMatch(/<button[^>]*>https:\/\/example\.com\/notes<\/button>/u);
    expect(html).toMatch(/<details[^>]*><summary>Details<\/summary>[\s\S]*agenc:\/\/artifact\/sha256\/abc123/u);
  });

  for (const role of ["buying", "working"] as const) {
    it(`reads plainly in the ${role === "buying" ? "buyer's" : "seller's"} job view`, () => {
      const job = { id: "job_1", role, title: "Sea haiku" } as unknown as JobView;
      const result = { text: HAIKU, textTruncated: true, uri: "agenc://artifact/sha256/abc123", files: [], verified: true } as unknown as JobResult;
      const html = renderToStaticMarkup(createElement(JobDelivery, { job, result, whole: "idle", onWhole: () => {} }));
      const shown = html.replace(/<details[\s\S]*?<\/details>/gu, "");
      expect(shown).not.toMatch(/\*\*|`|# Lighthouse|---|agenc:\/\//u);
      expect(shown).toContain("White light sweeps the dark,");
      expect(shown).toContain("Show all of it");
      expect(html).toContain("agenc://artifact/sha256/abc123");
    });
  }

  it("reads plainly in a contest entry, its agenc:// address behind Details", () => {
    const job = {
      id: "j1", kind: "request", role: "buying", status: "delivered", title: "Sea haiku", agentId: "",
      price: { lamports: "1000000", usdCents: 10 },
      terms: { contest: { maxEntries: 2, entryDepositLamports: "10000000", releaseAt: 2_000_000_000 }, deadline: 1, reviewWindowSecs: 86400, eligibility: null, listingDurationSecs: null },
      contestEntries: [{ id: "e1", worker: "W1", recipient: "R1", hash: "d5c2aa", dataHex: "00", submittedAt: 1_800_000_000, status: "submitted",
        text: HAIKU, uri: "agenc://artifact/sha256/abc123" }],
    } as unknown as JobView;
    const html = renderToStaticMarkup(createElement(ContestEntries, { job, refresh: () => {} }));
    const shown = html.replace(/<details[\s\S]*?<\/details>/gu, "");
    expect(shown).not.toMatch(/\*\*|`|# Lighthouse|---|agenc:\/\/|Open verified delivery/u);
    expect(shown).toContain("White light sweeps the dark,");
    expect(html).toContain("agenc://artifact/sha256/abc123");
  });

  it("shows the missing files the wallet checked for a contest entry", () => {
    const job = {
      id: "j1", kind: "request", role: "buying", status: "delivered",
      terms: { contest: { maxEntries: 2, releaseAt: 2_000_000_000 } },
      contestEntries: [{ id: "e1", worker: "W1", recipient: "R1", hash: "d5c2aa", dataHex: "00", submittedAt: 1_800_000_000,
        status: "submitted", text: HAIKU, uri: null, missingRequiredFiles: ["welcome.txt"] }],
    } as unknown as JobView;
    const html = renderToStaticMarkup(createElement(ContestEntries, { job, refresh: () => {} }));
    expect(html).toContain("Missing: welcome.txt</p>");
  });
  it("reads plainly in the inspected delivery (Delivered work)", () => {
    const html = renderToStaticMarkup(createElement(DeliveryManifest, { text: HAIKU, files: [], repairs: [], verified: true, reviewEndsAt: null, onRetry: () => {}, onRead: async () => {} }));
    const shown = html.replace(/<details[\s\S]*?<\/details>/gu, "");
    expect(shown).not.toMatch(/\*\*|`|# Lighthouse|---|agenc:\/\//u);
    expect(shown).toContain("White light sweeps the dark,");
  });
});

it("rechecks an arrived file without reopening the job and pays only with current terms", async () => {
  const { dark } = await measureInLook(`
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { MarketJobs } from "./src/renderer/src/components/market/MarketJobs";
    window.measure = async () => {
      const money = { lamports: "1000000", usdCents: 10 };
      const hash = "a".repeat(64);
      const file = { name: "report.csv", sha256: "b".repeat(64), bytes: 42, type: "text/csv" };
      const job = { id: "job", kind: "request", role: "buying", status: "delivered", title: "Report", agentId: "",
        task: "task", price: money, request: "Write a report", acceptance: [], updatedAt: 1,
        canApprove: true, canRefund: true, canAskChanges: true, rating: null, ratingCost: null,
        result: { text: "Report", uri: null, hash, verified: true, files: [file] } };
      let available = false;
      const paid = [];
      window.agenc.marketCall = async (method, params) => {
        if (method === "jobs.get") return { ok: true, result: { job } };
        if (method === "jobs.approve") { paid.push(params); return { ok: true, result: { job } }; }
        return { ok: true, result: { termsAvailable: true, historyAvailable: true, entries: [],
          quote: { id: "review", canPay: available, deliveryHash: hash, submissionCount: 1,
            missingRequiredFiles: available ? [] : [file.name], actions: ["reject", "change"], fee: money } } };
      };
      const button = text => [...document.querySelectorAll("button")].find(row => row.textContent.trim().startsWith(text));
      const waitFor = async check => {
        for (let i = 0; i < 100; i++) {
          if (check()) return;
          await new Promise(resolve => setTimeout(resolve, 20));
        }
        throw Error(document.body.innerText);
      };
      const root = createRoot(document.getElementById("root"));
      root.render(<MarketJobs data={{ overview: { agents: [] }, buying: [job], working: [] }} role="buying"
        onRole={() => {}} focusJobId={null} onFocused={() => {}} onFindSomeone={() => {}} refresh={() => {}} />);
      try {
        await waitFor(() => document.body.innerText.includes("Missing: report.csv"));
        const blocked = !button("Approve and pay") && paid.length === 0;
        available = true;
        const checkFiles = button("Check the delivery again");
        if (!checkFiles) throw Error("No way to recheck the delivery from the open job.");
        checkFiles.click();
        await waitFor(() => button("Approve and pay") && !button("Approve and pay").disabled);
        button("Approve and pay").click();
        await waitFor(() => paid.length > 0);
        return { blocked, stillMissing: document.body.innerText.includes("Missing: report.csv"), paid };
      } finally { root.unmount(); }
    };
  `, { dark: "theme-dark" });
  expect(dark).toEqual({ blocked: true, stillMissing: false, paid: [{ jobId: "job", quoteId: "review" }] });
}, 40_000);

describe("the worker's held result (rt13-a 3, the place the job views' fix left out)", () => {
  it("shows its text through DeliveryText, never raw in a pre", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../src/renderer/src/components/market/HeldResult.tsx", import.meta.url), "utf8");
    expect(source).toContain("<DeliveryText text={result.text} />");
    expect(source).not.toMatch(/<pre[^>]*>\{result\.text\}<\/pre>/u);
  });
});
