import { afterEach, describe, expect, it, vi } from "vitest";
import { AGENC_LIMIT_LINE, agencLimitEndsLine, type MarketCallResult } from "../../shared/market.js";
import { MarketError, marketCall } from "./market.js";

const UNTIL = Date.UTC(2026, 11, 13, 0, 0, 0);
const OLD = "The network could not be reached. Try again in a moment.";

function answering(answer: MarketCallResult) {
  vi.stubGlobal("window", { agenc: { marketCall: vi.fn(async () => answer) } });
}

afterEach(() => vi.unstubAllGlobals());

describe("what the approval and recovery cards say when Approve fails", () => {
  it("says AgenC's daily limit and when it ends in this computer's time", async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 12, 16, 0, 0) });
    try {
      answering({ ok: false, error: { code: "NETWORK", message: "words from the host", retryable: true, agencLimitUntil: UNTIL } });
      const failure = await marketCall("approvals.decide", { approvalId: "q1", approve: true }).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(MarketError);
      expect((failure as MarketError).message).toBe(agencLimitEndsLine(UNTIL));
      expect((failure as MarketError).message.startsWith(AGENC_LIMIT_LINE)).toBe(true);
      expect((failure as MarketError).code).toBe("NETWORK");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the old words for any other network failure", async () => {
    answering({ ok: false, error: { code: "NETWORK", message: OLD } });
    const failure = await marketCall("approvals.decide", { approvalId: "q1", approve: true }).catch((error: unknown) => error);
    expect((failure as MarketError).message).toBe(OLD);
  });
});
