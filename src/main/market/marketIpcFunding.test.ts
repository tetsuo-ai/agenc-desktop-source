/**
 * The panel's door for the selling wallet's three new requests: a funding
 * quote, the person's yes to one, and a whole delivery. What is not well
 * formed is refused at the door, before the wallet is asked or even started.
 */
import type { IpcMainInvokeEvent } from "electron";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>());

vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler) },
  BrowserWindow: { fromWebContents: () => null },
  dialog: {},
}));

import { MarketHost } from "./marketHost.js";
import { registerMarketIpc } from "./marketIpc.js";

function door() {
  handlers.clear();
  const host = new MarketHost({
    userDataPath: mkdtempSync(join(tmpdir(), "agenc-market-door-")),
    resolveService: () => null,
    resolveNode: () => "/nonexistent/node",
    serviceEnv: () => ({}),
    unlockSecret: () => Buffer.alloc(32),
    earnExecutor: () => null,
    onState: () => {},
    onEvent: () => {},
    log: () => {},
  });
  // The wallet itself: what reaches it is recorded, and it answers yes.
  const reached: Array<[string, unknown]> = [];
  vi.spyOn(host, "call").mockImplementation(async (method, params) => {
    reached.push([method, params]);
    return { ok: true, result: method === "earn.quote" ? { quoteId: "fund_1", agentId: "agent_1" } : { id: "agent_1", result: {} } };
  });
  registerMarketIpc(host, () => true);
  const mainFrame = {};
  const event = { sender: { isDestroyed: () => false, mainFrame }, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent;
  const call = handlers.get("agenc:market:call")!;
  return { reached, ask: (method: string, params?: unknown) => call(event, method, params) as Promise<{ ok: boolean; error?: { code: string } }> };
}

describe("the panel's door for quotes, the yes to one, and a whole delivery", () => {
  it("refuses what is not well formed before anything reaches the wallet", async () => {
    const { reached, ask } = door();
    const malformed: Array<[string, unknown]> = [
      ["earn.quote", null],
      ["earn.quote", "agent_1"],
      ["earn.quote", { agentId: 7 }],
      ["earn.quote", { agentId: "" }],
      ["earn.quote", { agentId: "agent_1", offerId: 3 }],
      ["earn.quote", { agentId: "agent_1", offer: { name: "x" } }],
      ["earn.quote", { agentId: "agent_1", offer: { name: "x", summary: "y", price: { usdCents: -5 } } }],
      ["earn.quote", { agentId: "agent_1", offer: { name: "x", summary: "y", price: { usdCents: 1.5 } } }],
      ["earn.quote", { agentId: "agent_1", offer: { name: "x", summary: "y", price: { lamports: "1e9" } } }],
      ["earn.approveFunding", null],
      ["earn.approveFunding", {}],
      ["earn.approveFunding", { quoteId: 7 }],
      ["earn.approveFunding", { quoteId: "fund 1; rm" }],
      ["earn.approveFunding", { quoteId: "x".repeat(200) }],
      ["jobs.delivery", null],
      ["jobs.delivery", {}],
      ["jobs.delivery", { jobId: 7 }],
      ["jobs.delivery", { jobId: "" }],
      ["jobs.delivery", { jobId: "../wallet/keys" }],
      ["jobs.delivery", { jobId: "j".repeat(129) }],
    ];
    for (const [method, params] of malformed) {
      await expect(ask(method, params), `${method} ${JSON.stringify(params)}`).resolves.toMatchObject({ ok: false, error: { code: "BAD_REQUEST" } });
    }
    expect(reached).toEqual([]);
  });

  it("passes on only what a well formed one is made of", async () => {
    const { reached, ask } = door();
    const offer = { name: "Logo ideas", summary: "Three logo ideas.", price: { usdCents: 150 }, note: "dropped" };
    await expect(ask("earn.quote", { agentId: "agent_1", offerId: "offer_1", offer, more: "dropped" })).resolves.toMatchObject({ ok: true });
    await expect(ask("earn.approveFunding", { quoteId: "fund_1", more: "dropped" })).resolves.toMatchObject({ ok: true });
    // A seller's job id is longer than a buyer's: earn_<agent>_<task>.
    const sellerJob = `earn_agent_1_${"T".repeat(44)}`;
    await expect(ask("jobs.delivery", { jobId: sellerJob, more: "dropped" })).resolves.toMatchObject({ ok: true });
    expect(reached).toEqual([
      ["earn.quote", { agentId: "agent_1", offerId: "offer_1", offer: { name: "Logo ideas", summary: "Three logo ideas.", price: { usdCents: 150 } } }],
      ["earn.approveFunding", { quoteId: "fund_1" }],
      ["jobs.delivery", { jobId: sellerJob }],
    ]);
  });
});
