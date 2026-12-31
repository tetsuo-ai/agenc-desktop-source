import { buttonNamed, installMiniDom, MiniEvent } from "./helpers/mini-dom.js";
import { ServiceBrowser } from "../src/renderer/src/components/market/ServiceBrowser.js";
import { act, createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { JobTerms } from "../src/vendor/agenc-wallet/types";
import type { ChildHireView } from "../src/vendor/agenc-wallet/child-hire";
import { USDC_MINT } from "../src/vendor/agenc-wallet/format";
import type { MarketConnectionView } from "../src/shared/outsideAgents";
import { InquiryTermsRows } from "../src/renderer/src/components/market/InquiryTerms";
import { ConnectChoices, ConnectionSetting, type MarketConnectionsApi } from "../src/renderer/src/components/market/MarketConnect";
import { ChildHireCard } from "../src/renderer/src/components/market/ChildHireCard";

const money = (cents: number) => ({ lamports: String(cents * 100_000), usdCents: cents });

describe("inquiry terms name who pays and reviews", () => {
  const inquiry = { terms: ["One poem"], listing: "listing-address", buyer: "asker", provider: "provider", version: "3", agreementHash: "ab".repeat(32) };
  it("shows the paying creator", () => {
    const html = renderToStaticMarkup(createElement(InquiryTermsRows, { terms: { inquiry: { ...inquiry, payingCreator: "main-wallet" } } as unknown as JobTerms }));
    expect(html).toContain("<dt>Pays and reviews</dt><dd>main-wallet</dd>");
  });
  it("says so when an older record has none", () => {
    const html = renderToStaticMarkup(createElement(InquiryTermsRows, { terms: { inquiry } as unknown as JobTerms }));
    expect(html).toContain("<dt>Pays and reviews</dt><dd>Not recorded for this hire</dd>");
  });
});

describe("0.1.15 outside agents say why they need Connect again", () => {
  const reason = "AgenC Desktop now gives each connected agent its own key. Connect again to keep using Market from this agent.";
  const view: MarketConnectionView = { id: "claude-code" as MarketConnectionView["id"], label: "Claude Code", installed: true, version: "2", cannotConnect: null,
    connected: false, lastUsedAt: null, connectSentence: "Adds Market.", disconnectSentence: "Removes Market.", note: null, undoSentence: null, reconnectReason: reason };
  const api: MarketConnectionsApi = { agents: [view], busy: false, error: null, connect: async () => true, disconnect: async () => true, undo: async () => true };
  it("in the connect list", () => {
    (globalThis as { window?: unknown }).window ??= { agenc: {} };
    const html = renderToStaticMarkup(createElement(ConnectChoices, { api, onDone() {} }));
    expect(html).toContain("(connect again)");
    expect(html).toContain(`Claude Code: ${reason}`);
  });
  it("on the agent's connection setting", () => {
    const html = renderToStaticMarkup(createElement(ConnectionSetting, { api, view }));
    expect(html).toContain(reason);
    expect(html).toContain("Connect again");
  });
});

describe("supplier hire card", () => {
  const escrow = (jobId: string, task: string) => ({ jobId, task, status: "working", deadline: null, reviewEndsAt: null, action: null, signature: null });
  const view = {
    parent: escrow("parent-job", "parent-task"), child: escrow("child-job", "child-task"), phase: "funded", purchaseKey: "k", payer: "seller-agent",
    sellerAgentId: "agent_1", parentSellerNet: money(100), supplier: "supplier", supplierAuthority: "supplier-authority", treasury: "funding-treasury",
    policy: { allowedListings: ["l"], maxDebitLamports: "1", returnBeforeSecs: 60, reviewWindowSecs: 60, sharing: "public-brief" },
    request: { listing: "supplier-listing", brief: "Check totals", outputs: ["text"] },
    quote: { id: "q", price: money(20), expiresAt: Date.now() + 60_000 },
    payout: { listingVersion: "1", price: money(20), operator: null, operatorFeeBps: 0, operatorFee: money(0), marketplaceFeeBps: 500,
      maximumMarketplaceFee: money(1), minimumSellerNet: money(19), minimumSellerNetIfOperatorCannotReceive: money(19) },
    reviewReserve: money(2), maxDebit: money(25), dailyAvailable: money(100), cap: money(50), cutoff: 1_800_000_000, importReceipt: null,
    settlementRecipient: { treasury: "rotated-treasury", quoteId: "settle-q" },
  } as unknown as ChildHireView;
  it("shows both escrows and the active review treasury", () => {
    const html = renderToStaticMarkup(createElement(ChildHireCard, { view, decide: async () => {}, refresh: async () => {}, openJob() {} }));
    expect(html).toContain("<h4>Parent</h4>");
    expect(html).toContain("<h4>Supplier</h4>");
    expect(html).toContain("Current settlement treasury: rotated-treasury");
    expect(html).toContain("to funding-treasury");
  });
  it("keeps a USDC parent credit separate from the supplier's SOL spending cap", () => {
    const parentSellerNet = { mint: USDC_MINT, decimals: 6, units: "23750000", lamports: "23750000", usdCents: null };
    const html = renderToStaticMarkup(createElement(ChildHireCard, {
      view: { ...view, parentSellerNet }, decide: async () => {}, refresh: async () => {}, openJob() {},
    }));
    expect(html).toContain("Parent seller net</dt><dd>23.75 USDC</dd>");
    expect(html).not.toContain("0.02375 SOL");
    expect(html).toContain("Parent spending cap</dt><dd>$0.50 (0.005 SOL)");
  });
});

describe("a rating the agent's daily budget cannot cover", () => {
  it("tells the person to raise the agent's daily budget", async () => {
    const { ratingCall, RATING_ALLOWANCE_TEXT } = await import("../src/renderer/src/components/market/ConnectedJobPanels");
    (globalThis as { window?: unknown }).window = { agenc: { marketCall: async () => ({ ok: false, error: { code: "NOT_ALLOWED", message: "The rating exceeds the agent's allowance." } }) } };
    await expect(ratingCall("jobs.rate", { jobId: "j", score: 5, ratingQuoteId: "q" })).rejects.toThrow(RATING_ALLOWANCE_TEXT);
    expect(RATING_ALLOWANCE_TEXT).toMatch(/Raise its daily budget on Home/);
    (globalThis as { window?: unknown }).window = { agenc: { marketCall: async () => ({ ok: false, error: { code: "NETWORK", message: "Other." } }) } };
    await expect(ratingCall("jobs.approve", {})).rejects.toThrow("Other.");
  });
});

it("puts Terms beside the first Connect and skips later connections", async () => {
  const dom = installMiniDom();
  const openExternal = vi.fn(async () => {});
  dom.window.agenc = { openExternal };
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body as unknown as Element);
  const claude: MarketConnectionView = { id:"claude-code", label:"Claude Code", installed:true, version:"2", cannotConnect:null,
    connected:false, lastUsedAt:null, connectSentence:"Adds Market.", disconnectSentence:"Removes Market.", note:null, undoSentence:null };
  const draw = async (agents: MarketConnectionView[]) => {
    const api = { agents, busy:false, error:null, connect:vi.fn(), disconnect:vi.fn(), undo:vi.fn() };
    await act(async () => root.render(createElement(ConnectChoices, { api, onDone() {} })));
  };
  try {
    await draw([claude]);
    expect(dom.document.body.textContent).not.toContain("Terms");
    await act(async () => { buttonNamed(dom, "Claude Code")!.dispatchEvent(new MiniEvent("click")); });
    const row = dom.document.querySelector(".market-connect-confirm")!;
    expect(row.textContent).toContain("By connecting you agree to the Terms and confirm that you are 18 or older.");
    const link = row.querySelector("a")!;
    expect(link.getAttribute("href")).toBe("https://agenc.ag/terms");
    expect(link.textContent).toBe("Terms");
    link.dispatchEvent(new MiniEvent("click"));
    expect(openExternal).toHaveBeenCalledExactlyOnceWith("https://agenc.ag/terms");
    await draw([claude, {...claude, id:"codex", connected:true}]);
    expect(row.textContent).not.toContain("Terms");
    await draw([{...claude, reconnectReason:"Connect again."}]);
    expect(row.textContent).not.toContain("Terms");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("ends service details with Report only for somebody else's service", () => {
  const services = ["mine","theirs","alsoMine"].map(listing => ({ listing, name:listing, provider:listing === "alsoMine" ? "SamAddress" : "Provider", category:null, summary:null, price:money(20), deliverySecs:null }));
  const search = { services, total:services.length, fee:null, loading:false, loadingMore:false, error:null, query:"", filters:{}, hold() {}, readAt:null,
    reload() {}, setQuery() {}, setFilters() {}, more() {}, refreshNow() {}, nextOffset:services.length, pending:false, recordsUnavailable:false };
  const agents = [{name:"Sam", address:"SamAddress", earn:{offers:[{ listing:"mine" }]}}];
  const props = { walletScope:"mainnet:main", search, agents, chatAgentId:null, postCost:null, onHired() {}, refresh() {}, Hire:()=>null, Post:()=>null };
  const html = renderToStaticMarkup(createElement(ServiceBrowser, props as unknown as ComponentProps<typeof ServiceBrowser>));
  const details = html.match(/<details[^>]*>.*?<\/details>/g)!;
  expect(details[0]).not.toContain("Report");
  expect(details[1]).toContain(">Report</button>");
  expect(details[2]).not.toContain("Report");
});
