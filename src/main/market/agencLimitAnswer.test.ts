import { describe, expect, it } from "vitest";
import { AGENC_LIMIT_LINE, agencLimitEndsLine, type MarketCallResult } from "../../shared/market.js";
import { agencLimitAnswer, withAgencLimit, type AgencLimitWatch } from "./agencLimitAnswer.js";

const MIDNIGHT = Date.parse("2026-12-13T00:00:00Z");
const AFTERNOON = Date.parse("2026-12-12T15:00:00Z");

function network(message: string, retryable?: boolean): Extract<MarketCallResult, { ok: false }> {
  return { ok: false, error: { code: "NETWORK", message, ...(retryable === undefined ? {} : { retryable }) } };
}

function watch(over: Partial<AgencLimitWatch> = {}): AgencLimitWatch & { readonly asked: () => number } {
  let calls = 0;
  return {
    asked: () => calls,
    ask() { calls += 1; },
    pending: () => null,
    until: () => 0,
    ...over,
  };
}

describe("when the daily limit ends, in the person's own time", () => {
  it("names the local time in each zone, and tomorrow only on the next local day", () => {
    const line = AGENC_LIMIT_LINE;
    expect(agencLimitEndsLine(MIDNIGHT, AFTERNOON, "America/New_York")).toBe(`${line} The limit ends at 7:00 PM, your time.`);
    expect(agencLimitEndsLine(MIDNIGHT, AFTERNOON, "Pacific/Honolulu")).toBe(`${line} The limit ends at 2:00 PM, your time.`);
    expect(agencLimitEndsLine(MIDNIGHT, AFTERNOON, "Europe/London")).toBe(`${line} The limit ends at 12:00 AM tomorrow, your time.`);
    expect(agencLimitEndsLine(MIDNIGHT, AFTERNOON, "UTC")).toBe(`${line} The limit ends at 12:00 AM tomorrow, your time.`);
    // 15:00 UTC is already the next morning in Tokyo, so 00:00 UTC is later that same day.
    expect(agencLimitEndsLine(MIDNIGHT, AFTERNOON, "Asia/Tokyo")).toBe(`${line} The limit ends at 9:00 AM, your time.`);
    expect(agencLimitEndsLine(MIDNIGHT, Date.parse("2026-12-12T14:00:00Z"), "Asia/Tokyo")).toBe(`${line} The limit ends at 9:00 AM tomorrow, your time.`);
    expect(agencLimitEndsLine(MIDNIGHT, Date.parse("2026-12-12T10:00:00Z"), "Pacific/Auckland")).toBe(`${line} The limit ends at 1:00 PM tomorrow, your time.`);
    expect(agencLimitEndsLine(MIDNIGHT, AFTERNOON, "Pacific/Auckland")).toBe(`${line} The limit ends at 1:00 PM, your time.`);
    // The day after the next one is not called tomorrow, including across the new year.
    expect(agencLimitEndsLine(Date.parse("2026-12-14T00:00:00Z"), AFTERNOON, "Europe/London")).toBe(`${line} The limit ends at 12:00 AM, your time.`);
    expect(agencLimitEndsLine(Date.parse("2027-01-01T00:00:00Z"), Date.parse("2026-12-31T22:00:00Z"), "Europe/London")).toBe(`${line} The limit ends at 12:00 AM tomorrow, your time.`);
  });

  it("uses the person's own time zone when none is given", () => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(agencLimitEndsLine(MIDNIGHT, AFTERNOON)).toBe(agencLimitEndsLine(MIDNIGHT, AFTERNOON, zone));
  });
});

