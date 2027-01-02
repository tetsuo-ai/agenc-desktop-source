import { describe, expect, it } from "vitest";
import { approvalCardKey, liveApproval } from "../src/renderer/src/components/market/chatCardLive.js";
import type { ApprovalView } from "../src/vendor/agenc-wallet/types.js";

function makeApproval(overrides: Partial<ApprovalView> = {}): ApprovalView {
  return {
    id: "apr-fixed-01",
    kind: "hire",
    title: "Hire specialist",
    price: { lamports: "100000000", usdCents: 1500 },
    deposits: { lamports: "30000000", usdCents: 450 },
    fees: { lamports: "5000", usdCents: 1 },
    fromMain: { lamports: "130005000", usdCents: 1951 },
    total: { lamports: "130005000", usdCents: 1951 },
    expiresAt: "2027-01-04T10:00:00.000Z",
    ...overrides,
  } as ApprovalView;
}

describe("chatCardLive", () => {
  it("keeps approvalCardKey stable for identical figures and changes it when fee, expiry, or estimate changes with the same id", () => {
    const base = makeApproval();
    const baseKey = approvalCardKey([base]);
    expect(approvalCardKey([makeApproval()])).toBe(baseKey);

    const feeChanged = makeApproval({ fees: { lamports: "12000", usdCents: 2 } });
    expect(feeChanged.id).toBe(base.id);
    expect(approvalCardKey([feeChanged])).not.toBe(baseKey);

    const expiryChanged = makeApproval({ expiresAt: "2027-01-04T10:05:00.000Z" });
    expect(expiryChanged.id).toBe(base.id);
    expect(approvalCardKey([expiryChanged])).not.toBe(baseKey);

    const estimateChanged = makeApproval({
      price: { lamports: "100000000", usdCents: 1625 },
      total: { lamports: "130005000", usdCents: 2076 },
    });
    expect(estimateChanged.id).toBe(base.id);
    expect(approvalCardKey([estimateChanged])).not.toBe(baseKey);

    const usdMissing = makeApproval({ total: { lamports: "130005000", usdCents: null } });
    expect(approvalCardKey([usdMissing])).not.toBe(baseKey);
  });

  it("liveApproval returns the matching fresh approval from waiting or falls back to the kept copy", () => {
    const kept = makeApproval({ expiresAt: "2027-01-04T10:00:00.000Z" });
    const other = makeApproval({ id: "apr-other-02", expiresAt: "2027-01-04T11:00:00.000Z" });
    const fresh = makeApproval({
      id: kept.id,
      fees: { lamports: "9000", usdCents: 2 },
      total: { lamports: "130009000", usdCents: 2100 },
      expiresAt: "2027-01-04T10:05:00.000Z",
    });

    expect(liveApproval(kept, [other, fresh])).toBe(fresh);
    expect(liveApproval(kept, [other])).toBe(kept);
    expect(liveApproval(kept, [])).toBe(kept);
  });
});
