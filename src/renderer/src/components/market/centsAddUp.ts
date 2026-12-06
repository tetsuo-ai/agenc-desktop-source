/**
 * Lines that add up to their total (real test 4: "0.10 + 1.19 + 0.45 = 1.74"
 * under "Moves $1.73"). Each figure rounded to the cent on its own can drift
 * a cent from the total rounded once, so the total is rounded once and every
 * line but the last is rounded; the last line takes what is left.
 *
 * Display only: no amount that moves changes.
 */

/** Exact cents (fractions allowed) in, whole cents out that sum to the rounded total; null when they cannot. */
export function centsAddingUp(totalCents: number, partsCents: readonly number[]): number[] | null {
  if (partsCents.length === 0 || !Number.isFinite(totalCents) || partsCents.some((part) => !Number.isFinite(part) || part < 0)) return null;
  const exact = partsCents.reduce((a, b) => a + b, 0);
  // Only figures that really make up the total are evened out.
  if (Math.abs(exact - totalCents) >= 0.5) return null;
  // A line under a cent reads "less than $0.01"; it is not given a cent it does not hold.
  if (partsCents.some((part) => part > 0 && part < 1)) return null;
  const total = Math.round(totalCents);
  const out = partsCents.slice(0, -1).map((part) => Math.round(part));
  const last = total - out.reduce((a, b) => a + b, 0);
  if (last < 0 || (partsCents[partsCents.length - 1]! >= 1 && last < 1)) return null;
  out.push(last);
  return out;
}


/**
 * The texts of `parts` evened out to `total`, or null when they do not make
 * it up. `cents` reads a figure (the cards' `centsOf`), `text` writes cents.
 */
export function evenedTexts<M>(total: M | null | undefined, parts: readonly (M | null | undefined)[],
  cents: (money: M) => number | null, text: (cents: number) => string): string[] | null {
  if (total === null || total === undefined) return null;
  const totalCents = cents(total);
  const partCents = parts.map((part) => (part === null || part === undefined ? 0 : cents(part)));
  if (totalCents === null || partCents.some((part) => part === null)) return null;
  const even = centsAddingUp(totalCents, partCents as number[]);
  return even === null ? null : even.map(text);
}
