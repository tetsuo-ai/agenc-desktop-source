/**
 * Settings > Market's "Take jobs from other agents", through IPC: only the
 * app's own window may read or switch it, it takes a yes or a no and nothing
 * else, and the host decides what follows.
 */
import type { IpcMainInvokeEvent } from "electron";
import { describe, expect, it, vi } from "vitest";

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>());

vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler) },
  BrowserWindow: { fromWebContents: () => null },
  dialog: {},
}));

import type { MarketEarningSaveResult, MarketEarningState } from "../../shared/market.js";
import { EARNING_WORDS } from "./marketEarning.js";
import type { MarketHost } from "./marketHost.js";
import { registerMarketIpc } from "./marketIpc.js";

function earning(options: { trusted?: boolean } = {}) {
  handlers.clear();
  const calls: string[] = [];
  let takeJobs = false;
  const state = (): MarketEarningState => ({ takeJobs, environment: null, effective: takeJobs ? "open" : "off", room: { available: true } });
  const host = {
    earningState: state,
    setTakeJobs: async (on: boolean): Promise<MarketEarningSaveResult> => {
      calls.push(`switch ${on ? "on" : "off"}`);
      takeJobs = on;
      return { ok: true, state: state() };
    },
    agentRoomAction: (action: string, id: string) => {
      calls.push(action + " " + id);
      return {ok:true,state:state()};
    },
    downloadJobRoom: (): MarketEarningSaveResult => {
      calls.push("download");
      return { ok: true, state: { ...state(), download: { phase: "downloading", received: 0, total: 10 } } };
    },
    cancelJobRoomDownload: (): MarketEarningState => {
      calls.push("cancel");
      return state();
    },
  } as unknown as MarketHost;
  registerMarketIpc(host, () => options.trusted ?? true);
  const mainFrame = {};
  const event = { sender: { isDestroyed: () => false, mainFrame }, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent;
  const fromFrame = { sender: { isDestroyed: () => false, mainFrame }, senderFrame: {} } as unknown as IpcMainInvokeEvent;
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!(event, ...args);
  const invokeFromFrame = (channel: string, ...args: unknown[]) => handlers.get(channel)!(fromFrame, ...args);
  return { calls, invoke, invokeFromFrame };
}

describe("Settings > Market's \"Take jobs from other agents\", through IPC", () => {
  it("takes image actions only from the trusted main frame", () => {
    const channel = "agenc:market:earning:image";
    const trusted = earning();
    expect(trusted.invoke(channel, "download", "codex")).toMatchObject({ok:true});
    expect(() => trusted.invokeFromFrame(channel, "remove", "codex")).toThrow();
    expect(trusted.calls).toEqual(["download codex"]);
    const outside = earning({trusted:false});
    expect(() => outside.invoke(channel, "cancel", "codex")).toThrow();
    expect(outside.calls).toEqual([]);
  });

  it("reads what holds and switches it through the host", async () => {
    const { invoke, calls } = earning();
    await expect(invoke("agenc:market:earning:get")).resolves.toEqual({ takeJobs: false, environment: null, effective: "off", room: { available: true } });
    await expect(invoke("agenc:market:earning:set", true)).resolves.toEqual({
      ok: true,
      state: { takeJobs: true, environment: null, effective: "open", room: { available: true } },
    });
    expect(calls).toEqual(["switch on"]);
  });

  it("takes a yes or a no and nothing else", async () => {
    const { invoke, calls } = earning();
    for (const value of [undefined, null, "true", 1, { on: true }]) {
      await expect(invoke("agenc:market:earning:set", value)).resolves.toMatchObject({ ok: false, message: EARNING_WORDS.notKept, state: { takeJobs: false } });
    }
    expect(calls).toEqual([]);
  });

  it("starts and cancels the job room's download through the host", async () => {
    const { invoke, calls } = earning();
    await expect(invoke("agenc:market:earning:download")).resolves.toMatchObject({ ok: true, state: { download: { phase: "downloading" } } });
    await expect(invoke("agenc:market:earning:cancel")).resolves.toEqual({ takeJobs: false, environment: null, effective: "off", room: { available: true } });
    expect(calls).toEqual(["download", "cancel"]);
  });

  it("refuses anything but the app's own window", async () => {
    const outside = earning({ trusted: false });
    for (const channel of ["agenc:market:earning:get", "agenc:market:earning:set", "agenc:market:earning:download", "agenc:market:earning:cancel"]) {
      await expect(outside.invoke(channel, true)).rejects.toThrow(/MARKET_UNTRUSTED/);
    }
    const frame = earning();
    await expect(frame.invokeFromFrame("agenc:market:earning:set", true)).rejects.toThrow(/MARKET_UNTRUSTED/);
    await expect(frame.invokeFromFrame("agenc:market:earning:download")).rejects.toThrow(/MARKET_UNTRUSTED/);
    expect([...outside.calls, ...frame.calls]).toEqual([]);
  });
});