describe("a failed payment and AgenC's daily limit", () => {
  it("attaches when the limit ends, and keeps the wallet's code, sentence and retryable", () => {
    const answer = network("The wallet service did not answer.", true);
    const out = withAgencLimit(answer, MIDNIGHT, AFTERNOON);
    expect(out).toEqual({
      ok: false,
      error: { code: "NETWORK", message: "The wallet service did not answer.", retryable: true, limitUntil: MIDNIGHT },
    });
    expect(answer).toEqual(network("The wallet service did not answer.", true));
    const plain = network("The wallet service closed the connection.");
    expect(withAgencLimit(plain, MIDNIGHT, AFTERNOON)).toEqual({
      ok: false,
      error: { code: "NETWORK", message: "The wallet service closed the connection.", limitUntil: MIDNIGHT },
    });
  });

  it("leaves an ended limit off the failure", () => {
    const answer = network("The wallet service did not answer.", false);
    expect(withAgencLimit(answer, AFTERNOON, MIDNIGHT)).toBe(answer);
    expect(withAgencLimit(answer, MIDNIGHT, MIDNIGHT)).toBe(answer);
  });

  it("leaves a plain network failure as the wallet said it", async () => {
    const answer = network("The wallet service closed the connection.");
    const asked = watch();
    expect(await agencLimitAnswer("approvals.decide", answer, asked, () => AFTERNOON)).toBe(answer);
    expect(asked.asked()).toBe(1);
    expect(withAgencLimit(answer, 0, AFTERNOON)).toBe(answer);
  });

  it("does not turn a revision-gate refusal into a limit, and does not ask", async () => {
    const updating = {
      ok: false as const,
      error: { code: "NOT_AVAILABLE", message: "The marketplace program is still on revision 8.", retryable: true },
    };
    const asked = watch({ until: () => MIDNIGHT });
    expect(await agencLimitAnswer("approvals.decide", updating, asked, () => AFTERNOON)).toBe(updating);
    expect(asked.asked()).toBe(0);
    const unreachable = network("Could not read the marketplace revision.", true);
    const quiet = watch();
    expect(await agencLimitAnswer("approvals.decide", unreachable, quiet, () => AFTERNOON)).toBe(unreachable);
    expect(quiet.asked()).toBe(1);
    expect(unreachable.error).not.toHaveProperty("limitUntil");
  });

  it("does not ask for a read, or for a payment that went through", async () => {
    const failed = network("The wallet service did not answer.");
    const read = watch({ until: () => MIDNIGHT });
    expect(await agencLimitAnswer("overview", failed, read, () => AFTERNOON)).toBe(failed);
    expect(read.asked()).toBe(0);
    const ok = { ok: true as const, result: { job: null } };
    const paid = watch();
    expect(await agencLimitAnswer("approvals.decide", ok, paid)).toBe(ok);
    expect(paid.asked()).toBe(0);
  });

  it("waits for the question already under way, then uses the answer it gets", async () => {
    let until = 0;
    let release: () => void = () => {};
    const pending = new Promise<void>((resolve) => {
      release = () => {
        until = MIDNIGHT;
        resolve();
      };
    });
    const asked = watch({ pending: () => pending, until: () => until });
    const running = agencLimitAnswer("approvals.decide", network("The wallet service did not answer.", true), asked, () => AFTERNOON);
    let settled = false;
    void running.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(asked.asked()).toBe(1);
    release();
    await expect(running).resolves.toEqual({
      ok: false,
      error: { code: "NETWORK", message: "The wallet service did not answer.", retryable: true, limitUntil: MIDNIGHT },
    });
  });

  it("stops waiting when the question does not answer in time, and keeps a limit it already knows", async () => {
    const hanging = new Promise<void>(() => {});
    const unknown = watch({ pending: () => hanging });
    const plain = network("The wallet service did not answer.");
    await expect(agencLimitAnswer("approvals.decide", plain, unknown, () => AFTERNOON, 20)).resolves.toBe(plain);
    const known = watch({ pending: () => hanging, until: () => MIDNIGHT });
    await expect(agencLimitAnswer("approvals.decide", plain, known, () => AFTERNOON, 20)).resolves.toEqual({
      ok: false,
      error: { code: "NETWORK", message: "The wallet service did not answer.", limitUntil: MIDNIGHT },
    });
  });
});
