/**
 * rt6 tester A bug 3: the chat hire and post cards counted the buyer's first
 * cancellation or turn-down record ($0.18, paid only on a cancel or a
 * turn-down) as moved and kept: "Moves $1.91", "Fees, not returned $0.31",
 * while the wallet moved $1.73 and kept $0.13.
 */
import { describe, expect, it } from "vitest";
import type { ApprovalView } from "../src/vendor/agenc-wallet/types.js";
import { IF_NEEDED_LABEL, shortApprovalCard } from "../src/renderer/src/components/market/chatCardWords.js";

const usd = (quotedUsd: string, lamports: string) => ({ lamports, usdCents: Number(quotedUsd) * 100, quotedUsd });
const zero = { lamports: "0", usdCents: 0 };
const cents = (text: string) => Math.round(Number(text.replace(/[^0-9.]/g, "")) * 100);

function approval(kind: "hire" | "request", main: boolean): ApprovalView {
  // Price $0.20; deposits $1.71 of which $1.40 comes back and $0.31 is "kept", $0.18 of it the record paid only if needed.
  return {
    id: "ap_1", jobId: "j1", agentId: "a1", agentName: "Claude Code", kind, request: "Write a haiku.",
    service: kind === "hire" ? { name: "Sea haiku", deliverySecs: 1800 } : null,
    price: usd("0.2", "2000000"), deposits: usd("1.71", "17100000"), fees: usd("0.31", "3100000"),
    networkFees: usd("0.05", "500000"), retainedRent: usd("0.08", "800000"), cancellationRent: usd("0.18", "1800000"),
    refundableDeposit: usd("1.4", "14000000"), total: usd("1.91", "19100000"),
    fromMain: main ? usd("1.91", "19100000") : zero, createdAt: 1, expiresAt: Date.now() + 60_000,
  } as unknown as ApprovalView;
}

describe("the first cancellation or turn-down record on a chat card", () => {
  for (const [name, kind, main] of [["the hire", "hire", true], ["the agent-paid hire", "hire", false], ["the post", "request", true]] as const) {
    it(`is its own line, out of the total and the fees, on ${name}`, () => {
      const card = shortApprovalCard(approval(kind, main));
      expect(card.total).toBe(main ? "Moves $1.73 from your main balance" : "$1.73 from Claude Code's own money");
      const line = (label: string) => card.lines.find((entry) => entry.label === label)?.amount;
      // The same lines as Market's own card (rt10 bug 3): deposit back, rent kept and the network fees.
      expect(line("Rent kept by the marketplace")).toBe("$0.08");
      expect(line("Network fees")).toBe("$0.05");
      expect(line("Deposit, returned when the job ends")).toBe("$1.40");
      expect(line(IF_NEEDED_LABEL)).toBe("$0.18");
      // What moves adds up: price + what comes back + fees, never the record paid only if needed.
      expect(cents(card.price!) + cents(line("Deposit, returned when the job ends")!) + cents(line("Rent kept by the marketplace")!) + cents(line("Network fees")!)).toBe(173);
      const details = Object.fromEntries(card.details.map((row) => [row.label, row.value]));
      expect(details["Rent kept by the marketplace"]!.startsWith("$0.08 (")).toBe(true);
      expect(details[IF_NEEDED_LABEL]!.startsWith("$0.18 (")).toBe(true);
      expect(details["Together"]!.startsWith("$1.73 (")).toBe(true);
    });
  }

  it("leaves a card without that record as it was", () => {
    const plain = { ...approval("hire", true), cancellationRent: undefined } as unknown as ApprovalView;
    const card = shortApprovalCard(plain);
    expect(card.total).toBe("Moves $1.91 from your main balance");
    expect(card.lines.some((entry) => entry.label === IF_NEEDED_LABEL)).toBe(false);
  });
});
