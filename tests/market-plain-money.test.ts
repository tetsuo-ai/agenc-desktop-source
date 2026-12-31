// Hiring, paying and cancelling as somebody reads it who does it for the first time (0.1.39 in the finished app): each fact
// once, one thought in a line, what is asked for in words, and every exact figure behind one Details.
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { askedChecks } from "../src/renderer/src/components/market/askedChecks.js";
import { JobReceipt } from "../src/renderer/src/components/market/MoneyHistory.js";
import { JobQuoteDetails } from "../src/renderer/src/components/market/parts.js";
import { ServiceBrowser } from "../src/renderer/src/components/market/ServiceBrowser.js";
import { ServiceDetails } from "../src/renderer/src/components/market/ServiceDetails.js";
import { shownAddress } from "../src/renderer/src/components/market/webAddress.js";
import { besideTryAgain, MARKET_UNREACHABLE } from "../src/renderer/src/market.js";
import { USDC_MINT } from "../src/vendor/agenc-wallet/format.js";
import { DEFAULT_OUTPUT_AGREEMENT, outputAgreementCriterion } from "../src/vendor/agenc-wallet/job-exchange.js";
import type { HistoryRow, UsdcMovement } from "../src/vendor/agenc-wallet/money-operations.js";
import type { ApprovalView, JobView, Money, ServiceView } from "../src/vendor/agenc-wallet/types.js";

const read = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
/** What stands in the open: everything outside a Details. */
const open = (html: string) => read(html.replace(/<details[\s\S]*?<\/details>/g, " "));
const folds = (html: string) => html.match(/<details/g)?.length ?? 0;
const times = (text: string, part: string) => text.split(part).length - 1;
const usdc = (units: string): Money => ({ mint: USDC_MINT, decimals: 6, units, lamports: units, usdCents: null });
const sol = (lamports: string, usdCents: number | null = null): Money => ({ lamports, usdCents });

describe("a list that could not be read", () => {
  const failed = (error: string) => {
    const search = { services: null, total: 0, fee: null, loading: false, loadingMore: false, error, query: "", filters: {}, hold() {}, readAt: null,
      reload() {}, setQuery() {}, setFilters() {}, more() {}, refreshNow() {}, nextOffset: 0, pending: false, recordsUnavailable: false };
    const props = { walletScope: "mainnet:main", search, agents: [], chatAgentId: null, postCost: null, onHired() {}, refresh() {}, Hire: () => null, Post: () => null };
    return read(/<div class="market-warn" role="alert">.*?<\/div>/.exec(renderToStaticMarkup(createElement(ServiceBrowser, props as unknown as ComponentProps<typeof ServiceBrowser>)))![0]);
  };
  it("says why in one sentence and offers one way to try again", () => {
    expect(failed("The list of services could not be read. Try again.")).toBe("The list of services could not be read. Try again");
    expect(failed(MARKET_UNREACHABLE)).toBe("Market could not reach the marketplace right now. Try again");
    // A sentence that says when, or how, is no repetition.
    expect(failed("An agent is doing a paid job, so nothing changed. Try again when it is done.")).toBe("An agent is doing a paid job, so nothing changed. Try again when it is done. Try again");
  });
  it("leaves a text alone that says nothing else", () => {
    expect(besideTryAgain("Try again.")).toBe("Try again.");
    expect(besideTryAgain("agenc.ag took too long to list open tasks. Please try again in a minute.")).toBe("agenc.ag took too long to list open tasks.");
  });
});

describe("what a delivery has to have", () => {
  it("says the wallet's line about files in words, and nothing where it asks for nothing", () => {
    const line = (requiredFiles: string[], allowTextOnly: boolean) => outputAgreementCriterion({ requiredFiles, allowTextOnly });
    expect(askedChecks([outputAgreementCriterion(DEFAULT_OUTPUT_AGREEMENT)])).toEqual([]);
    expect(askedChecks(["Three lines.", " ", line([], true)])).toEqual(["Three lines."]);
    expect(askedChecks([line([], false)])).toEqual(["At least one file has to come."]);
    expect(askedChecks([line(["notes.txt"], false)])).toEqual(["This file has to come: notes.txt"]);
    expect(askedChecks([line(["notes.txt", "table.csv"], false), "In English."])).toEqual(["These files have to come: notes.txt, table.csv", "In English."]);
    expect(askedChecks(undefined)).toEqual([]);
    // One that cannot be read is no agreement: it stays as it was written.
    expect(askedChecks(["Agreed outputs v1: whatever"])).toEqual(["Agreed outputs v1: whatever"]);
  });
});

