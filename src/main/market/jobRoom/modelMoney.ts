// Model receipts use dollars. Compare whole nanodollars so cent boundaries
// and sums of measured turns have the same value on disk and in memory.
export function modelNanodollars(usd: number): number {
  return Math.round(usd * 1_000_000_000);
}

export function remainingModelCents(cents: number, spentUsd: number): number {
  return (Math.round(cents * 10_000_000) - modelNanodollars(spentUsd)) / 10_000_000;
}
