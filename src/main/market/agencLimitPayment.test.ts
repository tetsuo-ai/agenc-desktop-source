import { describe, expect, it, vi } from "vitest";
import { AGENC_LIMIT_LINE, agencLimitEndsLine, agencLimitRefusal, type MarketCallResult } from "../../shared/market.js";
import { withAgencLimit } from "./marketHost.js";

const NOW = Date.UTC(2026, 11, 12, 16, 0, 0);
const UNTIL = Date.UTC(2026, 11, 13, 0, 0, 0);
const OLD = "The network could not be reached. Try again in a moment.";
const offline: MarketCallResult = { ok: false, error: { code: "NETWORK", message: OLD, retryable: true } };

function agenc(until: number, on = true) {
  const limitUntil = vi.fn(async () => until);
  return { onAgencConnection: () => on, limitUntil };
}

describe("a payment that fails on AgenC's daily connection limit", () => {
  it("says the limit and when it ends, keeping the refusal's code, for a yes that failed for the network", async () => {
    const ask = agenc(UNTIL);
    const answer = await withAgencLimit("approvals.decide", { approvalId: "q1", approve: true }, offline, ask, () => NOW);
    expect(ask.limitUntil).toHaveBeenCalledTimes(1);
    expect(answer).toEqual({
      ok: false,
      error: { code: "NETWORK", retryable: true, message: agencLimitEndsLine(UNTIL, NOW), agencLimitUntil: UNTIL },
    });
    expect(answer.ok === false && answer.error.message.startsWith(AGENC_LIMIT_LINE)).toBe(true);
  });

  it("keeps the old words when the limit is not why, or no answer came", async () => {
    for (const until of [0, NOW - 1]) {
      expect(await withAgencLimit("approvals.decide", { approvalId: "q1", approve: true }, offline, agenc(until), () => NOW)).toBe(offline);
    }
    const failing = { onAgencConnection: () => true, limitUntil: async () => { throw new Error("no answer"); } };
    expect(await withAgencLimit("approvals.decide", { approvalId: "q1", approve: true }, offline, failing, () => NOW)).toBe(offline);
  });

  it("asks nothing for other failures, a decline, other requests, a success, or a connection of the person's own", async () => {
    const cases: readonly [string, unknown, MarketCallResult, boolean][] = [
      ["approvals.decide", { approvalId: "q1", approve: true }, { ok: false, error: { code: "INSUFFICIENT_FUNDS", message: "Not enough money." } }, true],
      ["approvals.decide", { approvalId: "q1", approve: false }, offline, true],
      ["market.hire", { approve: true }, offline, true],
      ["overview", {}, offline, true],
      ["approvals.decide", { approvalId: "q1", approve: true }, { ok: true, result: { job: null } }, true],
      ["approvals.decide", { approvalId: "q1", approve: true }, offline, false],
    ];
    for (const [method, params, result, on] of cases) {
      const ask = agenc(UNTIL, on);
      expect(await withAgencLimit(method, params, result, ask, () => NOW)).toBe(result);
      expect(ask.limitUntil).not.toHaveBeenCalled();
    }
  });

  it("changes only the words: the refusal is otherwise the wallet's own", () => {
    const refusal = agencLimitRefusal({ code: "NETWORK", message: OLD }, UNTIL, NOW);
    expect(Object.keys(refusal).sort()).toEqual(["agencLimitUntil", "code", "message"]);
    expect(refusal.code).toBe("NETWORK");
  });
});

describe("when the limit ends, in the person's own time", () => {
  const time = (at: number) => new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(new Date(at));
  const localDay = (at: number) => { const d = new Date(at); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };

  it("names the local time, and tomorrow or the weekday when it is not today", () => {
    const start = new Date(2026, 11, 12, 10, 0).getTime();
    const sameDay = new Date(2026, 11, 12, 18, 30).getTime();
    const nextDay = new Date(2026, 11, 13, 8, 0).getTime();
    const later = new Date(2026, 11, 15, 8, 0).getTime();
    expect(localDay(sameDay)).toBe(localDay(start));
    expect(agencLimitEndsLine(sameDay, start, "en-US")).toBe(`${AGENC_LIMIT_LINE} The limit ends at ${time(sameDay)} your time.`);
    expect(agencLimitEndsLine(nextDay, start, "en-US")).toBe(`${AGENC_LIMIT_LINE} The limit ends at ${time(nextDay)} tomorrow your time.`);
    expect(agencLimitEndsLine(later, start, "en-US")).toBe(`${AGENC_LIMIT_LINE} The limit ends at ${time(later)} on Tuesday your time.`);
  });

  it("is 00:00 UTC said in local time for the limit's real end", () => {
    const line = agencLimitEndsLine(UNTIL, NOW, "en-US");
    expect(line).toContain(time(UNTIL));
    expect(line).not.toMatch(/SOL|lamport|rpc/i);
  });
});
