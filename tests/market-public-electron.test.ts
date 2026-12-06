import { it, expect } from "vitest";
import { measureInLook } from "./helpers/look-page.js";

it("pages the public catalog with custody disabled, then binds a buyer-selected provider reply to the card", async () => {
  const { locked: result } = await measureInLook<Record<string, unknown>>(String.raw`
  import React from "react";
  import { createRoot } from "react-dom/client";
  import { flushSync } from "react-dom";
  const usd = (cents) => ({ lamports: String(cents * 100000), usdCents: cents });
  const service = (name) => ({ listing: "L".repeat(32) + name.length, name, summary: null, description: null, category: null, tags: [],
    inputs: [], outputs: [], terms: [], details: "ready", price: usd(20), rating: null, ratingCount: 0, jobsDone: 0,
    provider: "P".repeat(32), deliverySecs: null });
  const settle = (ms = 120) => new Promise((done) => setTimeout(done, ms));
  const text = (el) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
  const mount = (element) => {
    const root = createRoot(document.getElementById("root"));
    flushSync(() => root.render(element));
    return root;
  };
  const out = {};
    import { PublicMarketBrowser } from "./src/renderer/src/components/market/PublicMarketBrowser.tsx";
    import { ListingInquiry } from "./src/renderer/src/components/market/ListingInquiry.tsx";
    import { InquiryCheckout } from "./src/renderer/src/components/market/InquiryCheckout.tsx";
    import { selectedListingTerms, listingMessageText } from "./src/vendor/agenc-wallet/listing-exchange.ts";
    const button = name => [...document.querySelectorAll("button")].find(b => b.textContent === name);
    const waitFor = async predicate => {
      for (let i = 0; i < 150; i++) { if (predicate()) return; await settle(20); }
      throw Error("Timed out reading " + predicate + ": " + document.body.innerText.slice(-900));
    };
    const type = async (label, value) => {
      const input = [...document.querySelectorAll("label")].find(el => el.textContent.includes(label)).querySelector("textarea");
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true })); await settle(20);
    };
    import { ed25519 } from "@noble/curves/ed25519.js";
    async function actor() {
      const keys = ed25519.keygen();
      const bytes = keys.publicKey;
      const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
      let n = bytes.reduce((x, b) => 256n * x + BigInt(b), 0n), address = "";
      while (n) { address = alphabet[Number(n % 58n)] + address; n /= 58n; }
      for (const b of bytes) { if (b) break; address = "1" + address; }
      return { address, async sign(message) {
        const bytes = ed25519.sign(new TextEncoder().encode(listingMessageText(message)), keys.secretKey);
        return { message, signature: btoa(String.fromCharCode(...new Uint8Array(bytes))) };
      }};
    }
    window.measure = async () => {
      const [buyer, seller, listing] = await Promise.all([actor(), actor(), actor()]);
      const identity = { listing: listing.address, version: "7", provider: seller.address };
      const issued = Date.now() - 7000;
      const heartbeat = await seller.sign({ ...identity, kind: "availability", issued, expires: issued + 120000,
        roomChecked: issued, startSeconds: 45, inquiries: true });
      const threads = [];
      const client = { read: async () => ({ identity, heartbeat, threads }), post: async message => {
        if (message.kind === "question") threads.push({ question: await buyer.sign(message) });
        else threads[0].reply = await seller.sign(message);
      }};
      const rows = Array.from({ length: 301 }, (_, i) => ({ ...service("Poem " + i), listing: i ? String(i) : identity.listing,
        deliverySecs: 600, record: "unavailable", availability: { identity, heartbeat: heartbeat.message } }));
      const live = rows.slice();
      let ranking, cursor;
      const search = async params => {
        if (params.query === identity.listing) return { services: [rows[0]], total: 1, networkFee: usd(1), discovery: "service-discovery-v1" };
        if (!params.offset) { ranking = live.slice(); cursor = crypto.randomUUID(); }
        else if (params.cursor !== cursor) throw Error("Restart the search.");
        const offset = params.offset || 0;
        return { services: ranking.slice(offset, offset + params.limit), cursor, total: ranking.length, networkFee: usd(1), discovery: "service-discovery-v1" };
      };
      let custodyCalls = 0;
      window.agenc = { marketCall: () => { custodyCalls++; throw Error("Secure storage unavailable"); } };
      const readTasks = async () => ({ ok: true, message: "One task", tasks: [{ pda: identity.listing, title: "Translate a poem",
        reward_usd: "$1.00", reward_sol: "0.01", min_reputation: 0, required_capabilities: "5" }] });
      const root = mount(<PublicMarketBrowser readServices={search} readTasks={readTasks} readInquiries={client.read}
        onSelectJob={task => {out.task = task;}} onSelectService={()=>{}} />);
      await waitFor(() => button("More services"));
      live.splice(50, 1);
      while (button("More services")) {
        const count = document.querySelectorAll("section > ul > li").length;
        button("More services").click();
        await waitFor(() => document.querySelectorAll("section > ul > li").length > count);
      }
      out.count = document.querySelectorAll("section > ul > li").length;
      out.missingFromLive = !!button("Poem 50");
      button("Poem 0").click(); await waitFor(() => document.body.innerText.includes("Room checked"));
      out.available = document.querySelector('[aria-label="Provider availability"]').innerText;
      button("Available tasks").click(); await waitFor(() => button("Check worker eligibility"));
      button("Check worker eligibility").click();
      out.custodyCalls = custodyCalls;
      const show = (el) => { flushSync(() => root.render(el)); };
      const form = (actor, onSelect) => <ListingInquiry identity={identity} address={actor.address} client={client} onSelect={onSelect}/>;
      show(form(buyer)); await waitFor(() => button("Send public question"));
      await type("Public question", "What formats?"); button("Send public question").click(); await waitFor(() => threads.length);
      show(form(seller)); await waitFor(() => button("Reply to this question")); button("Reply to this question").click(); await settle();
      await type("Public reply", "Choose a format."); await type("Optional terms", "Text format\nPDF format");
      button("Send provider reply").click(); await waitFor(() => threads[0].reply);
      let agreement;
      show(form(buyer, a => { agreement = a; })); await waitFor(() => document.querySelector('input[type=checkbox]'));
      document.querySelector('input[type=checkbox]').click(); await waitFor(() => agreement);
      const verified = await selectedListingTerms(agreement, identity, buyer.address, Date.now());
      window.agenc.marketCall = async (method, params) => {
        if (method !== "wallet.quoteHire") throw Error("Unexpected protected call");
        const inquiry = { ...await selectedListingTerms(params.listingAgreement, identity, buyer.address, Date.now()), payingCreator: "MainWallet1111" };
        return { ok: true, result: { approval: { id: "q", terms: { inquiry, deadline: Math.floor(Date.now()/1000)+600,
          reviewWindowSecs: 60, listingDurationSecs: 600, eligibility: null }, price: usd(20), fromMain: usd(22), fees: usd(1),
          deposits: usd(2), service: rows[0], expiresAt: Date.now()+60000 } } };
      };
      show(<InquiryCheckout agreement={agreement} service={rows[0]} buyer={{id:"buyer", name:"Buyer", address:buyer.address}}
        confirm={async () => {out.approved = true; return {};}} onHired={()=>{}} />);
      await type("Public hire brief", "Translate a poem");
      await waitFor(() => !button("Approve hire with selected terms")?.disabled);
      out.card = document.body.innerText;
      out.digest = verified.agreementHash;
      button("Approve hire with selected terms").click();
      return out;
    };
  `, { locked: "theme-dark" }, { disableSecureStorage: true });
  expect(result.error).toBeUndefined();
  expect(result).toMatchObject({ count: 301, missingFromLive: true, custodyCalls: 0, approved: true });
  expect(result.task).toBeTruthy();
  expect(result.available).toMatch(/Heartbeat \d+s ago.*Room checked/s);
  expect(result.available).toMatch(/Expires.*Estimated start/s);
  expect(result.card).toContain(result.digest);
  expect(result.card).toMatch(/Pays and reviews\s*MainWallet1111/);
  expect(result.card).toContain("Text format");
  expect(result.card).not.toContain("PDF format");
}, 60000);
