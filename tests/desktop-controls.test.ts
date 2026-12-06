import { describe, expect, it, vi } from "vitest";
import { executeDesktopUiCommand, type DesktopUiPorts } from "../src/renderer/src/desktopControl.js";
import type { AppSettings } from "../src/renderer/src/settings.js";
import { DesktopToolBindings } from "../src/main/desktopToolBinding.js";

function fixture(): DesktopUiPorts {
  return { settings: { appTheme: "dark", glassTheme: true, palette: "forest", uiFontSize: 13, codeFontSize: 12, codeWrap: true,
    codeLineNumbers: false, notifications: true, quickStart: true, goalMaxCostUsd: 20, goalMaxHours: 3,
    defaultCwd: "/project", defaultProjectMode: "project", defaultProvider: "grok", defaultModel: "grok-4.6", defaultPermissionMode: "plan" } as AppSettings,
    sessions: [{ sessionId: "one", cwd: "/project", objective: "Original" }], meta: { one: { title: "Mine" } }, activeSessionId: "one",
    projects: ["/project", "/second"], changeSettings: vi.fn(), changeSession: vi.fn(), openSession: vi.fn(), openSettings: vi.fn(), openRoutines: vi.fn(), selectProject: vi.fn() };
}

describe("Desktop controls use explicit UI mutations", () => {
  it("opens the app's Routines without creating or changing anything", () => {
    const ports = fixture();
    expect(executeDesktopUiCommand({ action: "routines.open" }, ports)).toEqual({ opened: "routines" });
    expect(ports.openRoutines).toHaveBeenCalledOnce();
    expect(ports.changeSettings).not.toHaveBeenCalled();
    expect(ports.changeSession).not.toHaveBeenCalled();
  });
  it("reports only supported settings, local sessions and projects", () => {
    const value = executeDesktopUiCommand({ action: "state" }, fixture()) as { settings: object; sessions: object[] };
    expect(value.settings).toMatchObject({ uiFontSize: 13, palette: "forest" });
    expect(value.settings).not.toHaveProperty("defaultPermissionMode");
    expect(value.sessions).toHaveLength(1);
  });
  it("patches appearance without losing model, permission or other settings", () => {
    const ports = fixture(); executeDesktopUiCommand({ action: "settings.update", patch: { uiFontSize: 18, palette: "mono" } }, ports);
    expect(ports.changeSettings).toHaveBeenCalledWith({ ...ports.settings, uiFontSize: 18, palette: "mono" });
  });
  it("opens Settings > Market, which the agent may show and which changes nothing by itself", async () => {
    const { desktopUiCommandSchema } = await import("../src/shared/desktopControl.js");
    expect(desktopUiCommandSchema.safeParse({ action: "settings.open", section: "market" }).success).toBe(true);
    expect(desktopUiCommandSchema.safeParse({ action: "settings.open", section: "wallet" }).success).toBe(false);
    const ports = fixture();
    expect(executeDesktopUiCommand({ action: "settings.open", section: "market" }, ports)).toEqual({ opened: "market" });
    expect(ports.openSettings).toHaveBeenCalledExactlyOnceWith("market");
    expect(ports.changeSettings).not.toHaveBeenCalled();
    expect(ports.changeSession).not.toHaveBeenCalled();
  });
  it("opens Whisper settings without changing settings, sessions or project selection", () => {
    const ports = fixture();
    expect(executeDesktopUiCommand({ action: "settings.open", section: "whisper" }, ports)).toEqual({ opened: "whisper" });
    expect(ports.openSettings).toHaveBeenCalledExactlyOnceWith("whisper");
    expect(ports.changeSettings).not.toHaveBeenCalled();
    expect(ports.changeSession).not.toHaveBeenCalled();
    expect(ports.openSession).not.toHaveBeenCalled();
    expect(ports.selectProject).not.toHaveBeenCalled();
  });
  it.each([
    { action: "settings.update", patch: { whisper: { enabled: true } } },
    { action: "settings.update", patch: { whisperModel: "small" } },
    { action: "settings.open", section: "whisper", enabled: true },
    { action: "whisper.start" }, { action: "whisper.install", model: "small" },
  ])("never turns the open-only Whisper section into microphone or install authority: %j", command => {
    const ports = fixture();
    expect(() => executeDesktopUiCommand(command, ports)).toThrow();
    expect(ports.openSettings).not.toHaveBeenCalled();
    expect(ports.changeSettings).not.toHaveBeenCalled();
  });
  it("reads existing finite out-of-range values without treating them as a submitted patch", () => {
    const ports = fixture();
    ports.settings = { ...ports.settings, goalMaxHours: 25, goalMaxCostUsd: 1200, uiFontSize: 13.5 };
    expect(executeDesktopUiCommand({ action: "state" }, ports)).toMatchObject({
      settings: { goalMaxHours: 25, goalMaxCostUsd: 1200, uiFontSize: 13.5 },
    });
    expect(ports.changeSettings).not.toHaveBeenCalled();
  });
  it("returns the successful mutation receipt even when an unrelated old value is out of range", () => {
    const ports = fixture();
    ports.settings = { ...ports.settings, goalMaxHours: 25 };
    ports.changeSettings = vi.fn(() => true);
    expect(executeDesktopUiCommand({ action: "settings.update", patch: { appTheme: "light" } }, ports))
      .toMatchObject({ settings: { appTheme: "light", goalMaxHours: 25 }, persistence: "saved" });
    expect(ports.changeSettings).toHaveBeenCalledExactlyOnceWith({ ...ports.settings, appTheme: "light" });
    // The same old value is still forbidden when supplied as a NEW command.
    expect(() => executeDesktopUiCommand({ action: "settings.update", patch: { goalMaxHours: 25 } }, ports)).toThrow();
    expect(ports.changeSettings).toHaveBeenCalledOnce();
  });
  it("snapshots only allowlisted scalar settings and represents non-JSON values as unavailable", () => {
    const ports = fixture();
    ports.settings = { ...ports.settings, goalMaxHours: Number.POSITIVE_INFINITY, uiFontSize: Number.NaN,
      palette: { credential: "PRIVATE_TOKEN" }, apiKey: "PRIVATE_TOKEN" } as unknown as AppSettings;
    const result = executeDesktopUiCommand({ action: "state" }, ports);
    expect(result).toMatchObject({ settings: { goalMaxHours: null, uiFontSize: null, palette: null } });
    expect(JSON.stringify(result)).not.toContain("PRIVATE_TOKEN");
    expect(result).not.toHaveProperty("settings.apiKey");
    expect(result).not.toHaveProperty("settings.defaultPermissionMode");
  });
  it.each([{ uiFontSize: 100 }, { uiFontSize: 12.5 }, { palette: "red" }, { defaultPermissionMode: "bypassPermissions" }, { apiKey: "secret" }, { goalMaxCostUsd: -1 }, { notifications: "false" }])("rejects invalid or privileged settings before mutation: %j", patch => {
    const ports = fixture(); expect(() => executeDesktopUiCommand({ action: "settings.update", patch }, ports)).toThrow(); expect(ports.changeSettings).not.toHaveBeenCalled();
  });
  it("renames and archives through the canonical metadata callback", () => {
    const ports = fixture(); executeDesktopUiCommand({ action: "session.update", sessionId: "one", patch: { title: "New title", archived: true } }, ports);
    expect(ports.changeSession).toHaveBeenCalledWith("one", { title: "New title", archived: true });
    expect(ports.openSession).not.toHaveBeenCalled();
  });
  it("rejects another client's session and unsupported session changes", () => {
    const ports = fixture();
    expect(() => executeDesktopUiCommand({ action: "session.update", sessionId: "foreign", patch: { pinned: true } }, ports)).toThrow("not owned");
    expect(() => executeDesktopUiCommand({ action: "session.update", sessionId: "one", patch: { permissionMode: "bypassPermissions" } }, ports)).toThrow();
    expect(ports.changeSession).not.toHaveBeenCalled();
  });
  it("requires an archived session to be unarchived before opening", () => {
    const ports = fixture(); ports.meta = { one: { archived: true } };
    expect(() => executeDesktopUiCommand({ action: "session.open", sessionId: "one" }, ports)).toThrow("Unarchive");
    expect(ports.openSession).not.toHaveBeenCalled();
  });
  it("selects only known projects and does not change an existing session", () => {
    const ports = fixture(); expect(() => executeDesktopUiCommand({ action: "project.select", cwd: "/arbitrary" }, ports)).toThrow();
    executeDesktopUiCommand({ action: "project.select", cwd: "/second" }, ports);
    expect(ports.selectProject).toHaveBeenCalledWith("/second"); expect(ports.changeSession).not.toHaveBeenCalled();
  });
});

