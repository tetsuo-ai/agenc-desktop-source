import { expect, it } from "vitest";
import type { PaymentOutcome } from "../../../../vendor/agenc-wallet/money-operations.js";
import type { Ask, BotContext, Quote } from "../contract.js";
import { refusedWords } from "../money.js";
import { module } from "./module.js";

it("says that the network took its cost only when the wallet service names one", () => {
  const failed: PaymentOutcome = { id: "q-1", signature: "s", state: "failed" };
  expect(refusedWords({ ...failed, actualFee: { lamports: "5000", usdCents: null } })).toBe("The network refused it. The money is where it was, only the network cost of 0.000005 SOL was spent.");
  // It never landed, or nobody could read what became of it: no figure, and no claim about one.
  expect(refusedWords(failed)).toBe("The network did not take it. The money is where it was.");
});

it("says next to a request for money the same as the page Money: all of it can be lost", async () => {
  const sol = (lamports: string) => ({ lamports, usdCents: null });
  const ctx = { paths: { home: "sample-owner-home" }, agentId: "agent-1", reader: { call: async () => ({ id: "q-1", expiresAt: 1, asset: "SOL", payer: "owner", recipient: "bot", credit: sol("50000000"), fee: sol("5000"),
    rent: sol("0"), retained: sol("900000"), maximumDebit: sol("50005000") }) } } as unknown as BotContext;
  const quote = await module.asks!.find(({ kind }) => kind === "top_up")!.quote(ctx, { data: { asset: "SOL", units: "50000000", decimals: 9 } } as unknown as Ask<never>) as Quote;
  expect(quote.warning).toBe("What the bot's wallet holds is the most your bot can ever lose.");
});
