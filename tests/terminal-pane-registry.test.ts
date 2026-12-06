import { describe, expect, it, vi } from "vitest";
vi.mock("@xterm/xterm", () => ({ Terminal: class {} }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class {} }));
import { TerminalOutputReplay, TerminalPaneRegistry } from "../src/renderer/src/components/TerminalPane.js";

type Api = ConstructorParameters<typeof TerminalPaneRegistry>[0];
type Info = Awaited<ReturnType<Api["terminalList"]>>[number];
const info = (id: string): Info => ({ id, windowId: 1, ownerSessionId: "session", cwd: "/project", state: "idle", cursor: 0 });
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function settle() { for (let i = 0; i < 5; i++) await Promise.resolve(); }
function fixture(initial: Info[] = []) {
  const entries = new Map(initial.map(entry => [entry.id, entry]));
  const opened = new Set<(value: Info) => void>();
  const closed = new Set<(value: { id: string }) => void>();
  const api = {
    terminalList: vi.fn(async () => [...entries.values()]),
    terminalStart: vi.fn(async (params: Parameters<Api["terminalStart"]>[0]): Promise<Awaited<ReturnType<Api["terminalStart"]>>> => {
      entries.set(params.id, info(params.id));
      return { ok: true };
    }),
    terminalKill: vi.fn(async (id: string) => { entries.delete(id); closed.forEach(fn => fn({ id })); }),
    onTerminalOpened: (fn: (value: Info) => void) => { opened.add(fn); return () => { opened.delete(fn); }; },
    onTerminalClosed: (fn: (value: { id: string }) => void) => { closed.add(fn); return () => { closed.delete(fn); }; },
  } satisfies Api;
  return { api, entries, opened, closed,
    open: (id: string) => { const entry = info(id); entries.set(id, entry); opened.forEach(fn => fn(entry)); },
    close: (id: string) => { entries.delete(id); closed.forEach(fn => fn({ id })); },
  };
}

