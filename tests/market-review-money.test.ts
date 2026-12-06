/**
 * rt12-a bug 1 (owner regression sweep 12): the turn-down and dispute forms
 * must not disagree with the wallet. The person's yes covers a turn-down or a
 * dispute above the agent's daily amount, so the only thing that can still
 * stop it is money the payer does not have, and the form says so before the
 * press, with the way forward (add money to the agent), never a refusal after.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Money, WalletOverview } from "../src/vendor/agenc-wallet/types.js";
import { reviewAddAmount, reviewPayers, reviewShortfall, reviewTotal } from "../src/renderer/src/components/market/reviewMoney.js";
import { ReviewNeedsMoney } from "../src/renderer/src/components/market/ReviewNeedsMoney.js";

/** Practice money: a dollar is 0.01 SOL. */
const usd = (cents: number): Money => ({ lamports: String(cents * 100_000), usdCents: cents });
const AGENT = "Agent111111111111111111111111111111111111111";
const MAIN = "Main1111111111111111111111111111111111111111";
const overview = (agentCents: number, mainCents = 5000, known = true) => ({
  main: { address: MAIN, balance: usd(mainCents), balanceKnown: true, spent: usd(0) },
  agents: [{ id: "agent_1", name: "My assistant", address: AGENT, balance: usd(agentCents), balanceKnown: known }],
}) as unknown as Pick<WalletOverview, "agents" | "main">;
const quote = (payer: string) => ({ payer, fee: usd(1), rejectionTotal: usd(18), disputeTotal: usd(122) });

describe("the money a turn-down or a dispute needs, said before the press", () => {
  it("says nothing when the agent's own money covers it, even above its daily amount", () => {
    expect(reviewShortfall("reject", quote(AGENT), reviewPayers(overview(155)))).toBeNull();
    expect(reviewShortfall("dispute", quote(AGENT), reviewPayers(overview(122)))).toBeNull();
    expect(reviewShortfall("dispute", quote(AGENT), reviewPayers(overview(131)))).toBeNull();
  });

  it("names the amount and the agent to add it to when the agent's own money is short", () => {
    const short = reviewShortfall("dispute", quote(AGENT), reviewPayers(overview(100)))!;
    expect(short).toMatchObject({ agentId: "agent_1", agentName: "My assistant", cents: 31, dollars: "$0.31", lamports: "3090880" });
    expect(short.text).toBe("This dispute needs $1.22 from My assistant's own money, which has $1.00. A balance has to keep at least $0.09 after a payment. Add $0.31 to My assistant first.");
    expect(short.text).not.toMatch(/daily allowance|—/u);
    // w13: Market's words, never "a wallet" to a person.
    expect(short.text).not.toMatch(/wallet|network/iu);
    const turnDown = reviewShortfall("reject", quote(AGENT), reviewPayers(overview(10)))!;
    expect(turnDown.text).toBe("This turn-down needs $0.18 from My assistant's own money, which has $0.10. A balance has to keep at least $0.09 after a payment. Add $0.17 to My assistant first.");
  });

  it("asks for money on the main balance when the person pays from there", () => {
    const short = reviewShortfall("reject", quote(MAIN), reviewPayers(overview(0, 10)))!;
    expect(short.agentId).toBeNull();
    expect(short.text).toBe("This turn-down needs $0.18, and your main balance has $0.10. A balance has to keep at least $0.09 after a payment. Add $0.17 to your main balance first.");
  });

  it("leaves the decision to the wallet when the payer or its balance is unknown", () => {
    expect(reviewShortfall("reject", quote("Other11111111111111111111111111111111111111"), reviewPayers(overview(0)))).toBeNull();
    expect(reviewShortfall("reject", quote(AGENT), reviewPayers(overview(0, 5000, false)))).toBeNull();
    expect(reviewShortfall("reject", quote(AGENT), reviewPayers(null))).toBeNull();
  });

  it("uses the total the form shows for each decision", () => {
    expect(reviewTotal("reject", quote(AGENT))).toEqual(usd(18));
    expect(reviewTotal("dispute", quote(AGENT))).toEqual(usd(122));
    expect(reviewTotal("change", quote(AGENT))).toEqual(usd(1));
  });

  it("offers the way forward on the form: add the missing amount to the agent", () => {
    const short = reviewShortfall("dispute", quote(AGENT), reviewPayers(overview(100)))!;
    const html = renderToStaticMarkup(createElement(ReviewNeedsMoney, { short, refresh: () => undefined }));
    expect(html).toContain("This dispute needs $1.22");
    expect(html).toContain("Add $0.31 to My assistant</button>");
    const main = reviewShortfall("reject", quote(MAIN), reviewPayers(overview(0, 10)))!;
    expect(renderToStaticMarkup(createElement(ReviewNeedsMoney, { short: main, refresh: () => undefined }))).not.toContain("<button");
  });
});

