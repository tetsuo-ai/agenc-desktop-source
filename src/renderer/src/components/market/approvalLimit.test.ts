import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AGENC_LIMIT_LINE, agencLimitEndsLine } from "../../../../shared/market.js";
import { createMockMarket } from "../../devMockMarket.js";
import { MARKET_NEEDS_UPDATE, MARKET_UNREACHABLE, MARKET_UPDATING, MarketError, marketCall } from "../../market.js";
import { ActionError } from "./parts.js";

const MIDNIGHT = Date.parse("2026-12-13T00:00:00Z");
const AFTERNOON = Date.parse("2026-12-12T15:00:00Z");
const WALLET = "The wallet service did not answer.";
const REVISION = "The marketplace program is still on revision 8, and this version of the service signs only for revision 9. Nothing was signed.";

afterEach(() => { vi.unstubAllGlobals(); });

async function shown(error: { code: string; message: string; retryable?: boolean; limitUntil?: number }): Promise<MarketError> {
  vi.stubGlobal("window", { agenc: { marketCall: async () => ({ ok: false, error }) } });
  try {
    await marketCall("approvals.decide", { approvalId: "ap_1", approve: true });
  } catch (failure) {
    expect(failure).toBeInstanceOf(MarketError);
    return failure as MarketError;
  }
  throw new Error("the payment should have failed");
}

describe("when the daily limit ends, in the person's own time", () => {
  it("names the local time in each zone, and tomorrow only on the next local day", () => {
    const line = AGENC_LIMIT_LINE;
    expect(agencLimitEndsLine(MIDNIGHT, AFTERNOON, "America/New_York")).toBe(`${line} The limit ends at 7:00 PM, your time.`);
    expect(agencLimitEndsLine(MIDNIGHT, AFTERNOON, "Pacific/Honolulu")).toBe(`${line} The limit ends at 2:00 PM, your time.`);
    expect(agencLimitEndsLine(MIDNIGHT, AFTERNOON, "Europe/London")).toBe(`${line} The limit ends at 12:00 AM tomorrow, your time.`);
    expect(agencLimitEndsLine(MIDNIGHT, AFTERNOON, "UTC")).toBe(`${line} The limit ends at 12:00 AM tomorrow, your time.`);
    expect(agencLimitEndsLine(MIDNIGHT, AFTERNOON, "Asia/Tokyo")).toBe(`${line} The limit ends at 9:00 AM, your time.`);
    expect(agencLimitEndsLine(MIDNIGHT, Date.parse("2026-12-12T14:00:00Z"), "Asia/Tokyo")).toBe(`${line} The limit ends at 9:00 AM tomorrow, your time.`);
    expect(agencLimitEndsLine(MIDNIGHT, Date.parse("2026-12-12T10:00:00Z"), "Pacific/Auckland")).toBe(`${line} The limit ends at 1:00 PM tomorrow, your time.`);
    expect(agencLimitEndsLine(MIDNIGHT, AFTERNOON, "Pacific/Auckland")).toBe(`${line} The limit ends at 1:00 PM, your time.`);
    expect(agencLimitEndsLine(Date.parse("2026-12-14T00:00:00Z"), AFTERNOON, "Europe/London")).toBe(`${line} The limit ends at 12:00 AM, your time.`);
    expect(agencLimitEndsLine(Date.parse("2027-01-01T00:00:00Z"), Date.parse("2026-12-31T22:00:00Z"), "Europe/London")).toBe(`${line} The limit ends at 12:00 AM tomorrow, your time.`);
  });

  it("uses the person's own time zone when none is given", () => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(agencLimitEndsLine(MIDNIGHT, AFTERNOON)).toBe(agencLimitEndsLine(MIDNIGHT, AFTERNOON, zone));
  });
});

