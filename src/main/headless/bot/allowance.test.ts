import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allowanceWords, calculateAllowance, readAllowance } from "./allowance.js";
import type { Amount } from "./contract.js";
import { sol, usdc } from "./money.js";
import { reserveMoney } from "./money-policy.js";

const NOW = Date.UTC(2026, 11, 31, 23, 59), DAY = 86_400_000;
const ledger = (...entries: unknown[]) => ({ v: 1, entries });
const row = (quote: string, at: number, ...costs: Amount[]) => ({ ask: "ask-" + quote, quote, at, costs });
const full = { USDC: { left: "5000000", next: null }, SOL: { left: "50000000", next: null }, newSpendingSOL: { left: "45000000", next: null } };

it("groups simultaneous charges and finds the first increase in each currency, regardless of file order", () => {
  const first = NOW - DAY + 1, second = NOW - DAY + 60_000;
  const data = ledger(
    row("mixed", second, usdc(2_000_000n), sol(2_000n), usdc(999_999n), sol(3_000n)),
    row("fee", first, sol(9_000n), usdc(0n)),
    row("last", NOW, usdc(1_999_999n), sol(49_979_999n)),
    row("also-mixed", second, usdc(1n), sol(5_000n)),
    row("also-fee", first, sol(1_000n)),
  );
  const original = JSON.stringify(data);
  const view = calculateAllowance(data, NOW);
  expect(view).toEqual({
    at: NOW,
    USDC: { left: "1", next: { at: NOW + 60_000, units: "3000000" } },
    SOL: { left: "1", next: { at: NOW + 1, units: "10000" } },
    newSpendingSOL: { left: "0", next: { at: NOW + DAY, units: "45000000" } },
  });
  expect(allowanceWords(view)).toBe("At 2026-12-31 23:59 UTC, 0.000001 USDC and 0.000000001 SOL remain for chat reservations. New spending is paused until SOL exceeds the reserve for finishing work. " +
    "The allowance next increases by 3.00 USDC at 2027-01-01 00:00 UTC and 0.00001 SOL at 2026-12-31 23:59:00.001 UTC. Expect 0.045 SOL for new spending at 2027-01-01 23:59 UTC.");
  expect(calculateAllowance(data, NOW + 1)?.SOL).toEqual({ left: "10001", next: { at: NOW + 60_000, units: "10000" } });
  expect(calculateAllowance(data, NOW + 60_000)?.USDC).toEqual({ left: "3000001", next: { at: NOW + DAY, units: "1999999" } });
  expect(calculateAllowance(data, NOW + DAY)).toEqual({ at: NOW + DAY, ...full });
  expect(JSON.stringify(data)).toBe(original);
});

it("counts a future reservation immediately and waits a full day from its recorded time", () => {
  const at = NOW + 10_000, data = ledger(row("future", at, sol(50_000_000n)));
  const held = { USDC: full.USDC, newSpendingSOL: { left: "0", next: { at: at + DAY, units: "45000000" } },
    SOL: { left: "0", next: { at: at + DAY, units: "50000000" } } };
  for (const now of [NOW, at, NOW + DAY, at + DAY - 1]) expect(calculateAllowance(data, now)).toEqual({ at: now, ...held });
  expect(calculateAllowance(data, at + DAY)).toEqual({ at: at + DAY, ...full });
  expect(allowanceWords(calculateAllowance(data, NOW))).toContain("0.05 SOL at 2027-01-01 23:59:10 UTC");
});

it("excludes only the explicit owner screen exception from both use and release", () => {
  const owner = { ...row("q", NOW - 1, usdc(8_000_000n), sol(70_000_000n)), ask: "owner:q", ownerScreen: true };
  const chat = { ...row("r", NOW, usdc(10n), sol(7n)), ask: "owner:r" };
  expect(calculateAllowance(ledger(owner), NOW)).toEqual({ at: NOW, ...full });
  expect(calculateAllowance(ledger(owner, chat), NOW)).toEqual({
    at: NOW,
    USDC: { left: "4999990", next: { at: NOW + DAY, units: "10" } },
    SOL: { left: "49999993", next: { at: NOW + DAY, units: "7" } },
    newSpendingSOL: { left: "44999993", next: { at: NOW + DAY, units: "7" } },
  });
  expect(calculateAllowance(ledger(owner, chat), NOW + DAY - 1)).toEqual(calculateAllowance(ledger(chat), NOW + DAY - 1));
});

