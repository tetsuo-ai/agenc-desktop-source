import { shortWorkCard } from "./ChatWorkCards.js";
import { workPayment } from "./plainWords.js";
import { act, createElement } from "react";
import { afterEach, describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { buttonNamed, installMiniDom, MiniEvent } from "../../../../../tests/helpers/mini-dom.js";
import { receiptAmount } from "../../../../shared/market.js";
import { creditAmount } from "../../../../shared/usdcCredits.js";
import { exactAmount, formatMoney, parseUsdc, USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import type { TransferRequest } from "../../../../vendor/agenc-wallet/money-operations.js";
import type { ActivityView, AgentView, ApprovalView, JobView, ServiceView, WalletOverview } from "../../../../vendor/agenc-wallet/types.js";
import { forgetMarketPanel, marketBalanceTotal, marketCall, marketDollars, PANEL_READ_MS, useMarketPanel } from "../../market.js";
import { freshUsdcAmount, historyBalances, MarketHome, transferAmount } from "./MarketHome.js";
import { matchesTransferQuote } from "./ConnectedJobPanels.js";
import { TransferQuote } from "./TransferQuote.js";
import { usdcTakeBackWarning } from "./TakeBackWarning.js";
import { ApprovalCard, JobQuoteDetails } from "./parts.js";
import { waitingRows } from "./WaitingForYou.js";
import { exactMoney, SellerDetails } from "./SellerQuote.js";
import { HirePayout } from "./HirePayout.js";
import { ServiceMeta, ProviderFacts } from "./ServiceDetails.js";
import { exactSol } from "./DollarsFirst.js";
import { moneyText, shortApprovalCard } from "./chatCardWords.js";
import { JobMargin } from "./JobMargin.js";
import { PayoutReceipt } from "./MarketJobs.js";
import { buyerLaterWords } from "./buyerLaterWords.js";
import { matchesDisplayedHire } from "./displayedHire.js";
import { hireButtonLabel, postButtonLabel } from "./hireFormWords.js";
import { reviewAmount } from "./JobReview.js";
import { usdcText } from "./reviewMoney.js";
import { ChatApprovalCard } from "./ChatMarketCard.js";
const price = { mint: USDC_MINT, decimals: 6, units: "1000001", lamports: "1000001", usdCents: null };
const token = (units: string) => ({ ...price, units, lamports: units });
const fee = { lamports: "5000", usdCents: 0.1 };
const quote = {
  price,
  service: null,
  total: fee,
  deposits: fee,
  fees: fee,
  fromMain: fee,
  expiresAt: 1000,
} as ApprovalView;
describe("USDC in Market", () => {
  it("never promises the USDC operator fee to the seller, even for an older quote", () => {
    const token = (units: string) => ({...price, units, lamports: units});
    const terms = {operator: "operator", operatorFeeBps: 100};
    const proceeds = { operatorFee: token("10000"), sellerNet: token("940000"),
      sellerNetIfForfeited: token("950000"), marketFee: token("50000") };
    const quote = { ...terms, price: token("1000000"), listingVersion:"1", operatorFee: proceeds.operatorFee,
      marketplaceFeeBps: 500, maximumMarketplaceFee: proceeds.marketFee,
      minimumSellerNet: proceeds.sellerNet, minimumSellerNetIfOperatorCannotReceive: proceeds.sellerNetIfForfeited };
    for (const card of [createElement(SellerDetails, { terms, price: quote.price, proceeds }), createElement(HirePayout, {quote})]) {
      const text = renderToStaticMarkup(card);
      expect(text).toContain("0.94 USDC");
      expect(text).toMatch(/operator.*credit/i);
      expect(text).toContain("Operator share (1%)");
      expect(text).not.toMatch(/receives zero|0\.95(?:0+)? USDC/);
    }
  });

  it("keeps both currency totals in the service and provider records", () => {
    const stats = { jobsDone: 2, paid: {lamports:"1000000000", usdCents: 5000}, paidUsdc: price, buyers: 1 };
    const service = { ...stats, rating: null, deliverySecs: null, record: "ready",
      offeredBy: { ...stats, since: null, otherServices: [], deposit: null } } as unknown as ServiceView;
    for (const view of [createElement(ServiceMeta, {service}), createElement(ProviderFacts, { service, onListing() {} })]) {
      const html = renderToStaticMarkup(view);
      expect(html).toContain("1.000001 USDC");
      expect(html).toContain("1 SOL");
    }
  });
  it("keeps the send, give and take back inputs in their chosen currency", () => {
    expect(transferAmount(false, "28.41")).toEqual({ asset: "SOL", amount: { usdCents: 2841 } });
    expect(transferAmount(true, "28.41")).toEqual({ asset: "USDC", amount: { units: "28410000" } });
    expect(transferAmount(true, "0.000001")?.amount).toEqual({ units: "1" });
    for (const bad of ["0", "1.0000001", "1e3", "-1", "18446744073709.551616"]) expect(transferAmount(true, bad)).toBeNull();
    expect(usdcTakeBackWarning("Writer", price)).toContain("Leave 1.000001 USDC");
  });
  it("offers SOL and USDC without using the job reward input for transfers", () => {
    const change = vi.fn();
    const control = CurrencyChoice({ enabled: true, usdc: false, disabled: false, onChange: change })!;
    const html = renderToStaticMarkup(control);
    expect(html).toContain("SOL");
    expect(html).toContain("USDC");
    control.props.onChange("USDC");
    control.props.onChange("SOL");
    expect(change.mock.calls).toEqual([[true], [false]]);
    for (const action of ["send", "give", "take back"]) {
      const label = `Amount to ${action} in USDC`;
      const input = renderToStaticMarkup(createElement(UsdcInput, { transfer: true, label, value: "28.41", disabled: false, onChange() {} }));
      expect(input).toContain(label);
      expect(input).toContain("Fees and rent use SOL.");
      expect(input).not.toContain("USDC jobs");
    }
  });
  it("binds the review to the outside address and exact token amount and shows both debits", () => {
    const request = { kind: "withdraw", asset: "USDC", to: "A".repeat(44), amount: { units: price.units } } as const;
    const terms = { id: "q", kind: "withdraw", asset: "USDC", network: "mainnet", payer: "payer", recipient: request.to,
      feePayer: "payer", feeNote: "Fees and rent use SOL.",
      fee, credit: price, retained: price, retainedSol: fee, createRecipientAccount: true, rent: { ...fee, lamports: "2039280" },
      maximumDebit: { ...fee, lamports: "2044280" }, expiresAt: 2000 } as const;
    const accounts = { network: "mainnet", main: "payer" };
    expect(matchesTransferQuote(request, terms, accounts)).toBe(true);
    const outcome = { id: terms.id, signature: "sig", state: "failed" as const, actualFee: { ...fee, lamports: "5300" } };
    const failed = renderToStaticMarkup(createElement(TransferQuote, { quote: terms, outcome }));
    expect(failed).toContain("No USDC moved");
    expect(failed).toContain("0.0000053 SOL");
    expect(failed).not.toContain("Nothing moved");
    for (const change of [{ recipient: "B".repeat(44) }, { feePayer: request.to }, { credit: { ...price, mint: null } },
      { credit: { ...price, units: "1000000", lamports: "1000000" } }, { credit: { ...price, decimals: 9 } },
      { asset: "SOL" as const }, { maximumDebit: fee }]) {
      expect(matchesTransferQuote(request, { ...terms, ...change }, accounts)).toBe(false);
    }
    const html = renderToStaticMarkup(createElement(TransferQuote, { quote: terms, now: 1000, onConfirm() {} })).split("<details")[0]!;
    for (const label of [request.to, "1.000001 USDC + 0.00204428 SOL", "0.00203928 SOL", "not returned", "Confirm transfer"])
      expect(html).toContain(label);
  });
  it("checks account rent and the remaining USDC on a transfer", () => {
    const request = { kind: "fund", agentId: "writer", asset: "USDC", amount: { units: price.units } } as const;
    const accounts = { network: "sandbox", main: "main", agent: "worker" };
    const terms = { id: "q", kind: "fund", asset: "USDC", network: "sandbox", payer: "main", recipient: "worker",
      feePayer: "main", feeNote: "", fee, credit: price, retained: token("0"), retainedSol: fee,
      createRecipientAccount: true, rent: fee, maximumDebit: { ...fee, lamports: "10000" }, expiresAt: 2000 } as const;
    expect(matchesTransferQuote(request, terms, accounts)).toBe(true);
    for (const change of [{ createRecipientAccount: false }, { retained: token("-1") }, { retained: token("") }]) {
      expect.soft(matchesTransferQuote(request, { ...terms, ...change }, accounts)).toBe(false);
    }
  });
  it("keeps a USDC return from the agent separate from SOL paid by the main balance", () => {
    const request = { kind: "reclaim", asset: "USDC", agentId: "writer", amount: { units: price.units } } as const;
    const terms = { id: "q", kind: "reclaim", asset: "USDC", network: "mainnet", payer: "agent", recipient: "main",
      feePayer: "main", feeNote: "Fees and rent use SOL.", fee, credit: price, retained: { ...price, units: "2", lamports: "2" },
      retainedSol: { ...fee, lamports: "10000000" }, createRecipientAccount: false, rent: { ...fee, lamports: "0" },
      maximumDebit: fee, expiresAt: 2000 } as const;
    const accounts = { network: "mainnet", main: "main", agent: "agent" };
    expect(matchesTransferQuote(request, terms, accounts)).toBe(true);
    const unexpected = { ...terms, feePayer: "other" };
    expect(matchesTransferQuote(request, unexpected, accounts)).toBe(false);
    const { feePayer: _payer, ...older } = terms;
    expect(matchesTransferQuote(request, older as typeof terms, accounts)).toBe(false);
    const html = renderToStaticMarkup(createElement(TransferQuote, { quote: terms, agentName: "Writer", now: 1000 }));
    const open = html.split("<details")[0]!;
    expect(open).toContain("USDC from Writer</dt><dd>1.000001 USDC");
    expect(open).toContain("SOL from your main balance</dt><dd>0.000005 SOL");
    expect(open).toContain("USDC left with Writer</dt><dd>0.000002 USDC");
    expect(open).toContain("SOL left in your main balance</dt><dd>0.01 SOL");
    expect(open).toContain("Fees and rent use SOL.");
    expect(html).not.toContain("USDC +");
  });
  it("shows a SOL reserve note before confirmation and reads old SOL quotes without a currency", () => {
    const terms = { id: "q", kind: "withdraw", network: "mainnet", payer: "main", recipient: "outside",
      fee, credit: fee, retained: fee, maximumDebit: { ...fee, lamports: "10000" }, expiresAt: 2000,
      reserveNote: "Keeps 0.000005 SOL so you can still move your USDC." } as const;
    const request = { kind: "withdraw", to: "outside", asset: "SOL", amount: "all" } as const;
    expect(matchesTransferQuote(request, terms, { network: "mainnet", main: "main" })).toBe(true);
    const html = renderToStaticMarkup(createElement(TransferQuote, { quote: terms, now: 1000, onConfirm() {} }));
    expect(html.split("Confirm transfer")[0]).toContain(terms.reserveNote);
  });
  it("checks SOL units and the total debit as well as the currency of every figure", () => {
    const request = { kind: "fund", agentId: "writer", asset: "SOL", amount: { lamports: fee.lamports } } as const;
    const accounts = { network: "sandbox", main: "main", agent: "worker" };
    const terms = { id: "q", kind: "fund", network: "sandbox", payer: "main", recipient: "worker",
      fee, credit: fee, retained: fee, maximumDebit: { ...fee, lamports: "10000" }, expiresAt: 2000 } as const;
    expect(matchesTransferQuote(request, terms, accounts)).toBe(true);
    for (const change of [{ credit: { ...fee, units: "2" } }, { retained: price }, { fee: price },
      { fee: { ...fee, decimals: 6 } }, { maximumDebit: price }, { maximumDebit: fee }]) {
      expect.soft(matchesTransferQuote(request, { ...terms, ...change }, accounts)).toBe(false);
    }
  });
  it("binds an agent withdrawal to the chosen agent on the current network", () => {
    const request = { kind: "withdraw", agentId: "writer", to: "other", asset: "SOL", amount: "all" } as const;
    const accounts = { network: "sandbox", main: "main", agent: "worker" };
    const terms = { id: "q", kind: "withdraw", network: "sandbox", payer: "worker", recipient: "other",
      fee, credit: fee, retained: fee, maximumDebit: { ...fee, lamports: "10000" }, expiresAt: 2000 } as const;
    expect(matchesTransferQuote(request, terms, accounts)).toBe(true);
    expect.soft(matchesTransferQuote(request, terms, { ...accounts, network: "mainnet" })).toBe(false);
    expect.soft(matchesTransferQuote(request, terms, { ...accounts, agent: undefined })).toBe(false);
    expect.soft(matchesTransferQuote(request, { ...terms, payer: "main" }, accounts)).toBe(false);
  });
  it("uses the six-decimal amount on cards, jobs, offers and history", () => {
    for (const display of [marketDollars, exactMoney, exactSol, moneyText, reviewAmount])
      expect(display(price)).toBe("1.000001 USDC");
  });
  it.each([["1000000", "1.00"], ["950000", "0.95"], ["47500", "0.0475"], ["30210791", "30.210791"], ["500000", "0.50"],
    ["100000010", "100.00001"], ["1", "0.000001"], ["0", "0.00"], ["18446744073709551615", "18446744073709.551615"]])(
    "writes %s units of USDC as %s everywhere: two to six decimals, never rounded (0.1.35)", (units, text) => {
      for (const write of [exactAmount, formatMoney, receiptAmount, creditAmount, marketDollars])
        expect(write(token(units))).toBe(`${text} USDC`);
      const shown = text === "18446744073709.551615" ? "18,446,744,073,709.551615" : text;
      for (const write of [exactMoney, exactSol, moneyText, reviewAmount])
        expect(write(token(units))).toBe(`${shown} USDC`);
      expect(usdcText(BigInt(units))).toBe(`${shown} USDC`);
      expect(receiptAmount(token(`-${units}`))).toBe(`-${text} USDC`);
      // An input and a chat start from this text: it reads back as the same amount.
      expect(parseUsdc(text)?.units ?? "0").toBe(units);
    });
  it("leaves SOL amounts as they were", () => {
    for (const [lamports, text] of [["1000000000", "1 SOL"], ["500000000", "0.5 SOL"], ["5000", "0.000005 SOL"]] as const)
      expect(exactAmount({ lamports, usdCents: null })).toBe(text);
  });
  it("names both currencies before posting or hiring", () => {
    for (const label of [hireButtonLabel, postButtonLabel])
      expect(label(quote, false)).toContain("1.000001 USDC + 0.000005 SOL");
    const html = renderToStaticMarkup(createElement(JobQuoteDetails, { approval: quote }));
    expect(html).toContain("1.000001 USDC");
    expect(html).toContain('From your main balance</dt><dd class="market-cost-amount">1.000001 USDC + 0.000005 SOL');
    expect(html).not.toContain("0.001000001 SOL");
  });
  it("rejects a matching integer with the wrong mint", () => {
    const service = { listing: "A", price } as ServiceView;
    expect(matchesDisplayedHire(service, { ...quote, service })).toBe(true);
    expect(matchesDisplayedHire(service, { ...quote, service, price: { ...price, mint: null } })).toBe(false);
    const approval = { ...quote, price: { ...price, mint: "other" } };
    const html = renderToStaticMarkup(createElement(JobQuoteDetails, { approval }));
    expect(html).toContain("Unsupported token");
    expect(html).not.toContain("USDC");
  });

  it.each([true, false])("names the same USDC payer in the quote, card and tool figures with main=%s", (main) => {
    const approval = {
      ...quote, agentName: "Ada", agentId: "a1",
      fromMain: main ? { ...price, lamports: "0" } : { lamports: "0", usdCents: 0 },
      networkFees: fee, retainedRent: fee, cancellationRent: { lamports: "1000", usdCents: null },
    };
    const source = main ? "your main balance" : "Ada's own money";
    const moves = "1.000001 USDC + 0.000004 SOL";
    const card = shortApprovalCard(approval);
    expect(card.total).toBe(`${moves} from ${source}`);
    expect(card.details).toContainEqual({ label: `From ${source}`, value: moves });
    expect(card.details).toContainEqual({ label: "SOL needed now", value: "0.000004 SOL" });
    expect(approvalFigures(approval)).toMatchObject({ moves, from: source });
    const html = renderToStaticMarkup(createElement(JobQuoteDetails, { approval })).replace(/&#x27;/g, "'");
    expect(html).toContain(`<div class="strong"><dt>From ${source}</dt><dd class="market-cost-amount">${moves}</dd></div>`);
    expect(html.split("0.000004 SOL")).toHaveLength(2);
  });

  it.each([true, false])("keeps the main payment row for an agent's USDC hire with split costs=%s", (split) => {
    const approval: ApprovalView = {
      ...quote, kind: "hire", agentName: "Ada", agentId: "a1", service: { price } as ServiceView,
      fromMain: fee,
      ...(split && { networkFees: fee, retainedRent: { lamports: "0", usdCents: 0 } }),
    };
    const card = shortApprovalCard(approval);
    const moves = "1.000001 USDC + 0.000005 SOL";
    expect(card.total).toBe(`${moves} from your main balance`);
    expect(card.details).toContainEqual({ label: "From your main balance", value: moves });
    expect(card.details).not.toContainEqual(expect.objectContaining({ label: "From Ada's own money" }));
    expect(approvalFigures(approval)).toMatchObject({ from: "your main balance", moves });
  });

  it("values settled USDC at one dollar when showing credit after model costs", () => {
    const usage = { costUsd: 0.25, reservedCents: 35, runs: 1 };
    const html = renderToStaticMarkup(createElement(JobMargin, { credit: price, usage }));
    expect(html).toContain("Your agent got</dt><dd>1.000001 USDC");
    expect(html).toContain("Left after that</dt><dd>$0.75");
    const capped = renderToStaticMarkup(createElement(JobMargin, { credit: price, usage: { ...usage, costUsd: null } }));
    expect(capped).toContain("Left after that</dt><dd>At least $0.65");
  });
});

it.each([true, false])("shows the same USDC request payer and amounts in Waiting for you, Market and chat (main=%s)", main => {
  const approval = { ...quote, kind: "request" as const, id: "ok_post", agentName: "Ada", agentId: "a1", request: "A poem",
    fromMain: main ? fee : { lamports: "0", usdCents: 0 }, networkFees: fee, retainedRent: fee,
    cancellationRent: { lamports: "1000", usdCents: null }, expiresAt: Date.now() + 60_000 };
  const payer = main ? "your main balance" : "Ada's own money";
  const total = "1.000001 USDC + 0.000004 SOL from " + payer;
  const noop = async () => {};
  const [row] = waitingRows({ data: { approvals: [approval], buying: [], working: [], offerAsks: [] }, names: new Map(),
    now: 0, onDecide: noop, onDecideOffer: noop, onLook: noop, open: noop, refresh: noop, onNotice: noop });
  const text = (node: React.ReactNode) => renderToStaticMarkup(node).replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'");
  expect(text(createElement(ChatApprovalCard, { approval, waiting: true, onDecide: noop, onOpenMarket: noop }))).toContain(total);
  const details = text(createElement(JobQuoteDetails, { approval }));
  expect(details).toContain("From " + payer + "1.000001 USDC + 0.000004 SOL");
  expect(row!.meta).toContain(total);
});

it("shows the exact USDC reward, SOL costs and agent on both spend limit cards", () => {
  const approval = { ...quote, id: "ok_1", agentName: "Ada", agentId: "a1", request: "A poem", spendLimitExceeded: true as const,
    fromMain: { lamports: "0", usdCents: 0 }, expiresAt: Date.now() + 60_000 };
  for (const card of [
    createElement(JobQuoteDetails, { approval }),
    createElement(ChatApprovalCard, { approval, waiting: true, onDecide: async () => {}, onOpenMarket() {} }),
  ]) {
    const text = renderToStaticMarkup(card).replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'");
    expect(text).toContain("1.000001 USDC");
    expect(text).toContain("0.000005 SOL");
    expect(text).toContain("Ada's own money");
    expect(text).toContain("over the agent's spend limit");
    expect(text).not.toContain("your main balance");
  }
});

describe("marketBalanceTotal", () => {
  const balance = { lamports: "1193144192", usdCents: 6502 };
  const main = { balance, balanceKnown: true };

  it("keeps the SOL estimate when the wallet has no USDC field", () => {
    expect(marketBalanceTotal(main)).toBe("$65.02");
  });

  it("counts each USDC at one dollar when the SOL estimate stays the same", () => {
    expect(marketBalanceTotal({ ...main, usdcBalance: token("23132672") })).toBe("$88.15");
    expect(marketBalanceTotal({ ...main, usdcBalance: token("22132672") })).toBe("$87.15");
  });

  it("keeps the SOL figure for zero or unread USDC", () => {
    expect(marketBalanceTotal({ ...main, usdcBalance: token("0") })).toBe("$65.02");
    expect(marketBalanceTotal({ ...main, usdcBalance: null })).toBe("$65.02");
    expect(marketBalanceTotal({ ...main, usdcBalance: { ...price, mint: "other" } })).toBe("$65.02");
    expect(marketBalanceTotal({ ...main, usdcBalance: token("-1000000") })).toBe("$65.02");
  });

  it("keeps an unread SOL balance unavailable even with known USDC", () => {
    expect(marketBalanceTotal({ ...main, balanceKnown: false, usdcBalance: price })).toBe("Unavailable");
  });

  it("leaves the total blank without a SOL dollar estimate", () => {
    expect(marketBalanceTotal({ ...main, balance: { ...balance, usdCents: null }, usdcBalance: price })).toBeNull();
  });

  it("counts nothing as nothing, with or without an estimate", () => {
    const none = { lamports: "0", usdCents: null };
    expect(marketBalanceTotal({ balance: none, balanceKnown: true })).toBe("$0.00");
    expect(marketBalanceTotal({ balance: none, balanceKnown: true, usdcBalance: token("12500000") })).toBe("$12.50");
    expect(marketBalanceTotal({ balance: [none, balance] })).toBe("$65.02");
    // A 0 that was never read is no balance.
    expect(marketBalanceTotal({ balance: none, balanceKnown: false })).toBe("Unavailable");
    expect(marketBalanceTotal({ balance: none, balanceKnown: false, usdcBalance: price })).toBe("Unavailable");
  });

  it("adds the exact SOL quote to USDC before rounding once", () => {
    const usdcBalance = token("5000");
    expect(marketBalanceTotal({ ...main, balance: { ...balance, usdCents: 1, quotedUsd: "0.005" }, usdcBalance })).toBe("$0.01");
    expect(marketBalanceTotal({ ...main, balance: { ...balance, usdCents: 29, quotedUsd: "0.29" }, usdcBalance })).toBe("$0.30");
    expect(marketBalanceTotal({ ...main, balance: { ...balance, usdCents: 0.4999 }, usdcBalance })).toBe("less than $0.01");
  });

  it("adds fractional quotes across a group before rounding the subtotal", () => {
    const sol = { ...balance, usdCents: 0, quotedUsd: "0.0049995" };
    expect(marketBalanceTotal({ balance: [sol, sol], usdcBalance: token("1") })).toBe("$0.01");
  });

  it("preserves the last quoted digit when a large total is just below a half cent", () => {
    const sol = { ...balance, usdCents: 12345678901234, quotedUsd: "123456789012.344998" };
    expect(marketBalanceTotal({ balance: sol, usdcBalance: price })).toBe("$123,456,789,013.34");
  });
});

describe("Market Home balance", () => {
  const address = "A".repeat(36) + "ufZg";
  const balance = { lamports: "1645508409", usdCents: 8872 };
  const usdcBalance = { ...price, units: "29358594", lamports: "29358594" };
  const zero = { lamports: "0", usdCents: 0 };
  const text = (html: string) => html.replace(/<[^>]+>/g, "");

  function agent(id: string, amounts: Partial<AgentView>): AgentView {
    return {
      id, name: id, scope: null, address: id, balance: zero, balanceKnown: true, held: zero, spent: zero, earned: zero,
      budgetCents: 0, policy: { askAboveCents: 0, refill: { enabled: false, topUpToCents: 0, perDayCents: 0 } },
      earn: { enabled: false, state: "off", offers: [], offer: null, offerCost: null, wordsCost: null, setAside: zero,
        retired: false, retire: null, jobsDone: 0, minPayCents: 0, lastError: null },
      createdAt: 0, ...amounts,
    };
  }

  function homeOverview(main: Partial<WalletOverview["main"]>, agents: AgentView[], usdcEnabled: boolean, practice: boolean, capabilities: string[]): WalletOverview {
    return {
      network: practice ? "sandbox" : "mainnet", capabilities, usdcEnabled, agents, held: zero, solUsd: main.balance?.usdCents === null ? null : 53.92,
      main: { address, balance, balanceKnown: true, usdcBalance, spent: zero, ...main },
      pendingApprovals: 0, offline: false, earning: "off", backup: { at: null, upToDate: false }, postCost: null,
    };
  }

  function renderHome(main: Partial<WalletOverview["main"]>, agents: AgentView[], activity: ActivityView[] = [], timeline = true, usdcEnabled = false, practice = false, capabilities: string[] = []): string {
    vi.stubGlobal("window", { agenc: { timeline } });
    const overview = homeOverview(main, agents, usdcEnabled, practice, capabilities);
    return renderToStaticMarkup(createElement(MarketHome, {
      data: { overview, approvals: [], buying: [], working: [], activity },
      practice, practiceAvailable: false, chatAgentId: null, projects: [], fee: null,
      onWantFee() {}, onNotice() {}, refresh() {},
    }));
  }

  function home(main: Partial<WalletOverview["main"]>, timeline = true): string {
    return renderHome(main, [], [], timeline).split("</section>")[0]!;
  }

  let root: import("react-dom/client").Root | undefined;
  afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = undefined;
    forgetMarketPanel();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const outside = "B".repeat(44);
  const writerAddress = "W".repeat(44);
  function balances(main: string | null, writer: string | null, enabled = true) {
    return homeOverview({ usdcBalance: main === null ? null : token(main) }, [
      agent("Writer", { address: writerAddress, balance, usdcBalance: writer === null ? null : token(writer) }),
    ], enabled, false, ["usdc-transfers"]);
  }

  async function mountHome(initial: WalletOverview, creditCall?: (method: string, params: unknown) => unknown) {
    const dom = installMiniDom();
    const overview = vi.fn().mockResolvedValue(initial);
    const wallet = { expired: false, older: false, wrong: "" };
    const quote = vi.fn(({ kind, to, amount, asset }: TransferRequest) => asset !== "USDC" ? {
      id: "sol", kind, asset, network: "mainnet", payer: kind === "reclaim" ? writerAddress : address,
      recipient: kind === "fund" ? writerAddress : to ?? address,
      fee, maximumDebit: { ...balance, lamports: String(BigInt(balance.lamports) + BigInt(fee.lamports)) },
      credit: balance, retained: zero, expiresAt: Date.now() + 120_000,
    } : ({
      id: "q", kind, asset: "USDC", network: "mainnet", payer: kind === "reclaim" ? writerAddress : address,
      recipient: kind === "fund" ? writerAddress : to ?? address, ...(!wallet.older && { feePayer: address }), feeNote: "Fees and rent use SOL.",
      fee, rent: zero, maximumDebit: fee, retainedSol: fee, createRecipientAccount: false,
      credit: token(amount.units), retained: token("0"), expiresAt: wallet.expired ? 1 : Date.now() + 120_000,
    }));
    dom.window.agenc = {
      marketJobDoors: async () => ({ available: false }),
      marketState: async () => ({ status: "ready", network: "mainnet", practiceAvailable: false }),
      onMarketState: () => () => {}, onMarketEvent: () => () => {},
      marketCall: async (method: string, params: unknown) => {
        switch (method) {
          case "overview": return { ok: true, result: await overview(params) };
          case "approvals.page": return { ok: true, result: { entries: [] } };
          case "jobs.list": return { ok: true, result: { jobs: [], next: null } };
          case "activity.list": return { ok: true, result: { activity: [] } };
          case "wallet.usdcCredits":
          case "wallet.creditQuote":
          case "wallet.operationOutcome":
          case "wallet.confirmTransfer": return creditCall!(method, params);
          case "wallet.transferQuote": {
            const result = quote(params as TransferRequest);
            if (!wallet.wrong) return { ok: true, result };
            const changed = "C".repeat(44);
            // Even a quote that is internally consistent must match the chosen addresses.
            const paysFee = wallet.wrong === (result.kind === "reclaim" ? "recipient" : "payer");
            return { ok: true, result: { ...result, [wallet.wrong]: changed,
              ...(result.asset === "USDC" && paysFee && { feePayer: changed }) } };
          }
          default: throw new Error(`Unexpected call to ${method}`);
        }
      },
    };
    function Panel() {
      const { data, refresh } = useMarketPanel();
      return data && createElement(MarketHome, {
        data, refresh, practice: false, practiceAvailable: false, chatAgentId: null, projects: [],
        fee: null, onWantFee() {}, onNotice() {},
      });
    }
    const { createRoot } = await import("react-dom/client");
    const view = dom.document.body.appendChild(dom.document.createElement("div"));
    root = createRoot(view as unknown as Element);
    await act(async () => { root!.render(createElement(Panel)); });
    overview.mockClear();
    const press = (label: string) => act(async () => {
      const button = buttonNamed(dom, label);
      expect(button, label).toBeDefined();
      button!.dispatchEvent(new MiniEvent("click"));
    });
    const enter = (selector: string, value: string) => act(async () => {
      const field = view.querySelector(selector)!;
      if (field.localName === "input") Object.assign(field, { type: "text" });
      field.value = value;
      field.dispatchEvent(new MiniEvent(field.localName === "select" ? "change" : "input"));
    });
    const takeBack = (open: boolean) => act(async () => {
      const details = view.querySelectorAll("details").find(row => row.querySelector("summary")?.textContent.startsWith("Take"))!;
      Object.assign(details, { open });
      details.dispatchEvent(new MiniEvent("toggle", { bubbles: false }));
    });
    const openUsdc = async (send = false) => {
      await press(send ? "Send money out" : "More");
      // Send money out starts with USDC, the agent's row with SOL.
      if (send) await enter('input[placeholder="A Solana address"]', outside);
      else {
        await enter('select[aria-label="Currency"]', "USDC");
        await takeBack(true);
      }
    };
    return { view, overview, quote, wallet, press, enter, openUsdc, takeBack };
  }

  it("starts a service in USDC only when available and keeps the first choice through refreshes", async () => {
    vi.useFakeTimers();
    const seller = (enabled: boolean): WalletOverview => ({ ...balances("0", "0", enabled), earning: "own-jobs" });
    const { view, overview, press } = await mountHome(seller(false));
    const refresh = async (enabled: boolean) => {
      overview.mockResolvedValue(seller(enabled));
      await act(async () => { await vi.advanceTimersByTimeAsync(PANEL_READ_MS); });
    };
    await press("More");
    const offer = () => view.querySelector(".market-offer")!;
    const dollars = () => offer().querySelector(".market-dollar")!.querySelector("input")!;
    const currency = () => offer().querySelector('[aria-label="Currency"]');
    expect(dollars().value).toBe("0.50");
    expect(currency()).toBeNull();
    expect(offer().textContent).not.toContain("USDC");
    await refresh(true);
    expect(offer().querySelector('[aria-label="Price of the service in USDC"]')?.value).toBe("2.00");
    expect(offer().textContent).toContain("Add USDC to your main balance for the claim deposit.");
    await act(async () => {
      currency()!.value = "SOL";
      currency()!.dispatchEvent(new MiniEvent("change"));
    });
    expect(dollars().value).toBe("");
    await refresh(false);
    await refresh(true);
    expect(dollars().value).toBe("");
  });

  it("keeps a new service in its starting currency after the first key press", async () => {
    vi.useFakeTimers();
    const seller = (enabled: boolean): WalletOverview => ({ ...balances("2000000", "0", enabled), earning: "own-jobs" });
    const { view, overview, press, enter } = await mountHome(seller(true));
    await press("More");
    const price = '[aria-label="Price of the service in USDC"]';
    expect(view.querySelector(price)?.value).toBe("2.00");
    await enter('[aria-label="Service name"]', "a");
    await enter('[aria-label="Service name"]', "");
    const changed = seller(false);
    changed.agents[0]!.earn.offers = [{
      id: "tips", name: "Winter Tips", listing: "listing", summary: "One tip", price: token("1000000"),
      status: "paused", statusText: "Paused", listed: true, wanted: false,
    }];
    overview.mockResolvedValue(changed);
    await act(async () => { await vi.advanceTimersByTimeAsync(PANEL_READ_MS); });
    expect(view.querySelector(price)?.value).toBe("2.00");
    expect(view.querySelector(price)!.closest(".market-offer")!.textContent).toContain("USDC jobs are unavailable.");
  });

  it.each(["SOL", "USDC"].flatMap(asset => ["withdraw", "fund", "reclaim"].flatMap(kind =>
    ["payer", "recipient"].map(wrong => ({ asset, kind, wrong })))))(
    "checks the $wrong before confirming a $asset $kind", async ({ asset, kind, wrong }) => {
      const confirm = vi.fn();
      const { view, wallet, press, enter, takeBack, quote } = await mountHome(balances("24130001", "28410000"), confirm);
      await press(kind === "withdraw" ? "Send money out" : "More");
      if (asset === "USDC" || kind === "withdraw") await enter('select[aria-label="Currency"]', asset);
      wallet.wrong = wrong;
      if (kind === "withdraw") {
        await enter('input[placeholder="A Solana address"]', outside);
        await press("Send everything");
      } else if (kind === "reclaim") {
        if (asset === "SOL") await enter('input[inputmode="decimal"]', "");
        await takeBack(true);
        if (asset === "USDC") await enter('input[aria-label="Amount to take back in USDC"]', "1");
      } else if (asset === "USDC") await enter('input[aria-label="Amount to give in USDC"]', "1");
      await press("Review exact transfer");
      expect(quote).toHaveBeenLastCalledWith(expect.objectContaining({ asset, kind }));
      expect(view.textContent).not.toContain("Confirm transfer");
      expect(view.textContent).toContain("The quote does not match the transfer you chose.");
      wallet.wrong = "";
      await press("Review exact transfer");
      expect(view.textContent).toContain("Confirm transfer");
      expect(confirm).not.toHaveBeenCalled();
    });

  it("drops the open quote when the same agent ID gets a different address", async () => {
    vi.useFakeTimers();
    const { overview, press, view } = await mountHome(balances("0", "0"));
    await press("More");
    await press("Review exact transfer");
    expect(view.textContent).toContain("Confirm transfer");
    const changed = balances("0", "0");
    changed.agents[0]!.address = "D".repeat(44);
    overview.mockResolvedValue(changed);
    await act(async () => vi.advanceTimersByTimeAsync(PANEL_READ_MS));
    expect(view.textContent).toContain(changed.agents[0]!.address);
    expect(view.textContent).not.toContain("Confirm transfer");
    await press("Review exact transfer");
    expect(view.textContent).toContain("The quote does not match the transfer you chose.");
  });

  it("reads a $50 SOL withdrawal only after Send and shows it on Review without a second call", async () => {
    const confirm = vi.fn();
    const { quote, press, enter, view } = await mountHome(balances("0", "0"), confirm);
    await press("Send money out");
    await enter('select[aria-label="Currency"]', "SOL");
    await enter('input[placeholder="A Solana address"]', outside);
    await enter('input[inputmode="decimal"]', "50");
    expect(quote).not.toHaveBeenCalled();
    await press("Send");
    expect(quote).toHaveBeenCalledWith({ kind: "withdraw", to: outside, asset: "SOL", amount: { usdCents: 5000 } });
    expect(view.textContent).not.toContain("Confirm transfer");
    await press("Review exact transfer");
    expect(view.textContent).toContain("Confirm transfer");
    expect(quote).toHaveBeenCalledOnce();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("starts Send money out with USDC, keeps SOL as a choice and offers everything only from a balance", async () => {
    vi.useFakeTimers();
    const { view, overview, quote, press, enter } = await mountHome(balances("0", "0"));
    const everything = () => view.querySelectorAll("button").find(node => node.textContent === "Send everything")!.hasAttribute("disabled") ? "off" : "on";
    const units = () => view.querySelector('input[aria-label="Amount to send in USDC"]');
    await press("Send money out");
    expect(units()?.value).toBe("");
    await enter('input[placeholder="A Solana address"]', outside);
    expect(everything()).toBe("off");
    await enter('select[aria-label="Currency"]', "SOL");
    expect(units()).toBeNull();
    expect(everything()).toBe("on");
    // The currency chosen the last time stays.
    await press("Send money out");
    await press("Send money out");
    expect(units()).toBeNull();
    await enter('select[aria-label="Currency"]', "USDC");
    expect(everything()).toBe("off");
    overview.mockResolvedValue(balances("2000000", "0"));
    await act(async () => { await vi.advanceTimersByTimeAsync(PANEL_READ_MS); });
    expect(everything()).toBe("on");
    await press("Send everything");
    expect(quote.mock.calls).toEqual([[{ kind: "withdraw", to: outside, asset: "USDC", amount: { units: "2000000" } }]]);
    expect(view.textContent).toContain("Send 2.00 USDC to this address?");
  });

  it("never takes dollars typed before USDC was there for USDC", async () => {
    vi.useFakeTimers();
    const { view, overview, press, enter } = await mountHome(balances(null, null, false));
    await press("Send money out");
    await enter('input[inputmode="decimal"]', "50");
    await press("Send money out");
    overview.mockResolvedValue(balances("2000000", "0"));
    await act(async () => { await vi.advanceTimersByTimeAsync(PANEL_READ_MS); });
    await press("Send money out");
    expect(view.querySelector('input[aria-label="Amount to send in USDC"]')?.value).toBe("");
  });

  it("waits for the agent amount or an open take-back and drops it on close", async () => {
    vi.useFakeTimers();
    const { quote, press, enter, takeBack } = await mountHome(balances("1000000", "28410000"));
    await press("More");
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(quote).not.toHaveBeenCalled();
    await takeBack(true);
    expect(quote).toHaveBeenCalledWith({ kind: "reclaim", asset: "SOL", agentId: "Writer", amount: "all" });
    await takeBack(false);
    await takeBack(true);
    expect(quote).toHaveBeenCalledTimes(2);
    await enter('select[aria-label="Currency"]', "USDC");
    await enter('input[aria-label="Amount to give in USDC"]', "1");
    await enter('input[aria-label="Amount to give in USDC"]', "12");
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(quote).toHaveBeenCalledTimes(3);
    expect(quote).toHaveBeenLastCalledWith({ kind: "fund", asset: "USDC", agentId: "Writer", amount: { units: "12000000" } });
  });

  it("goes back to a fresh read and checks all USDC again before replacing a stale quote", async () => {
    const { quote, wallet, overview, press, openUsdc, view } = await mountHome(balances("1000000", "0"));
    await openUsdc(true);
    await press("Send everything");
    expect(quote).toHaveBeenCalledOnce();
    await press("Go back");
    wallet.expired = true;
    await press("Send everything");
    wallet.expired = false;
    overview.mockResolvedValue(balances("2000000", "0"));
    await press("Review exact transfer");
    expect(quote.mock.calls.map(([r]) => r.asset === "USDC" && r.amount.units)).toEqual(["1000000", "1000000", "2000000"]);
    expect(overview).toHaveBeenCalledTimes(3);
    expect(view.textContent).toContain("Send 2.00 USDC to this address?");
    expect(view.textContent).toContain("Confirm transfer");
  });

  it.each(["withdraw", "fund", "reclaim"])("keeps the %s controls on the same transfer until settlement", async kind => {
    let settle!: (result: unknown) => void;
    const answer = new Promise<unknown>(resolve => { settle = resolve; });
    const { view, press, enter, openUsdc } = await mountHome(balances("24130001", "28410000"), () => answer);
    await openUsdc(kind === "withdraw");
    if (kind === "withdraw") await press("Send everything");
    else if (kind === "reclaim") await press("Take it all back");
    else await enter('input[aria-label="Amount to give in USDC"]', "1");
    await press("Review exact transfer");
    await press("Confirm transfer");
    if (kind === "withdraw") {
      expect(view.querySelector(".market-sheet")?.querySelector(".market-close")).toBeNull();
      await press("Go back");
      await press("Add money");
      await press("Send money out");
    } else {
      const field = view.querySelector('input[aria-label="Amount to ' + (kind === "fund" ? "give" : "take back") + ' in USDC"]');
      expect(field?.hasAttribute("disabled")).toBe(true);
      await press("Done");
    }
    expect(view.textContent).toContain("Operation q");
    await act(async () => settle({ ok: true, result: { id: "q", signature: "receipt", state: "failed" } }));
    expect(view.textContent).toContain("Transfer failed.");
  });

  it("quotes a USDC credit on Home and waits for approval, including after a refusal or failure", async () => {
    const recipient = "B".repeat(43);
    const task = "C".repeat(43);
    const row = { task, recipient, credit: token("300000"), rentRefund: zero };
    const initial = homeOverview({}, [agent("Writer", { address: recipient })], false, false, ["usdc-credits"]);
    let result = "failed";
    let mismatch = true;
    const api = vi.fn((method: string) => {
      if (method === "wallet.usdcCredits") return { ok: true, result: [row] };
      if (method === "wallet.creditQuote") return { ok: true, result: { ...row, id: "q", kind: "collect", asset: "USDC",
        payer: address, creator: task, network: "mainnet", recipient: mismatch ? address : recipient,
        fee, rent: { ...zero, lamports: "2039280" }, maximumDebit: { ...zero, lamports: "2044280" },
        retainedSol: fee, createRecipientAccount: true, expiresAt: Date.now() + 60_000 } };
      return { ok: true, result: { state: result, id: "q", signature: "receipt", collected: result === "confirmed" ? row.credit : undefined } };
    });
    const { view, press } = await mountHome(initial, api);
    expect(view.textContent).toContain("0.30 USDC");
    expect(view.textContent).toContain("could not receive");
    await press("Collect");
    expect(view.textContent).not.toContain("Confirm collection");
    mismatch = false;
    await press("Collect");
    expect(api).toHaveBeenLastCalledWith("wallet.creditQuote", { task, recipient, units: "300000" });
    for (const words of ["Writer", "0.00203928 SOL", "0.000005 SOL", "0.00204428 SOL", "Confirm collection"])
      expect(view.textContent).toContain(words);
    await press("Cancel collection");
    expect(api.mock.calls.some(([name]) => name === "wallet.confirmTransfer")).toBe(false);
    await press("Collect");
    await press("Confirm collection");
    expect(api).toHaveBeenLastCalledWith("wallet.confirmTransfer", { id: "q" });
    expect(view.textContent).toContain("Collection failed");
    expect(view.textContent).toContain("0.30 USDC");
    result = "confirmed";
    await press("Collect");
    await press("Confirm collection");
    expect(view.textContent).toContain("Collected 0.30 USDC");
  });

  it("keeps a USDC credit listed and explains the SOL shortfall when the quote is refused", async () => {
    const row = { task: "C".repeat(43), recipient: address, credit: token("10000"), rentRefund: zero };
    const initial = homeOverview({}, [], false, false, ["usdc-credits"]);
    const api = vi.fn((method: string) => method === "wallet.usdcCredits" ? { ok: true, result: [row] }
      : { ok: false, error: { code: "NOT_ENOUGH_MONEY", message: "Your main balance needs more SOL for the USDC account rent." } });
    const { view, press } = await mountHome(initial, api);
    await press("Collect");
    expect(view.textContent).toContain("Add SOL to your main balance");
    expect(view.textContent).toContain("0.01 USDC");
    expect(view.textContent).not.toContain("Confirm collection");
    expect(api.mock.calls.map(([method]) => method)).toEqual(["wallet.usdcCredits", "wallet.creditQuote"]);
  });

  it("checks a lost USDC collection reply by id without sending again or trusting a mismatched receipt", async () => {
    const row = { task: "C".repeat(43), recipient: address, credit: token("2000000"), rentRefund: zero };
    const initial = homeOverview({}, [], false, false, ["usdc-credits"]);
    let status = "pending";
    const api = vi.fn((method: string) => {
      if (method === "wallet.usdcCredits") return { ok: true, result: [row] };
      if (method === "wallet.creditQuote") return { ok: true, result: { ...row, id: "q", kind: "collect", asset: "USDC",
        payer: address, creator: address, network: "mainnet", fee, rent: zero, maximumDebit: fee,
        retainedSol: fee, createRecipientAccount: false, expiresAt: Date.now() + 60_000 } };
      if (method === "wallet.confirmTransfer") throw new Error("offline");
      return { ok: true, result: { state: status === "pending" ? "pending" : "confirmed", id: "q", signature: "receipt",
        canRetry: true, collected: status === "wrong" ? token("1") : status === "ok" ? row.credit : undefined } };
    });
    const { view, press } = await mountHome(initial, api);
    await press("Collect");
    await press("Confirm collection");
    expect(view.textContent).toContain("may have been sent");
    expect(view.textContent).toContain("Review collection");
    expect(view.textContent).not.toMatch(/Confirm collection|Cancel collection|Nothing moved/);
    await press("Check status");
    expect(api).toHaveBeenLastCalledWith("wallet.operationOutcome", { id: "q" });
    expect(view.textContent).toContain("awaiting confirmation");
    expect(view.textContent).not.toContain("Retry signed transfer");
    status = "wrong";
    await press("Check status");
    expect(view.textContent).not.toContain("Collected");
    status = "ok";
    await press("Check status");
    expect(view.textContent).toContain("Collected 2.00 USDC");
    expect(api.mock.calls.filter(([name]) => name === "wallet.confirmTransfer")).toHaveLength(1);
  });

  it("keeps the unit visible when a seller edits a filled USDC price", async () => {
    const data = balances("1000000", "28410000");
    data.agents[0]!.earn.offers = [{
      id: "tips", name: "Winter Tips", listing: "listing", summary: "One tip", price: token("1000000"),
      status: "paused", statusText: "Paused", listed: true, wanted: false,
    }];
    const { view, press, enter } = await mountHome(data);
    await press("More");
    const selector = 'input[aria-label="Price of Winter Tips in USDC"]';
    const input = view.querySelector(selector)!;
    expect(input.value).toBe("1.00");
    expect(input.parentElement!.textContent).toContain("Price in USDC");
    await enter(selector, "0.123456");
    expect(input.value).toBe("0.123456");
    expect(input.parentElement!.textContent).toContain("Price in USDC");
    expect(input.parentElement!.textContent).toContain("Fees and rent use SOL.");
  });

  it("refuses a return quote without a fee payer before showing a confirmation", async () => {
    const { view, wallet, press, enter, openUsdc } = await mountHome(balances("1000000", "28410000"));
    wallet.older = true;
    await openUsdc();
    await enter('input[aria-label="Amount to take back in USDC"]', "1");
    await press("Review exact transfer");
    expect(view.textContent).toContain("Market is out of date. Restart AgenC and try again.");
    expect(view.textContent).not.toMatch(/Confirm transfer|main balance gets|, at most|Left with|Left in your main balance/);
  });

  it("keeps the SOL estimate and hides the agent currency choice when the network has no USDC", async () => {
    const { view, press } = await mountHome(balances(null, null, false));
    await press("More");
    await press("Send money out");
    expect(view.querySelector(".market-agent-row")?.textContent).toContain("$88.72 to spend");
    expect(view.textContent).not.toContain("USDC");
    expect(view.textContent).toContain("Orders for its own service pay that service's price.");
    expect(view.querySelector('[aria-label="Currency"]')).toBeNull();
    expect(view.textContent).toContain("Take it all back");
  });

  it("shows only the SOL estimate when sending all SOL from a mixed balance", async () => {
    const { view, press, enter } = await mountHome(balances("1000000", "0"));
    await press("Send money out");
    await enter('select[aria-label="Currency"]', "SOL");
    await enter('input[placeholder="A Solana address"]', outside);
    await press("Send everything");
    expect(view.querySelector(".market-balance-figure")?.textContent).toBe("$89.72");
    expect(view.textContent).toContain("Send all SOL ($88.72) to this address?");
  });

  it("offers agent transfers with a main USDC reading even when the network flag is off", async () => {
    vi.useFakeTimers();
    const { view, press, enter, overview } = await mountHome(balances("0", null, false));
    await press("More");
    expect(view.querySelector(".market-agent-row")?.textContent).toContain("$88.72 to spend");
    expect(view.querySelector('[aria-label="Currency"]')?.textContent).toContain("USDC");
    await enter('select[aria-label="Currency"]', "USDC");
    await enter('input[aria-label="Amount to give in USDC"]', "2");
    overview.mockResolvedValue(balances(null, "1234567", false));
    await act(async () => { await vi.advanceTimersByTimeAsync(PANEL_READ_MS); });
    expect(view.querySelector(".market-agent-row")?.textContent).toContain("1.234567 USDC");
    expect(view.querySelector('[aria-label="Currency"]')).toBeNull();
    expect(view.querySelector(".market-agent-panel")?.querySelector(".market-dollar")?.querySelector("input")?.value).toBe("");
  });

  it("keeps a fresh agent balance when an older panel read finishes later", async () => {
    vi.useFakeTimers();
    const old = balances("24130001", "28410000");
    const { view, overview, press, openUsdc } = await mountHome(old);
    await openUsdc();
    let finish!: (value: WalletOverview) => void;
    overview.mockReturnValueOnce(new Promise<WalletOverview>(resolve => { finish = resolve; }));
    await act(async () => { await vi.advanceTimersByTimeAsync(PANEL_READ_MS); });
    overview.mockResolvedValue(balances("18900001", "27620003"));
    await press("Take it all back");
    await act(async () => { finish(old); });
    expect(overview.mock.calls).toEqual([[{}], [{ fresh: true }]]);
    expect(view.querySelector(".market-balance-main")?.textContent).toContain("18.900001 USDC");
    expect(view.querySelector(".market-agent-row")?.textContent).toContain("27.620003 USDC");
  });

  it("discards a return balance for a different main account", async () => {
    const { view, overview, press, openUsdc } = await mountHome(balances("24130001", "28410000"));
    await openUsdc();
    const other = balances("18900001", "27620003");
    other.main.address = outside;
    overview.mockResolvedValue(other);
    await press("Take it all back");
    expect(view.textContent).toContain("USDC unavailable");
    expect(view.textContent).not.toContain("Review exact transfer");
    expect(view.querySelector(".market-agent-row")?.textContent).toContain("28.41 USDC");
  });

  it("clears the expired amount without asking for another quote when the balance reaches zero", async () => {
    vi.useFakeTimers();
    const { view, overview, quote, press, openUsdc } = await mountHome(balances("1000000", "28410000"));
    await openUsdc();
    await press("Take it all back");
    await press("Review exact transfer");
    vi.setSystemTime(Date.now() + 120_000);
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    overview.mockResolvedValue(balances("1000000", "0"));
    await press("Review a new quote");
    expect(view.querySelector(".market-agent-row")?.textContent).toContain("0.00 USDC");
    expect(view.querySelector('input[aria-label="Amount to take back in USDC"]')?.value).toBe("");
    expect(view.textContent).toContain("No USDC to transfer.");
    expect(view.textContent).not.toContain("Confirm transfer");
    expect(quote).toHaveBeenCalledOnce();
  });

  it("keeps an edited return amount fixed when the quote expires", async () => {
    const { wallet, overview, quote, press, enter, openUsdc } = await mountHome(balances("1000000", "28410000"));
    await openUsdc();
    await press("Take it all back");
    await enter('input[aria-label="Amount to take back in USDC"]', "2.000001");
    wallet.expired = true;
    await press("Review exact transfer");
    overview.mockResolvedValue(balances("1000000", "7654321"));
    await press("Review a new quote");
    expect(quote.mock.calls.map(([r]) => r.asset === "USDC" && r.amount.units)).toEqual(["28410000", "2000001", "2000001"]);
  });

  it.each(["withdraw", "reclaim"])("updates Home and reads once per full USDC %s, including a new quote", async kind => {
    vi.useFakeTimers();
    const { view, overview, quote, press, openUsdc } = await mountHome(balances("24130001", "28410000"));
    const send = kind === "withdraw";
    await openUsdc(send);
    expect(overview).not.toHaveBeenCalled();
    const check = (amount: string) => {
      expect(view.querySelector(send ? ".market-balance-main" : ".market-agent-row")?.textContent).toContain(`${amount} USDC`);
      if (send) expect(view.textContent).toContain(`Send ${amount} USDC to this address?`);
      else expect(view.querySelector('input[aria-label="Amount to take back in USDC"]')?.value).toBe(amount);
    };
    overview.mockResolvedValue(balances("18900001", "27620003"));
    await press(send ? "Send everything" : "Take it all back");
    check(send ? "18.900001" : "27.620003");
    expect(view.querySelector(".market-balance-figure")?.textContent).toBe("$107.62");
    expect(quote).toHaveBeenCalledOnce();
    await press("Review exact transfer");
    expect(view.textContent).toContain("Confirm transfer");
    vi.setSystemTime(Date.now() + 120_000);
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(view.textContent).toContain("This quote ran out");
    expect(overview.mock.calls).toEqual([[{ fresh: true }]]);
    overview.mockResolvedValue(balances("1234567", "7654321"));
    await press("Review a new quote");
    check(send ? "1.234567" : "7.654321");
    expect(view.querySelector(".market-balance-figure")?.textContent).toBe("$89.95");
    expect(view.textContent).toContain("Confirm transfer");
    const destination = send ? { to: outside } : { agentId: "Writer" };
    expect(quote.mock.calls).toEqual((send ? ["18900001", "1234567"] : ["27620003", "7654321"])
      .map(units => [{ kind, ...destination, asset: "USDC", amount: { units } }]));
    expect(overview.mock.calls).toEqual([[{ fresh: true }], [{ fresh: true }]]);
  });

  it("reads once per full transfer and keeps the main and agent amounts separate", async () => {
    const worker = agent("Writer", { address: "agent-address", usdcBalance: price });
    const result = { network: "mainnet", offline: false, main: { address, usdcBalance }, agents: [worker] };
    const marketCall = vi.fn().mockResolvedValue({ ok: true, result });
    vi.stubGlobal("window", { agenc: { marketCall } });
    expect(transferAmount(true, "2")).toEqual({ asset: "USDC", amount: { units: "2000000" } });
    expect(marketCall).not.toHaveBeenCalled();
    await expect(freshUsdcAmount("mainnet", address)).resolves.toEqual({ text: "29.358594", units: "29358594" });
    await expect(freshUsdcAmount("mainnet", worker.address, worker.id)).resolves.toEqual({ text: "1.000001", units: "1000001" });
    expect(marketCall.mock.calls).toEqual([["overview", { fresh: true }], ["overview", { fresh: true }]]);
  });

  it("refuses a stale, missing or invalid full balance instead of using another account", async () => {
    const result = { network: "mainnet", offline: false, main: { address, usdcBalance }, agents: [agent("Writer", { usdcBalance: price })] };
    const marketCall = vi.fn().mockResolvedValue({ ok: true, result });
    vi.stubGlobal("window", { agenc: { marketCall } });
    await expect(freshUsdcAmount("sandbox", address)).rejects.toThrow("USDC unavailable");
    await expect(freshUsdcAmount("mainnet", "other")).rejects.toThrow("USDC unavailable");
    await expect(freshUsdcAmount("mainnet", address, "Writer")).rejects.toThrow("USDC unavailable");
    await expect(freshUsdcAmount("mainnet", address, "missing")).rejects.toThrow("USDC unavailable");
    result.offline = true;
    await expect(freshUsdcAmount("mainnet", address)).rejects.toThrow("USDC unavailable");
    for (const balance of [null, fee, { ...price, units: "bad" }, { ...price, units: "-1" }, { ...price, units: "0" }]) {
      marketCall.mockResolvedValueOnce({ ok: true, result: { ...result, offline: false, main: { address, usdcBalance: balance } } });
      await expect(freshUsdcAmount("mainnet", address)).rejects.toThrow(/USDC unavailable|No USDC to transfer/);
    }
  });

  it("counts an agent's 28.41 USDC at par and keeps a missing read distinct from zero", () => {
    const row = (usdcBalance: AgentView["usdcBalance"], balanceKnown = true) => {
      const worker = agent("Writer", { balance: { ...balance, usdCents: 125 }, balanceKnown, usdcBalance });
      const html = renderHome({}, [worker], [], true, true, false, ["usdc-transfers"]);
      return text(html.split('class="market-agent-row">')[1]!.split('class="market-agent-controls">')[0]!);
    };
    expect(row({ ...price, units: "28410000", lamports: "28410000" })).toContain("$29.66 to spend · 28.41 USDC");
    expect(row({ ...price, units: "0", lamports: "0" })).toContain("$1.25 to spend · 0.00 USDC");
    expect(row(null)).toContain("USDC unavailable");
    expect(row(undefined)).toContain("USDC unavailable");
    expect(row(null)).not.toMatch(/to spend|NaN|(?:0|null) USDC/);
    expect(row(null, false)).toContain("Unavailable · USDC unavailable");
    expect(row(price, false)).toContain("Unavailable · 1.000001 USDC");
    expect(row({ ...price, units: "invalid" })).toContain("USDC unavailable");
  });

  it("shows frozen funds separately from spendable funds and labels requested spending", () => {
    const frozen = { usdcBalance, usdcFrozen: true, balance: { ...balance, usdCents: 125 } };
    const view = text(renderHome(frozen, [agent("Writer", { ...frozen, usdcHeld: price, usdcSpent: price })]));
    expect(view).toContain("$1.25 to spend");
    expect(view).toContain("29.358594 USDC frozen");
    expect(view).toContain("requested");
    expect(view).not.toContain("$30.61 to spend");
  });

  it("refreshes the main and agent balances after a deposit without quoting a transfer", async () => {
    const { view, overview, quote, press } = await mountHome(balances("0", "0"));
    overview.mockResolvedValue(balances("1000000", "14250000"));
    await press("Refresh balances");
    expect(overview).toHaveBeenCalledExactlyOnceWith({ fresh: true });
    expect(view.textContent).toContain("1.00 USDC");
    expect(view.textContent).toContain("14.25 USDC");
    expect(quote).not.toHaveBeenCalled();
    expect(view.textContent).toContain("Refresh balances");
  });

  it("keeps token support separate from market eligibility and unread balances", async () => {
    const { view, press } = await mountHome(balances(null, null, false));
    await press("Add money");
    expect(view.textContent).toContain("SOL or USDC");
    expect(view.textContent).toMatch(/USDC balance.*unavailable/i);
    expect(view.textContent).not.toMatch(/only send SOL|anything else.*lost/i);
  });

  it.each([true, false])("keeps both exact amounts and the balance label with timeline=%s", (timeline) => {
    const html = home({}, timeline);
    expect(html).toContain('aria-label="Your balance"');
    expect(html).toContain(">$118.08</strong>");
    expect(text(html)).toContain("1.645508409 SOL 29.358594 USDC");
    expect(html.match(/data-market-exact-amount=""/g)).toHaveLength(2);
    expect(html.includes("market-wallet")).toBe(timeline);
    if (timeline) {
      expect(html).toContain(`title="${address}"`);
      expect(html).toContain('<span aria-hidden="true">•••• </span>ufZg');
    }
  });

  it("omits unread SOL without hiding a known USDC balance", () => {
    const html = home({ balanceKnown: false, balance: zero });
    expect(html).toContain("market-balance-unread");
    expect(html).toContain(">Unavailable</strong>");
    expect(html).not.toContain("SOL");
    expect(text(html)).toContain("29.358594 USDC");
    expect(html).not.toContain("·");
  });

  it("keeps the smallest units visible without inventing a dollar price", () => {
    const html = home({
      balance: { lamports: "1", usdCents: null },
      usdcBalance: { ...price, units: "1", lamports: "1" },
    });
    expect(text(/class="market-balance-main">.*?<\/div>/.exec(html)![0])).toContain("Your balance0.000000001 SOL0.000001 USDC");
  });

  // Market started offline: no dollar rate yet, and the balances are the last ones it read.
  it.each([
    ["the amount", { balance: { lamports: "500000000", usdCents: null }, usdcBalance: undefined }, "0.5 SOL", ""],
    ["the amount, and the USDC beside it", { balance: { lamports: "500000000", usdCents: null }, usdcBalance: token("12500000") }, "0.5 SOL", "12.50 USDC"],
    ["the amount in the small type when it is long", { balance: { lamports: "123456789012", usdCents: null }, usdcBalance: token("12500000") }, "123.456789012 SOL", "12.50 USDC"],
    ["nothing as nothing", { balance: { lamports: "0", usdCents: null }, usdcBalance: undefined }, "$0.00", ""],
    ["the USDC alone in dollars", { balance: { lamports: "0", usdCents: null }, usdcBalance: token("12500000") }, "$12.50", "0 SOL 12.50 USDC"],
    ["that it was never read", { balance: { lamports: "0", usdCents: null }, balanceKnown: false, usdcBalance: undefined }, "Unavailable", ""],
  ] as const)("says without a dollar rate: %s", (_what, main, figure, beside) => {
    for (const timeline of [true, false]) {
      const html = home(main as Partial<WalletOverview["main"]>, timeline);
      const [, style, shown] = /class="market-balance-figure([^"]*)">(.*?)<\/strong>/.exec(html)!;
      expect(text(shown!)).toBe(figure);
      expect(style).toBe(figure === "Unavailable" ? " market-balance-unread" : figure.length > 13 ? " market-balance-long" : "");
      expect(text(/<small class="market-currencies">(.*?)<\/small>/.exec(html)?.[1] ?? "")).toBe(beside);
    }
  });

  it("says once that USDC is still being read when there is no total it could be missing from", () => {
    vi.stubGlobal("window", { agenc: { timeline: true } });
    const overview = { ...homeOverview({ balance: { lamports: "500000000", usdCents: null }, usdcBalance: null }, [], true, false, []), offline: true };
    const html = renderToStaticMarkup(createElement(MarketHome, { data: { overview, approvals: [], buying: [], working: [], activity: [] },
      practice: false, practiceAvailable: false, chatAgentId: null, projects: [], fee: null, onWantFee() {}, onNotice() {}, refresh() {} }));
    const card = text(/class="market-balance-main">.*?<\/div>/.exec(html)![0]);
    expect(card).toContain("Your balance0.5 SOLUSDC is being read");
    expect(card).not.toContain("not counted yet");
  });

  it("fits long figures by changing type size without rounding the amounts", () => {
    const units = "18446744073709551615";
    const html = home({
      balance: { lamports: units, usdCents: 98765432109876 },
      usdcBalance: { ...price, units, lamports: units },
    });
    expect(html).toContain('market-balance-long">$19,434,398,394,808.31</strong>');
    expect(text(html)).toContain("18,446,744,073.709551615 SOL 18,446,744,073,709.551615 USDC");
  });

  it("switches to the long style when USDC takes the headline past 13 characters", () => {
    const sol = { ...balance, usdCents: 999_999_999 };
    expect(home({ balance: sol, usdcBalance: token("0") })).toContain('class="market-balance-figure">$9,999,999.99</strong>');
    expect(home({ balance: sol, usdcBalance: token("10000") })).toContain('market-balance-long">$10,000,000.00</strong>');
  });

  it("keeps the practice balance in dollars without a USDC line", () => {
    const html = renderHome({ balance: { ...balance, usdCents: 5000 }, usdcBalance: undefined }, [], [], true, false, true);
    expect(html).toContain('class="market-balance-figure">$50.00</strong>');
    expect(html).not.toContain("market-currencies");
  });

  it("distinguishes an unavailable USDC balance from an older wallet without USDC", () => {
    const missing = renderHome({ usdcBalance: null }, [], [], true, true);
    expect(missing).toContain('class="market-balance-figure">$88.72</strong>');
    expect(text(missing)).toContain("1.645508409 SOL USDC unavailable");
    const disabled = home({ usdcBalance: null });
    expect(text(disabled)).toContain("1.645508409 SOL");
    expect(text(disabled)).not.toContain("USDC");
    const older = home({ balance: zero, usdcBalance: undefined });
    expect(older).toContain(">$0.00</strong>");
    expect(older).not.toContain("market-currencies");
  });

  it("matches the three agent balances and the expanded agent panel after a 1 USDC transfer", async () => {
    const { view, press } = await mountHome(homeOverview({
      balance: { lamports: "1200066218", usdCents: 6535 }, usdcBalance: token("22132672"),
    }, [
      agent("Claude Code", { balance: { ...balance, usdCents: 155 }, usdcBalance: token("1000000") }),
      agent("Codex", { balance: { ...balance, usdCents: 334 }, usdcBalance: token("0") }),
      agent("Writer", { usdcBalance: token("0") }),
    ], true, false, []));
    expect(view.querySelector(".market-balance-figure")?.textContent).toBe("$87.48");
    expect(view.textContent).toContain("$3.34 to spend · 0.00 USDC");
    expect(view.textContent).toContain("$2.55 to spend · 1.00 USDC");
    expect(view.textContent).toContain("$0.00 to spend · 0.00 USDC");
    expect(view.textContent).toContain("With your agents$5.89");
    expect(view.textContent).toContain("USDC with agents1.00 USDC");
    await press("More");
    expect(view.textContent).toContain("$2.55 is set aside for this agent.");
  });

  it("shows a token payment without a second zero spent or earned", async () => {
    const { view } = await mountHome(homeOverview({}, [agent("Writer", {
      usdcSpent: token("4000000"), usdcEarned: token("7000000"),
    })], true, false, []));
    const line = view.querySelector(".market-agent-row")!.textContent;
    expect(line).toContain("spent 4.00 USDC");
    expect(line).toContain("earned 7.00 USDC");
    expect(line).not.toMatch(/(spent|earned) \$0\.00/);
  });

  it("describes a service being listed without claiming it was off offer", async () => {
    const seller = agent("Writer", {});
    seller.earn.offers = [{ name: "Copy", summary: "Write copy", id: "copy", price, wanted: true, listed: true,
      listing: "listing", status: "getting_ready", statusText: "Going back on offer." }];
    const { view, press } = await mountHome(homeOverview({}, [seller], true, false, []));
    await press("More");
    expect(view.textContent).toContain("Putting this service on offer.");
    expect(view.textContent).not.toContain("Going back on offer.");
  });

  it("groups both sides of a deposit plus a fee only in the worker's display", () => {
    const deposit = token("3210000000");
    const work = { agentId: "writer", action: "claim", job: { deposit, reward: deposit, releaseBy: null },
      charge: { lamports: "1000000000000", usdCents: null }, dailyRemaining: fee, flows: [] } as never;
    expect(workPayment("Take job", work).children).toContain("3,210.00 USDC + 1,000 SOL");
    expect(shortWorkCard(work).lines[0]!.amount).toBe("3,210.00 USDC");
    expect(receiptAmount(deposit)).toBe("3210.00 USDC");
  });

  it("groups exact amounts on cards and leaves the full transfer editable", async () => {
    const amount = token("3210000000");
    const result = { network: "mainnet", offline: false, main: { address, usdcBalance: amount }, agents: [] };
    vi.stubGlobal("window", { agenc: { marketCall: async () => ({ ok: true, result }) } });
    await expect(freshUsdcAmount("mainnet", address)).resolves.toEqual({ text: "3210.00", units: "3210000000" });
    for (const shown of [exactMoney(amount), exactSol(amount), moneyText(amount), reviewAmount(amount),
      hireButtonLabel({ ...quote, price: amount }, false), postButtonLabel({ ...quote, price: amount }, false)]) {
      expect(shown).toContain("3,210.00 USDC");
    }
    expect(exactSol(token("-123456789012"))).toBe("-123,456.789012 USDC");
  });

  it("adds main and agent USDC to the corresponding job figures", async () => {
    const overview = homeOverview({
      spent: { ...balance, usdCents: 500 }, usdcSpent: token("1500000"), usdcHeld: token("2000000"),
    }, [agent("Writer", {
      spent: { ...balance, usdCents: 325 }, usdcSpent: token("2500000"), usdcHeld: token("3000000"),
      earned: { ...balance, usdCents: 75 }, usdcEarned: token("1250000"),
    })], true, false, []);
    overview.held = { ...balance, usdCents: 50 };
    const { view } = await mountHome(overview);
    const stats = view.querySelector(".market-stats")?.textContent;
    expect(stats).toContain("Held in jobs$5.50");
    expect(stats).toContain("Spent on jobs$12.25");
    expect(stats).toContain("Earned$2.00");
    expect(stats).toContain("USDC held in jobs5.00 USDC");
    expect(stats).toContain("USDC spent4.00 USDC");
    expect(stats).toContain("USDC earned1.25 USDC");
  });

  it("keeps exact USDC lines when SOL estimates are missing", async () => {
    const missing = { lamports: "1", usdCents: null };
    const worker = agent("Writer", { balance: missing, usdcBalance: price, spent: missing, earned: missing, usdcEarned: price });
    const overview = homeOverview({ usdcSpent: price, usdcHeld: price }, [worker], true, false, []);
    overview.held = missing;
    const { view } = await mountHome(overview);
    expect(view.querySelector(".market-agent-row")?.textContent).not.toContain("to spend");
    const stats = view.querySelector(".market-stats")?.textContent;
    expect(stats).not.toMatch(/With your agents|Held in jobs|Spent on jobs|Earned/);
    expect(stats?.match(/1\.000001 USDC/g)).toHaveLength(4);
  });

  it("marks the agent subtotal unavailable if an agent's SOL balance is unread", () => {
    const worker = agent("Writer", { balanceKnown: false, usdcBalance: price });
    expect(renderHome({}, [worker])).toContain("With your agents</dt><dd>Unavailable");
  });

  it("adds each USDC subtotal independently and marks unread or incompatible rows", () => {
    const html = renderHome({ usdcSpent: price, usdcHeld: price }, [
      agent("A", { usdcBalance: null, usdcHeld: price, usdcEarned: price }),
      agent("B", { usdcBalance, usdcSpent: price, usdcEarned: { ...price, mint: "other" } }),
      agent("C", { usdcBalance: { ...price, lamports: "0" }, usdcSpent: price, usdcHeld: price,
        usdcEarned: { ...price, decimals: 9 } }),
    ]);
    expect(html).toContain("With your agents</dt><dd>$30.36");
    expect(html).toContain("Held in jobs</dt><dd>$3.00");
    expect(html).toContain("Spent on jobs</dt><dd>$3.00");
    expect(html).toContain("Earned</dt><dd>$1.00");
    expect(html).toContain("USDC with agents</dt><dd>30.358595 USDC · 1 not read");
    expect(html).toContain("USDC held in jobs</dt><dd>3.000003 USDC · 1 not read");
    expect(html).toContain("USDC spent</dt><dd>3.000003 USDC · 1 not read");
    expect(html).toContain("USDC earned</dt><dd>1.000001 USDC · 2 not read");
  });

  it.each([true, false])("hides unread agent balances when USDC is off with practice=%s", (practice) => {
    const unread = agent("A", { usdcBalance: null });
    expect(renderHome({ usdcBalance: null }, [unread], [], true, false, practice)).not.toContain("USDC with agents");
    expect(renderHome({ usdcBalance }, [unread], [], true, false, practice)).not.toContain("USDC with agents");
  });

  it("keeps a known zero in a partial sum and avoids a made-up zero for an unread group", () => {
    const unread = agent("A", { usdcBalance: null });
    expect(renderHome({}, [unread], [], true, true)).toContain("USDC with agents</dt><dd>USDC unavailable");
    const empty = agent("B", { usdcBalance: { ...price, units: "0", lamports: "0" } });
    expect(renderHome({}, [empty, unread])).toContain("USDC with agents</dt><dd>0.00 USDC · 1 not read");
    expect(renderHome({}, [empty])).not.toContain("USDC with agents");
    expect(renderHome({}, [agent("old", {})])).not.toContain("USDC with agents");
  });

  describe("while the Solana connection is paused (0.1.35)", () => {
    const at = Date.UTC(2026, 11, 18, 7, 27);
    const minute = 60_000;
    const storage = () => {
      const kept = new Map<string, string>();
      return { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
    };
    const writers = () => [
      agent("A", { balance: { ...balance, usdCents: 155 }, usdcBalance: token("1000000") }),
      agent("B", { balance: { ...balance, usdCents: 334 }, usdcBalance: token("2500000") }),
    ];
    /** What the wallet sends then: its last SOL balances, no USDC, and USDC jobs off. */
    const paused = (overview: WalletOverview): WalletOverview => {
      const without = <T extends object>(account: T): T => ({ ...account, usdcBalance: null, usdcFrozen: undefined });
      return { ...overview, offline: true, usdcEnabled: false, main: without(overview.main), agents: overview.agents.map(without) };
    };
    const usdc = (units: string) => marketDollars(token(units))!;
    /** Home with each overview read in turn, the last one `minutesLater` after the first. */
    async function homeAfter(reads: readonly WalletOverview[], { minutesLater = 5, localStorage = storage() } = {}): Promise<string> {
      vi.useFakeTimers({ now: at });
      let result: WalletOverview;
      vi.stubGlobal("window", { localStorage, agenc: { timeline: true, marketCall: async () => ({ ok: true, result }) } });
      let overview!: WalletOverview;
      for (const [index, read] of reads.entries()) {
        if (index > 0 && index === reads.length - 1) vi.setSystemTime(at + minutesLater * minute);
        result = read;
        overview = await marketCall("overview", {});
      }
      return text(renderToStaticMarkup(createElement(MarketHome, {
        data: { overview, approvals: [], buying: [], working: [], activity: [] },
        practice: false, practiceAvailable: false, chatAgentId: null, projects: [], fee: null,
        onWantFee() {}, onNotice() {}, refresh() {},
      })));
    }

    it("explains the busy balance on Home and restores amounts on the next panel tick", async () => {
      vi.useFakeTimers({ now: at });
      const online = balances("4358594", "1200000");
      const busy = { ...paused(online), rpcBusy: true };
      const { view, overview } = await mountHome(busy);
      expect(view.textContent).toContain("Connection busy");
      expect(view.textContent).not.toContain("USDC unavailable");
      overview.mockResolvedValue(online);
      await act(async () => { await vi.advanceTimersByTimeAsync(PANEL_READ_MS); });
      expect(overview).toHaveBeenCalledTimes(1);
      expect(view.textContent).not.toContain("Connection busy");
      expect(view.textContent).toContain(usdc("4358594"));
    });

    it("keeps the last USDC figures in the balances and totals, and says how old they are", async () => {
      const before = homeOverview({ balance: { lamports: "1200066218", usdCents: 6535 }, usdcBalance: token("22132672") }, writers(), true, false, []);
      const html = await homeAfter([before, paused(before)]);
      expect(html).toContain("$87.48");
      expect(html).toContain(`1.200066218 SOL ${usdc("22132672")}`);
      expect(html).toContain("USDC updated 5 minutes ago.");
      // $1.55 and $3.34 in SOL, 1 and 2.5 in USDC.
      expect(html).toContain("With your agents$8.39");
      expect(html).toContain(`USDC with agents${usdc("3500000")} · updated 5 minutes ago`);
      expect(html).toContain(`$2.55 to spend · ${usdc("1000000")}, updated 5 minutes ago`);
      expect(html).not.toMatch(/being read|USDC unavailable/);
    });

    it("says that USDC is being read and not counted yet when it has no figure", async () => {
      const before = homeOverview({ balance: { lamports: "1200066218", usdCents: 6535 } }, writers(), true, false, []);
      const html = await homeAfter([paused(before)]);
      expect(html).toContain("1.200066218 SOL USDC is being read, not counted yet");
      expect(html).toContain("With your agents$4.89");
      expect(html).toContain("USDC with agentsUSDC is being read, not counted yet");
      // An agent's own line gives the exact SOL instead of a dollar total without its USDC.
      expect(html).toContain("SOL · USDC is being read");
      expect(html).not.toContain("to spend");
      expect(html).not.toContain("updated");
    });

    it("says both where only some agents have a figure", async () => {
      const [a, b] = writers();
      const before = homeOverview({}, [a!], true, false, []);
      const html = await homeAfter([before, paused(homeOverview({}, [a!, b!], true, false, []))]);
      expect(html).toContain(`USDC with agents${usdc("1000000")} · 1 not read · updated 5 minutes ago`);
    });

    it("keeps them when Market opens again during the pause, with the age of the reading, and takes the wallet's figure once it is back", async () => {
      const localStorage = storage();
      const before = homeOverview({ usdcBalance: token("22132672") }, writers(), true, false, []);
      await homeAfter([before], { localStorage });
      // A new start: the first thing the wallet sends is a paused overview, and the pause goes on.
      const html = await homeAfter([before, paused(before), paused(before)], { localStorage, minutesLater: 180 });
      expect(html).toContain("USDC updated 3 hours ago.");
      const back = await homeAfter([paused(before), homeOverview({ usdcBalance: token("500000") }, writers(), true, false, [])], { localStorage });
      expect(back).toContain(usdc("500000"));
      expect(back).not.toMatch(/updated|being read/);
    });

    it("counts a frozen balance as frozen also in the pause", async () => {
      const frozen = agent("A", { balance: { ...balance, usdCents: 155 }, usdcBalance: token("1000000"), usdcFrozen: true });
      const before = homeOverview({ usdcFrozen: true }, [frozen], true, false, []);
      const html = await homeAfter([before, paused(before)]);
      expect(html).toContain(`$1.55 to spend · ${usdc("1000000")} frozen, updated 5 minutes ago`);
      expect(html).toContain(`${marketDollars(usdcBalance)} frozen`);
    });

    it("shows the last figure also when the wallet only holds its reads back", async () => {
      const before = homeOverview({ usdcBalance: token("22132672") }, writers(), true, false, []);
      const held = { ...paused(before), offline: false, usdcEnabled: true };
      expect(await homeAfter([before, held], { minutesLater: 2 })).toContain("USDC updated 2 minutes ago.");
      expect(await homeAfter([held])).toContain("USDC unavailable");
    });

    it("shows no USDC for an older wallet without it, and never uses the last figure to move money", async () => {
      const older = homeOverview({ usdcBalance: undefined }, [agent("A", { usdcBalance: undefined })], false, false, []);
      expect(await homeAfter([{ ...older, offline: true }])).not.toContain("USDC");
      const before = homeOverview({ usdcBalance: token("22132672") }, writers(), true, false, ["usdc-transfers"]);
      await homeAfter([before, paused(before)]);
      await expect(freshUsdcAmount("mainnet", address)).rejects.toThrow("USDC unavailable");
    });

    it("takes nothing from a damaged note, and works without a place to keep it", async () => {
      const before = homeOverview({}, writers(), true, false, []);
      for (const kept of ["{", "null", "7", '{"mainnet":7}', `{"mainnet":{"${address}":{"units":"x","at":1}}}`, `{"mainnet":{"${address}":{"units":"1"}}}`]) {
        const html = await homeAfter([paused(before)], { localStorage: { getItem: () => kept, setItem() {} } });
        expect(html, kept).toContain("USDC is being read, not counted yet");
      }
      const broken = { getItem(): never { throw new Error("no storage"); }, setItem(): never { throw new Error("no storage"); } };
      expect(await homeAfter([before, paused(before)], { localStorage: broken })).toContain("USDC is being read, not counted yet");
    });
  });

  it("adds base units beyond safe integer precision without a SOL rate", () => {
    const large = agent("A", { usdcBalance: { ...price, units: "9007199254740993" } });
    const html = renderHome({ balance: { ...zero, usdCents: null } }, [large, agent("B", { usdcBalance: price })]);
    expect(html).toContain("USDC with agents</dt><dd>9,007,199,255.740994 USDC</dd>");
  });

  it("reminds the owner to protect USDC in either wallet and treats an unread balance cautiously", () => {
    const empty = { balance: zero, usdcBalance: { ...price, units: "0", lamports: "0" } };
    const reminder = "Save a backup, so that it is not lost with the computer.";
    expect(renderHome({ balance: zero }, [])).toContain(reminder);
    expect(renderHome(empty, [agent("A", { usdcBalance: { ...price, units: "1", lamports: "0" } })])).toContain(reminder);
    expect(renderHome(empty, [agent("A", { usdcBalance: null })])).toContain(reminder);
    expect(renderHome({ usdcBalance: undefined }, [])).toContain(reminder);
    expect(renderHome(empty, [agent("A", empty)])).not.toContain(reminder);
    expect(renderHome({ balance: zero, usdcBalance: undefined }, [])).not.toContain(reminder);
  });

  it("keeps a USDC payment in Lately without a SOL price", () => {
    const html = renderHome({}, [], [
      { id: "paid", ts: 1, kind: "paid", text: "Job paid.", agentId: null, jobId: "job", amount: price, signature: null },
    ]);
    expect(html).toContain('class="market-activity-amount">1.000001 USDC</span>');
  });

  it("keeps history still while main or agent USDC is unread and detects a changed balance after recovery", () => {
    const main = agent("main", { usdcBalance });
    const agents = [agent("A", { usdcBalance: price }), agent("B", { usdcBalance })];
    const start = historyBalances({ network: "sandbox", main, agents }, new Map());
    const missing = historyBalances({
      network: "sandbox", main: { ...main, usdcBalance: null },
      agents: agents.map(a => ({ ...a, usdcBalance: null })).reverse(),
    }, start.usdc);
    expect(missing.seen).toBe(start.seen);
    const restored = historyBalances({ network: "sandbox", main, agents }, missing.usdc);
    expect(restored.seen).toBe(start.seen);
    const changed = agents.map(a => a.id === "A" ? { ...a, usdcBalance } : a);
    expect(historyBalances({ network: "sandbox", main, agents: changed }, missing.usdc).seen).not.toBe(start.seen);
    expect(historyBalances({ network: "sandbox", main: { ...main, usdcBalance: price }, agents }, missing.usdc).seen).not.toBe(start.seen);
    expect(historyBalances({ network: "sandbox", main: { ...main, balance }, agents }, missing.usdc).seen).not.toBe(start.seen);
    const other = historyBalances({ network: "sandbox", main: agent("new", { usdcBalance: null }), agents: [] }, missing.usdc);
    expect(other.usdc.size).toBe(0);
  });
});

import { UsdcInput, CurrencyChoice } from "./CurrencyChoice.js";
import { FullField } from "./parts.js";
import type { HistoryRow } from "../../../../vendor/agenc-wallet/money-operations.js";
import { JobReceipt, joinTransfers, MoneyHistory } from "./MoneyHistory.js";
import { atPriceRate } from "./sellerAmounts.js";
import { approvalFigures } from "../../../../main/market/answerFigures.js";
import { workFigures } from "../../../../main/market/workFigures.js";
import type { WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";

it("offers the enabled currency, shows the fee reminder and rejects sub-unit input", () => {
  const selector = (enabled: boolean) =>
    renderToStaticMarkup(createElement(CurrencyChoice, { enabled, usdc: true, disabled: false, onChange() {} }));
  expect(selector(true)).toContain("USDC");
  expect(
    renderToStaticMarkup(
      createElement(CurrencyChoice, { enabled: false, usdc: false, disabled: false, onChange() {} }),
    ),
  ).toBe("");
  const input = renderToStaticMarkup(
    createElement(UsdcInput, { label: "Reward", value: "1.0000001", disabled: false, onChange() {} }),
  );
  expect(input).toContain("six decimal places");
  expect(renderToStaticMarkup(createElement(UsdcInput, { label: "Reward", value: "1,50", disabled: false, onChange() {} })))
    .toContain("Use a dot for the decimals, for example 1.50.");
  expect(input).toContain("Fees and rent use SOL.");
  expect(exactMoney(atPriceRate("250001", price))).toBe("0.250001 USDC");
});

it("says when a request fills its field, and nothing before", () => {
  const note = (length: number) => renderToStaticMarkup(createElement(FullField, { text: "x".repeat(length), max: 4000 }));
  expect(note(4000)).toContain("This field holds 4,000 characters. Text beyond that was left out.");
  expect(note(3999)).toBe("");
});

it("waits for a price before adding figures to an approval reply", () => {
  expect(approvalFigures({ id: "pending" } as ApprovalView)).toBeNull();
});

it("uses only the SOL deposits when the optional token quote total is missing", () => {
  const { total: _total, ...partial } = quote;
  expect(approvalFigures({ ...partial, fromMain: { ...fee, lamports: "0" } })?.moves)
    .toBe("1.000001 USDC + 0.000005 SOL");
});

it("quotes each asset separately for the agent and the owner", () => {
  expect(approvalFigures(quote)?.moves).toBe("1.000001 USDC + 0.000005 SOL");
  const work = workFigures({
    job: { reward: price, deposit: price, payout: price },
    action: "claim",
    charge: fee,
  } as WorkerQuote);
  expect(work?.moves).toBe("1.000001 USDC + 0.000005 SOL");
  expect(work?.words).toContain("1.000001 USDC");
});

it("keeps a credited USDC operator fee and seller payout out of SOL transfer wording", () => {
  const payment = { address: "operator", paid: token("0"), credited: token("50000"), sellerCredited: token("950000"),
    sellerNet: token("950000"), forfeited: token("0") };
  const html = renderToStaticMarkup(createElement(PayoutReceipt, { payment })).replace(/<[^>]+>/g, "");
  expect(html).toContain("Credited to operator0.05 USDC");
  expect(html).toContain("Credited to seller0.95 USDC");
  expect(html).not.toContain("paid");
  const native = renderToStaticMarkup(createElement(PayoutReceipt, { payment: {
    address: "operator", paid: fee, sellerNet: fee, forfeited: fee,
  } }));
  expect(native).toContain("Paid to operator");
  expect(native).toContain("Total paid to seller");
  expect(native).not.toContain("USDC");
});

it("keeps a USDC refund neutral in chat until the receipt proves a transfer", () => {
  const words = buyerLaterWords({ kind: "request", title: "Work", status: "refunded", price: token("300000"), result: null, turnDown: null });
  expect(words).toContain("0.30 USDC");
  expect(words).toContain("Check USDC credits");
  expect(words).not.toContain("came back");
});

it("separates USDC credited, collected and transferred in money history", () => {
  const rows = (["credited", "collected"] as const).map(kind => ({
    signature: kind, account: "agent", failed: false, externalSender: null, at: null,
    kind: "other" as const, payerFee: "5000", delta: "-5000",
    usdcCredits: [{ kind, task: "T", amount: token("300000") }],
  }));
  const html = renderToStaticMarkup(createElement(MoneyHistory, {
    rows: [...rows, { ...rows[0]!, usdcCredits: [], kind: "transfer", signature: "transfer", tokenDelta: price }],
    gaps: [], onReceipt() {}, amount: lamports => ({ lamports, usdCents: null }),
  })).replace(/<[^>]+>/g, "");
  for (const text of ["Credited 0.30 USDC", "Collected 0.30 USDC", "Transfer", "1.000001 USDC", "0.000005 SOL"])
    expect(html).toContain(text);
  expect(html).not.toContain("Money in 0.30 USDC");
});

it("displays the signed token delta next to the native change on a receipt", () => {
  const html = renderToStaticMarkup(
    createElement(MoneyHistory, {
      rows: [
        {
          signature: "sig",
          account: "buyer",
          kind: "job funding",
          failed: false,
          externalSender: null,
          at: null,
          delta: "-5000",
          payerFee: "5000",
          tokenDelta: { ...price, units: "-1000001", lamports: "-1000001" },
        },
      ],
      gaps: [],
      onReceipt() {},
      amount: (lamports) => ({ lamports, usdCents: null }),
    }),
  );
  expect(html).toContain("-1.000001 USDC");
  expect(html).toContain("0.000005 SOL");
  expect(html).not.toContain("0.001000001 SOL");
});

describe("USDC receipts", () => {
  const credit: HistoryRow = { signature: "receipt", account: "agent", kind: "transfer", failed: false,
    externalSender: null, at: null, delta: "0", payerFee: "0", tokenDelta: price };
  const debit = { ...credit, account: "main", tokenDelta: { ...price, units: "-1000001", lamports: "0" } };
  function history(rows: HistoryRow[]) {
    const html = renderToStaticMarkup(createElement(MoneyHistory, {
      rows, gaps: [], onReceipt() {}, amount: () => { throw new Error("Unexpected SOL conversion"); },
    }));
    return html.replace(/<[^>]+>/g, "");
  }

  it("pairs each held leg with just one matching credit and preserves unmatched events", () => {
    const leg = { task: "task", signature: credit.signature, recipient: "agent", deferred: true, kind: "reward" as const, amount: price };
    const event = { task: leg.task, kind: "credited" as const, amount: price };
    const row = { ...credit, tokenDelta: undefined, usdcMovements: [leg],
      usdcCredits: [event, { ...event, task: "second" }, { ...event, amount: token("9000") }] };
    const value = history([row]);
    expect(value.match(/Held as a credit/g)).toHaveLength(1);
    expect(value.match(/Credited 1\.000001 USDC/g)).toHaveLength(1);
    expect(value).toContain("Credited 0.009 USDC");
    expect(value).toContain("second");
  });

  it("shows a collection once whether the decoder or a confirmed local receipt supplied it", () => {
    const leg = { task: "task", signature: credit.signature, recipient: "agent", deferred: false, kind: "credit collected" as const, amount: price };
    for (const usdcMovements of [[leg], []]) {
      const row = { ...credit, usdcMovements, usdcCredits: [{ task: leg.task, kind: "collected" as const, amount: price }] };
      const value = history([row]);
      expect(value).toContain("Collected 1.000001 USDC");
      expect(value.match(/1\.000001 USDC/g)).toHaveLength(1);
    }
  });

  it("uses only the verified SOL fee for a failed collection", () => {
    const terms = { id: "q", kind: "collect" as const, task: "job", asset: "USDC" as const, network: "sandbox",
      recipient: "agent", payer: "main", creator: "buyer", credit: price, fee, retainedSol: fee, expiresAt: 2000,
      createRecipientAccount: true, rent: { ...fee, lamports: "2039280" }, rentRefund: fee, maximumDebit: fee };
    const outcome = { id: terms.id, signature: "sig", state: "failed" as const, actualFee: { ...fee, lamports: "5300" } };
    const html = renderToStaticMarkup(createElement(TransferQuote, { quote: terms, outcome }));
    expect(html).toContain("Collection failed. No USDC moved.");
    expect(html).toContain("0.0000053 SOL");
    expect(html).not.toMatch(/0\.000005 SOL|0\.00203928 SOL|Collected|Confirm collection/);
    const wrong = renderToStaticMarkup(createElement(TransferQuote, { quote: terms, outcome: { ...outcome, id: "other" } }));
    expect(wrong).toContain("could not verify");
    expect(wrong).not.toContain("0.0000053 SOL");
  });

  it("separates a deposit award and a deferred bond from the SOL fee", () => {
    const leg = { task: "task", signature: credit.signature, recipient: "agent", deferred: false, kind: "deposit award" as const,
      amount: { ...price, units: "300000", lamports: "300000" } };
    const row = { ...credit, tokenDelta: leg.amount, delta: "-5000", payerFee: "5000",
      usdcMovements: [leg, { ...leg, kind: "bond award" as const, deferred: true, amount: price }] };
    const value = history([row]);
    expect(value).toMatch(/Deposit award.*0\.30 USDC/);
    expect(value).toMatch(/Bond award.*1\.000001 USDC.*credit/i);
    expect(value).toContain("0.000005 SOL");
    const failed = history([{ ...row, failed: true }]);
    expect(failed).not.toMatch(/nothing moved|award|Money in/i);
    expect(failed).toContain("0.000005 SOL");
  });

  it("shows each job receipt once and keeps credits apart from paid amounts", () => {
    const operator = { ...price, units: "10000", lamports: "10000" };
    const payment = { signature: "paidSig", task: "task", deferred: false, kind: "reward", recipient: "worker",
      amount: { ...price, units: "940001", lamports: "940001" } };
    const receipt = { price, usdcReceipts: [{ ...credit, signature: payment.signature, delta: "-2044280", payerFee: "5000",
      usdcMovements: [payment, { ...payment, kind: "operator fee", recipient: "feeOwner", amount: operator, deferred: true }] }],
      operatorPayment: { address: "feeOwner", paid: operator, forfeited: operator, sellerNet: price } } as unknown as JobView;
    const split = createElement(PayoutReceipt, { payment: receipt.operatorPayment! });
    const html = renderToStaticMarkup(createElement(JobReceipt, {job: { ...receipt, role: "buying" }, own: "your main balance"}, split));
    const value = html.replace(/<[^>]+>/g, "");
    const shown = html.replace(/<details[\s\S]*<\/details>/, "").replace(/<[^>]+>/g, "");
    expect(shown).toContain("Paid to the provider0.940001 USDC");
    expect(shown).toContain("To the operator, waits as a credit0.01 USDC");
    expect(shown).not.toMatch(/feeOwner|paidSig|SOL/);
    expect(value).toContain("Reward 0.940001 USDC, to worker");
    expect(value).toContain("Operator fee 0.01 USDC, held as a credit, to feeOwner");
    expect(value).toContain("paidSig");
    expect(value).toContain("Deposits and other SOL -0.00203928 SOL");
    expect(value).toContain("Fee 0.000005 SOL");
    expect(shown.match(/0\.01 USDC/g)).toHaveLength(1);
    expect(value).not.toContain("paid to seller");
  });

  it("uses the token direction for a payment received while paying a SOL fee", () => {
    const text = history([{ ...credit, kind: "settlement", delta: "-5000", payerFee: "5000" }]);
    expect(text).toContain("Job paid · Money in 1.000001 USDC · Fee 0.000005 SOL");
    expect(text).toContain("Change 1.000001 USDC");
    expect(text).not.toContain("Money out");
  });

  it("shows a token debit without inventing a zero SOL receipt", () => {
    const text = history([debit]);
    expect(text).toContain("Transfer · Money out 1.000001 USDC");
    expect(text).toContain("Change -1.000001 USDC");
    expect(text).not.toContain("SOL");
  });

  it("joins matching token changes in either order and keeps rent and fees in SOL", () => {
    const from = { ...debit, delta: "-2044280", payerFee: "5000" };
    for (const rows of [[credit, from], [from, credit]]) {
      expect(joinTransfers(rows)).toEqual([{ pair: [from, credit] }]);
      const text = history(rows);
      expect(text).toContain("Moved 1.000001 USDC · Deposits and other SOL -0.00203928 SOL · Fee 0.000005 SOL");
      expect(text).toContain("From account main");
      expect(text).toContain("To account agent");
      expect(text).not.toContain("Moved 0 SOL");
    }
    expect(joinTransfers([credit, debit])).toEqual([{ pair: [debit, credit] }]);
  });

  it("leaves incomplete, mismatched and failed transfers separate", () => {
    for (const other of [{ ...credit, tokenDelta: undefined }, { ...credit, failed: true },
      { ...credit, tokenDelta: { ...price, units: "2" } }, { ...credit, tokenDelta: { ...price, mint: "other" } }]) {
      expect(joinTransfers([{ ...debit, delta: "-5000" }, other])).toHaveLength(2);
    }
  });
});

it("names the USDC hire payer on both approval buttons and Waiting for you, and explains expiry", () => {
  const approval = { ...quote, kind: "hire" as const, id: "usdc-hire", agentName: "Ada", agentId: "a1", request: "A poem",
    service: { name: "Poetry", deliverySecs: 3600, details: "ready" } as ServiceView,
    networkFees: fee, retainedRent: fee, cancellationRent: { lamports: "1000", usdCents: null }, expiresAt: Date.now() - 1000 };
  const total = "1.000001 USDC + 0.000004 SOL from your main balance";
  const noop = async () => {};
  const [row] = waitingRows({ data: { approvals: [approval], buying: [], working: [], offerAsks: [] }, names: new Map(),
    now: 0, onDecide: noop, onDecideOffer: noop, onLook: noop, open: noop, refresh: noop, onNotice: noop });
  expect.soft(row!.meta).toContain(total);
  for (const card of [
    createElement(ApprovalCard, { approval, onDecide: noop }),
    createElement(ChatApprovalCard, { approval, waiting: true, onDecide: noop, onOpenMarket: noop }),
  ]) {
    const html = renderToStaticMarkup(card);
    expect.soft(html).toMatch(/<button[^>]*data-market-exact-amount[^>]*>Approve /);
    const text = html.replace(/<[^>]+>/g, "");
    expect.soft(text).toContain("Approve " + total);
    expect.soft(text).toMatch(/quote expired/i);
  }
});