describe("what a failed payment says", () => {
  it("shows the limit line and keeps the wallet's sentence behind Details, with the network code", async () => {
    const until = Date.now() + 3 * 60 * 60_000;
    const raw = "Send 1 SOL and try again.";
    const failure = await shown({ code: "NETWORK", message: raw, retryable: true, limitUntil: until });
    expect(failure.code).toBe("NETWORK");
    expect(failure.retryable).toBe(true);
    expect(failure.message).toBe(agencLimitEndsLine(until));
    expect(failure.message.startsWith(AGENC_LIMIT_LINE)).toBe(true);
    expect(failure.detail).toBe(raw);
    const html = renderToStaticMarkup(createElement(ActionError, { error: failure.message, detail: failure.detail }));
    const alert = html.indexOf('role="alert"');
    const details = html.indexOf("<details");
    expect(alert).toBeGreaterThanOrEqual(0);
    expect(html.slice(alert, details)).toContain("The limit ends at");
    expect(html.slice(alert, details)).not.toContain("SOL");
    expect(details).toBeGreaterThan(alert);
    expect(html.slice(details)).toContain("<summary>Details</summary>");
    expect(html.slice(details)).toContain(raw);
  });

  it("says a plain network failure as it did, including one whose limit has ended", async () => {
    const ended = await shown({ code: "NETWORK", message: WALLET, limitUntil: Date.now() - 5_000 });
    expect(ended.code).toBe("NETWORK");
    expect(ended.message).toBe(WALLET);
    expect(ended.detail).toBeNull();
    expect(ended.retryable).toBeUndefined();
    const plain = await shown({ code: "NETWORK", message: "The price moved. It now costs 1 SOL." });
    expect(plain.code).toBe("NETWORK");
    expect(plain.message).toBe("The price moved.");
    expect(plain.detail).toBeNull();
    const notANumber = await shown({ code: "NETWORK", message: WALLET, limitUntil: Number.NaN });
    expect(notANumber.message).toBe(WALLET);
    expect(notANumber.detail).toBeNull();
  });

  it("keeps a revision-gate failure on its own sentence", async () => {
    const updating = await shown({ code: "NOT_AVAILABLE", message: REVISION, retryable: true, limitUntil: Date.now() + 60_000 });
    expect(updating.code).toBe("NOT_AVAILABLE");
    expect(updating.retryable).toBe(true);
    expect(updating.message).toBe(MARKET_UPDATING);
    expect(updating.detail).toBe(REVISION);
    expect(updating.message).not.toContain("today's limit");
    const outdated = await shown({ code: "NOT_AVAILABLE", message: REVISION, retryable: false });
    expect(outdated.message).toBe(MARKET_NEEDS_UPDATE);
    expect(outdated.detail).toBe(REVISION);
    expect(outdated.retryable).toBe(false);
    const unreachable = await shown({ code: "NETWORK", message: "Could not read the marketplace revision.", retryable: true });
    expect(unreachable.code).toBe("NETWORK");
    expect(unreachable.retryable).toBe(true);
    expect(unreachable.message).toBe(MARKET_UNREACHABLE);
    expect(unreachable.detail).toBe("Could not read the marketplace revision.");
    const ended = await shown({ code: "NETWORK", message: "Could not read the marketplace revision.", retryable: true, limitUntil: Date.now() - 1_000 });
    expect(ended.message).toBe(MARKET_UNREACHABLE);
    expect(ended.detail).toBe("Could not read the marketplace revision.");
  });
});

describe("the market preview", () => {
  it("fails an approval at the next 00:00 UTC and leaves it unpaid", async () => {
    const hooks = {} as { __mockMarketAgencLimit?: (on: boolean) => void; __mockMarketHire?: () => void };
    vi.stubGlobal("window", hooks);
    const preview = createMockMarket();
    hooks.__mockMarketHire!();
    const listed = await preview.marketCall("approvals.list", {});
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    const approvals = (listed.result as { approvals: { id: string }[] }).approvals;
    expect(approvals.length).toBeGreaterThan(0);
    hooks.__mockMarketAgencLimit!(true);
    const failed = await preview.marketCall("approvals.decide", { approvalId: approvals[0]!.id, approve: true });
    expect(failed.ok).toBe(false);
    if (failed.ok) return;
    expect(failed.error.code).toBe("NETWORK");
    expect(failed.error.message).toBe(WALLET);
    expect(failed.error.retryable).toBeUndefined();
    const until = failed.error.limitUntil ?? 0;
    expect(new Date(until).toISOString()).toBe(new Date(Date.UTC(new Date(until).getUTCFullYear(), new Date(until).getUTCMonth(), new Date(until).getUTCDate())).toISOString());
    expect(until).toBeGreaterThan(Date.now());
    const still = await preview.marketCall("approvals.list", {});
    expect(still).toEqual(listed);
    vi.stubGlobal("window", { agenc: { marketCall: async () => failed } });
    await expect(marketCall("approvals.decide", { approvalId: approvals[0]!.id, approve: true })).rejects.toMatchObject({
      code: "NETWORK",
      message: agencLimitEndsLine(until),
      detail: WALLET,
      retryable: undefined,
    });
  });

  it("still says a revision-gate failure when that preview is on", async () => {
    const hooks = {} as {
      __mockMarketAgencLimit?: (on: boolean) => void;
      __mockMarketHire?: () => void;
      __mockMarketGate?: (state: "updating" | "outdated" | null) => void;
    };
    vi.stubGlobal("window", hooks);
    const preview = createMockMarket();
    hooks.__mockMarketHire!();
    hooks.__mockMarketAgencLimit!(true);
    hooks.__mockMarketGate!("updating");
    const listed = await preview.marketCall("approvals.list", {});
    if (!listed.ok) throw new Error("the preview should list the hire");
    const id = (listed.result as { approvals: { id: string }[] }).approvals[0]!.id;
    const failed = await preview.marketCall("approvals.decide", { approvalId: id, approve: true });
    expect(failed).toMatchObject({ ok: false, error: { code: "NOT_AVAILABLE", retryable: true } });
    if (!failed.ok) expect(failed.error).not.toHaveProperty("limitUntil");
  });
});