describe("the quote of a hire", () => {
  const hire = { listingVersion: "3", price: usdc("5000000"), operator: null, operatorFeeBps: 0, operatorFee: usdc("0"), marketplaceFeeBps: 500,
    maximumMarketplaceFee: usdc("250000"), minimumSellerNet: usdc("4750000"), minimumSellerNetIfOperatorCannotReceive: usdc("4750000") };
  const quote = (over: Partial<ApprovalView> = {}, terms: object = {}) => ({
    id: "q", jobId: "j", agentId: "a", agentName: "Ada", kind: "hire", request: "A poem.", service: { name: "Poems", summary: null, marketFee: null },
    price: usdc("5000000"), marketFee: { bps: 500, amount: usdc("250000") }, deposits: sol("5914625"), fees: sol("1015000"), networkFees: sol("15000"), retainedRent: sol("1000000"),
    cancellationRent: sol("1300000"), refundableDeposit: sol("4899625"), total: sol("7214625"), fromMain: sol("0"), acceptance: [outputAgreementCriterion(DEFAULT_OUTPUT_AGREEMENT)],
    terms: { deadline: 1_800_000_000, reviewWindowSecs: 86_400, eligibility: null, listingDurationSecs: 3600, hire, ...terms }, createdAt: 1, expiresAt: Date.now() + 60_000, ...over,
  }) as unknown as ApprovalView;
  const draw = (approval: ApprovalView) => renderToStaticMarkup(createElement(JobQuoteDetails, { approval }));

  it("shows the price once, and no operator, no check and no sentence about cleanup where there is none", () => {
    const html = draw(quote()), shown = open(html);
    expect(times(shown, "5.00 USDC")).toBe(2); // the price, and the total
    expect(shown).toContain("Price 5.00 USDC Marketplace share, up to 5% of the price 0.25 USDC");
    expect(shown).toContain("From Ada's own money 5.00 USDC + 0.005914625 SOL Only if you cancel or turn it down, the first time 0.0013 SOL");
    expect(times(shown, "0.005914625 SOL")).toBe(1);
    // A higher price that was allowed is named before it. The same one is not.
    for (const same of [shown, open(draw(quote({ maxPriceCents: 500 }))), open(draw(quote({ maxPriceCents: 500.0126795 })))]) expect(same).not.toContain("is at most");
    expect(open(draw(quote({ maxPriceCents: 525 })))).toContain("The price is at most $5.25. These figures hold until");
    expect(shown).not.toMatch(/Exact price|Seller keeps|Listing version|[Oo]perator|Agreed outputs|Acceptance criteria|checks|[Cc]leanup|credits/);
    // Nothing is lost: all of it is behind one Details, to the last unit.
    expect(folds(html)).toBe(1);
    expect(read(html)).toContain("Listing version 3 Exact price 5.00 USDC Marketplace share, at most (5%) 0.25 USDC Seller keeps at least 4.75 USDC");
    expect(read(html)).toContain("The deposit comes back once nobody has USDC left to collect from this job.");
    expect(read(html)).not.toMatch(/Operator/);
  });

  it("says the total once, with who pays it, and both sums only where they differ", () => {
    const dollars = (usdCents: number) => ({ lamports: String(usdCents * 100_000), usdCents });
    const some = (over: Partial<ApprovalView>) => open(draw(quote({ price: dollars(50), marketFee: null, networkFees: dollars(1), retainedRent: dollars(10), refundableDeposit: dollars(49),
      cancellationRent: dollars(13), total: dollars(123), fromMain: dollars(123), ...over }, { hire: undefined })));
    expect(some({})).toContain("Comes back when the job is over $0.49 From your main balance $1.10 Only if you cancel or turn it down, the first time $0.13");
    expect(times(some({}), "$1.10")).toBe(1);
    expect(some({})).not.toContain("Paid from");
    expect(some({ maxPriceCents: 50 })).not.toContain("is at most");
    expect(some({ maxPriceCents: 55, service: null })).toContain("The reward is at most $0.55.");
    expect(some({ fromMain: dollars(0) })).toContain("Comes back when the job is over $0.49 From Ada's own money $1.10 Only if");
    expect(some({ fromMain: dollars(73) })).toContain("Together $1.10 From your main balance $0.60 Only if");
    // A currency that Market does not know keeps both figures apart.
    expect(some({ price: { ...usdc("5000000"), mint: "other" } })).toContain("SOL needed now 0.011 SOL Token needed Unsupported token");
  });

  it("names an operator's share under the price, and where it goes, only where there is one", () => {
    const shared = { ...hire, operator: "Op1111111111111111111111111111111111111111", operatorFeeBps: 250, operatorFee: usdc("125000"), minimumSellerNet: usdc("4625000") };
    const html = draw(quote({}, { hire: shared }));
    expect(open(html)).toContain("Marketplace share, up to 5% of the price 0.25 USDC Operator share, 2.5% of the price 0.125 USDC");
    expect(open(html)).not.toContain("Op1111");
    expect(read(html)).toContain("Operator Op1111111111111111111111111111111111111111");
    expect(read(html)).toContain("If the operator cannot be paid, it gets a USDC credit.");
  });

  it("leaves who gets what of the price to the quote: at the service above it, it stands behind Details", () => {
    const service = { price: usdc("5000000"), description: "A poem.", tags: ["short"], inputs: [], outputs: [], terms: [], category: "writing", deliverySecs: 600, maxOpenJobs: 5, operator: null, operatorFeeBps: 0,
      proceeds: { operatorFee: usdc("0"), marketFee: usdc("250000"), sellerNet: usdc("4750000") } } as unknown as ServiceView;
    const html = renderToStaticMarkup(createElement(ServiceDetails, { service }));
    expect(open(html)).toContain("Price per hire 5.00 USDC Category writing Tags short Jobs at the same time 5 Delivery time 10 minutes");
    expect(open(html)).not.toMatch(/marketplace fee|Seller keeps/);
    expect(read(html)).toContain("Estimated marketplace fee 0.25 USDC Seller keeps after fees, estimated 4.75 USDC");
  });

  it("lists the checks the buyer wrote, with the files in words", () => {
    const shown = open(draw(quote({ acceptance: ["In English.", outputAgreementCriterion({ requiredFiles: ["poem.txt"], allowTextOnly: false })] })));
    expect(shown).toContain("Acceptance criteria In English. This file has to come: poem.txt");
  });
});

