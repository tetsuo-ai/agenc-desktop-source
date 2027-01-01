import { expect, it } from "vitest";
import { LOOK_THEMES, measureInLook } from "../../../../../tests/helpers/look-page.js";

const themes = { light: LOOK_THEMES.light, dark: LOOK_THEMES.dark };
const options = { widths: [960, 1000, 1380], height: 980, focused: true };
const setup = String.raw`
  import React from "react";
  import { createRoot } from "react-dom/client";
  import { flushSync } from "react-dom";
  import "./src/renderer/market.css";
  import { hireApproval, poemAsk } from "./tests/fixtures/chat-cards-page.jsx";
  import { MarketPane } from "./src/renderer/src/components/market/MarketPane";
  import { forgetMarketPanel } from "./src/renderer/src/market";
  import { keepMarketPlace, keepMarketNotice } from "./src/renderer/src/components/market/openJobsMemory";
  import { SENT } from "./src/renderer/src/marketSubmissions";
  import { ServiceMeta } from "./src/renderer/src/components/market/ServiceDetails";
  import { RefreshQuote } from "./src/renderer/src/components/market/MarketHire";
  import { SellerReviewCard } from "./src/renderer/src/components/market/SellerQuote";
  import { workPayment } from "./src/renderer/src/components/market/plainWords";
  import { Report } from "./src/renderer/src/components/market/parts";
  import { MarketJobs } from "./src/renderer/src/components/market/MarketJobs";
  import { ChatApprovalCard } from "./src/renderer/src/components/market/ChatMarketCard";
  import { USDC_MINT } from "./src/vendor/agenc-wallet/format";
  const $ = query => document.querySelector(query);
  const all = query => [...document.querySelectorAll(query)];
  const rect = node => node.getBoundingClientRect();
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const wait = async condition => {
    for (let n = 0; n < 180; n++) { if (condition()) return; await sleep(20); }
    throw Error("Missing " + condition + " in " + document.body.innerText.slice(-600));
  };
  const button = words => all("button").find(b => b.textContent.trim() === words && rect(b).width);
  const usd = n => ({ lamports: String(n * 100000), usdCents: n });
  const token = units => ({ units, lamports: units, mint: USDC_MINT, decimals: 6, usdCents: null });
  const mock = () => ({ timeline: true, platform: "darwin", marketReport: async () => {},
    onMarketState: () => () => {}, onMarketEvent: () => () => {}, marketOfferAsks: async () => [],
    marketRoomPeer: async () => ({}), marketJobWorker: async () => null, marketJobDoors: async () => ({ available: false }) });
  const pane = children => <div className="market-workspace-panel" style={{width: innerWidth - 250, height: innerHeight}}>{children}</div>;
  const page = children => pane(<div className="market-workspace">{children}</div>);
  window.measure = async () => {
    const issues = [];
    const check = (condition, name) => { if (!condition) issues.push(name); };
    const root = createRoot($("#root"));
    const draw = children => flushSync(() => root.render(children));
    const fits = query => all(query).every(n => n.scrollWidth <= n.clientWidth + 1);
    try {
`;
const end = `
      return issues;
    } finally { root.unmount(); forgetMarketPanel(); }
  };
`;