it("evicts completed and pruned routine attachments across 1,000 runs while retaining active bindings", async () => {
  const bindings = new DesktopToolBindings();
  bindings.setProvider(() => ({ name: "agenc-desktop-control" }));
  const attach = async (_config: unknown, liveId: string) => ({ success: true, sessionId: liveId, serverName: "agenc-desktop-control", toolCount: 1 });
  for (let n = 0; n < 1_000; n += 1) {
    const liveId = `live_${n}`;
    await bindings.attach(`conv_${n}`, liveId, "/project", config => attach(config, liveId), { routineId: "routine", runId: `run_${n}` });
    expect(bindings.releaseRoutineRuns("routine", [{ id: `run_${n}`, status: "completed" }])).toEqual([{ sessionId: `conv_${n}`, runId: `run_${n}` }]);
  }
  await bindings.attach("active", "live_active", "/project", config => attach(config, "live_active"), { routineId: "routine", runId: "active" });
  await bindings.attach("pruned", "live_pruned", "/project", config => attach(config, "live_pruned"), { routineId: "routine", runId: "pruned" });
  expect(bindings.releaseRoutineRuns("routine", [{ id: "active", status: "running" }])).toEqual([{ sessionId: "pruned", runId: "pruned" }]);
  expect(bindings.retainedCount).toBe(1);
  expect(bindings.routineBindingCount).toBe(1);
});

