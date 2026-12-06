/** The panel's door for a setup card: an agent for paid jobs is one of the list, and a refusal is an answer, not a crash. */
import type { IpcMainInvokeEvent } from "electron";
import { describe, expect, it, vi } from "vitest";

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>());
vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler) },
  BrowserWindow: { fromWebContents: () => null },
  dialog: {},
}));

import type { MarketHost } from "./marketHost.js";
import { registerMarketIpc } from "./marketIpc.js";

function door(request: (id: string, paid?: unknown) => Promise<unknown>) {
  handlers.clear();
  const host = { workerSetup: { request, pending: () => [], decide: async () => ({ approved: true }) } } as unknown as MarketHost;
  registerMarketIpc(host, () => true);
  const mainFrame = {};
  const event = { sender: { isDestroyed: () => false, mainFrame }, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent;
  return (params: unknown) => handlers.get("agenc:market:call")!(event, "work.setupRequest", params) as Promise<{ ok: boolean; error?: { message: string }; result?: unknown }>;
}

describe("work.setupRequest with an agent for paid jobs", () => {
  it("passes an agent of the list, and nothing else", async () => {
    const seen: unknown[] = [];
    const call = door(async (_id, paid) => { seen.push(paid); return { agentId: "a" }; });
    expect((await call({ agentId: "a", paidAgent: "claude-code" })).ok).toBe(true);
    expect((await call({ agentId: "a" })).ok).toBe(true);
    expect(seen).toEqual(["claude-code", undefined]);
    const refused = await call({ agentId: "a", paidAgent: "gemini-cli" });
    expect(refused).toMatchObject({ ok: false, error: { message: "Choose an agent for paid jobs from the list." } });
    expect(seen).toHaveLength(2);
  });
  it("a refusal of the setup is the answer, in Market's words", async () => {
    const call = door(async () => { throw new Error("This device only permits its own jobs."); });
    expect(await call({ agentId: "a", paidAgent: "grok" })).toMatchObject({ ok: false, error: { message: "This device only permits its own jobs." } });
  });
});