describe("main-owned terminal tabs", () => {
  it("adopts the agent-created terminal that opened before mounting, without spawning", async () => {
    const f = fixture([info("agent-terminal")]);
    const registry = new TerminalPaneRegistry(f.api, "/source");
    const disconnect = registry.connect(() => {});
    await settle();
    expect(registry.snapshot.tabs).toEqual([{ id: "agent-terminal", ready: true }]);
    expect(registry.snapshot.active).toBe("agent-terminal");
    expect(f.api.terminalStart).not.toHaveBeenCalled();
    disconnect();
    expect(f.api.terminalKill).not.toHaveBeenCalled();
  });

  it("merges open events racing an empty list reply and does not invent another shell", async () => {
    const f = fixture();
    const list = deferred<Info[]>();
    f.api.terminalList.mockReturnValueOnce(list.promise);
    const registry = new TerminalPaneRegistry(f.api, undefined);
    registry.connect(() => {});
    f.open("agent-race");
    list.resolve([]);
    await settle();
    expect(registry.snapshot.tabs.map(tab => tab.id)).toEqual(["agent-race"]);
    expect(f.api.terminalStart).not.toHaveBeenCalled();
  });

  it("does not resurrect a terminal closed while listing, or spawn on its behalf", async () => {
    const f = fixture([info("closed")]);
    const list = deferred<Info[]>();
    f.api.terminalList.mockReturnValueOnce(list.promise);
    const registry = new TerminalPaneRegistry(f.api, undefined);
    registry.connect(() => {});
    f.close("closed");
    list.resolve([info("closed")]);
    await settle();
    expect(registry.snapshot.tabs).toEqual([]);
    expect(f.api.terminalStart).not.toHaveBeenCalled();
  });

  it("deduplicates listing/events and selects the newest agent tab", async () => {
    const f = fixture([info("one")]);
    const registry = new TerminalPaneRegistry(f.api, undefined);
    registry.connect(() => {});
    f.open("one");
    f.open("two");
    f.open("two");
    await settle();
    expect(registry.snapshot.tabs.map(tab => tab.id)).toEqual(["one", "two"]);
    expect(registry.snapshot.active).toBe("two");
    f.close("two");
    expect(registry.snapshot.active).toBe("one");
    expect(f.api.terminalKill).not.toHaveBeenCalled();
  });

  it("remounts a tab when an exited Run restarts under the same ID", async () => {
    const f = fixture([info("run-tab")]);
    const registry = new TerminalPaneRegistry(f.api, undefined);
    registry.connect(() => {});
    await settle();
    expect(registry.snapshot.tabs[0]?.revision).toBeUndefined();
    f.open("run-tab");
    expect(registry.snapshot.tabs[0]).toMatchObject({ id: "run-tab", revision: 1 });
    expect(registry.snapshot.tabs).toHaveLength(1);
  });

  it("selects a newly opened Run tab and keeps its command title", async () => {
    const f = fixture([info("ordinary")]);
    const registry = new TerminalPaneRegistry(f.api, undefined);
    registry.connect(() => {});
    await settle();
    const run = { ...info("run-tab"), title: "Run: npm run dev" };
    f.entries.set(run.id, run);
    f.opened.forEach(fn => fn(run));
    expect(registry.snapshot.active).toBe("run-tab");
    expect(registry.snapshot.tabs.at(-1)).toMatchObject({ id: "run-tab", title: "Run: npm run dev", ready: true });
  });

  it("creates one user shell after an empty listing even with StrictMode effect reconnect", async () => {
    const f = fixture();
    const registry = new TerminalPaneRegistry(f.api, "/user-project");
    registry.connect(() => {})();
    const disconnect = registry.connect(() => {});
    await settle();
    expect(f.api.terminalStart).toHaveBeenCalledTimes(1);
    expect(f.api.terminalStart).toHaveBeenCalledWith(expect.objectContaining({ cwd: "/user-project", cols: 100, rows: 28 }));
    expect(registry.snapshot.tabs[0]?.ready).toBe(true);
    disconnect();
    const remounted = new TerminalPaneRegistry(f.api, "/different-project");
    remounted.connect(() => {});
    await settle();
    expect(remounted.snapshot.tabs).toEqual(registry.snapshot.tabs);
    expect(f.api.terminalStart).toHaveBeenCalledTimes(1);
    expect(f.api.terminalKill).not.toHaveBeenCalled();
  });

  it("manual plus creates exactly one new shell in the current workspace and explicit close kills it", async () => {
    const f = fixture([info("agent")]);
    const registry = new TerminalPaneRegistry(f.api, "/initial");
    registry.connect(() => {});
    await settle();
    registry.create("/current");
    await settle();
    const id = registry.snapshot.active!;
    expect(id).not.toBe("agent");
    expect(f.api.terminalStart).toHaveBeenCalledTimes(1);
    expect(f.api.terminalStart).toHaveBeenCalledWith(expect.objectContaining({ id, cwd: "/current" }));
    await registry.close(id);
    expect(f.api.terminalKill).toHaveBeenCalledExactlyOnceWith(id);
    expect(registry.snapshot.tabs.map(tab => tab.id)).toEqual(["agent"]);
  });

  it("waits for a pending start before explicit close, without orphaning the shell", async () => {
    const f = fixture([info("agent")]);
    const start = deferred<Awaited<ReturnType<Api["terminalStart"]>>>();
    f.api.terminalStart.mockReturnValueOnce(start.promise);
    const registry = new TerminalPaneRegistry(f.api, undefined);
    registry.connect(() => {});
    await settle();
    registry.create(undefined);
    const id = registry.snapshot.active!;
    const closing = registry.close(id);
    expect(f.api.terminalKill).not.toHaveBeenCalled();
    start.resolve({ ok: true });
    await closing;
    expect(f.api.terminalKill).toHaveBeenCalledExactlyOnceWith(id);
    expect(registry.snapshot.tabs.map(tab => tab.id)).toEqual(["agent"]);
  });

  it("shows list/start/close failures honestly, without fallback spawning or automatic retry", async () => {
    const f = fixture();
    f.api.terminalList.mockRejectedValueOnce(new Error("List unavailable"));
    const registry = new TerminalPaneRegistry(f.api, undefined);
    registry.connect(() => {});
    await settle();
    expect(registry.snapshot.error).toContain("List unavailable");
    expect(f.api.terminalStart).not.toHaveBeenCalled();
    f.api.terminalStart.mockResolvedValueOnce({ ok: false, error: "Shell unavailable" });
    registry.create(undefined);
    await settle();
    const failedId = registry.snapshot.active!;
    expect(registry.snapshot.tabs[0]).toEqual({ id: failedId, ready: false, error: "Shell unavailable" });
    await registry.close(failedId);
    expect(f.api.terminalKill).not.toHaveBeenCalled();
    f.open("survives");
    f.api.terminalKill.mockRejectedValueOnce(new Error("Close refused"));
    await registry.close("survives");
    expect(registry.snapshot.tabs[0]?.id).toBe("survives");
    expect(registry.snapshot.error).toContain("Close refused");
  });

  it("does not reuse the old workspace when a manual tab explicitly has no cwd", async () => {
    const f = fixture([info("agent")]);
    const registry = new TerminalPaneRegistry(f.api, "/old-project");
    registry.connect(() => {});
    await settle();
    registry.create(undefined);
    await settle();
    expect(f.api.terminalStart.mock.calls[0]?.[0]).not.toHaveProperty("cwd");
  });
});

describe("terminal raw output replay", () => {
  it("replays ANSI intact and discards events already covered by the attach snapshot", () => {
    const write = vi.fn();
    const replay = new TerminalOutputReplay(write);
    const text = "\x1b[31mred\x1b[0m\r\n";
    replay.append({ data: text, cursor: text.length });
    replay.attach({ text, cursor: text.length });
    replay.append({ data: text, cursor: text.length });
    expect(write.mock.calls.map(([chunk]) => chunk).join("")).toBe(text);
  });
  it("trims overlap when live output outruns the attach reply, including UTF-16 characters", () => {
    const write = vi.fn();
    const replay = new TerminalOutputReplay(write);
    replay.append({ data: "A🌍BC", cursor: 5 });
    replay.attach({ text: "A🌍", cursor: 3 });
    replay.append({ data: "CD", cursor: 6 });
    expect(write.mock.calls.map(([chunk]) => chunk).join("")).toBe("A🌍BCD");
  });
  it("uses absolute cursors when the retained snapshot starts after truncated history", () => {
    const write = vi.fn();
    const replay = new TerminalOutputReplay(write);
    replay.append({ data: "old", cursor: 99 });
    replay.append({ data: "tail-new", cursor: 108 });
    replay.attach({ text: "tail", cursor: 104 });
    expect(write.mock.calls.map(([chunk]) => chunk).join("")).toBe("tail-new");
  });
  it("accepts later output once, ignores stale chunks and prevents repeat attachment", () => {
    const write = vi.fn();
    const replay = new TerminalOutputReplay(write);
    replay.attach({ text: "first", cursor: 5 });
    replay.append({ data: " next", cursor: 10 });
    replay.append({ data: "first", cursor: 5 });
    replay.attach({ text: "first next", cursor: 10 });
    replay.append({ data: " legacy" });
    expect(write.mock.calls.map(([chunk]) => chunk).join("")).toBe("first next legacy");
  });
});
