/**
 * What the Market panel may ask the wallet for, and only that. Revision 9 adds
 * one owner request, `jobs.dispute`: the person disputes a buyer's turn-down
 * of a delivery one of their agents made. It puts a bond at risk, so it must
 * pass the panel's door and never be within an agent connection's reach.
 */
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { app, dialog, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import * as markings from "../displayArtifactFile.js";
import { describe, expect, it, vi } from "vitest";

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>());

vi.mock("electron", () => ({
  app: { getPath: vi.fn() },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler) },
  BrowserWindow: { fromWebContents: () => null },
  dialog: { showSaveDialog: vi.fn(), showOpenDialog: vi.fn() },
}));

import { AGENT_METHODS, type WalletMethod } from "../../vendor/agenc-wallet/protocol.js";
import { shellDocumentUrl, trustedShellSender } from "../trustedSender.js";
import type { MarketHost } from "./marketHost.js";
import { PANEL_METHODS, registerMarketIpc } from "./marketIpc.js";

/** The owner requests the panel makes, before and after revision 9, and since the selling wallet (agenc-protocol #357, #358). */
const EXPECTED: readonly WalletMethod[] = [
  "overview",
  "agents.create",
  "agents.rename",
  "agents.setPolicy",
  "agents.setBudget",
  "agents.retire",
  "work.list", "work.choose", "work.quote", "work.pending", "work.decide",
  "market.find",
  "approvals.list",
  "approvals.decide",
  "jobs.list",
  "jobs.get",
  "jobs.delivery",
  "jobs.file",
  "jobs.approve",
  "jobs.reviewRecord",
  "jobs.confirmReview",
  "jobs.askChanges",
  "jobs.refund",
  "jobs.dispute",
  "jobs.turnDownQuote",
  "jobs.acceptTurnDown",
  "jobs.rate",
  "activity.list",
  "earn.set",
  "earn.offer",
  "earn.renew",
  "earn.quote",
  "earn.approveFunding",
  "approvals.page",
  "approvals.get",
  "approvals.outcome",
  "approvals.refresh",
  // Reads a service before the first price is asked for. It moves nothing, and no chat may call it.
  "wallet.prepareHire",
  "wallet.quoteHire",
  "wallet.quotePost",
  "jobs.contestPage", "jobs.contestReceipts", "jobs.contestQuote",
  "jobs.quoteContest",
  "jobs.decideContest",
  "wallet.usdcCredits", "wallet.creditQuote", "wallet.transferQuote", "wallet.confirmTransfer", "wallet.operationOutcome", "wallet.moneyHistory",
  "jobs.ratingQuote", "jobs.publishReview", "jobs.contestStake", "jobs.retireRegistration", "earn.operation",
  "jobs.inbox", "jobs.dismiss", "jobs.unreadableSetting", "work.inspect", "work.correct", "work.quoteManual", "work.write",
  "business.status", "listings.inquiries", "listings.message", "jobs.stageInputs", "jobs.readDeliveryChunk", "jobs.exchange",
  "child.policy", "child.timeline", "child.decide",
  "wallet.pendingTransfers", "jobs.contestRegistrations", "listings.preferences", "child.refresh", "child.authorizeShare",
  "connections.invite", "connections.list", "connections.revoke", "connections.handoff",
];