it("does not cache a scheduled attachment after a status read ends its run", async () => {
  const bindings = new DesktopToolBindings();
  bindings.setProvider(() => ({ name: "agenc-desktop-control" }));
  let acknowledge!: (value: unknown) => void;
  const pending = bindings.attach("conv", "live", "/project", () => new Promise(resolve => { acknowledge = resolve; }), { routineId: "routine", runId: "run" });
  await vi.waitFor(() => expect(acknowledge).toBeDefined());
  expect(bindings.releaseRoutineRuns("routine", [{ id: "run", status: "completed" }])).toEqual([{ sessionId: "conv", runId: "run" }]);
  acknowledge({ success: true, sessionId: "live", serverName: "agenc-desktop-control", toolCount: 1 });
  await expect(pending).rejects.toThrow("ended during setup");
  expect(bindings.retainedCount).toBe(0);
  expect(bindings.routineBindingCount).toBe(0);
});

it("does not apply an old status snapshot to a replacement binding with the same key", async () => {
  const bindings = new DesktopToolBindings();
  bindings.setProvider(() => ({ name: "agenc-desktop-control" }));
  const acknowledge = async () => ({ success: true, sessionId: "live", serverName: "agenc-desktop-control", toolCount: 1 });
  await bindings.attach("conv", "live", "/project", acknowledge, { routineId: "routine", runId: "run" });
  const candidates = bindings.captureRoutineBindings("routine");
  bindings.releaseRoutineRun("routine", "run", "conv");
  await bindings.attach("conv", "live", "/project", acknowledge, { routineId: "routine", runId: "run" });
  expect(bindings.releaseRoutineRuns("routine", [], candidates)).toEqual([]);
  expect(bindings.routineBindingCount).toBe(1);
});

it("evicts expired attachment cache entries even without a reuse attempt", async () => {
  vi.useFakeTimers();
  try {
    const bindings = new DesktopToolBindings();
    bindings.setProvider(() => ({ name: "agenc-desktop-control" }));
    await bindings.attach("chat", "live", "/project", async () => ({ success: true, sessionId: "live", serverName: "agenc-desktop-control", toolCount: 1 }));
    expect(bindings.retainedCount).toBe(1);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1_000);
    expect(bindings.retainedCount).toBe(0);
    bindings.reset();
  } finally { vi.useRealTimers(); }
});

