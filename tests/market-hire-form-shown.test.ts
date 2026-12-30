// The hire and post forms ask the wallet for a quote of what they show.
// - Private files: the quote carries the approved files' commitment only while the form lists those files.
// - Payer: when the agents that can pay change under an open form (inquiry terms name their own buyer),
//   the form takes a payer that is offered, reads a quote for it and can hire.
// - Limit: a dollar limit is sent only when the person set one. The shown price is read earlier than the quote, so a
//   limit made from it refused services whenever SOL had risen a little (mainnet, 2026-12-30).
import { beforeAll, expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page";

interface Result {
  readonly files: { readonly staged: string | null; readonly listed: string[]; readonly afterOther: string | null; readonly listedOther: string[];
    readonly restaged: string | null; readonly afterBad: string | null; readonly listedBad: string[]; readonly late: string | null };
  readonly payer: { readonly first: string; readonly narrowed: string | null; readonly canHire: boolean; readonly confirmed: string; readonly failed?: string };
  readonly limits: (number | null)[];
}
let result: Result;

beforeAll(async () => {
  const { dark } = await measureInLook<Result>(`
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import { HireForm, PostRequestForm } from "./src/renderer/src/components/market/MarketHire";
    window.measure = async () => {
      const usd = n => ({ lamports: String(n * 100000), usdCents: n });
      const wait = async f => { for (let i = 0; i < 150; i++) { if (f()) return; await new Promise(r => setTimeout(r, 20)); } throw Error("timeout: " + document.body.innerText.slice(-800)); };
      const button = text => [...document.querySelectorAll("button")].find(b => b.textContent.trim().startsWith(text));
      const write = text => {
        const area = document.querySelector("textarea");
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(area, text);
        area.dispatchEvent(new Event("input", { bubbles: true }));
      };
      const approval = (id, service) => ({ id, jobId: "job-" + id, terms: { deadline: Math.floor(Date.now() / 1000) + 600, reviewWindowSecs: 60, listingDurationSecs: 600 },
        service, price: usd(20), fees: usd(1), deposits: usd(2), fromMain: usd(22), expiresAt: Date.now() + 60000 });
      const out = {};

      // Private files on the post form.
      {
        document.getElementById("root").innerHTML = "<div></div>";
        const quotes = []; let stages = 0, hold = null;
        window.agenc.marketPrivateProcessing = async () => "On this device";
        window.agenc.marketCall = async (method, params) => {
          if (method === "jobs.stageInputs") { const n = ++stages; if (hold) await new Promise(done => { hold = done; }); return { ok: true, result: { version: 1, commitment: "commit-" + n, required: true } }; }
          if (method === "wallet.quotePost") { quotes.push(params.privateCommitment ?? null); return { ok: true, result: { approval: { ...approval("q" + quotes.length, null), request: params.request, agentId: "", price: usd(params.reward.usdCents) } } }; }
          return { ok: true, result: null };
        };
        const root = createRoot(document.getElementById("root").firstChild);
        flushSync(() => root.render(<PostRequestForm initial="Totals for March." confirm={async () => ({})} onPosted={() => {}} onCancel={() => {}} refresh={() => {}} />));
        const money = document.querySelector(".market-dollar input");
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(money, "5");
        money.dispatchEvent(new Event("input", { bubbles: true }));
        const choose = files => {
          const input = document.querySelector('input[aria-label="Add private files"]');
          const transfer = new DataTransfer();
          for (const [name, text] of files) transfer.items.add(new File([text], name, { type: "text/plain" }));
          input.files = transfer.files;
          input.dispatchEvent(new Event("change", { bubbles: true }));
        };
        const listed = () => [...document.querySelectorAll('[aria-label="Job inputs"] li')].map(li => li.textContent.split(" ")[0]).filter(name => name.includes("."));
        const settled = async () => { const n = quotes.length; await wait(() => quotes.length > n).catch(() => {}); await new Promise(r => setTimeout(r, 350)); return quotes[quotes.length - 1]; };
        await wait(() => quotes.length === 1 && document.querySelector('input[aria-label="Add private files"]') && !document.querySelector('input[aria-label="Add private files"]').disabled);
        choose([["ledger.csv", "a,b"]]);
        await wait(() => button("Approve these files"));
        button("Approve these files").click();
        await wait(() => quotes[quotes.length - 1] === "commit-1");
        const staged = quotes[quotes.length - 1], listedFirst = listed();
        // Other files are chosen and not approved: the card lists them, so the quote stops naming the old ones.
        choose([["other.csv", "c,d"]]);
        const afterOther = await settled(), listedOther = listed();
        button("Approve these files").click();
        await wait(() => quotes[quotes.length - 1] === "commit-2");
        const restaged = quotes[quotes.length - 1];
        // A refused selection empties the list.
        choose([["bad name.csv", "x"]]);
        const afterBad = await settled(), listedBad = listed();
        // A staging that answers after another selection was made is dropped.
        choose([["slow.csv", "e,f"]]);
        await wait(() => button("Approve these files"));
        hold = () => {};
        button("Approve these files").click();
        await wait(() => stages === 3);
        const release = hold; hold = null;
        document.querySelector('input[aria-label="Add private files"]').disabled = false;
        choose([["bad name.csv", "x"]]);
        release();
        const late = await settled();
        out.files = { staged, listed: listedFirst, afterOther, listedOther, restaged, afterBad, listedBad, late };
        root.unmount();
      }

      // The payer of an open hire form.
      {
        document.getElementById("root").innerHTML = "<div></div>";
        const service = { listing: "Listing1111", provider: "Seller1111", version: "3", name: "Editing", summary: null, description: null, category: null, rating: null,
          ratingCount: 0, jobsDone: 0, inputs: [], outputs: [], terms: [], tags: [], details: "ready", price: usd(20), record: "unavailable", deliverySecs: 600 };
        const asked = []; let confirmed = "";
        window.agenc.marketPrivateProcessing = undefined;
        window.agenc.marketCall = async (method, params) => {
          if (method === "wallet.quoteHire") { asked.push(params.agentId); return { ok: true, result: { approval: { ...approval("quote-for-" + params.agentId, service), request: params.request, agentId: params.agentId } } }; }
          return { ok: true, result: null };
        };
        const a = { id: "a", name: "Default agent", address: "AddrA" }, b = { id: "b", name: "Inquiry agent", address: "AddrB" };
        const root = createRoot(document.getElementById("root").firstChild);
        const draw = payers => flushSync(() => root.render(<HireForm service={service} payers={payers} chatAgentId="a"
          onHired={() => {}} onCancel={() => {}} onProvider={() => {}} onListing={() => {}} refresh={() => {}} confirm={async id => { confirmed = id; return {}; }} />));
        draw([a, b]);
        write("Edit this.");
        await wait(() => asked.length === 1);
        const first = asked[0];
        try {
          draw([b]);
          await wait(() => asked.length === 2 && button("Hire for") && !button("Hire for").disabled);
          const canHire = !button("Hire for").disabled;
          button("Hire for").click();
          await wait(() => confirmed);
          out.payer = { first, narrowed: asked[1], canHire, confirmed };
        } catch (error) {
          out.payer = { first, narrowed: asked[1] ?? null, canHire: !!button("Hire for") && !button("Hire for").disabled, confirmed, failed: String(error).slice(0, 200) };
        }
        root.unmount();
      }
      // The dollar limit of a service whose shown price is a little lower than the quote's.
      {
        out.limits = [];
        const service = { listing: "Listing2222", provider: "Seller2222", version: "3", name: "Scanner", summary: null, description: null, category: null, rating: null,
          ratingCount: 0, jobsDone: 0, inputs: [], outputs: [], terms: [], tags: [], details: "ready", price: { lamports: "11788631", usdCents: 69.99 }, maxPriceCents: 69.9912, record: "unavailable", deliverySecs: 600 };
        window.agenc.marketCall = async (method, params) => {
          if (method === "wallet.quoteHire") out.limits.push(params.maxPriceCents ?? null);
          return { ok: true, result: null };
        };
        for (const maxPriceCents of [undefined, 500]) {
          document.getElementById("root").innerHTML = "<div></div>";
          const root = createRoot(document.getElementById("root").firstChild), before = out.limits.length;
          flushSync(() => root.render(<HireForm service={service} maxPriceCents={maxPriceCents} payers={[{ id: "a", name: "Default agent", address: "AddrA" }]} chatAgentId="a"
            onHired={() => {}} onCancel={() => {}} onProvider={() => {}} onListing={() => {}} refresh={() => {}} confirm={async () => ({})} />));
          write("Check one file.");
          await wait(() => out.limits.length > before);
          root.unmount();
        }
      }
      return out;
    };
  `, { dark: "theme-dark" });
  result = dark!;
}, 120000);

it("quotes the approved private files only while the form lists them", () => {
  // Control: approved files are in the quote.
  expect(result.files.staged).toBe("commit-1");
  expect(result.files.listed).toEqual(["ledger.csv"]);
  // Other files listed and not approved, or a refused selection: no commitment in the quote.
  expect(result.files.listedOther).toEqual(["other.csv"]);
  expect(result.files.afterOther).toBeNull();
  expect(result.files.restaged).toBe("commit-2");
  expect(result.files.listedBad).toEqual([]);
  expect(result.files.afterBad).toBeNull();
  expect(result.files.late).toBeNull();
});

it("reads a quote for an offered payer when the chosen one is no longer offered", () => {
  expect(result.payer).toEqual({ first: "a", narrowed: "b", canHire: true, confirmed: "quote-for-b" });
});

it("sends a dollar limit only when the person set one", () => {
  expect(result.limits).toEqual([null, 500]);
});