function panel(trusted = true) {
  handlers.clear();
  const calls: Array<[string, unknown]> = [];
  const host = {
    dismissWork: (id: string) => { calls.push(["dismissWork", id]); return { ok: true, result: null }; },
    newWorkPrice: async (id: string) => { calls.push(["newWorkPrice", id]); return { ok: true, result: {} }; },
    call: async (method: string, params: unknown) => {
      calls.push([method, params]);
      return { ok: true, result: { job: { id: "earn_agent_1_Task" } } };
    },
  } as unknown as MarketHost;
  registerMarketIpc(host, () => trusted);
  const mainFrame = {};
  const event = { sender: { isDestroyed: () => false, mainFrame }, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent;
  const call = handlers.get("agenc:market:call")!;
  return { calls, event, ask: (method: unknown, params?: unknown) => call(event, method, params) };
}

describe("the Market panel's requests", () => {
  it("dismisses only by id from the trusted window without forwarding a wallet method", async () => {
    await expect(panel(false).ask("work.dismiss", { id: "work_1" })).rejects.toThrow("MARKET_UNTRUSTED");
    const { ask, calls } = panel();
    for (const params of [{ id: "work_1", approve: true }, { id: "job_1" }, {}])
      expect(await ask("work.dismiss", params)).toMatchObject({ ok: false });
    expect(await ask("work.dismiss", { id: "work_1" })).toMatchObject({ ok: true });
    expect(calls).toEqual([["dismissWork", "work_1"]]);
  });

  it("only lets the trusted window request a new price by id, never by job or from visibility", async () => {
    await expect(panel(false).ask("work.requote", { id: "work_1" })).rejects.toThrow("MARKET_UNTRUSTED");
    const { ask, calls } = panel();
    expect(await ask("work.visibleSubmits", ["work_1"])).toMatchObject({ ok: false });
    for (const params of [{ id: "work_1", task: "t" }, { id: "work_1", approve: true }, { id: "" }, {}])
      expect(await ask("work.requote", params)).toMatchObject({ ok: false });
    expect(await ask("work.requote", { id: "work_1" })).toMatchObject({ ok: true });
    expect(calls).toEqual([["newWorkPrice", "work_1"]]);
  });

  it("keeps reminders on by default and only lets the trusted shell change them", async () => {
    const profile = await mkdtemp(join(tmpdir(), "review-settings-"));
    vi.mocked(app.getPath).mockReturnValue(profile);
    const get = "agenc:market:reviewWarnings:get";
    const set = "agenc:market:reviewWarnings:set";
    try {
      const { event, calls } = panel();
      expect(handlers.get(get)!(event)).toBe(true);
      await expect(handlers.get(set)!(event, "false")).rejects.toThrow();
      expect(await handlers.get(set)!(event, false)).toBe(false);
      expect(calls).toEqual([]);
      const other = panel(false);
      await expect(handlers.get(set)!(other.event, true)).rejects.toThrow();
      const reopened = panel();
      expect(handlers.get(get)!(reopened.event)).toBe(false);
      expect(await handlers.get(set)!(reopened.event, true)).toBe(true);
    } finally {
      vi.mocked(app.getPath).mockReset();
      await rm(profile, { recursive: true, force: true });
    }
  });

  it("loads the bundled shell when packaged and allows only its exact document to call Market", async () => {
    const bundled = resolve("AgenC Desktop", "resources/app.asar/out/renderer/index.html");
    const dev = "http://localhost:5173";
    const url = shellDocumentUrl(true, bundled, dev);
    expect(url).toBe(pathToFileURL(bundled).href);
    expect(shellDocumentUrl(true, bundled, "invalid URL")).toBe(url);
    expect(shellDocumentUrl(false, bundled)).toBe(url);
    expect(shellDocumentUrl(false, bundled, dev)).toBe(dev + "/");
    const frame = { url };
    const sender = { mainFrame: frame, isDestroyed: () => false };
    const window = { webContents: sender, isDestroyed: () => false } as unknown as BrowserWindow;
    const call = vi.fn(async () => ({ ok: true, result: {} }));
    registerMarketIpc({ call } as unknown as MarketHost, trustedShellSender(() => window, url));
    const ask = handlers.get("agenc:market:call")!;
    const event = { senderFrame: frame, sender };
    await ask(event, "overview");
    for (const otherUrl of [dev + "/", url + "?x", url + "#x", url + ".bak", "about:blank"]) {
      frame.url = otherUrl;
      await expect(ask(event, "overview")).rejects.toThrow("MARKET_UNTRUSTED");
    }
    frame.url = url;
    for (const other of [{ ...event, senderFrame: { url } }, { ...event, sender: { ...sender } }, { ...event, senderFrame: null }]) {
      await expect(ask(other, "overview")).rejects.toThrow("MARKET_UNTRUSTED");
    }
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("lets TypeScript check each panel method name without a cast", async () => {
    const source = await readFile(new URL("./marketIpc.ts", import.meta.url), "utf8");
    expect(source.match(/["'][\w.]+["']\s+as\s+WalletMethod\b/g) ?? []).toEqual([]);
  });

  it("are exactly the owner requests the panel makes, the provider's dispute included", () => {
    expect([...PANEL_METHODS].sort()).toEqual([...EXPECTED].sort());
    expect(AGENT_METHODS).not.toContain("wallet.prepareHire");
  });

  it("keep the dispute out of every agent connection, so no chat or outside agent can post a bond", () => {
    for(const method of ["jobs.turnDownQuote","jobs.acceptTurnDown"] as const){
      expect(AGENT_METHODS).not.toContain(method);
      expect(PANEL_METHODS.has(method)).toBe(true);
    }
    expect(AGENT_METHODS).not.toContain("jobs.dispute");
    expect(PANEL_METHODS.has("jobs.dispute")).toBe(true);
  });

  it("passes only an explicit signed retry and its receipt id", async () => {
    const { ask, calls } = panel();
    const retry = { id: "original", retry: true };
    for (const bad of [{ ...retry, retry: false }, { ...retry, to: "other" }, { retry: true }])
      expect(await ask("wallet.confirmTransfer", bad)).toMatchObject({ ok: false });
    expect(await ask("wallet.confirmTransfer", retry)).toMatchObject({ ok: true });
    expect(calls).toEqual([["wallet.confirmTransfer", retry]]);
  });

  it("move the person's money only by a quote and the yes to its id", async () => {
    const { ask, calls } = panel();
    const to = "A".repeat(43), amount = "all";
    for (const [method, params] of [["wallet.withdraw", { to, amount }], ["agents.fund", { agentId: "agent_1", amount: { usdCents: 5 } }], ["agents.reclaim", { agentId: "agent_1", amount }]] as const)
      expect(await ask(method, params), method).toMatchObject({ ok: false, error: { code: "BAD_REQUEST" } });
    expect(calls).toEqual([]);
    const moves = [{ kind: "withdraw", to, amount }, { kind: "fund", agentId: "agent_1", amount: { usdCents: 5 } }, { kind: "reclaim", agentId: "agent_1", amount }];
    for (const move of moves) expect(await ask("wallet.transferQuote", move)).toMatchObject({ ok: true });
    expect(await ask("wallet.confirmTransfer", { id: "transfer_1" })).toMatchObject({ ok: true });
    expect(calls).toEqual([...moves.map(move => ["wallet.transferQuote", move]), ["wallet.confirmTransfer", { id: "transfer_1" }]]);
  });

  it("let a chat browse and ask while only the person can choose a mode or approve an action", () => {
    for (const method of ["work.list", "work.quote"] as const) expect(AGENT_METHODS).toContain(method);
    for (const method of ["work.choose", "work.pending", "work.decide"] as const) {
      expect(PANEL_METHODS.has(method)).toBe(true);
      expect(AGENT_METHODS).not.toContain(method);
    }
  });

  it("keep moving money for earning in the person's hands: quote and approval are owner requests, a whole delivery an agent may read", () => {
    for (const method of ["earn.quote", "earn.approveFunding", "earn.renew"] as const) {
      expect(PANEL_METHODS.has(method)).toBe(true);
      expect(AGENT_METHODS).not.toContain(method);
    }
    expect(PANEL_METHODS.has("jobs.delivery")).toBe(true);
    expect(AGENT_METHODS).toContain("jobs.delivery");
  });

  it("hand a quote and the yes to it to the host's checked methods, and a whole delivery to the wallet by its job", async () => {
    handlers.clear();
    const asked: Array<[string, unknown]> = [];
    const host = {
      call: async (method: string, params: unknown) => {
        asked.push([method, params]);
        return { ok: true, result: { result: { text: "All of it." } } };
      },
      earnQuote: async (request: unknown) => {
        asked.push(["earnQuote", request]);
        return { ok: true, quote: { quoteId: "fund_1" } };
      },
      approveEarnFunding: async (quoteId: unknown) => {
        asked.push(["approveEarnFunding", quoteId]);
        return { ok: true, agent: { id: "agent_1" } };
      },
    } as unknown as MarketHost;
    registerMarketIpc(host, () => true);
    const mainFrame = {};
    const event = { sender: { isDestroyed: () => false, mainFrame }, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent;
    const call = handlers.get("agenc:market:call")!;
    await expect(call(event, "earn.quote", { agentId: "agent_1" })).resolves.toEqual({ ok: true, result: { quoteId: "fund_1" } });
    await expect(call(event, "earn.approveFunding", { quoteId: "fund_1", extra: 1 })).resolves.toEqual({ ok: true, result: { id: "agent_1" } });
    await expect(call(event, "jobs.delivery", { jobId: "job_1", extra: 1 })).resolves.toMatchObject({ ok: true });
    expect(asked).toEqual([
      ["earnQuote", { agentId: "agent_1" }],
      ["approveEarnFunding", "fund_1"],
      ["jobs.delivery", { jobId: "job_1" }],
    ]);
  });

  it("reads two different full contest entries through the registered panel handler", async () => {
    const first = "a".repeat(64), second = "b".repeat(64);
    const texts = new Map([[first, "first ".repeat(5000)], [second, "second ".repeat(5000)]]);
    const host = { call: async (_method: string, params: { entryId: string }) => ({ ok: true, result: { result: { text: texts.get(params.entryId) } } }) } as unknown as MarketHost;
    registerMarketIpc(host, () => true);
    const mainFrame = {};
    const event = { sender: { isDestroyed: () => false, mainFrame }, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent;
    const call = handlers.get("agenc:market:call")!;
    for (const [entryId, text] of texts) {
      expect(await call(event, "jobs.delivery", { jobId: "job_1", entryId })).toMatchObject({ ok: true, result: { result: { text } } });
    }
    expect(await call(event, "jobs.delivery", { jobId: "job_1", entryId: "invalid" })).toMatchObject({ ok: false });
  });

  it("passes only a USDC credit lookup and exact credit terms from the owner panel", async () => {
    const { calls, ask } = panel();
    const request = { task: "A".repeat(43), recipient: "B".repeat(43), units: "300000" };
    for (const method of ["wallet.usdcCredits", "wallet.creditQuote"] as const) {
      expect(AGENT_METHODS).not.toContain(method);
      expect(await ask(method, { ...request, to: request.task })).toMatchObject({ ok: false });
    }
    for (const patch of [{ units: 1 }, { task: "" }, { recipient: "bad" }, { units: "0" }, { units: "18446744073709551616" }])
      expect(await ask("wallet.creditQuote", { ...request, ...patch })).toMatchObject({ ok: false });
    expect(await ask("wallet.usdcCredits", {})).toMatchObject({ ok: true });
    expect(await ask("wallet.creditQuote", request)).toMatchObject({ ok: true });
    expect(calls).toEqual([["wallet.usdcCredits", {}], ["wallet.creditQuote", request]]);
  });

  it("passes only explicit asset and destination pairs to the wallet", async () => {
    const { calls, ask } = panel();
    const to = "11111111111111111111111111111112";
    const give = { kind: "fund", agentId: "agent_1", asset: "USDC", amount: { units: "28410000" } };
    const send = { kind: "withdraw", to, asset: "USDC", amount: { units: "1" } };
    for (const bad of [null, {}, { ...give, asset: "EUR" }, { ...give, asset: undefined },
      { ...give, asset: "SOL" }, { ...give, amount: { usdCents: 500 } }, { ...give, amount: "all" },
      { ...give, amount: { lamports: "500" } }, { ...send, amount: { units: "1", usdCents: 1 } },
      { ...give, amount: { units: "1", decimals: 9 } }, { ...give, to }, { ...send, to: "invalid" },
      { ...send, kind: "fund" }, { ...send, asset: "SOL", amount: { usdCents: -1 } },
      ...[1, "", "0", "01", " 1", "-1", "1.5", "1e2", "18446744073709551616"].map(units => ({ ...give, amount: { units } }))]) {
      await expect(ask("wallet.transferQuote", bad)).resolves.toMatchObject({ ok: false, error: { code: "BAD_REQUEST" } });
    }
    await expect(ask("wallet.confirmTransfer", { ...give, id: "q" })).resolves.toMatchObject({ ok: false });
    expect(calls).toEqual([]);
    const requests = [give, { ...give, kind: "reclaim" }, send,
      { ...send, asset: "SOL", amount: "all" }, { ...give, asset: "SOL", amount: { usdCents: 500 } },
      { ...give, asset: "SOL", amount: { lamports: "5000" } }];
    for (const request of requests) await expect(ask("wallet.transferQuote", request)).resolves.toMatchObject({ ok: true });
    await expect(ask("wallet.confirmTransfer", { id: "q" })).resolves.toMatchObject({ ok: true });
    expect(calls).toEqual([...requests.map(r => ["wallet.transferQuote", r]), ["wallet.confirmTransfer", { id: "q" }]]);
  });

  it("requires explicit consent and a wallet quote for the same worker job",async()=>{
    const {calls,ask}=panel();
    const jobId="earn_agent_1_Task", id="waive_0123456789ab";
    for (const bad of [{jobId,id},{jobId,id,waiveDispute:false},{jobId,id:"unquoted",waiveDispute:true}])
      await expect(ask("jobs.acceptTurnDown",bad)).resolves.toMatchObject({ok:false});
    expect(calls).toEqual([]);
    const decision = {jobId,id,waiveDispute:true};
    await expect(ask("jobs.acceptTurnDown",decision)).resolves.toMatchObject({ok:true});
    expect(calls).toEqual([["jobs.acceptTurnDown",decision]]);
  });

  it("hand a dispute to the wallet as the owner, with the job it names", async () => {
    const { calls, ask } = panel();
    await expect(ask("jobs.dispute", { jobId: "earn_agent_1_Task" })).resolves.toMatchObject({ ok: true });
    expect(calls).toEqual([["jobs.dispute", { jobId: "earn_agent_1_Task" }]]);
  });

  it("refuse anything else without asking the wallet", async () => {
    const { calls, ask } = panel();
    for (const method of ["wallet.post", "market.hire", "jobs.wait", "approvals.wait", "market.post", "backup.export", "backup.check", "not.a.method", 7]) {
      await expect(ask(method, {})).resolves.toEqual({
        ok: false,
        error: { code: "BAD_REQUEST", message: "Market does not know that request." },
      });
    }
    expect(calls).toEqual([]);
  });

  it("refuse a dispute from anywhere but the app's own window", async () => {
    const { calls, ask } = panel(false);
    await expect(ask("jobs.dispute", { jobId: "earn_agent_1_Task" })).rejects.toThrow(/MARKET_UNTRUSTED/);
    expect(calls).toEqual([]);
  });

  it("hand the person's answer to a service change an agent asked for to the host, from the app's own window only", async () => {
    for (const trusted of [true, false]) {
      handlers.clear();
      const decisions: Array<[string, boolean, string?]> = [];
      const host = {
        offers: {
          asks: () => [{ id: "offer_1" }],
          decide: async (askId: string, approve: boolean, quoteId?: string) => {
            decisions.push([askId, approve, quoteId]);
            return { ok: true };
          },
        },
      } as unknown as MarketHost;
      registerMarketIpc(host, () => trusted);
      const mainFrame = {};
      const event = { sender: { isDestroyed: () => false, mainFrame }, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent;
      const list = handlers.get("agenc:market:offerAsks")!;
      const decide = handlers.get("agenc:market:offerAsk:decide")!;
      if (!trusted) {
        await expect(Promise.resolve().then(() => list(event))).rejects.toThrow(/MARKET_UNTRUSTED/);
        await expect(Promise.resolve().then(() => decide(event, "offer_1", true))).rejects.toThrow(/MARKET_UNTRUSTED/);
        expect(decisions).toEqual([]);
        continue;
      }
      await expect(list(event)).resolves.toEqual([{ id: "offer_1" }]);
      await expect(decide(event, "offer_1", true, "fund_1")).resolves.toEqual({ ok: true });
      // Only a real true is a yes.
      await decide(event, "offer_1", "yes");
      await expect(decide(event, 7, true)).resolves.toEqual({ ok: false, message: "This is no longer waiting for you." });
      expect(decisions).toEqual([["offer_1", true, "fund_1"]]);
    }
  });

  it("read the agents whose Earns did not come back on from the host alone, for the app's own window only (0.1.22 H2)", async () => {
    for (const trusted of [true, false]) {
      handlers.clear();
      const kept = [{ agentId: "agent_1", reason: "Needs your approval: moving $1.87 from your main balance.", at: 1 }];
      const host = { earnsNotBack: () => kept, call: async () => { throw new Error("no wallet request"); } } as unknown as MarketHost;
      registerMarketIpc(host, () => trusted);
      const mainFrame = {};
      const event = { sender: { isDestroyed: () => false, mainFrame }, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent;
      const read = handlers.get("agenc:market:earnsNotBack")!;
      if (!trusted) {
        await expect(Promise.resolve().then(() => read(event))).rejects.toThrow(/MARKET_UNTRUSTED/);
        continue;
      }
      await expect(read(event)).resolves.toEqual(kept);
    }
  });
});


describe("the private processing lookup (track B wiring)", () => {
  it("asks the host for a valid recipient only and answers null for anything else", async () => {
    handlers.clear();
    const asked: unknown[] = [];
    const host = { privateProcessing: async (recipient: unknown) => { asked.push(recipient); return "Runs in the verified job room."; } } as unknown as MarketHost;
    registerMarketIpc(host, () => true);
    const mainFrame = {};
    const event = { sender: { isDestroyed: () => false, mainFrame }, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent;
    const lookup = handlers.get("agenc:market:privateProcessing")!;
    expect(await lookup(event, null)).toBe("Runs in the verified job room.");
    expect(await lookup(event, "B".repeat(32))).toBe("Runs in the verified job room.");
    expect(await lookup(event, "../room")).toBeNull();
    expect(await lookup(event, { room: "x" })).toBeNull();
    expect(asked).toEqual([null, "B".repeat(32)]);
  });
});

function shellEvent() {
  const mainFrame = {};
  return { senderFrame: mainFrame, sender: { isDestroyed: () => false, mainFrame } };
}

it("rejects unknown networks before switching the wallet", async () => {
  const setNetwork = vi.fn();
  registerMarketIpc({ setNetwork } as unknown as MarketHost, () => true);
  const set = handlers.get("agenc:market:setNetwork")!;
  for (const bad of [null, 1, "MAINNET", "sandbox "]) await expect(set(shellEvent(), bad)).rejects.toThrow();
  expect(setNetwork).not.toHaveBeenCalled();
  await set(shellEvent(), "sandbox");
  await set(shellEvent(), "mainnet");
  expect(setNetwork.mock.calls).toEqual([["sandbox"], ["mainnet"]]);
});

it("restores only the selected backup bytes through an unexpired handle", async () => {
  const folder = await mkdtemp(join(tmpdir(), "restore-"));
  const file = join(folder, "selected");
  const contents = JSON.stringify({ format: "agenc-wallet-backup", network: "mainnet", agents: 1, main: "A".repeat(32), createdAt: 1 });
  try {
    await writeFile(file, contents);
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: false, filePaths: [file] });
    const restoreBackup = vi.fn(async (copy: string) => {
      expect(copy).not.toBe(file);
      expect(await readFile(copy, "utf8")).toBe(contents);
      return { ok: true, info: {} };
    });
    registerMarketIpc({ restoreBackup } as unknown as MarketHost, () => true);
    const event = shellEvent();
    const pick = async () => (await handlers.get("agenc:market:backup:pick")!(event) as { handle: string }).handle;
    const restore = (handle: string, sender = event) => handlers.get("agenc:market:backup:restore")!(sender, handle, "fixture");
    const handle = await pick();
    expect(handle).toBeTruthy();
    expect(await restore(file)).toMatchObject({ ok: false });
    expect(await restore(handle, shellEvent())).toMatchObject({ ok: false });
    await rename(file, file + ".old");
    await writeFile(file, contents);
    expect(await restore(handle)).toMatchObject({ ok: false });
    const changed = await pick();
    await writeFile(file, contents.replace('"agents":1', '"agents":2'));
    expect(await restore(changed)).toMatchObject({ ok: false });
    await writeFile(file, contents);
    const expired = await pick();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 300_001);
    expect(await restore(expired)).toMatchObject({ ok: false });
    expect(restoreBackup).not.toHaveBeenCalled();
    const fresh = await pick();
    expect(await restore(fresh)).toMatchObject({ ok: true });
    expect(await restore(fresh)).toMatchObject({ ok: false });
    expect(restoreBackup).toHaveBeenCalledOnce();
  } finally { await rm(folder, { recursive: true, force: true }); }
});

it("marks a delivery before replacing the selected destination", async () => {
  const folder = await mkdtemp(join(tmpdir(), "delivery-"));
  const target = join(folder, "report.pdf");
  try {
    await writeFile(target, "previous");
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: target });
    const mark = vi.spyOn(markings, "quarantine").mockImplementation(async path => {
      expect(await readFile(path, "utf8")).toBe("delivery");
      expect(await readFile(target, "utf8")).toBe("previous");
    });
    registerMarketIpc({ call: async () => ({ ok: true, result: { file: {
      name: "report.pdf", base64: Buffer.from("delivery").toString("base64"),
    } } }) } as unknown as MarketHost, () => true);
    const save = () => handlers.get("agenc:market:file:save")!(shellEvent(), "job", "hash");
    mark.mockRejectedValueOnce(new Error("Cannot mark this volume"));
    expect(await save()).toMatchObject({ ok: false });
    expect(await readFile(target, "utf8")).toBe("previous");
    expect(await save()).toEqual({ ok: true, path: target });
    expect(await readFile(target, "utf8")).toBe("delivery");
    expect(mark).toHaveBeenCalledTimes(2);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

it("saves a file the panel read itself in the same way, and only a kind a delivery carries", async () => {
  const folder = await mkdtemp(join(tmpdir(), "delivery-"));
  const target = join(folder, "notes.txt");
  try {
    vi.mocked(dialog.showSaveDialog).mockReset().mockResolvedValue({ canceled: false, filePath: target });
    const mark = vi.spyOn(markings, "quarantine").mockResolvedValue();
    registerMarketIpc({} as unknown as MarketHost, () => true);
    const save = (name: unknown, bytes: unknown) => handlers.get("agenc:market:file:saveRead")!(shellEvent(), name, bytes);
    const text = new TextEncoder().encode("A quiet garden");
    expect(await save("notes.txt", text)).toEqual({ ok: true, path: target });
    expect(await readFile(target, "utf8")).toBe("A quiet garden");
    expect(mark).toHaveBeenCalledOnce();
    // The dialog asks before a file with that name is replaced, on every system.
    expect(vi.mocked(dialog.showSaveDialog).mock.calls[0]!.at(-1)).toEqual({ title: "Save the file", defaultPath: "notes.txt", properties: ["showOverwriteConfirmation"] });
    for (const [name, bytes] of [["../notes.txt", text], ["notes.sh", text], ["notes.desktop", text], ["chart.png", text], ["notes.txt", "text"], ["notes.txt", new Uint8Array()],
      ["notes.txt", new Uint8Array(256 * 1024 + 1).fill(97)], [5, text]]) expect(await save(name, bytes)).toMatchObject({ ok: false, cancelled: false });
    expect(dialog.showSaveDialog).toHaveBeenCalledOnce();
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: true, filePath: "" });
    expect(await save("notes.txt", text)).toEqual({ ok: false, cancelled: true });
    registerMarketIpc({} as unknown as MarketHost, () => false);
    await expect(save("notes.txt", text)).rejects.toThrow("MARKET_UNTRUSTED");
  } finally { await rm(folder, { recursive: true, force: true }); }
});

it("only reads contacts of sellers from a panel search and keeps the account out of the shell", async () => {
  const { event } = panel();
  const provider = "A".repeat(33);
  const contact = { name: "river", account: "a_" + "X".repeat(22), code: "g".repeat(43) };
  const page = { services: [{ name: "Maps", provider }] };
  const publicContacts = vi.fn(async () => ({ contacts: [{ agent: provider, authority: "B".repeat(33), contact, finished: 3 }] }));
  registerMarketIpc({ publicSearch: async () => page, callScope: () => "mainnet", publicContacts } as unknown as MarketHost, () => true);
  const call = handlers.get("agenc:market:call")!;
  expect(await call(event, "market.find", {})).toEqual({ ok: true, result: page });
  const result = await call(event, "market.contacts", { agents: [provider, "C".repeat(33)] });
  expect(result).toMatchObject({ ok: true, result: [{ name: "river", agent: provider, token: expect.any(String) }] });
  expect(JSON.stringify(result)).not.toContain(contact.account);
  expect(JSON.stringify(result)).not.toContain(contact.code);
  expect(publicContacts).toHaveBeenCalledExactlyOnceWith([provider]);
});

it("saves a single file only after checking all pieces, then marks it as a download", async () => {
  const folder = await mkdtemp(join(tmpdir(), "contest-file-")), target = join(folder, "delivery.zip");
  const bytes = Buffer.alloc(1_474_673, 65);
  bytes.write("PK\x03\x04");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  try {
    let bad = true;
    const mark = vi.spyOn(markings, "quarantine").mockResolvedValue();
    vi.mocked(dialog.showSaveDialog).mockReset().mockResolvedValue({ canceled: false, filePath: target });
    registerMarketIpc({ call: async (method: string, args: { offset: number }) => {
      expect(method).toBe("jobs.file");
      expect(args).toEqual({ jobId: "job", entryId: "entry", sha256, offset: expect.any(Number) });
      const piece = Buffer.from(bytes.subarray(args.offset, args.offset + 512 * 1024));
      if (bad && args.offset) piece[0] = 0;
      return { ok: true, result: { file: { offset: args.offset, bytes: bytes.length, sha256, base64: piece.toString("base64") } } };
    } } as unknown as MarketHost, () => true);
    const save = () => handlers.get("agenc:market:file:save")!(shellEvent(), "job", sha256, { entryId: "entry", bytes: bytes.length, kind: "zip" });
    expect(await save()).toMatchObject({ ok: false });
    expect(dialog.showSaveDialog).not.toHaveBeenCalled();
    bad = false;
    expect(await save()).toEqual({ ok: true, path: target });
    expect(vi.mocked(dialog.showSaveDialog).mock.calls[0]!.at(-1)).toMatchObject({ defaultPath: "delivery.zip" });
    expect(mark).toHaveBeenCalledOnce();
    expect((await readFile(target)).equals(bytes)).toBe(true);
  } finally { await rm(folder, { recursive: true, force: true }); }
});
