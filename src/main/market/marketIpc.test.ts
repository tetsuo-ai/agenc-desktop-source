/**
 * What the Market panel may ask the wallet for, and only that. Revision 9 adds
 * one owner request, `jobs.dispute`: the person disputes a buyer's turn-down
 * of a delivery one of their agents made. It puts a bond at risk, so it must
 * pass the panel's door and never be within an agent connection's reach.
 */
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
  "agents.fund",
  "agents.reclaim",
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
  "jobs.rate",
  "activity.list",
  "earn.set",
  "earn.offer",
  "earn.quote",
  "earn.approveFunding",
  "approvals.page",
  "approvals.get",
  "approvals.outcome",
  "approvals.refresh",
  "wallet.quoteHire",
  "wallet.quotePost",
  "jobs.contestPage", "jobs.contestReceipts", "jobs.contestQuote",
  "jobs.quoteContest",
  "jobs.decideContest",
  "wallet.withdraw",
  "wallet.transferQuote", "wallet.confirmTransfer", "wallet.operationOutcome", "wallet.moneyHistory",
  "jobs.ratingQuote", "jobs.publishReview", "jobs.contestStake", "jobs.retireRegistration", "earn.operation",
  "jobs.inbox", "jobs.dismiss", "jobs.unreadableSetting", "work.inspect", "work.correct", "work.quoteManual",
  "business.status", "listings.inquiries", "listings.message", "jobs.stageInputs", "jobs.readDeliveryChunk", "jobs.exchange",
  "child.policy", "child.timeline", "child.decide",
  "wallet.pendingTransfers", "jobs.contestRegistrations", "listings.preferences", "child.refresh", "child.authorizeShare",
  "connections.invite", "connections.list", "connections.revoke", "connections.handoff",
];

function panel(trusted = true, showSubmits?: (ids: string[]) => void) {
  handlers.clear();
  const calls: Array<[string, unknown]> = [];
  const host = {
    call: async (method: string, params: unknown) => {
      calls.push([method, params]);
      return { ok: true, result: { job: { id: "earn_agent_1_Task" } } };
    },
  } as unknown as MarketHost;
  registerMarketIpc(host, () => trusted, showSubmits);
  const mainFrame = {};
  const event = { sender: { isDestroyed: () => false, mainFrame }, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent;
  const call = handlers.get("agenc:market:call")!;
  return { calls, event, ask: (method: unknown, params?: unknown) => call(event, method, params) };
}

describe("the Market panel's requests", () => {
  it("only reports visible Submit ids from the trusted window, without calling the wallet", async () => {
    const show = vi.fn();
    await expect(panel(false, show).ask("work.visibleSubmits", ["work_1"])).rejects.toThrow("MARKET_UNTRUSTED");
    const { ask, calls } = panel(true, show);
    expect(await ask("work.visibleSubmits", [{ id: "work_1", approve: true }])).toMatchObject({ ok: false });
    expect(show).not.toHaveBeenCalled();
    expect(await ask("work.visibleSubmits", ["work_1"])).toMatchObject({ ok: true });
    expect(show).toHaveBeenCalledWith(["work_1"]);
    expect(calls).toEqual([]);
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

  it("are exactly the owner requests the panel makes, the provider's dispute included", () => {
    expect([...PANEL_METHODS].sort()).toEqual([...EXPECTED].sort());
  });

  it("keep the dispute out of every agent connection, so no chat or outside agent can post a bond", () => {
    expect(AGENT_METHODS).not.toContain("jobs.dispute");
    expect(PANEL_METHODS.has("jobs.dispute")).toBe(true);
  });

  it("let a chat browse and ask while only the person can choose a mode or approve an action", () => {
    for (const method of ["work.list", "work.quote"] as const) expect(AGENT_METHODS).toContain(method);
    for (const method of ["work.choose", "work.pending", "work.decide"] as const) {
      expect(PANEL_METHODS.has(method)).toBe(true);
      expect(AGENT_METHODS).not.toContain(method);
    }
  });

  it("keep moving money for earning in the person's hands: quote and approval are owner requests, a whole delivery an agent may read", () => {
    for (const method of ["earn.quote", "earn.approveFunding"] as const) {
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