it("reports only the usable increase when earlier charges exceed a cap, even beyond safe number precision", () => {
  const data = ledger(
    row("small", NOW - 2, usdc(1n), sol(1n)),
    row("large", NOW - 1, usdc(9_007_199_254_740_993n), sol(99_999_999_999_999_999_999n)),
    row("rest", NOW, usdc(4_999_999n), sol(49_999_998n)),
  );
  expect(calculateAllowance(data, NOW)).toEqual({
    at: NOW,
    USDC: { left: "0", next: { at: NOW + DAY - 1, units: "1" } },
    SOL: { left: "0", next: { at: NOW + DAY - 1, units: "2" } },
    newSpendingSOL: { left: "0", next: { at: NOW + DAY, units: "45000000" } },
  });
});

it("rejects invalid clocks and unrepresentable expiration times", () => {
  for (const at of [-1, 0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, Number.MAX_SAFE_INTEGER, 8_640_000_000_000_000]) {
    expect(calculateAllowance(ledger(), at)).toBeNull();
    expect(calculateAllowance(ledger(row("bad", at, sol(1n))), NOW)).toBeNull();
  }
});

it("validates the entire file, even expired and owner rows, before reporting any amount", () => {
  for (const bad of [null, undefined, {}, { v: 2, entries: [] }, { v: 1, entries: {} }, ledger(null)])
    expect(calculateAllowance(bad, NOW)).toBeNull();
  const good = row("good", NOW, sol(5_000n));
  for (const bad of [
    { ask: "" }, { quote: 5 }, { at: "0" }, { ownerScreen: true }, { ownerScreen: false, ask: "owner:good" },
    { ownerScreen: true, ask: "owner:good", costs: [] }, { costs: null }, { costs: [usdc(1n)] }, { costs: [sol(0n)] },
    { costs: [sol(1n), { asset: "EUR", units: "1" }] },
    ...["-1", "01", "1.5", "1e2", "100000000000000000000", 1].map(units => ({ costs: [{ asset: "SOL", units }] })),
  ]) expect(calculateAllowance(ledger(good, { ...good, at: NOW - DAY, ...bad }), NOW)).toBeNull();
  expect(allowanceWords(null)).toBe("Chat allowance is unavailable.");
  expect(allowanceWords(undefined)).toBe(allowanceWords(null));
});

