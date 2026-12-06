/**
 * rt6 tester A 2e and bug 6: no SOL and no address outside Details on the
 * give-money screen, the wallet history and the hire rows; the star picker
 * shows its pick; Working on says Earns is on.
 */
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TransferQuote } from "../src/renderer/src/components/market/TransferQuote.js";
import { MoneyHistory } from "../src/renderer/src/components/market/MoneyHistory.js";
import { BundledRating } from "../src/renderer/src/components/market/ConnectedJobPanels.js";
import { workingEmptyWords } from "../src/renderer/src/components/market/workingEmpty.js";

const MAIN = "FakeMainAccount11111111111111111111111111111";
const AGENT = "Fb3mXyZ8n2Rk9QwVtLp4sHj7cDe6uAa1oGi5Kz2Nq3Wd";
const RECEIPT = "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CFSbPvJBP3v1gZ7rJAX8yQ4mPZhWm6k2EwAxYUrH1sc5q4D9Lt7UjJb2Kq";
const money = (lamports: string, usdCents: number) => ({ lamports, usdCents });
const quote = {
  id: "op_1", network: "sandbox", kind: "fund" as const, payer: MAIN, recipient: AGENT,
  credit: money("8200000", 82), fee: money("5000", 0.05), maximumDebit: money("8205000", 82.05),
  retained: money("40652404", 406.52404), expiresAt: Date.now() + 60_000,
};

/** The text a person sees without opening any Details. */
function open(html: string): string {
  return html.replace(/<details[\s\S]*?<\/details>/g, "").replace(/<[^>]+>/g, " ");
}
function noSolOrAddress(text: string): void {
  expect(text).not.toMatch(/SOL\b/);
  expect(text).not.toMatch(/[1-9A-HJ-NP-Za-km-z]{32,}/);
}

describe("the give-money screen", () => {
  it("says From and To in words and dollars only, with addresses and SOL behind Details", () => {
    const html = renderToStaticMarkup(createElement(TransferQuote, { quote, agentName: "My assistant", onConfirm: () => {} }));
    const text = open(html);
    expect(text).toMatch(/From\s+Your main balance/);
    expect(text).toMatch(/To\s+My assistant/);
    expect(text).toMatch(/Balance after transfer\s+\$4\.07/);
    expect(text).not.toContain("outside");
    noSolOrAddress(text);
    expect(html).toContain(MAIN);
    expect(html).toContain("0.040652404 SOL");
  });

  it("names an outside address only for money sent out, and the receipt only in Details", () => {
    const sent = renderToStaticMarkup(createElement(TransferQuote, { quote: { ...quote, kind: "withdraw" }, outcome: { id: "op_1", state: "confirmed", signature: RECEIPT } }));
    expect(open(sent)).toMatch(/To\s+An outside address/);
    expect(open(sent)).toContain("Transfer confirmed.");
    noSolOrAddress(open(sent));
    expect(sent).toContain(RECEIPT);
    const back = open(renderToStaticMarkup(createElement(TransferQuote, { quote: { ...quote, kind: "reclaim" }, agentName: "My assistant" })));
    expect(back).toMatch(/From\s+My assistant/);
    expect(back).toMatch(/To\s+Your main balance/);
  });
});

describe("the wallet history", () => {
  it("says dollars and plain words, with addresses, receipts and SOL behind each row's Details", () => {
    const rows = [
      { kind: "job funding" as const, delta: "-17300000", payerFee: "5000", signature: RECEIPT, account: MAIN, at: 1764109471000, externalSender: null, failed: false, jobId: "job_abc" },
      { kind: "refund" as const, delta: "14000000", payerFee: "0", signature: RECEIPT.slice(1), account: AGENT, at: null, externalSender: null, failed: false },
    ];
    const html = renderToStaticMarkup(createElement(MoneyHistory, {
      rows, gaps: [{ account: AGENT, message: "Could not read this account." }],
      amount: (lamports: string) => money(lamports, Number(lamports) / 100_000), onReceipt: () => {},
    }));
    const text = open(html);
    expect(text).toContain("Job funded");
    expect(text).toMatch(/Money out\s+\$1\.73/);
    expect(text).toMatch(/Money in\s+\$1\.40/);
    noSolOrAddress(text);
    expect(html).toContain(RECEIPT);
    expect(html).toContain("0.0173 SOL");
  });
});

describe("the hire rows", () => {
  it("keep the service ID behind Details", () => {
    const source = readFileSync("src/renderer/src/components/market/ServiceBrowser.tsx", "utf8");
    const at = source.indexOf("aria-label={`Open ${service.name} on the marketplace`}");
    expect(at).toBeGreaterThan(0);
    const before = source.slice(0, at);
    expect(before.lastIndexOf("<details")).toBeGreaterThan(before.lastIndexOf("</details>"));
  });
});

describe("the star picker", () => {
  it("shows which one is picked and keeps each button's name", () => {
    const html = renderToStaticMarkup(createElement(BundledRating, { jobId: "job_1", value: null, onChange: () => {} }));
    for (const name of ["No rating", "1 star", "2 stars", "5 stars"]) expect(html).toContain(`aria-label="${name}"`);
    expect(html).toMatch(/aria-pressed="true"[^>]*aria-label="No rating"|aria-label="No rating"[^>]*aria-pressed="true"/);
    expect(open(html)).not.toContain("No rating1 star");
    expect(html).toContain('class="market-star-picked"');
  });
});

describe("Working on with no jobs", () => {
  it("says Earns is on, and why a hire waits", () => {
    const on = { name: "My assistant", earn: { enabled: true } } as never;
    expect(workingEmptyWords([on])).not.toContain("Switch on Earns");
    expect(workingEmptyWords([on])).toContain("Earns is on for My assistant");
    const short = { name: "My assistant", earn: { enabled: true, needsMoney: { text: "Sea haiku cannot take jobs: My assistant needs $0.83 more." } } } as never;
    expect(workingEmptyWords([short])).toContain("needs $0.83 more");
    expect(workingEmptyWords([{ name: "A", earn: { enabled: false } } as never])).toContain("Switch on Earns");
    expect(readFileSync("src/renderer/src/components/market/MarketJobs.tsx", "utf8")).toContain("workingEmptyWords(data.overview.agents)");
  });
});