describe("session tool attachment", () => {
  const ready = (sessionId = "live-one", serverName = "agenc-desktop-control") => ({ sessionId, serverName, success: true, toolCount: 33 });
  it("coalesces attachment, reattaches after reconnect and keeps secrets out of errors", async () => {
    const bindings = new DesktopToolBindings();
    bindings.setProvider(() => ({ name: "agenc-desktop-control", transport: "http", endpoint: "http://127.0.0.1:1234/mcp", headers: { Authorization: "Bearer SECRET" }, localOnly: true }));
    const attach = vi.fn(async () => ready());
    await Promise.all([bindings.attach("one", "live-one", "/project", attach), bindings.attach("one", "live-one", "/project", attach)]);
    expect(attach).toHaveBeenCalledTimes(1);
    await bindings.attach("one", "live-one", "/project", attach); expect(attach).toHaveBeenCalledTimes(1);
    bindings.reset(); await bindings.attach("one", "live-one", "/project", attach); expect(attach).toHaveBeenCalledTimes(2);
    bindings.reset(); await expect(bindings.attach("one", "live-one", "/project", async () => { throw new Error("headers Bearer SECRET"); })).rejects.toThrow("No message was sent");
    try { await bindings.attach("one", "live-one", "/project", async () => { throw new Error("SECRET"); }); } catch (error) { expect(String(error)).not.toContain("SECRET"); }
  });
  it("reissues once at the hourly boundary and caches from successful reattachment", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const hour = 60 * 60 * 1000, initial = Date.UTC(2026, 8, 9);
      vi.setSystemTime(initial);
      const bindings = new DesktopToolBindings();
      const issue = vi.fn(async () => ({ name: "agenc-desktop-control" }));
      bindings.setProvider(issue);
      const attach = vi.fn(async () => ready());
      await bindings.attach("one", "live-one", "/project", attach);
      vi.setSystemTime(initial + hour - 1);
      await bindings.attach("one", "live-one", "/project", attach);
      expect(issue).toHaveBeenCalledOnce(); expect(attach).toHaveBeenCalledOnce();

      let release!: (result: ReturnType<typeof ready>) => void;
      attach.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
      vi.setSystemTime(initial + hour);
      const first = bindings.attach("one", "live-one", "/project", attach);
      const second = bindings.attach("one", "live-one", "/project", attach);
      await vi.waitFor(() => expect(attach).toHaveBeenCalledTimes(2));
      expect(issue).toHaveBeenCalledTimes(2);
      // A slow acknowledgement must not consume the next cached hour.
      vi.setSystemTime(initial + hour + 15_000);
      release(ready()); await Promise.all([first, second]);
      vi.setSystemTime(initial + 2 * hour + 14_999);
      await bindings.attach("one", "live-one", "/project", attach);
      expect(issue).toHaveBeenCalledTimes(2); expect(attach).toHaveBeenCalledTimes(2);
      vi.setSystemTime(initial + 2 * hour + 15_000);
      await bindings.attach("one", "live-one", "/project", attach);
      expect(issue).toHaveBeenCalledTimes(3); expect(attach).toHaveBeenCalledTimes(3);
    } finally { vi.useRealTimers(); }
  });
  it("does not let a failed hourly refresh extend an expired attachment", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const initial = Date.UTC(2026, 8, 9);
      vi.setSystemTime(initial);
      const bindings = new DesktopToolBindings();
      const issue = vi.fn(async () => ({ name: "agenc-desktop-control" })); bindings.setProvider(issue);
      const attach = vi.fn(async () => ready());
      await bindings.attach("one", "live-one", "/project", attach);
      vi.setSystemTime(initial + 60 * 60 * 1000);
      attach.mockRejectedValueOnce(new Error("PRIVATE_REFRESH_TOKEN"));
      const failure = await bindings.attach("one", "live-one", "/project", attach).catch(error => error);
      expect(String(failure)).toContain("No message was sent");
      expect(String(failure)).not.toContain("PRIVATE_REFRESH_TOKEN");
      await bindings.attach("one", "live-one", "/project", attach);
      expect(issue).toHaveBeenCalledTimes(3); expect(attach).toHaveBeenCalledTimes(3);
      await bindings.attach("one", "live-one", "/project", attach);
      expect(issue).toHaveBeenCalledTimes(3); expect(attach).toHaveBeenCalledTimes(3);
    } finally { vi.useRealTimers(); }
  });
  it("never marks an old connection's in-flight attachment ready", async () => {
    const bindings = new DesktopToolBindings(); bindings.setProvider(() => ({ name: "private" }));
    let release!: (value: unknown) => void;
    const pending = bindings.attach("one", "live-one", "/project", () => new Promise<unknown>(resolve => { release = resolve; }));
    await vi.waitFor(() => expect(release).toBeDefined());
    bindings.reset(); release(ready("live-one", "private")); await expect(pending).rejects.toThrow("changed during setup");
    const fresh = vi.fn(async () => ready("live-one", "private")); await bindings.attach("one", "live-one", "/project", fresh); expect(fresh).toHaveBeenCalledOnce();
  });
  it("new live identity requires new attachment", async () => {
    const bindings = new DesktopToolBindings(); bindings.setProvider(() => ({ name: "private" })); const attach = vi.fn().mockResolvedValueOnce(ready("live-one", "private")).mockResolvedValueOnce(ready("live-two", "private"));
    await bindings.attach("one", "live-one", "/project", attach); await bindings.attach("one", "live-two", "/project", attach); expect(attach).toHaveBeenCalledTimes(2);
  });
  it.each([{}, { success: false, error: "Authorization Bearer SECRET" }, { success: true, sessionId: "foreign", serverName: "agenc-desktop-control", toolCount: 33 },
    { success: true, sessionId: "live-one", serverName: "wrong", toolCount: 33 }, { success: true, sessionId: "live-one", serverName: "agenc-desktop-control", toolCount: 0 }])("rejects unacknowledged or wrong attachment without caching it", async result => {
    const bindings = new DesktopToolBindings(); bindings.setProvider(() => ({ name: "agenc-desktop-control" }));
    await expect(bindings.attach("one", "live-one", "/project", async () => result)).rejects.toThrow("No message was sent");
    const retry = vi.fn(async () => ready()); await bindings.attach("one", "live-one", "/project", retry); expect(retry).toHaveBeenCalledOnce();
  });
  it("coalesces asynchronous credential issuance and waits before attaching", async () => {
    const bindings = new DesktopToolBindings();
    let release!: (config: { name: string }) => void;
    const issue = vi.fn(() => new Promise<{ name: string }>(resolve => { release = resolve; }));
    bindings.setProvider(issue);
    const attach = vi.fn(async () => ready());
    const first = bindings.attach("one", "live-one", "/project", attach);
    const second = bindings.attach("one", "live-one", "/project", attach);
    await vi.waitFor(() => expect(issue).toHaveBeenCalledOnce());
    expect(issue).toHaveBeenCalledWith("one", "/project");
    expect(attach).not.toHaveBeenCalled();
    release({ name: "agenc-desktop-control" });
    await Promise.all([first, second]);
    expect(attach).toHaveBeenCalledExactlyOnceWith({ name: "agenc-desktop-control" });
    await bindings.attach("one", "live-one", "/project", attach);
    expect(issue).toHaveBeenCalledOnce();
  });
  it("does not attach stale issued credentials after a provider reset", async () => {
    const bindings = new DesktopToolBindings();
    let release!: (config: { name: string }) => void;
    bindings.setProvider(() => new Promise<{ name: string }>(resolve => { release = resolve; }));
    const attach = vi.fn(async () => ready());
    const stale = bindings.attach("one", "live-one", "/project", attach);
    const staleResult = expect(stale).rejects.toThrow("No message was sent");
    await vi.waitFor(() => expect(release).toBeDefined());
    const freshIssue = vi.fn(async () => ({ name: "agenc-desktop-control" }));
    bindings.setProvider(freshIssue);
    release({ name: "stale" });
    await staleResult;
    expect(attach).not.toHaveBeenCalled();
    await bindings.attach("one", "live-one", "/project", attach);
    expect(freshIssue).toHaveBeenCalledOnce();
    expect(attach).toHaveBeenCalledExactlyOnceWith({ name: "agenc-desktop-control" });
  });
  it.each(["sync", "async"])("sanitizes %s signing failures and permits a fresh issuance retry", async mode => {
    const bindings = new DesktopToolBindings();
    const secret = "PRIVATE_SIGNING_TOKEN";
    const issue = vi.fn(() => {
      if (mode === "sync") throw new Error(`Cannot sign credential: ${secret}`);
      return Promise.reject(new Error(`Cannot sign credential: ${secret}`));
    });
    bindings.setProvider(issue);
    const attach = vi.fn(async () => ready());
    const error = await bindings.attach("one", "live-one", "/project", attach).catch(error => error);
    expect(String(error)).toContain("No message was sent");
    expect(String(error)).not.toContain(secret);
    expect(attach).not.toHaveBeenCalled();
    bindings.setProvider(async () => ({ name: "agenc-desktop-control" }));
    await bindings.attach("one", "live-one", "/project", attach);
    expect(attach).toHaveBeenCalledOnce();
  });
});
