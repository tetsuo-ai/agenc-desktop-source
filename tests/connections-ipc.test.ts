import { afterEach, describe, expect, it, vi } from "vitest";
import { tmpdir } from "node:os";
import type { DaemonBridge } from "../src/main/daemon.js";
const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(), quits: [] as (() => void)[],
  ssh: vi.fn(), powerStart: vi.fn(() => 1), powerStop: vi.fn(),
}));
vi.mock("electron", () => ({
  app: { getPath: () => "/fixture", once: (_event: string, cb: () => void) => mocks.quits.push(cb) },
  ipcMain: { handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) => mocks.handlers.set(name, handler) },
  powerSaveBlocker: { start: mocks.powerStart, stop: mocks.powerStop, isStarted: () => true },
}));
vi.mock("../src/main/ssh/ipc.js", () => ({ registerSshIpc: () => ({ close: mocks.ssh }) }));
import { registerConnectionsIpc } from "../src/main/connectionsIpc.js";
const status = { enabled: false, state: "stopped", pairing: null };
afterEach(() => { for (const quit of mocks.quits.splice(0)) quit(); mocks.handlers.clear(); vi.useRealTimers(); vi.clearAllMocks(); });

function fixture() {
  const methods = Object.fromEntries(["telegramCapabilities", "telegramStatus", "telegramConfigure", "telegramStart", "telegramStop", "telegramRevoke",
    "telegramAgentsList", "telegramAgentsCreate", "telegramAgentsUpdate", "telegramAgentsStart", "telegramAgentsStop", "telegramAgentsRemove", "telegramAgentsPairBegin", "telegramAgentsPairConfirm", "telegramAgentsPairCancel"].map(name => [name, vi.fn(async (): Promise<unknown> => status)]));
  registerConnectionsIpc(methods as unknown as DaemonBridge, event => (event as unknown as { trusted: boolean }).trusted === true);
  const call = (name: string, input?: unknown, trusted = true) => Promise.resolve().then(() => mocks.handlers.get(`agenc:${name}`)!({ trusted }, input));
  return { methods, call };
}
describe("native connections IPC", () => {
  it("denies browser/child-frame callers before reaching Core or credentials", async () => {
    const f = fixture();
    for (const name of [...Object.keys(f.methods), "setConnectionPower"]) {
      await expect(f.call(name, {}, false)).rejects.toThrow("Untrusted connection");
    }
    for (const method of Object.values(f.methods)) expect(method).not.toHaveBeenCalled();
  });
  it("offers no phone or browser pairing channel", () => {
    fixture();
    expect([...mocks.handlers.keys()].filter(channel => channel.startsWith("agenc:remote"))).toEqual([]);
  });
  it("validates owner-bot authority before IPC mutations", async () => {
    const f = fixture();
    await expect(f.call("telegramConfigure", { token: "123:abcdefghijklmnop", ownerUserId: "123", ownerChatId: "999", workspacePath: tmpdir() })).rejects.toThrow();
    expect(f.methods.telegramConfigure).not.toHaveBeenCalled();
    const request = { token: "123:abcdefghijklmnop", ownerUserId: "123", workspacePath: tmpdir() };
    await f.call("telegramConfigure", request); expect(f.methods.telegramConfigure).toHaveBeenCalledWith(request);
  });
  it("keeps a Telegram-only host awake only with opt-in and explicit active bot state", async () => {
    const f = fixture(); f.methods.telegramStart!.mockResolvedValue({ ...status, enabled: true });
    await f.call("telegramStart"); expect(mocks.powerStart).not.toHaveBeenCalled();
    await f.call("setConnectionPower", true);
    expect(mocks.powerStart).toHaveBeenCalledExactlyOnceWith("prevent-app-suspension");
    expect(await f.call("connectionPower")).toMatchObject({ keepAwake: true, active: true });
    await f.call("telegramStop"); expect(mocks.powerStop).toHaveBeenCalledExactlyOnceWith(1);
    expect(await f.call("connectionPower")).toMatchObject({ keepAwake: true, active: false });
    await f.call("telegramStart"); await f.call("telegramRevoke");
    expect(mocks.powerStart).toHaveBeenCalledTimes(2); expect(mocks.powerStop).toHaveBeenCalledTimes(2);
  });
  it.each(["telegramStop", "telegramRevoke"])("ignores a late Telegram status after %s", async stop => {
    const f = fixture(); await f.call("setConnectionPower", true);
    let resolve!: (value: typeof status) => void;
    f.methods.telegramStatus!.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const pending = f.call("telegramStatus"); await Promise.resolve();
    await f.call(stop); resolve({ ...status, enabled: true }); await pending;
    expect(mocks.powerStart).not.toHaveBeenCalled();
  });
  it.each(["telegram"])("ignores superseded %s starts and statuses begun during stop", async source => {
    const f = fixture(); await f.call("setConnectionPower", true);
    let finishStart!: (value: typeof status) => void;
    f.methods[`${source}Start`]!.mockImplementationOnce(() => new Promise(done => { finishStart = done; }));
    const start = f.call(`${source}Start`); await Promise.resolve();
    let finishStop!: (value: typeof status) => void;
    f.methods[`${source}Stop`]!.mockImplementationOnce(() => new Promise(done => { finishStop = done; }));
    const stop = f.call(`${source}Stop`); await Promise.resolve();
    let finishStatus!: (value: typeof status) => void;
    f.methods[`${source}Status`]!.mockImplementationOnce(() => new Promise(done => { finishStatus = done; }));
    const read = f.call(`${source}Status`); await Promise.resolve();
    finishStop(status); await stop;
    finishStart({ ...status, enabled: true }); await start;
    finishStatus({ ...status, enabled: true }); await read;
    expect(mocks.powerStart).not.toHaveBeenCalled();
  });
  it("polls Telegram every eight seconds only while opted in, with one flight at a time", async () => {
    vi.useFakeTimers(); const f = fixture();
    await vi.advanceTimersByTimeAsync(16_000);
    expect(f.methods.telegramStatus).not.toHaveBeenCalled();
    let finishTelegram!: (value: typeof status) => void;
    f.methods.telegramStatus!.mockImplementationOnce(() => new Promise(done => { finishTelegram = done; }));
    await f.call("setConnectionPower", true); await vi.advanceTimersByTimeAsync(8_000);
    expect(f.methods.telegramStatus).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(16_000);
    expect(f.methods.telegramStatus).toHaveBeenCalledTimes(1);
    finishTelegram({ ...status, enabled: true }); await vi.advanceTimersByTimeAsync(0);
    expect(mocks.powerStart).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(f.methods.telegramStatus).toHaveBeenCalledTimes(2);
    expect(mocks.powerStop).toHaveBeenCalledTimes(1);
    await f.call("setConnectionPower", false); await vi.advanceTimersByTimeAsync(16_000);
    expect(f.methods.telegramStatus).toHaveBeenCalledTimes(2);
  });
  it("never restores the sleep blocker after app shutdown", async () => {
    const f = fixture(); await f.call("setConnectionPower", true);
    let finishTelegram!: (value: typeof status) => void;
    f.methods.telegramStart!.mockImplementationOnce(() => new Promise(done => { finishTelegram = done; }));
    const telegram = f.call("telegramStart"); await Promise.resolve();
    for (const quit of mocks.quits.splice(0)) quit();
    finishTelegram({ ...status, enabled: true }); await telegram;
    expect(mocks.powerStart).not.toHaveBeenCalled();
  });
  it("requires an actual boolean for the cross-platform power control", async () => {
    const f = fixture();
    await expect(f.call("setConnectionPower", "true")).rejects.toThrow("on or off");
    expect(mocks.powerStart).not.toHaveBeenCalled();
  });
  it("keeps other Telegram agents active when one agent is stopped or removed", async () => {
    const f = fixture(); await f.call("setConnectionPower", true);
    f.methods.telegramAgentsStart!.mockResolvedValueOnce({ ...status, agentId: "a", enabled: true }).mockResolvedValueOnce({ ...status, agentId: "b", enabled: true });
    await f.call("telegramAgentsStart", { agentId: "a" }); await f.call("telegramAgentsStart", { agentId: "b" });
    f.methods.telegramAgentsStop!.mockResolvedValue({ ...status, agentId: "a" });
    await f.call("telegramAgentsStop", { agentId: "a" });
    expect(await f.call("connectionPower")).toMatchObject({ active: true });
    expect(mocks.powerStop).not.toHaveBeenCalled();
    f.methods.telegramAgentsRemove!.mockResolvedValue({ agentId: "b", removed: true });
    await f.call("telegramAgentsRemove", { agentId: "b" });
    expect(await f.call("connectionPower")).toMatchObject({ active: false });
    expect(f.methods.telegramStop).not.toHaveBeenCalled();
  });
  it("does not let a stale multi-agent list erase a newly started agent", async () => {
    const f = fixture(); await f.call("setConnectionPower", true);
    let finish!: (value: unknown) => void;
    f.methods.telegramAgentsList!.mockImplementationOnce(() => new Promise(done => { finish = done; }));
    const reading = f.call("telegramAgentsList"); await Promise.resolve();
    f.methods.telegramAgentsStart!.mockResolvedValue({ ...status, agentId: "a", enabled: true });
    await f.call("telegramAgentsStart", { agentId: "a" });
    finish({ agents: [] }); await reading;
    expect(await f.call("connectionPower")).toMatchObject({ active: true });
  });
  it("fences late agent starts after stop without affecting another agent", async () => {
    const f = fixture(); await f.call("setConnectionPower", true);
    let finish!: (value: unknown) => void;
    f.methods.telegramAgentsStart!.mockImplementationOnce(() => new Promise(done => { finish = done; }));
    const starting = f.call("telegramAgentsStart", { agentId: "a" }); await Promise.resolve();
    f.methods.telegramAgentsStop!.mockResolvedValue({ ...status, agentId: "a" });
    await f.call("telegramAgentsStop", { agentId: "a" });
    finish({ ...status, agentId: "a", enabled: true }); await starting;
    expect(mocks.powerStart).not.toHaveBeenCalled();
  });
  it("keeps pending account-link polling awake and releases it on cancellation", async () => {
    const f = fixture(); await f.call("setConnectionPower", true);
    f.methods.telegramAgentsPairBegin!.mockResolvedValue({ agentId: "a", challengeId: "c", url: "https://t.me/fixture?start=abcdefghijklmnop", expiresAt: "2026-09-06T22:00:00.000Z" });
    await f.call("telegramAgentsPairBegin", { agentId: "a" });
    expect(await f.call("connectionPower")).toMatchObject({ active: true });
    f.methods.telegramAgentsPairCancel!.mockResolvedValue({ ...status, agentId: "a" });
    await f.call("telegramAgentsPairCancel", { agentId: "a", challengeId: "c" });
    expect(await f.call("connectionPower")).toMatchObject({ active: false });
  });
  it("rejects foreign owner/permission fields before multi-agent mutations", async () => {
    const f = fixture();
    await expect(f.call("telegramAgentsCreate", { name: "Agent", token: "123:abcdefghijklmnop", workspacePath: tmpdir(), ownerUserId: "123" })).rejects.toThrow();
    await expect(f.call("telegramAgentsStart", { agentId: "a", permissionMode: "bypassPermissions" })).rejects.toThrow();
    await expect(f.call("telegramAgentsPairConfirm", { agentId: "a", challengeId: "c", ownerUserId: "123" })).rejects.toThrow();
    expect(f.methods.telegramAgentsCreate).not.toHaveBeenCalled(); expect(f.methods.telegramAgentsStart).not.toHaveBeenCalled(); expect(f.methods.telegramAgentsPairConfirm).not.toHaveBeenCalled();
  });
});