it("keeps notifications still and opens the refused service, with compact controls on Home and Hire", async () => {
  const results = await measureInLook<string[]>(setup + String.raw`
    const offer = { id: "verse", name: "Poem", wanted: true, listed: true, listing: "L1", summary: "One verse.",
      price: token("3210000000"), approvalEndsAt: Date.now() / 1000 + 300, status: "live", statusText: "On offer.", renewal: "refused" };
    const worker = { id: "writer", name: "Ada", scope: null, budgetCents: 0, address: "B".repeat(32),
      balance: usd(500), usdcBalance: token("0"), held: usd(0), spent: usd(0), usdcSpent: token("4000000"), earned: usd(0),
      policy: { askAboveCents: 0, refill: { enabled: false, topUpToCents: 0, perDayCents: 0 } },
      earn: { enabled: true, state: "watching", lastError: null, jobsDone: 0, minPayCents: 10, setAside: usd(74),
        offers: [{ ...offer, id: "copy", name: "Copy", listing: "L2", renewal: "waiting" }, offer],
        offer, offerCost: usd(40), wordsCost: usd(10), retired: false, retire: null }, createdAt: 0 };
    const overview = { network: "mainnet", capabilities: ["money-operations"], usdcEnabled: true,
      main: { address: "A".repeat(32), balance: usd(5000), usdcBalance: token("3210000000"), spent: usd(0), usdcSpent: token("0") },
      agents: [worker], held: usd(0), solUsd: 100, offline: false, earning: "open", backup: { at: null, upToDate: false }, postCost: null };
    window.agenc = { ...mock(), marketState: async () => ({ status: "ready", network: "mainnet", message: null }),
      marketCall: async method => ({ ok: true, result: ({ overview, "approvals.page": { entries: [] }, "jobs.list": { jobs: [] },
        "wallet.pendingTransfers": [], "activity.list": { activity: [] }, "market.find": { services: [], total: 0, fee: null } })[method] ?? null }) };
    keepMarketPlace({ place: "notifications", role: "buying" });
    draw(pane(<MarketPane />));
    await wait(() => button("Edit on Home"));
    await sleep(250);
    const positions = () => all(".market-wait-actions .market-button").map(n => rect(n).top);
    const before = positions();
    keepMarketNotice(SENT, "submitted");
    await wait(() => $(".market-banner"));
    await sleep(220);
    check(before.length === 2 && positions().join() === before.join(), "Sent moved a row");
    $(".market-banner .market-close").click();
    await wait(() => !$(".market-banner"));
    check(positions().join() === before.join(), "Dismiss moved a row");
    button("Edit on Home").click();
    await wait(() => $('input[aria-label="What the buyer of Poem gets"]'));
    const field = $('input[aria-label="What the buyer of Poem gets"]');
    check(field === document.activeElement && rect(field).top > 0 && rect(field).bottom < innerHeight, "Wording field out of view");
    check(!$('input[aria-label="Price of Poem in USDC"]').value.includes(","), "Comma in service price input");
    check(!field.closest(".market-setting").innerText.includes("Renew approval"), "Refused retry");
    check($(".market-card").innerText.includes("3,210.00"), "Balance grouping");
    check(rect($(".market-balance-main")).top - rect($(".market-card-head")).bottom <= 17, "Empty card space");
    const last = $(".market-stats > div:last-child");
    check(last.innerText.includes("USDC spent") && rect(last).width >= rect($(".market-stats")).width - 1, "Orphan total");
    for (const selector of [".market-wallet-side > .market-actions button", ".market-home-tools > * > button"]) {
      const buttons = all(selector);
      check(buttons.length === 3 && new Set(buttons.map(b => rect(b).top)).size < 3, "Stacked " + selector);
    }
    check(fits(".market-wallet, .market-wallet-side, .market-card, .market-home-tools"), "Home overflow");
    check(all(".market-wallet-side > .market-actions button").every(b => rect(b).height <= 35), "A wallet button on two lines");
    // The dot says it. The words keep the ordinary ink.
    const words = $(".market-backup-text strong"), probe = document.createElement("i");
    probe.style.background = "var(--ui-accent)";
    words.append(probe);
    check(getComputedStyle(words, "::before").backgroundColor === getComputedStyle(probe).backgroundColor, "Backup marker");
    check(getComputedStyle(words).color !== getComputedStyle(probe).backgroundColor, "Coloured backup words");
    probe.remove();
    const quote = poemAsk().quote;
    const deposit = token("3210000000");
    const work = { agentId: "writer", action: "claim", job: { deposit, reward: deposit, releaseBy: null },
      charge: { lamports: "1000000000000", usdCents: null }, dailyRemaining: usd(5), flows: [] };
    draw(page(<>
      <div className="market-service-row"><div className="market-service-main"><ServiceMeta service={{
        ...hireApproval().service, record: "ready" }} /></div><Report kind="service" address="L1" /></div>
      <div className="market-hire-form"><RefreshQuote draft={{ ready: true, refresh() {} }} /></div>
      <div className="market-actions"><button className="market-button" data-worker="" {...workPayment("Take job", work)} /></div>
      <SellerReviewCard agentName="Ada" flow={{ review: { action: { minPayCents: 10 }, quote } }} />
    </>));
    button("Report").click();
    await wait(() => $(".market-report + small"));
    const meta = $(".market-service-meta");
    check(rect(meta).height <= parseFloat(getComputedStyle(meta).lineHeight) + 1, "Spare Hire line");
    check(rect(button("Refresh quote")).width < 180, "Form-wide refresh");
    check($(".market-seller-review").innerText.includes("Approve this transfer once"), "Limit advice");
    check($("[data-worker]").innerText.includes("3,210.00 USDC + 1,000 SOL") && fits(".market-actions"), "Worker amounts");
    check(fits(".market-hire-form, .market-service-row, .market-seller-review"), "Hire or funding overflow");
  ` + end, themes, options);
  for (const [look, issues] of Object.entries(results)) expect(issues, look).toEqual([]);
}, 120_000);

