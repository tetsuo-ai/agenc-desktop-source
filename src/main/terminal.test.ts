import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import type { IPty } from "node-pty";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createDesktopToolServer } from "./desktopTools.js";
import type { BrowserPane } from "./browserPane.js";
import type { DesktopControl } from "./desktopControl.js";

const native = vi.hoisted(() => ({ send: vi.fn(), handlers: new Map<string, (...args: any[]) => any>(), window: null as any, shell: "/bin/zsh",
  env: null as NodeJS.ProcessEnv | null }));
vi.mock("electron", () => ({ BrowserWindow: {
  fromId: () => native.window,
  fromWebContents: (sender: unknown) => sender === native.window.webContents ? native.window : null,
}, ipcMain: { handle: (name: string, handler: (...args: any[]) => any) => native.handlers.set(name, handler) } }));
vi.mock("./daemon.js", () => ({ spawnPathEnv: () => native.env ?? { SHELL: native.shell, PATH: "/usr/bin:/bin" } }));
import { TerminalHost, registerTerminalIpc, type DesktopSurfaceOwner } from "./terminal.js";
import { runTabTitle } from "../shared/runCommand.js";
import { TerminalPreDispatchError } from "./terminalError.js";

const owner: DesktopSurfaceOwner = { sessionId: "session-a", windowId: 1, cwd: "/work/a" };
const other: DesktopSurfaceOwner = { sessionId: "session-b", windowId: 1, cwd: "/work/b" };
// The shell and arguments start as they are here. How Linux starts them without
// the app's descriptors is the "starts its shell" test below, and with real
// terminals tests/linux-child-descriptors.test.ts.
const startDirectly = (command: string, args: readonly string[]) => ({ command, args: [...args] });
function fixture(platform: NodeJS.Platform = "linux", shellExists: (path: string) => boolean = () => true,
  startProcess: NonNullable<ConstructorParameters<typeof TerminalHost>[0]>["startProcess"] = startDirectly) {
  const children: { write: ReturnType<typeof vi.fn>; resize: ReturnType<typeof vi.fn>; kill: ReturnType<typeof vi.fn>; data: (data: string) => void; exit: (code: number) => void }[] = [];
  const spawn = vi.fn((_file: string, _args: string[], _options: unknown) => {
    const child = { write: vi.fn(), resize: vi.fn(), kill: vi.fn(), data: (_data: string) => {}, exit: (_code: number) => {} };
    children.push(child);
    return { ...child, onData: (callback: (data: string) => void) => { child.data = callback; return { dispose() {} }; },
      onExit: (callback: (event: { exitCode: number }) => void) => { child.exit = code => callback({ exitCode: code }); return { dispose() {} }; } } as unknown as IPty;
  });
  const host = new TerminalHost({ loadPty: () => ({ spawn }) as unknown as typeof import("node-pty"), platform, shellExists, startProcess });
  return { host, children, spawn };
}
function marker(command: string, status = 0): string {
  const id = /agenc;([a-f0-9-]+);/.exec(command)?.[1];
  expect(id).toBeTruthy();
  return `\x1b]777;agenc;${id};${status}\x07`;
}

beforeEach(() => {
  native.shell = "/bin/zsh";
  native.env = null;
  native.window = { id: 1, isDestroyed: () => false, webContents: { mainFrame: {}, send: native.send } };
  native.handlers.clear();
});
afterEach(() => { vi.useRealTimers(); });

