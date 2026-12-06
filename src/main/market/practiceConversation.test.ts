/**
 * Practice money has no relay for private job conversations, so "Read job
 * conversation" there says so in plain words instead of the wallet's note.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { getPath: () => "/nowhere", once: () => undefined },
  ipcMain: { handle: () => undefined },
  BrowserWindow: { fromWebContents: () => null },
  dialog: {},
}));

import type { MarketCallResult } from "../../shared/market.js";
import { panelCall } from "./marketIpc.js";

const host = (answer: MarketCallResult) => ({
  call: vi.fn(async () => answer),
  earnQuote: vi.fn(),
  approveEarnFunding: vi.fn(),
});

describe("job conversation on practice money", () => {
  it("says practice jobs have no conversation instead of the relay note", async () => {
    const wallet = host({ ok: false, error: { code: "NOT_AVAILABLE", message: "No local exchange relay is configured." } });
    const answer = await panelCall(wallet as never, "jobs.exchange", { jobId: "job_1", request: { action: "refresh" } });
    expect(wallet.call).toHaveBeenCalledWith("jobs.exchange", { jobId: "job_1", request: { action: "refresh" } });
    expect(answer).toEqual({
      ok: false,
      error: { code: "NOT_AVAILABLE", message: "Job conversations are kept on real money only. Practice jobs have none." },
    });
  });

  it("leaves every other answer as the wallet gave it", async () => {
    const other: MarketCallResult = { ok: false, error: { code: "NOT_AVAILABLE", message: "Update Market to use the private job exchange." } };
    expect(await panelCall(host(other) as never, "jobs.exchange", { jobId: "job_1", request: {} })).toEqual(other);
    const fine: MarketCallResult = { ok: true, result: { entries: [] } };
    expect(await panelCall(host(fine) as never, "jobs.exchange", { jobId: "job_1", request: {} })).toEqual(fine);
    const relay: MarketCallResult = { ok: false, error: { code: "NOT_AVAILABLE", message: "No local exchange relay is configured." } };
    expect(await panelCall(host(relay) as never, "jobs.list", {})).toEqual(relay);
  });
});
