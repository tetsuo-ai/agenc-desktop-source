/** A snapshot of the Messages reservation limits. No balance or payment outcome is inferred. */
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { BotFailure, type Amount, type BotPaths } from "./contract.js";
import { sol, usdc, words } from "./money.js";
import { readPrivate } from "./store/lines.js";

export const DAY = 86_400_000;
export const LIMIT = { USDC: 5_000_000n, SOL: 50_000_000n };
export const FINISH_SOL = 5_000_000n;
export const invalid = () => new BotFailure("failed", "AgenC cannot verify the wallet costs or the last 24 hours. Nothing was sent.");

export function amounts(costs: Amount[]) {
  const total = { USDC: 0n, SOL: 0n };
  if (!Array.isArray(costs)) throw invalid();
  for (const cost of costs) {
    if ((cost?.asset !== "SOL" && cost?.asset !== "USDC") || typeof cost.units !== "string" || !/^(0|[1-9]\d{0,19})$/.test(cost.units)) throw invalid();
    total[cost.asset] += BigInt(cost.units);
  }
  // All supported money operations have an explicit, positive SOL charge (at least a fee).
  if (!total.SOL) throw invalid();
  return total;
}

type Costs = ReturnType<typeof amounts>;
type Currency = { left: string; next: { at: number; units: string } | null };
/** Unix milliseconds and integer base units. Each next amount is the increase at that instant. */
export type Allowance = { at: number; USDC: Currency; SOL: Currency; newSpendingSOL: Currency };

function currency(asset: Amount["asset"], releases: [number, Costs][], reserved = 0n): Currency {
  let room = LIMIT[asset] - reserved;
  for (const [, costs] of releases) room -= costs[asset];
  const left = room > 0n ? room : 0n;
  for (const [at, costs] of releases) {
    room += costs[asset];
    // A fee-only row frees no USDC. Above a cap, some expirations may only cover the excess.
    if (room > left) return { left: String(left), next: { at, units: String(room - left) } };
  }
  return { left: String(left), next: null };
}

// Both the snapshot and the end of a reservation must be representable in UTC.
const validTime = (at: number) => Number.isSafeInteger(at) && at >= 0 && Number.isFinite(new Date(at + DAY).getTime());

/** Project the parsed v1 ledger at one instant, assuming no further reservations. */
export function calculateAllowance(ledger: unknown, now: number): Allowance | null {
  const data = ledger as { v?: unknown; entries?: unknown } | null;
  if (!validTime(now) || data?.v !== 1 || !Array.isArray(data.entries)) return null;
  const releases = new Map<number, Costs>();
  try {
    for (const row of data.entries) {
      if (!validTime(row?.at) || typeof row.ask !== "string" || !row.ask ||
          typeof row.quote !== "string" || !row.quote) return null;
      const costs = amounts(row.costs);
      if (row.ownerScreen !== undefined) {
        if (row.ownerScreen !== true || row.ask !== "owner:" + row.quote) return null;
        continue;
      }
      // On a clock rollback keep the recorded time. A read cannot redate the reservation.
      const at = row.at + DAY;
      if (at <= now) continue;
      const total = releases.get(at) ?? { USDC: 0n, SOL: 0n };
      total.USDC += costs.USDC;
      total.SOL += costs.SOL;
      releases.set(at, total);
    }
  } catch { return null; }
  const sorted = [...releases].sort(([a], [b]) => a - b);
  // An early release may replenish only the reserve for finishing existing work.
  return { at: now, USDC: currency("USDC", sorted), SOL: currency("SOL", sorted),
    newSpendingSOL: currency("SOL", sorted, FINISH_SOL) };
}

/** The writer replaces the ledger atomically. Never take the write lock or repair files here. */
export function readAllowance({ home }: Pick<BotPaths, "home">, now: number): Allowance | null {
  try {
    if (!lstatSync(home).isDirectory()) return null;
    const text = readPrivate(join(home, "money-reservations.json"));
    if (text !== undefined) return calculateAllowance(JSON.parse(text), now);
    if (lstatSync(join(home, "money-reservations.started"), { throwIfNoEntry: false })) return null;
    return calculateAllowance({ v: 1, entries: [] }, now);
  } catch { return null; }
}

// Drop only zero components. Rounding down to the minute could advertise an early release.
const utc = (at: number) => new Date(at).toISOString().replace("T", " ").replace(/(:00)?\.000Z$/, "Z").replace("Z", " UTC");

export function allowanceWords(view: Allowance | null | undefined): string {
  if (!view?.newSpendingSOL) return "Chat allowance is unavailable.";
  const { USDC, SOL, newSpendingSOL } = view;
  const left = words(usdc(USDC.left)) + " and " + words(sol(SOL.left));
  const next: string[] = [];
  if (USDC.next) {
    const time = USDC.next.at === SOL.next?.at ? "" : ` at ${utc(USDC.next.at)}`;
    next.push(words(usdc(USDC.next.units)) + time);
  }
  if (SOL.next) next.push(`${words(sol(SOL.next.units))} at ${utc(SOL.next.at)}`);
  const spend = newSpendingSOL.next;
  const scope = newSpendingSOL.left === "0"
    ? "New spending is paused until SOL exceeds the reserve for finishing work."
    : `Of that, ${words(sol(newSpendingSOL.left))} is available for new spending, including fees. The rest is for finishing work.`;
  return `At ${utc(view.at)}, ${left} remain for chat reservations. ${scope}` +
    (next.length ? ` The allowance next increases by ${next.join(" and ")}.` : "") +
    (spend && newSpendingSOL.left === "0"
      ? ` Expect ${words(sol(spend.units))} for new spending at ${utc(spend.at)}.` : "");
}