describe("readAllowance with a temporary bot home", () => {
  let home: string, file: string, marker: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "bot-allowance-"));
    file = join(home, "money-reservations.json");
    marker = join(home, "money-reservations.started");
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it("allows an empty start only before the marker and creates nothing", () => {
    expect(readAllowance({ home }, NOW)).toEqual({ at: NOW, ...full });
    expect(allowanceWords(readAllowance({ home }, NOW))).toBe("At 2026-12-31 23:59 UTC, 5.00 USDC and 0.05 SOL remain for chat reservations. Of that, 0.045 SOL is available for new spending, including fees. The rest is for finishing work.");
    expect(readAllowance({ home }, NaN)).toBeNull();
    expect(readAllowance({ home: join(home, "missing") }, NOW)).toBeNull();
    expect(readdirSync(home)).toEqual([]);
    writeFileSync(marker, "1\n", { mode: 0o600 });
    expect(readAllowance({ home }, NOW)).toBeNull();
    expect(readdirSync(home)).toEqual(["money-reservations.started"]);
  });

  it("shows when new spending actually reopens if the first release only refills the finishing reserve", () => {
    const paths = { home };
    const first = NOW - DAY + 1_000, second = first + 60_000;
    reserveMoney(paths, row("first", first, usdc(1_000_000n), sol(2_000_000n)));
    reserveMoney(paths, row("second", second, usdc(4_000_000n), sol(43_000_000n)));
    reserveMoney(paths, row("last", NOW, sol(5_000_000n)), "finish");
    const text = allowanceWords(readAllowance(paths, NOW));
    expect(text).toContain("New spending is paused");
    expect(text).toContain("1.00 USDC and 0.002 SOL at 2026-12-31 23:59:01 UTC");
    expect(text).toContain("0.04 SOL for new spending at 2027-01-01 00:00:01 UTC");
    const later = { at: second + DAY, units: "40000000" };
    for (const at of [NOW, first + DAY, second + DAY - 1]) {
      expect(readAllowance(paths, at)?.newSpendingSOL).toEqual({ left: "0", next: later });
      expect(() => reserveMoney(paths, row("denied", at, sol(1n)))).toThrow(/0.04 SOL for new spending at/);
    }
    expect(readAllowance(paths, second + DAY)?.newSpendingSOL).toEqual({
      left: "40000000", next: { at: NOW + DAY, units: "5000000" },
    });
    reserveMoney(paths, row("allowed", second + DAY, sol(40_000_000n)));
    expect(readAllowance(paths, second + DAY)?.newSpendingSOL.left).toBe("0");
    reserveMoney(paths, row("finish", second + DAY, sol(5_000_000n)), "finish");
  });

  it("reads actual policy records at the inclusive caps without locking, pruning, redating or rewriting", () => {
    const paths = { home };
    // The policy caps are private. Check both sides of each boundary against its writer.
    for (const costs of [[usdc(5_000_001n), sol(1n)], [sol(50_000_001n)]])
      expect(() => reserveMoney(paths, row("over", NOW, ...costs))).toThrow(expect.objectContaining({ error: "over_limit" }));
    reserveMoney(paths, row("chat", NOW, usdc(5_000_000n), sol(50_000_000n)), "finish");
    reserveMoney(paths, { ...row("screen", NOW + 1, sol(1n)), ask: "owner:screen" }, true);
    const files = () => readdirSync(home).sort().map(name => {
      const path = join(home, name), { ino, mtimeMs, mode } = statSync(path);
      return { name, ino, mtimeMs, mode, text: readFileSync(path, "utf8") };
    });
    const before = files();
    expect(readAllowance(paths, NOW - 1)).toEqual({
      at: NOW - 1,
      USDC: { left: "0", next: { at: NOW + DAY, units: "5000000" } },
      SOL: { left: "0", next: { at: NOW + DAY, units: "50000000" } },
      newSpendingSOL: { left: "0", next: { at: NOW + DAY, units: "45000000" } },
    });
    expect(allowanceWords(readAllowance(paths, NOW))).toBe("At 2026-12-31 23:59 UTC, 0.00 USDC and 0 SOL remain for chat reservations. New spending is paused until SOL exceeds the reserve for finishing work. " +
      "The allowance next increases by 5.00 USDC and 0.05 SOL at 2027-01-01 23:59 UTC. Expect 0.045 SOL for new spending at 2027-01-01 23:59 UTC.");
    expect(readAllowance(paths, NOW + DAY)).toEqual({ at: NOW + DAY, ...full });
    expect(files()).toEqual(before);
  });

  it("reads a valid ledger before the marker and never treats damage as first use", () => {
    writeFileSync(file, JSON.stringify(ledger(row("fee", NOW, sol(10n)))), { mode: 0o600 });
    expect(readAllowance({ home }, NOW)?.SOL.left).toBe("49999990");
    for (const text of ["", "{", "null", "{}"]) {
      writeFileSync(file, text);
      expect(readAllowance({ home }, NOW)).toBeNull();
      expect(readFileSync(file, "utf8")).toBe(text);
    }
  });

  it("refuses a public ledger or a link to a private one", () => {
    writeFileSync(file, JSON.stringify(ledger()));
    chmodSync(file, 0o644);
    expect(readAllowance({ home }, NOW)).toBeNull();
    rmSync(file);
    const target = join(home, "other");
    writeFileSync(target, JSON.stringify(ledger()), { mode: 0o600 });
    symlinkSync(target, file);
    expect(readAllowance({ home }, NOW)).toBeNull();
  });
});