describe("a partial overview", () => {
  it("names no payer it cannot read, and draws nothing", () => {
    expect(reviewPayers({ agents: [] } as unknown as Pick<WalletOverview, "agents" | "main">)).toEqual([]);
    expect(reviewPayers({ agents: [{ id: "a", name: "A" }] } as unknown as Pick<WalletOverview, "agents" | "main">)).toEqual([]);
  });
});

describe("the network's minimum", () => {
  it("asks for the minimum too when the payment would leave less than it (seen in the built app)", () => {
    // $1.23 against $1.22 leaves $0.01, which the network refuses: add what makes it keep $0.09 (890880 lamports).
    const short = reviewShortfall("dispute", quote(AGENT), reviewPayers(overview(123)))!;
    expect(short.lamports).toBe(String(122n * 100_000n + 890_880n - 123n * 100_000n));
    expect(short.cents).toBe(8);
    expect(short.text).toBe("This dispute needs $1.22 from My assistant's own money, which has $1.23. A balance has to keep at least $0.09 after a payment. Add $0.08 to My assistant first.");
  });

  it("asks for the shortfall and the minimum together when short", () => {
    const short = reviewShortfall("dispute", quote(AGENT), reviewPayers(overview(100)))!;
    // Whole cents are rounded up, so the wallet is never emptied exactly: it keeps the minimum.
    expect(short.lamports).toBe("3090880");
  });
});

describe("a fee-only shortfall (independent money review of 0.1.17, MAJOR 3)", () => {
  // SOL at $146: the turn-down's record is already paid, so it needs only the 5000 lamport fee,
  // which the quote shows as 0.07 cents (rounded). The agent is empty.
  const SOL_USD = 146;
  const at146 = (lamports: bigint): Money => ({ lamports: String(lamports), usdCents: Math.round(Number(lamports) * SOL_USD / 1e5) / 100 });
  const feeOnly = { payer: AGENT, fee: at146(5000n), rejectionTotal: at146(5000n), disputeTotal: at146(5000n) };
  const live = (agentLamports: bigint) => ({
    solUsd: SOL_USD,
    main: { address: MAIN, balance: at146(4_000_000_000n), balanceKnown: true, spent: usd(0) },
    agents: [{ id: "agent_1", name: "My assistant", address: AGENT, balance: at146(agentLamports), balanceKnown: true }],
  }) as unknown as Pick<WalletOverview, "agents" | "main" | "solUsd">;
  /** What the fund transfer moves for a request, at the wallet's rate. */
  const moves = (amount: { lamports: string } | { usdCents: number }) =>
    "lamports" in amount ? BigInt(amount.lamports) : BigInt(Math.floor(amount.usdCents * 1e7 / SOL_USD));

  it("adds at least the lamports short, so the turn-down then passes", () => {
    const short = reviewShortfall("reject", feeOnly, reviewPayers(live(0n)))!;
    expect(short.lamports).toBe("895880");
    expect(short.dollars).toBe("$0.13");
    const added = moves(reviewAddAmount(short));
    expect(added >= 895_880n).toBe(true);
    expect(reviewShortfall("reject", feeOnly, reviewPayers(live(added)))).toBeNull();
    expect(short.text).toBe("This turn-down needs less than $0.01 from My assistant's own money, which has $0.00. A balance has to keep at least $0.13 after a payment. Add $0.13 to My assistant first.");
  });
});
