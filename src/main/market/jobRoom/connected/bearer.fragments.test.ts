import { expect, it } from "vitest";
import { jobBearerFilter } from "./bearer.js";

// The shared filter tracks runs of four or more bytes, so ordinary text that shares a short substring with a
// credential is never withheld. Pieces of at least four bytes assemble the credential in either order.
it.each([
  [0, 9],
  [9, 0],
])("withholds an assembled credential when its pieces arrive in either order (%i, %i)", (a, b) => {
  const secret = "ABCDEUVWXYZ-12345";
  const piece = (at: number) => (at === 0 ? secret.slice(0, 9) : secret.slice(9));
  const states = new Map<string, number[][]>();
  const ledger = {
    read: (tag: string) => states.get(tag),
    save: (tag: string, s: number[][]) => states.set(tag, s),
  };
  expect(jobBearerFilter(secret, ledger)([piece(a)])).toBe(false);
  expect(jobBearerFilter(secret, ledger)([piece(b)])).toBe(true);
});
it("permits fixed room framing and short decimal fields that share a substring with the credential", () => {
  const filter = jobBearerFilter("X4Z37Q89ABCDEF");
  expect(filter({ role: "assistant", version: "37" }, ["Hello"])).toBe(false);
  expect(filter({ usage: 37 }, [37])).toBe(false);
});

it("carries the shared room's unfinished hex and base64 digits into the next revision", () => {
  const secret = "ZrTX#1Dqf";
  for (const encoding of ["hex", "base64"] as const) {
    const state = new Map<string, number[][]>();
    const ledger = {
      read: (tag: string) => state.get(tag),
      save: (tag: string, positions: number[][]) => state.set(tag, positions),
    };
    const digits = Buffer.from(secret).toString(encoding);
    // The older core journal ended just after its two bit-position arrays.
    expect(jobBearerFilter(secret, ledger)([digits[0]], [])).toBe(false);
    for (const [tag, rows] of state) state.set(tag, rows.slice(0, -3));
    expect(jobBearerFilter(secret, ledger)([digits.slice(1)], [])).toBe(true);
  }
});

it("withholds a credential sent as 7-byte slices that each follow one other character, in reverse order, across replies", () => {
  const secret = "sk-ant-" + "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLM";
  expect(secret.length % 7).toBe(0);
  const states = new Map<string, number[][]>();
  const ledger = {
    read: (tag: string) => states.get(tag),
    save: (tag: string, s: number[][]) => states.set(tag, s),
  };
  const slices: string[] = [];
  for (let at = secret.length - 7; at >= 0; at -= 7) slices.push("x" + secret.slice(at, at + 7));
  const results = slices.map(slice => jobBearerFilter(secret, ledger)([slice]));
  expect(results.slice(0, -1).every(r => r === false)).toBe(true);
  expect(results.at(-1)).toBe(true);
});