describe("owned native terminals", () => {
  it("keeps Run PTY keyboard input out of actual MCP read and run results", async () => {
    const f = fixture();
    const run = f.host.runUserBlock(owner, "read -p 'Token: ' reply", "bash");
    const pty = f.children[0]!;
    registerTerminalIpc(f.host);
    const event = { sender: native.window.webContents, senderFrame: native.window.webContents.mainFrame };
    for (const data of ["h", "u", "n", "ter2\r"])
      native.handlers.get("agenc:terminalWrite")!(event, { id: run.terminalId, data });
    expect(pty.write.mock.calls.map(call => call[0]).join("")).toBe("hunter2\r");
    const terminal = {
      readOwned: f.host.readOwned.bind(f.host),
      redactionInputOwned: f.host.redactionInputOwned?.bind(f.host) ?? (() => []),
      // A tracked agent run cannot execute in a user's one-shot Run PTY.
      // Return that PTY's bytes here to exercise the terminal_run tool boundary.
      runOwned: async (_owner: unknown, id: string) => ({ ...f.host.readOwned(owner, id, { cursor: 0 }), operationId: "agent", timedOut: false }),
    };
    const server = createDesktopToolServer({} as BrowserPane, terminal as unknown as TerminalHost, {} as DesktopControl, owner);
    const client = new Client({ name: "typed-echo-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const call = async (name: "terminal_read" | "terminal_run", cursor?: number, terminalId = run.terminalId) => {
      const result = await client.callTool({ name, arguments: { terminalId,
        ...(cursor === undefined ? {} : { cursor }), ...(name === "terminal_run" ? { command: "print" } : {}) } });
      return JSON.parse((result.content as { type: string; text: string }[])[0]!.text) as { text: string; cursor: number };
    };
    try {
      await server.connect(serverTransport); await client.connect(clientTransport);
      pty.data("Token: hun");
      const first = await call("terminal_read", 0);
      expect(first.text).not.toContain("hun");
      pty.data("ter2\r\nOK\r\n");
      const second = await call("terminal_read", first.cursor);
      expect(second.text).not.toContain("ter2");
      expect(second.text).toContain("[redacted]");
      for (const name of ["terminal_read", "terminal_run"] as const) {
        const output = await call(name, 0);
        expect(output.text).not.toContain("hunter2");
        expect(output.text).toContain("OK");
      }
      expect(f.host.readUserBlock(owner, run.terminalId, run.operationId).text).toContain("hunter2");
      expect(f.host.attachForWindow(1, run.terminalId, 80, 24).text).toContain("hunter2");
      const hidden = f.host.runUserBlock(owner, "read -s reply; printf done", "bash");
      native.handlers.get("agenc:terminalWrite")!(event, { id: hidden.terminalId, data: "swordfish\r" });
      f.children[1]!.data("done swordfish\r\n");
      for (const name of ["terminal_read", "terminal_run"] as const) {
        const output = await call(name, 0, hidden.terminalId);
        expect(output.text).toContain("done");
        expect(output.text).not.toContain("swordfish");
      }
    } finally { await client.close(); await server.close(); }
  });

  it("runs each active block in its own process and reuses an exited block tab", () => {
    const f = fixture();
    native.send.mockClear();
    f.host.start(1, "shell", owner.cwd, 80, 24, owner);
    const first = f.host.runUserBlock(owner, "printf one\nprintf two");
    expect(f.host.listOwned(owner).map(tab => tab.id)).toContain(first.terminalId);
    const headerIndex = native.send.mock.calls.findIndex(([channel, payload]) => channel === "agenc:terminalData"
      && (payload as { id: string }).id === first.terminalId);
    expect(headerIndex).toBeGreaterThanOrEqual(0);
    expect(native.send.mock.invocationCallOrder[headerIndex]!).toBeLessThan(f.spawn.mock.invocationCallOrder[1]!);
    expect(f.spawn.mock.calls[1]?.slice(0, 2)).toEqual(["/bin/zsh", ["-l", "-i", "-c", "printf one\nprintf two"]]);
    expect(f.children[0]!.write).not.toHaveBeenCalled();
    expect(f.children[1]!.write).not.toHaveBeenCalled();
    const second = f.host.runUserBlock(owner, "printf one\nprintf two");
    expect(second.terminalId).not.toBe(first.terminalId);
    f.children[1]!.exit(7);
    const third = f.host.runUserBlock(owner, "printf one\nprintf two");
    expect(third.terminalId).toBe(first.terminalId);
    expect(f.children[1]!.write).not.toHaveBeenCalled();
    expect(f.host.listOwned(other)).toEqual([]);
  });

  it("ignores forged markers and stays running at an input prompt until process exit", () => {
    const f = fixture();
    const run = f.host.runUserBlock(owner, "read -s reply; false", "bash");
    const pty = f.children[0]!;
    pty.data("Password: ");
    pty.data(`\x1b]777;agenc;${run.operationId};0\x07`);
    expect(f.host.readUserBlock(owner, run.terminalId, run.operationId)).toMatchObject({ state: "running" });
    f.host.write(run.terminalId, "secret\r");
    expect(pty.write).toHaveBeenCalledWith("secret\r");
    expect(f.host.readUserBlock(owner, run.terminalId, run.operationId).state).toBe("running");
    pty.exit(37);
    expect(f.host.readUserBlock(owner, run.terminalId, run.operationId))
      .toMatchObject({ state: "exited", commandExitCode: 37 });
    expect(f.host.listOwned(owner).map(tab => tab.id)).toContain(run.terminalId);
    expect(() => f.host.write(run.terminalId, "late input")).toThrow("closed");
  });

  it("uses a POSIX login shell for generic fences, falls back for fish, and rejects missing zsh", () => {
    const f = fixture("linux", path => ["/bin/sh", "/bin/zsh", "/bin/bash", "/usr/bin/bash"].includes(path));
    for (const [tag, shell, args] of [
      ["bash", "/bin/zsh", ["-l", "-i", "-c", "echo bash"]],
      ["zsh", "/bin/zsh", ["-l", "-i", "-c", "echo zsh"]],
      ["sh", "/bin/zsh", ["-l", "-i", "-c", "echo sh"]],
      ["shell", "/bin/zsh", ["-l", "-i", "-c", "echo shell"]],
      ["console", "/bin/zsh", ["-l", "-i", "-c", "echo console"]],
    ] as const) {
      f.host.runUserBlock(owner, `echo ${tag}`, tag);
      expect(f.spawn.mock.calls.at(-1)?.slice(0, 2)).toEqual([shell, args]);
    }
    native.shell = "/usr/bin/bash";
    f.host.runUserBlock(owner, "echo bash-login", "bash");
    expect(f.spawn.mock.calls.at(-1)?.slice(0, 2)).toEqual(["/usr/bin/bash", ["-l", "-i", "-c", "echo bash-login"]]);
    native.shell = "/usr/bin/fish";
    f.host.runUserBlock(owner, "echo fish-fallback", "bash");
    expect(f.spawn.mock.calls.at(-1)?.slice(0, 2)).toEqual(["/bin/bash", ["-l", "-i", "-c", "echo fish-fallback"]]);
    f.host.runUserBlock(owner, "echo sh-fallback", "sh");
    expect(f.spawn.mock.calls.at(-1)?.slice(0, 2)).toEqual(["/bin/sh", ["-c", "echo sh-fallback"]]);
    native.shell = "/bin/zsh";
    const missing = fixture("linux", path => path !== "/bin/zsh" && path !== "/usr/bin/zsh");
    expect(missing.host.runShellAvailability("zsh")).toMatchObject({ available: false, reason: expect.stringContaining("zsh") });
    expect(() => missing.host.runUserBlock(owner, "echo zsh", "zsh")).toThrow("unavailable");
    expect(missing.spawn).not.toHaveBeenCalled();
  });

  it("starts its shell through startWithoutInheritedDescriptors, with the terminal's environment and platform", () => {
    const starts: unknown[][] = [];
    const f = fixture("linux", () => true, (command, args, env, options) => {
      starts.push([command, [...args], env?.TERM, options?.platform]);
      return { command: "/bin/bash", args: ["--posix", "-c", "close descriptors", "zsh", command, ...args] };
    });
    expect(f.host.start(1, "clean-start", "/work/a", 80, 24)).toEqual({ ok: true });
    f.host.runUserBlock(owner, "echo run", "bash");
    expect(starts).toEqual([
      ["/bin/zsh", ["-l"], "xterm-256color", "linux"],
      ["/bin/zsh", ["-l", "-i", "-c", "echo run"], "xterm-256color", "linux"],
    ]);
    expect(f.spawn.mock.calls.map(call => call.slice(0, 2))).toEqual([
      ["/bin/bash", ["--posix", "-c", "close descriptors", "zsh", "/bin/zsh", "-l"]],
      ["/bin/bash", ["--posix", "-c", "close descriptors", "zsh", "/bin/zsh", "-l", "-i", "-c", "echo run"]],
    ]);
    expect(f.spawn.mock.calls[0]?.[2]).toMatchObject({ cwd: "/work/a", env: { TERM: "xterm-256color" } });
  });

  it("names a Run tab from the command and truncates long first lines", () => {
    const f = fixture();
    const run = f.host.runUserBlock(owner, "\n  npm run dev  \necho later", "bash");
    expect(f.host.listOwned(owner).find(tab => tab.id === run.terminalId)?.title).toBe("Run: npm run dev");
    expect(runTabTitle("x".repeat(100))).toHaveLength(48);
    expect(runTabTitle("x".repeat(100))).toMatch(/…$/u);
  });

  it("strips bounded terminal controls incrementally within the poll budget", () => {
    const f = fixture();
    const run = f.host.runUserBlock(owner, "echo controls", "bash");
    const pty = f.children[0]!;
    pty.data("\x1b[31mred\x1b[0m\r\n\x1b]0;title\x07ok\x1b]1;title\x1b\\done");
    expect(f.host.readUserBlock(owner, run.terminalId, run.operationId).text).toBe("red\nokdone");
    pty.data("\x1bPpayload\x1b\\d\x1bXhidden\x1b\\s\x1b^hidden\x1b\\p\x1b_hidden\x1b\\a\x1b7b");
    expect(f.host.readUserBlock(owner, run.terminalId, run.operationId).text).toBe("red\nokdonedspab");
    pty.data("\x1b[3");
    pty.data("2mgreen\x1b[0m\x1b]split");
    pty.data("\x1b\\end");
    expect(f.host.readUserBlock(owner, run.terminalId, run.operationId).text).toBe("red\nokdonedspabgreenend");
    pty.data("\x1b]" + "x".repeat(4096) + "visible");
    expect(f.host.readUserBlock(owner, run.terminalId, run.operationId).text).toContain("visible");
    pty.data("\x1bP" + "y".repeat(4096) + "after DCS");
    expect(f.host.readUserBlock(owner, run.terminalId, run.operationId).text).toContain("after DCS");

    const noisy = "\x1b]".repeat(100_000);
    pty.data(noisy);
    const polls: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const start = performance.now();
      f.host.readUserBlock(owner, run.terminalId, run.operationId);
      polls.push(performance.now() - start);
    }
    console.info(`200 KB malformed ANSI poll times: ${polls.map(time => time.toFixed(2)).join(", ")} ms`);
    expect(Math.max(...polls)).toBeLessThan(50);
  }, 20_000);

  it("trims cached Run text as the raw PTY ring rolls over", () => {
    const f = fixture();
    const run = f.host.runUserBlock(owner, "echo rollover", "bash");
    const pty = f.children[0]!;
    pty.data("a".repeat(100_000));
    expect(f.host.readUserBlock(owner, run.terminalId, run.operationId).text).toHaveLength(100_000);
    pty.data("b".repeat(100_001));
    expect(f.host.readUserBlock(owner, run.terminalId, run.operationId).text)
      .toBe("a".repeat(99_999) + "b".repeat(100_001));
  });

  it("reports Windows native exit codes and selects PowerShell or cmd", () => {
    const f = fixture("win32");
    for (const tag of ["powershell", "pwsh", "ps1"]) {
      const run = f.host.runUserBlock(owner, `native-${tag}`, tag);
      const [file, args] = f.spawn.mock.calls.at(-1)!;
      expect(file).toBe(tag === "pwsh" ? "pwsh.exe" : "powershell.exe");
      expect(args[0]).toBe("-Command");
      expect(args[1]).toContain("$global:LASTEXITCODE = $null");
      expect(args[1]).toContain("if ($agencSuccess) { exit 0 }");
      expect(args[1]).toContain("$global:LASTEXITCODE -ne 0");
      expect(args[1]).toContain("exit [int]$global:LASTEXITCODE");
      f.children.at(-1)!.exit(37);
      expect(f.host.readUserBlock(owner, run.terminalId, run.operationId).commandExitCode).toBe(37);
    }
    for (const tag of ["cmd", "bat"]) {
      f.host.runUserBlock(owner, `echo ${tag}`, tag);
      expect(f.spawn.mock.calls.at(-1)?.slice(0, 2)).toEqual(["cmd.exe", ["/d", "/s", "/c", `echo ${tag}`]]);
    }
    const missing = fixture("win32", path => !path.toLowerCase().includes("pwsh.exe"));
    expect(missing.host.runShellAvailability("pwsh")).toMatchObject({ available: false, reason: expect.stringContaining("pwsh") });
    expect(() => missing.host.runUserBlock(owner, "Write-Output done", "pwsh")).toThrow("unavailable");
  });

  it("finds PowerShell 7 on a Windows search path spelled Path, as a copy of the environment keeps it", () => {
    // spawnPathEnv() hands out a plain copy: on Windows its search path is `Path`, and `env.PATH` is missing.
    native.env = { Path: 'C:\\Windows\\System32;"C:\\Program Files\\PowerShell\\7"', SystemRoot: "C:\\Windows" };
    const installed = new Set(["C:\\Program Files\\PowerShell\\7\\pwsh.exe", "C:\\Windows\\System32\\cmd.exe"]);
    const f = fixture("win32", path => installed.has(path));
    expect(f.host.runShellAvailability("pwsh")).toEqual({ available: true });
    expect(f.host.runShellAvailability("cmd")).toEqual({ available: true });
    f.host.runUserBlock(owner, "Write-Output done", "pwsh");
    expect(f.spawn.mock.calls.at(-1)?.[0]).toBe("pwsh.exe");
    // Not on the search path and not in System32: unavailable, as before.
    native.env = { Path: "C:\\Windows\\System32", SystemRoot: "C:\\Windows" };
    expect(f.host.runShellAvailability("pwsh")).toMatchObject({ available: false, reason: "pwsh.exe is unavailable" });
  });

  it.skipIf(process.platform !== "win32")("uses the final PowerShell command status after a prior native failure", () => {
    const f = fixture("win32");
    for (const [command, expected] of [["cmd /c exit 37; Write-Output done", 0], ["cmd /c exit 37", 37]] as const) {
      f.host.runUserBlock(owner, command, "powershell");
      const [file, args] = f.spawn.mock.calls.at(-1)!;
      const result = spawnSync(file, ["-NoProfile", ...args], { encoding: "utf8" });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(expected);
    }
  });

  it("prunes old finished run records but retains running ones", () => {
    const f = fixture();
    const runs = Array.from({ length: 7 }, (_, i) => f.host.runUserBlock(owner, `echo ${i}`, "bash"));
    for (let i = 0; i < 6; i += 1) f.children[i]!.exit(i);
    for (let i = 0; i < 2; i += 1)
      expect(() => f.host.readUserBlock(owner, runs[i]!.terminalId, runs[i]!.operationId)).toThrow("not owned");
    for (let i = 2; i < 7; i += 1)
      expect(f.host.readUserBlock(owner, runs[i]!.terminalId, runs[i]!.operationId).state)
        .toBe(i === 6 ? "running" : "exited");
  });

  it("refuses changed or invisible code before a user run reaches a PTY", () => {
    const f = fixture();
    expect(() => f.host.runUserBlock(owner, "echo ok\u202e")).toThrow("hidden");
    expect(() => f.host.runUserBlock(owner, "echo ok\u0000")).toThrow("hidden");
    expect(f.spawn).not.toHaveBeenCalled();
  });

  it("reports unavailable PTYs and keeps a user click separate from agent permission checks", () => {
    const unavailable = new TerminalHost({ loadPty: () => { throw new Error("missing pty"); } });
    expect(unavailable.available).toBe(false);
    const f = fixture();
    registerTerminalIpc(f.host, undefined, undefined, (_windowId, sessionId) => sessionId === owner.sessionId ? owner : null);
    const event = { sender: native.window.webContents, senderFrame: native.window.webContents.mainFrame };
    expect(native.handlers.get("agenc:terminalAvailable")!(event)).toBe(true);
    const run = native.handlers.get("agenc:terminalRunBlock")!(event, { sessionId: owner.sessionId, command: "echo clicked" });
    expect(f.host.listOwned(owner).map(tab => tab.id)).toContain(run.terminalId);
    expect(f.children[0]!.write).not.toHaveBeenCalled();
    expect(() => native.handlers.get("agenc:terminalRunBlock")!(event, { sessionId: other.sessionId, command: "echo no" }))
      .toThrow("unavailable");
    expect(f.children).toHaveLength(1);
  });

  it("captures live and final output after its display-only header while keeping raw PTY data", () => {
    const f = fixture(); const run = f.host.runUserBlock(owner, "printf result"); const pty = f.children[0]!;
    pty.data("\x1b[31mhello\x1b[0m\n");
    expect(f.host.readUserBlock(owner, run.terminalId, run.operationId)).toMatchObject({ text: "hello\n", state: "running" });
    expect(f.host.attachForWindow(1, run.terminalId, 80, 24).text).toContain("$ printf result");
    expect(f.host.attachForWindow(1, run.terminalId, 80, 24).text).toContain("\x1b[31m");
    f.host.write(run.terminalId, "private reply\r");
    expect(f.host.readOwned(owner, run.terminalId).state).toBe("running");
    pty.exit(3);
    expect(f.host.readUserBlock(owner, run.terminalId, run.operationId)).toMatchObject({ text: "hello\n", state: "exited", commandExitCode: 3 });
  });

  it("reports an empty completed command without inventing output", () => {
    const f = fixture(); const run = f.host.runUserBlock(owner, "true"); const pty = f.children[0]!;
    pty.exit(0);
    expect(f.host.readUserBlock(owner, run.terminalId, run.operationId))
      .toMatchObject({ text: "", state: "exited", commandExitCode: 0 });
  });
  it("cannot create an invisible orphan after its owner window closes", () => {
    const f = fixture(); native.window = null;
    expect(() => f.host.openOwned(owner)).toThrow("window is closed");
    expect(() => f.host.runUserBlock(owner, "echo orphan", "bash")).toThrow("window is closed");
    expect(f.spawn).not.toHaveBeenCalled();
  });

  it("lists/reads without opening and refuses foreign, changed-workspace and user-only terminals", async () => {
    const f = fixture();
    expect(f.host.listOwned(owner)).toEqual([]);
    expect(() => f.host.readOwned(owner, "missing")).toThrow("not owned");
    expect(await f.host.read(20)).toBe("No terminal is open.");
    expect(f.spawn).not.toHaveBeenCalled();
    f.host.start(1, "user-terminal", "/work/a", 80, 24);
    expect(() => f.host.readOwned(owner, "user-terminal")).toThrow("not owned");
    const info = f.host.openOwned(owner);
    expect(info.id).toMatch(/^[a-f0-9-]{36}$/);
    expect(f.spawn.mock.calls.at(-1)?.[2]).toMatchObject({ cwd: owner.cwd });
    expect(() => f.host.readOwned(other, info.id)).toThrow("not owned");
    expect(() => f.host.readOwned({ ...owner, cwd: "/work/new" }, info.id)).toThrow("not owned");
    expect(f.host.listOwned(owner).map(tab => tab.id)).toEqual([info.id]);
    expect(native.send).toHaveBeenCalledWith("agenc:terminalOpened", info);
  });

  it("keeps monotonic output cursors after ring truncation and supports incremental reads", () => {
    const f = fixture(); const tab = f.host.openOwned(owner); const pty = f.children[0]!;
    pty.data("a".repeat(210_000));
    const first = f.host.readOwned(owner, tab.id, { cursor: 0, maxChars: 200_000 });
    expect(first).toMatchObject({ cursor: 210_000, startCursor: 10_000, truncated: true });
    expect(first.text).toHaveLength(200_000);
    pty.data("next output");
    expect(f.host.readOwned(owner, tab.id, { cursor: first.cursor })).toMatchObject({ text: "next output", cursor: 210_011, truncated: false });
    expect(() => f.host.readOwned(owner, tab.id, { cursor: 999_999 })).toThrow("cursor");
  });

  it("keeps new ordinary output readable to terminal tools after history eviction", async () => {
    const f = fixture(); const tab = f.host.openOwned(owner); const pty = f.children[0]!;
    let runCursor = 0;
    const terminal = {
      readOwned: f.host.readOwned.bind(f.host),
      redactionInputOwned: f.host.redactionInputOwned.bind(f.host),
      redactionCutOwned: f.host.redactionCutOwned.bind(f.host),
      runOwned: async () => ({ ...f.host.readOwned(owner, tab.id, { cursor: runCursor }), operationId: "agent", timedOut: false }),
    };
    const server = createDesktopToolServer({} as BrowserPane, terminal as unknown as TerminalHost, {} as DesktopControl, owner);
    const client = new Client({ name: "eviction-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const read = async (name: "terminal_read" | "terminal_run", cursor?: number): Promise<string> => {
      const result = await client.callTool({ name, arguments: { terminalId: tab.id,
        ...(cursor === undefined ? {} : { cursor }), ...(name === "terminal_run" ? { command: "echo hello" } : {}) } });
      return (JSON.parse((result.content as { text: string }[])[0]!.text) as { text: string }).text;
    };
    try {
      await server.connect(serverTransport); await client.connect(clientTransport);
      pty.data("x".repeat(300_000) + "\n");
      const cursor = f.host.readOwned(owner, tab.id).cursor;
      runCursor = cursor;
      pty.data("hello\n");
      expect(await read("terminal_read", cursor)).toBe("hello\n");
      expect(await read("terminal_run")).toBe("hello\n");
    } finally { await client.close(); await server.close(); }
  });

  it("masks a quoted secret across eviction but reads output after its closing quote", async () => {
    const f = fixture(); const tab = f.host.openOwned(owner); const pty = f.children[0]!;
    const server = createDesktopToolServer({} as BrowserPane, f.host, {} as DesktopControl, owner);
    const client = new Client({ name: "quote-eviction-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(serverTransport); await client.connect(clientTransport);
      pty.data('PASSWORD="' + "s".repeat(190_000));
      pty.data("s".repeat(110_000) + '"\nhello\n');
      const result = await client.callTool({ name: "terminal_read", arguments: { terminalId: tab.id } });
      const output = (JSON.parse((result.content as { text: string }[])[0]!.text) as { text: string }).text;
      expect(output).not.toContain("s".repeat(32));
      expect(output).toContain("[redacted]");
      expect(output).toContain("hello");
    } finally { await client.close(); await server.close(); }
  });

  it("preserves controls in owned reads for model-facing normalization", () => {
    const f = fixture(); const tab = f.host.openOwned(owner);
    f.children[0]!.data("OLD=wrong\rPASSWORD=plainsecret\n");
    expect(f.host.readOwned(owner, tab.id).text).toBe("OLD=wrong\rPASSWORD=plainsecret\n");
    expect(f.host.attachForWindow(1, tab.id, 80, 24).text).toBe("OLD=wrong\rPASSWORD=plainsecret\n");
  });

  it("targets the owned ID regardless of foreground and does not overwrite on attach/start", () => {
    const f = fixture(); const first = f.host.openOwned(owner); f.host.openOwned(other);
    f.host.writeOwned(owner, first.id, "hello\r");
    expect(f.children[0]!.write).toHaveBeenCalledWith("hello\r");
    expect(f.children[1]!.write).not.toHaveBeenCalled();
    f.children[0]!.data("\x1b[32mhello\x1b[0m");
    expect(f.host.attachForWindow(1, first.id, 90, 30).text).toContain("\x1b[32m");
    expect(f.host.start(1, first.id, "/work/b", 80, 24).ok).toBe(false);
    expect(f.children[0]!.kill).not.toHaveBeenCalled();
    expect(() => f.host.assertWindowOwner(2, first.id)).toThrow("window");
    expect(() => f.host.closeOwned(other, first.id)).toThrow("not owned");
  });

  it("serializes concurrent run/write and only exact completion, including split markers, establishes idle", async () => {
    vi.useFakeTimers();
    const f = fixture(); const tab = f.host.openOwned(owner); const pty = f.children[0]!;
    const pending = f.host.runOwned(owner, tab.id, "pwd", 1000);
    await expect(f.host.runOwned(owner, tab.id, "second", 1000)).rejects.toThrow("not known idle");
    expect(() => f.host.writeOwned(owner, tab.id, "interleave")).toThrow("collecting");
    expect(pty.write).toHaveBeenCalledTimes(1);
    pty.data("/work/a\n% ");
    await vi.advanceTimersByTimeAsync(100);
    expect(f.host.readOwned(owner, tab.id).state).toBe("running");
    const complete = marker(pty.write.mock.calls[0]![0] as string, 7);
    pty.data(complete.slice(0, 14)); pty.data(complete.slice(14));
    await vi.advanceTimersByTimeAsync(50);
    expect(await pending).toMatchObject({ state: "idle", commandExitCode: 7, timedOut: false });
  });

  it("never replays an unknown run and can observe its later completion after buffer rollover", async () => {
    vi.useFakeTimers();
    const f = fixture(); const tab = f.host.openOwned(owner); const pty = f.children[0]!;
    pty.data("x".repeat(200_000));
    const pending = f.host.runOwned(owner, tab.id, "long task", 100);
    pty.data("still running");
    await vi.advanceTimersByTimeAsync(100);
    expect(await pending).toMatchObject({ state: "unknown", text: "still running", timedOut: true });
    await expect(f.host.runOwned(owner, tab.id, "retry", 100)).rejects.toThrow("not known idle");
    expect(pty.write).toHaveBeenCalledTimes(1);
    pty.data(marker(pty.write.mock.calls[0]![0] as string) + "y".repeat(1000));
    expect(f.host.readOwned(owner, tab.id).state).toBe("idle");
  });

  it("validates before writing and preserves exited output without reporting command success", async () => {
    vi.useFakeTimers();
    const f = fixture(); const tab = f.host.openOwned(owner); const pty = f.children[0]!;
    await expect(f.host.runOwned(owner, tab.id, "echo hi", NaN)).rejects.toThrow("size");
    expect(pty.write).not.toHaveBeenCalled();
    const pending = f.host.runOwned(owner, tab.id, "exit 8", 100);
    pty.data("bye"); pty.exit(8);
    await vi.advanceTimersByTimeAsync(50);
    expect(await pending).toMatchObject({ state: "exited", exitCode: 8, text: "bye" });
    expect(f.host.hasOpenSessions).toBe(false);
    expect(f.host.readOwned(owner, tab.id).text).toBe("bye");
  });

  it.each([100, 2000])("retains interactive command completion after owned input (timeout %s)", async timeout => {
    vi.useFakeTimers();
    const f = fixture(); const tab = f.host.openOwned(owner); const pty = f.children[0]!;
    const pending = f.host.runOwned(owner, tab.id, "interactive game", timeout);
    const completion = marker(pty.write.mock.calls[0]![0] as string);
    pty.data("waiting for input");
    await vi.advanceTimersByTimeAsync(1000);
    expect(await pending).toMatchObject({ state: "unknown", timedOut: timeout === 100 });
    expect(f.host.writeOwned(owner, tab.id, "qq\r").state).toBe("unknown");
    pty.data("shell prompt $ ");
    await expect(f.host.runOwned(owner, tab.id, "stty size")).rejects.toBeInstanceOf(TerminalPreDispatchError);
    expect(pty.write).toHaveBeenCalledTimes(2);
    pty.data(completion.replace("777", "778"));
    expect(f.host.readOwned(owner, tab.id).state).toBe("unknown");
    pty.data(completion.slice(0, 15)); pty.data(completion.slice(15));
    expect(f.host.readOwned(owner, tab.id).state).toBe("idle");
    const next = f.host.runOwned(owner, tab.id, "stty size");
    pty.data(completion); // The previous run cannot complete a new one.
    expect(f.host.readOwned(owner, tab.id).state).toBe("running");
    pty.data("24 80\n" + marker(pty.write.mock.calls[2]![0] as string));
    await vi.advanceTimersByTimeAsync(50);
    expect(await next).toMatchObject({ state: "idle", commandExitCode: 0 });
  });

  it("does not establish idle from untracked owned input or a later prompt", async () => {
    const f = fixture(); const tab = f.host.openOwned(owner); const pty = f.children[0]!;
    f.host.writeOwned(owner, tab.id, "some command\r");
    pty.data("done\n$ ");
    await expect(f.host.runOwned(owner, tab.id, "next")).rejects.toBeInstanceOf(TerminalPreDispatchError);
    expect(pty.write).toHaveBeenCalledTimes(1);
  });

  it("attests preflight rejections but never a potentially partial PTY write", async () => {
    const f = fixture(); const tab = f.host.openOwned(owner); const pty = f.children[0]!;
    await expect(f.host.runOwned(owner, tab.id, " ")).rejects.toBeInstanceOf(TerminalPreDispatchError);
    await expect(f.host.runOwned(owner, tab.id, "pwd", NaN)).rejects.toBeInstanceOf(TerminalPreDispatchError);
    await expect(f.host.runOwned(other, tab.id, "pwd")).rejects.toBeInstanceOf(TerminalPreDispatchError);
    expect(() => f.host.writeOwned(other, tab.id, "q")).toThrow(TerminalPreDispatchError);
    expect(pty.write).not.toHaveBeenCalled();
    const error = new Error("PTY failed after accepting some input");
    pty.write.mockImplementation(() => { throw error; });
    await expect(f.host.runOwned(owner, tab.id, "pwd")).rejects.toBe(error);
    expect(() => f.host.writeOwned(owner, tab.id, "q")).toThrow(error);
    expect(f.host.readOwned(owner, tab.id).state).toBe("unknown");
  });

  it("does not treat a late command marker as idle after human input changes the shared shell", async () => {
    vi.useFakeTimers();
    const f = fixture(); const tab = f.host.openOwned(owner); const pty = f.children[0]!;
    const pending = f.host.runOwned(owner, tab.id, "task", 100);
    const completion = marker(pty.write.mock.calls[0]![0] as string);
    f.host.write(tab.id, "human input\r");
    pty.data(completion);
    await vi.advanceTimersByTimeAsync(100);
    expect(await pending).toMatchObject({ state: "unknown", timedOut: true });
    await expect(f.host.runOwned(owner, tab.id, "next", 100)).rejects.toThrow("not known idle");
  });

  it("rejects IPC from subframes/other windows before mutation", () => {
    const f = fixture(); const tab = f.host.openOwned(owner);
    registerTerminalIpc(f.host);
    const event = { sender: native.window.webContents, senderFrame: native.window.webContents.mainFrame };
    expect(native.handlers.get("agenc:terminalList")!(event)).toHaveLength(1);
    expect(() => native.handlers.get("agenc:terminalWrite")!({ ...event, senderFrame: {} }, { id: tab.id, data: "bad" })).toThrow("Untrusted");
    const second = f.host.start(2, "other-window", "/work/b", 80, 24); expect(second.ok).toBe(true);
    expect(() => native.handlers.get("agenc:terminalKill")!(event, "other-window")).toThrow("window");
    expect(f.children[0]!.write).not.toHaveBeenCalled();
    expect(f.children[1]!.kill).not.toHaveBeenCalled();
  });
});

describe("program tabs (an outside agent's CLI)", () => {
  const program = { file: "/usr/bin/bwrap", args: ["--", "/usr/bin/claude", "--mcp-config", "/tmp/agenc-oa-1/c.json"],
    env: { PATH: "/usr/bin", AGENC_MARKET_BRIDGE_TOKEN: "t".repeat(64) }, title: "Claude Code" };

  it("starts the program with exactly its own environment, in a tab no chat owns, and opens it", () => {
    const f = fixture();
    native.send.mockClear();
    const info = f.host.startProgram(1, "/work/a", program, () => {});
    expect(f.spawn).toHaveBeenCalledTimes(1);
    const [file, args, options] = f.spawn.mock.calls[0]! as [string, string[], { cwd: string; env: Record<string, string> }];
    expect([file, args]).toEqual([program.file, program.args]);
    expect(options.cwd).toBe("/work/a");
    expect(options.env).toEqual({ ...program.env, TERM: "xterm-256color" });
    expect(info).toMatchObject({ ownerSessionId: null, title: "Claude Code", state: "running" });
    expect(native.send).toHaveBeenCalledWith("agenc:terminalOpened", expect.objectContaining({ id: info.id, title: "Claude Code" }));
    // No chat session's tools can see or type into it.
    expect(f.host.listOwned(owner)).toEqual([]);
  });

  it("calls onEnd once when the program exits, and once when its tab is closed", () => {
    const f = fixture();
    const ended = vi.fn();
    f.host.startProgram(1, "/work/a", program, ended);
    f.children[0]!.exit(0);
    expect(ended).toHaveBeenCalledTimes(1);
    const closed = vi.fn();
    const second = f.host.startProgram(1, "/work/a", program, closed);
    f.host.kill(second.id);
    f.host.kill(second.id);
    expect(closed).toHaveBeenCalledTimes(1);
    const quit = vi.fn();
    f.host.startProgram(1, "/work/a", program, quit);
    f.host.killAll();
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it("refuses a relative folder and reports a failed start without keeping a listener", () => {
    const f = fixture();
    expect(() => f.host.startProgram(1, "work", program, () => {})).toThrow(/absolute/);
    const broken = new TerminalHost({ loadPty: () => { throw new Error("missing pty"); } });
    const ended = vi.fn();
    expect(() => broken.startProgram(1, "/work/a", program, ended)).toThrow(/missing pty/);
    expect(ended).not.toHaveBeenCalled();
  });
});