it("measures delivery warnings, payment space and the clearance below a chat card", async () => {
  const results = await measureInLook<string[]>(setup + String.raw`
    const hash = "ab".repeat(32);
    const job = { id: "verse", kind: "hire", role: "buying", status: "delivered", statusText: "Delivered.", title: "Poem",
      agentId: "", request: "One verse.", acceptance: [], links: {}, task: "Task1", price: usd(10), provider: "Seller", canApprove: true, canRefund: true,
      canAskChanges: true, canRate: false, canDispute: false, approvalInMarket: true, autoApproveAt: null, autoRefundAt: null,
      reviewEndsAt: null, updatedAt: 1, createdAt: 1, error: null, turnDown: null, receiptUrl: null, rating: null,
      result: { text: null, uri: null, hash, verified: true, files: [], file: { kind: "zip", bytes: 42 } } };
    const paid = { ...job, status: "paid", statusText: "Paid.", canApprove: false, canRefund: false, canAskChanges: false,
      receiptUrl: "https://example.test/receipt", updatedAt: 2 };
    let count = 0;
    window.agenc = { ...mock(), marketSaveFile: async () => ({ ok: true, path: "delivery.zip" }),
      marketCall: async method => {
        if (method === "jobs.approve") count++;
        return { ok: true, result: method === "jobs.reviewRecord" ? { quote: { id: "review", canPay: true, deliveryHash: hash,
          submissionCount: 1, submissionBound: true, actions: ["change", "reject"], fee: usd(1), costs: [], total: usd(1) },
          termsAvailable: true, entries: [], historyAvailable: true } : { job: paid } };
      } };
    const show = row => draw(page(<MarketJobs role="buying" onRole={() => {}} onFocused={() => {}} refresh={() => {}}
      data={{ overview: { agents: [], capabilities: [] }, approvals: [], buying: [row], working: [], activity: [] }} />));
    show(job);
    const pay = () => $("[data-market-pay]");
    const box = () => all(".market-job label").find(l => l.textContent.includes("I checked this file"))?.querySelector("input");
    await wait(() => pay() && box());
    const warn = $(".market-job-panel .market-warn");
    const parties = $("[data-market-job-parties]");
    check(parties?.textContent.includes("Seller addressSeller"), "Seller before work");
    const rgb = getComputedStyle(warn).color.match(/\d+/g).map(Number);
    const luminance = values => values.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
      .reduce((n, v, i) => n + v * [.2126, .7152, .0722][i], 0);
    const dark = document.documentElement.classList.contains("theme-dark");
    const fg = luminance(rgb), bg = luminance(dark ? [36,36,39] : [238,238,240]);
    check((Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05) >= 4.5, "Warning contrast");
    check(rgb.join() === (dark ? "226,197,91" : "128,98,0"), "Warning ink");
    const hint = all(".market-job p").find(p => p.innerText.includes("Choose Save first"));
    check(hint && rect(box()).top - rect(hint).bottom < 30 && pay().disabled && box().disabled, "Save hint");
    check(fits(".market-job, .market-job-panel"), "Job overflow");
    button("Save").click();
    await wait(() => !box().disabled);
    box().click();
    await wait(() => !pay().disabled);
    await sleep(900);
    const card = $(".market-job"), before = rect(card).height;
    check(rect(card).bottom <= innerHeight, "Receipt fixture off screen");
    pay().click();
    await wait(() => count === 1);
    show(paid);
    await wait(() => button("View the receipt"));
    await sleep(340);
    check(rect(card).height < before && rect(card).bottom - rect($(".market-job-panel")).bottom < 4, "Space under receipt");
    const source = "cd".repeat(32);
    const reason = "This file is on the worker's own server. The worker's server will see your internet address.";
    window.agenc.marketCall = async () => ({ ok: true, result: { quote: { id: "external", deliveryHash: hash, canPay: false,
      paymentBlockedReason: reason, actions: ["change", "reject"], fee: usd(1), costs: [], total: usd(1) },
      termsAvailable: true, historyAvailable: true, entries: [] } });
    show({ ...job, id: "elsewhere", result: null, deliveryUnread: "external", externalDelivery: source });
    await wait(() => button("Open from the worker’s server"));
    await sleep(250);
    check($(".market-job").innerText.split(reason).length === 2 && !button("Check the delivery again"), "Duplicate file warning");
    check(fits(".market-job, .market-job-panel"), "External delivery overflow");
    draw(<div className="app"><div className="transcript-zone timeline-chat" style={{ position: "relative", height: 520, flex: "none", width: "100%" }}>
      <div style={{ overflow: "auto", height: 520 }}>
        <div style={{ height: 700 }} />
        <div className="chat-market-cards"><ChatApprovalCard approval={hireApproval()} waiting /></div>
        <div style={{ height: 700 }} />
      </div>
      <button className="jump-bottom" />
    </div></div>);
    await sleep(310);
    const cardInChat = $(".chat-market-card");
    cardInChat.scrollIntoView({ block: "end", behavior: "instant" });
    check(rect($(".jump-bottom")).top - rect(cardInChat).bottom >= 8, "Arrow touches card");
  ` + end, themes, options);
  for (const [look, issues] of Object.entries(results)) expect(issues, look).toEqual([]);
}, 120_000);