describe("the payments of a job", () => {
  const leg = (kind: UsdcMovement["kind"], units: string, recipient: string, deferred = false): UsdcMovement => ({ kind, amount: usdc(units), recipient, deferred, signature: "sig", task: "task" });
  const step = (kind: HistoryRow["kind"], over: Partial<HistoryRow> = {}): HistoryRow => ({ kind, signature: `${kind} sig`, account: "main", delta: "-5000", payerFee: "5000", at: null, externalSender: null, failed: false, ...over });
  const funded = step("job funding", { delta: "-5914625", tokenDelta: usdc("-5000000"), usdcMovements: [leg("funding", "5000000", "vault")] });
  const steps = [step("job check", { delta: "-15000" }), step("job update", { delta: "-5909625" })];
  const draw = (rows: HistoryRow[], over: Partial<JobView> = {}, own = "your main balance") =>
    renderToStaticMarkup(createElement(JobReceipt, { own, job: { role: "buying", kind: "hire", status: "paid", ...over, usdcReceipts: rows } as unknown as JobView }));

  it("says who got what of a paid job, a line each", () => {
    const html = draw([funded, ...steps, step("settlement", { usdcMovements: [leg("reward", "4625000", "worker"), leg("marketplace fee", "250000", "treasury"), leg("operator fee", "125000", "op", true)] })]);
    expect(open(html)).toBe("Payments Put aside for this job 5.00 USDC Paid to the provider 4.625 USDC To the marketplace 0.25 USDC To the operator, waits as a credit 0.125 USDC");
    // The steps that moved no USDC, the accounts and every exact sum stand behind one Details.
    expect(folds(html)).toBe(1);
    for (const kept of ["Safety check of a job", "Step of a job", "Deposits and other SOL -0.005904625 SOL", "Fee 0.000005 SOL", "Account main", "Receipt settlement sig", "Reward 4.625 USDC, to worker", "Operator fee 0.125 USDC, held as a credit, to op"])
      expect(read(html)).toContain(kept);
  });

  it("has every line with the payment, before the receipt of the hire is read, so that nothing moves later", () => {
    const paid = [leg("reward", "4750000", "worker"), leg("marketplace fee", "250000", "treasury")];
    const whole = "Payments Put aside for this job 5.00 USDC Paid to the provider 4.75 USDC To the marketplace 0.25 USDC";
    const early = (rows: HistoryRow[], over: Partial<JobView> = {}) => open(draw(rows, { price: usdc("5000000"), usdcPayout: paid, ...over }));
    expect(early([])).toBe(whole);
    // The receipt of the payment came first.
    expect(early([step("settlement", { usdcMovements: paid })])).toBe(whole);
    // The receipt of the hire is there already, or everything has come: each line stands there once.
    expect(early([funded])).toBe(whole);
    expect(early([funded, step("settlement", { usdcMovements: paid })])).toBe(whole);
    // A deposit is no part of the price. A payout that does not add up to it, or somebody else's price, says nothing about it.
    expect(early([], { usdcPayout: [...paid, leg("deposit return", "500000", "worker")] })).toBe(`${whole} The provider's deposit, back to it 0.50 USDC`);
    expect(early([], { price: usdc("6000000") })).toBe("Payments Paid to the provider 4.75 USDC To the marketplace 0.25 USDC");
    expect(early([], { role: "working" })).not.toContain("Put aside");
    // A step that failed moved nothing.
    expect(early([step("settlement", { failed: true, usdcMovements: paid })], { usdcPayout: undefined })).toBe("Payments");
  });

  it("says what came back after a cancel, and to whom", () => {
    const back = (deferred: boolean) => draw([funded, step("refund", { usdcMovements: [leg("refund", "5000000", "main", deferred)] })], { status: "refunded" });
    expect(open(back(false))).toBe("Payments Put aside for this job 5.00 USDC Came back to your main balance 5.00 USDC");
    expect(open(back(true))).toBe("Payments Put aside for this job 5.00 USDC Comes back to your main balance, waits for you on Home 5.00 USDC");
  });

  it("calls nothing paid that still waits as a credit", () => {
    const waits = (role: "buying" | "working", account: string, own: string) =>
      open(draw([step("settlement", { account, usdcMovements: [leg("reward", "4750000", "worker", true)] })], { role }, own));
    expect(waits("buying", "main", "your main balance")).toBe("Payments For the provider, waits as a credit 4.75 USDC");
    expect(waits("working", "worker", "My assistant")).toBe("Payments For My assistant, waits for you on Home 4.75 USDC");
  });

  it("speaks to whoever did the job, and of a posted request", () => {
    const worked = [step("job claim", { account: "agent", usdcMovements: [leg("deposit posted", "500000", "vault")] }),
      step("settlement", { account: "agent", usdcMovements: [leg("deposit return", "500000", "agent"), leg("reward", "4750000", "agent"), leg("marketplace fee", "250000", "treasury")] })];
    expect(open(draw(worked, { role: "working" }, "My assistant"))).toBe("Payments Deposit put down 0.50 USDC Deposit back to My assistant 0.50 USDC Paid to My assistant 4.75 USDC To the marketplace 0.25 USDC");
    const kept = [funded, step("turn-down", { usdcMovements: [leg("refund", "5000000", "main"), leg("deposit award", "500000", "main")] })];
    expect(open(draw(kept, { kind: "request" }))).toContain("Came back to your main balance 5.00 USDC The worker's deposit, to your main balance 0.50 USDC");
  });

  it("says only what the balance did where a receipt's lines could not be read, and hides no failed step", () => {
    const html = draw([{ ...funded, usdcMovements: undefined }, step("job update", { failed: true }), step("refund", { tokenDelta: usdc("5000000") })]);
    expect(open(html)).toBe("Payments Put aside for this job 5.00 USDC Came to your main balance 5.00 USDC");
    expect(read(html)).toContain("This step failed.");
  });
});

describe("a delivery's address", () => {
  it("shows its host whole and cuts only a long rest", () => {
    const hash = "3f9a".repeat(16);
    expect(shownAddress("https://files.example/report.pdf")).toBe("https://files.example/report.pdf");
    expect(shownAddress(`https://store.example/artifacts/${hash}`)).toBe("https://store.example/artifacts/3f9…3f9a3f9a");
    // Whoever gives a long name gets it shown: what answers is never hidden.
    const host = `https://good.example.${"a".repeat(60)}.evil.example`;
    expect(shownAddress(`${host}/${hash}`).startsWith(`${host}/`)).toBe(true);
    expect(shownAddress(`https://evil.example?next=https://good.example/${hash}`).startsWith("https://evil.example?next=")).toBe(true);
  });
});
