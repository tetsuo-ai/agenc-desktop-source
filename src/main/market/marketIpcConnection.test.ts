/**
 * Settings > Market's door to the person's own Solana connection: only the
 * app's own window may use it, only text goes in and only a host comes back,
 * and real money starts again only when the connection in use changed.
 */
import type { IpcMainInvokeEvent } from "electron";
import { describe, expect, it, vi } from "vitest";

const external = vi.hoisted(() => vi.fn(async (_url: string) => {}));
const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>());

vi.mock("electron", () => ({
  shell: { openExternal: external },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler) },
  BrowserWindow: { fromWebContents: () => null },
  dialog: {},
}));

import type { MarketConnectionSaveResult } from "../../shared/market.js";
import { CONNECTION_WORDS } from "./marketConnection.js";
import type { MarketHost } from "./marketHost.js";
import { registerMarketIpc } from "./marketIpc.js";

const KEY = "0c7f3a52-9d41-4e8b-a6f0-1b2c3d4e5f60";

function settings(options: {
  trusted?: boolean;
  focused?: boolean;
  saved?: string | null;
  environment?: string | null;
  refuse?: string;
  throws?: boolean;
} = {}) {
  handlers.clear();
  const calls: string[] = [];
  let saved = options.saved ?? null;
  const environment = options.environment ?? null;
  const host = {
    connectionState: () => ({ saved, environment }),
    saveConnection: async (input: string): Promise<MarketConnectionSaveResult> => {
      calls.push(`save ${input}`);
      if (options.throws) throw new Error(`could not keep ${input}`);
      if (options.refuse !== undefined) return { ok: false, message: options.refuse };
      saved = "mainnet.helius-rpc.com";
      return { ok: true, state: { saved, environment } };
    },
    removeConnection: async (): Promise<MarketConnectionSaveResult> => {
      calls.push("remove");
      if (options.throws) throw new Error("keychain locked");
      saved = null;
      return { ok: true, state: { saved, environment } };
    },
    connectionChanged: async () => {
      calls.push("start again");
    },
  } as unknown as MarketHost;
  registerMarketIpc(host, () => options.trusted ?? true);
  const mainFrame = {};
  const event = { sender: { isDestroyed: () => false, isFocused: () => options.focused ?? true, mainFrame }, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent;
  const fromFrame = { sender: { isDestroyed: () => false, isFocused: () => true, mainFrame }, senderFrame: {} } as unknown as IpcMainInvokeEvent;
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!(event, ...args);
  const invokeFromFrame = (channel: string, ...args: unknown[]) => handlers.get(channel)!(fromFrame, ...args);
  return { calls, invoke, invokeFromFrame };
}

describe("Settings > Market's own Solana connection, through IPC", () => {
  it("says where it comes from, by host only", async () => {
    const { invoke, calls } = settings({ saved: "mainnet.helius-rpc.com", environment: "rpc.example.com" });
    await expect(invoke("agenc:market:connection:get")).resolves.toEqual({ saved: "mainnet.helius-rpc.com", environment: "rpc.example.com" });
    expect(calls).toEqual([]);
  });

  it("keeps what the person pasted, then starts real money again with it", async () => {
    const { invoke, calls } = settings();
    await expect(invoke("agenc:market:connection:set", KEY)).resolves.toEqual({
      ok: true,
      state: { saved: "mainnet.helius-rpc.com", environment: null },
    });
    expect(calls).toEqual([`save ${KEY}`, "start again"]);
  });

  it("starts nothing again for a refusal, or while AGENC_MARKET_RPC_URL is the one in use", async () => {
    const refused = settings({ refuse: CONNECTION_WORDS.notMainnet });
    await expect(refused.invoke("agenc:market:connection:set", "https://api.devnet.solana.com")).resolves.toEqual({
      ok: false,
      message: CONNECTION_WORDS.notMainnet,
    });
    expect(refused.calls).toEqual(["save https://api.devnet.solana.com"]);
    const environment = settings({ environment: "rpc.example.com" });
    await expect(environment.invoke("agenc:market:connection:set", KEY)).resolves.toMatchObject({ ok: true });
    expect(environment.calls).toEqual([`save ${KEY}`]);
  });

  it("takes text only, and never hands back an error that could quote it", async () => {
    const { invoke, calls } = settings();
    for (const input of [undefined, null, 7, { url: KEY }]) {
      await expect(invoke("agenc:market:connection:set", input)).resolves.toEqual({ ok: false, message: CONNECTION_WORDS.notAnAddress });
    }
    expect(calls).toEqual([]);
    const failing = settings({ throws: true });
    const answer = await failing.invoke("agenc:market:connection:set", KEY);
    expect(answer).toEqual({ ok: false, message: CONNECTION_WORDS.notKept });
    expect(JSON.stringify(answer)).not.toContain(KEY);
    await expect(failing.invoke("agenc:market:connection:remove")).resolves.toEqual({ ok: false, message: CONNECTION_WORDS.notRemoved });
  });

  it("goes back to the public connection on Remove, and starts again only if one was kept", async () => {
    const kept = settings({ saved: "mainnet.helius-rpc.com" });
    await expect(kept.invoke("agenc:market:connection:remove")).resolves.toEqual({ ok: true, state: { saved: null, environment: null } });
    expect(kept.calls).toEqual(["remove", "start again"]);
    const none = settings();
    await expect(none.invoke("agenc:market:connection:remove")).resolves.toMatchObject({ ok: true });
    expect(none.calls).toEqual(["remove"]);
    const environment = settings({ saved: "mainnet.helius-rpc.com", environment: "rpc.example.com" });
    await environment.invoke("agenc:market:connection:remove");
    expect(environment.calls).toEqual(["remove"]);
  });

  it("refuses anything but the app's own window", async () => {
    const outside = settings({ trusted: false });
    for (const [channel, ...args] of [["agenc:market:connection:get"], ["agenc:market:connection:set", KEY], ["agenc:market:connection:remove"]] as const) {
      await expect(outside.invoke(channel, ...args)).rejects.toThrow(/MARKET_UNTRUSTED/);
    }
    expect(outside.calls).toEqual([]);
    const frame = settings();
    await expect(frame.invokeFromFrame("agenc:market:connection:set", KEY)).rejects.toThrow(/MARKET_UNTRUSTED/);
    expect(frame.calls).toEqual([]);
  });
});

it("only lets the Market panel draft reports with a public address and fixed subject", async () => {
  const channel = "agenc:market:report", address = "A".repeat(43);
  const { invoke, invokeFromFrame } = settings();
  for (const [kind, path] of [["service","listings"],["job","tasks"]]) {
    await invoke(channel, kind, address);
    const url = new URL(external.mock.calls.at(-1)![0]);
    expect(url.protocol + url.pathname).toBe("mailto:legal@agenc.ag");
    expect([...url.searchParams]).toEqual([
      ["subject",`Report a ${kind}`],
      ["body",`https://agenc.ag/${path}/${address}\r\n\r\nWhat happened:\r\n`],
    ]);
  }
  await invoke(channel, "job", address + "?cc=someone");
  await invoke(channel, "message", address);
  await settings({focused:false}).invoke(channel, "service", address);
  await expect(async () => invokeFromFrame(channel, "job", address)).rejects.toThrow("MARKET_UNTRUSTED");
  await expect(async () => settings({trusted:false}).invoke(channel, "job", address)).rejects.toThrow("MARKET_UNTRUSTED");
  expect(external).toHaveBeenCalledTimes(2);
});
