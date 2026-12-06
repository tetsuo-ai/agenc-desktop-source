/** Main-owned PTYs shared by the native UI and authenticated Desktop tools. */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, win32 } from "node:path";
import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from "electron";
import type { IPty } from "node-pty";
import { spawnPathEnv } from "./daemon.js";
import { startWithoutInheritedDescriptors } from "./inheritedDescriptors.js";
import type { UpdateWorkGate } from "./updateWorkGate.js";
import { TerminalPreDispatchError } from "./terminalError.js";
import { searchPathFolders } from "../shared/commandLaunch.js";
import { runTabTitle, unsafeRunText } from "../shared/runCommand.js";
import { TerminalRedactionBoundary, type TerminalRedactionCut } from "./terminalRedaction.js";

/** Supplied by the trusted Desktop/Core boundary, never inferred from focus. */
export interface DesktopSurfaceOwner {
  readonly sessionId: string;
  readonly windowId: number;
  readonly cwd: string;
  /** Trusted preparation identity. A scheduled run has no chat authority. */
  readonly routineRun?: { readonly routineId: string; readonly runId: string };
}
export type TerminalState = "idle" | "running" | "unknown" | "exited";
export interface TerminalInfo {
  readonly id: string;
  readonly windowId: number;
  readonly ownerSessionId: string | null;
  readonly cwd: string;
  readonly state: TerminalState;
  readonly cursor: number;
  readonly exitCode?: number;
  readonly title?: string;
}
export interface TerminalRead extends TerminalInfo {
  readonly text: string;
  readonly truncated: boolean;
  readonly startCursor: number;
}
interface Operation { readonly id: string; exitCode?: number }
interface UserRun {
  readonly startCursor: number;
  exitCode?: number;
  scannedCursor: number;
  stripped: string;
  visibleCursors: number[];
  scanner: TerminalControlScanner;
}
interface Session {
  readonly id: string;
  readonly pty: IPty;
  readonly windowId: number;
  readonly owner: DesktopSurfaceOwner | null;
  readonly cwd: string;
  readonly supportsTrackedRun: boolean;
  readonly shellName: string;
  output: string;
  cursor: number;
  state: TerminalState;
  exitCode?: number;
  operation: Operation | null;
  collecting: boolean;
  markerTail: string;
  readonly userRuns: Map<string, UserRun>;
  readonly userCommand?: string;
  readonly userOperationId?: string;
  readonly title?: string;
  userInputLine: string;
  readonly userInputMasks: Set<string>;
  userInputSize: number;
  userInputOverflow: boolean;
  readonly redactionBoundary: TerminalRedactionBoundary;
}
const MAX_OUTPUT = 200_000;
const MAX_INPUT = 100_000;
const MAX_RECORDED_USER_INPUT = 32_000;
const MAX_RECORDED_USER_PATTERNS = 256;
type RunShell = "powershell" | "cmd" | "bash" | "zsh" | "sh";
const KEPT_COMPLETED_RUNS = 4;
interface UserProcess { readonly shell: string; readonly args: string[]; readonly command: string; readonly operationId: string;
  /** A program's whole environment (an outside agent's CLI); the shell's otherwise. */
  readonly env?: Readonly<Record<string, string>>; readonly title?: string }
/** A program Desktop starts in a tab of its own, such as a person's own agent CLI. */
export interface TerminalProgram {
  readonly file: string;
  readonly args: readonly string[];
  /** The program's entire environment: nothing of the app's is added but TERM. */
  readonly env: Readonly<Record<string, string>>;
  /** The tab's title. */
  readonly title: string;
}
export interface RunShellAvailability { readonly available: boolean; readonly reason?: string }

export function validateSurfaceOwner(owner: DesktopSurfaceOwner): void {
  if (!owner.sessionId || !Number.isSafeInteger(owner.windowId) || owner.windowId <= 0 || !isAbsolute(owner.cwd)) {
    throw new Error("A trusted Desktop session, window and absolute workspace are required.");
  }
}
function sameOwner(left: DesktopSurfaceOwner | null, right: DesktopSurfaceOwner): boolean {
  return left?.sessionId === right.sessionId && left.windowId === right.windowId && left.cwd === right.cwd;
}
function boundedSize(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) throw new Error("Invalid terminal size.");
  return Math.max(min, Math.min(max, Math.floor(value)));
}
function checkInput(value: string): void {
  if (typeof value !== "string" || value.length > MAX_INPUT) throw new Error("Terminal input is too large.");
}
const MAX_CONTROL_SEQUENCE = 4096;
type ControlState = "text" | "escape" | "csi" | "string" | "stringEscape";

/** One pass over each raw chunk; incomplete controls stay bounded across chunks. */
class TerminalControlScanner {
  #state: ControlState = "text";
  #length = 0;
  #osc = false;
  #afterCR = false;

  scan(value: string, cursor = 0, visibleCursors?: number[]): string {
    let result = "";
    for (let i = 0; i < value.length; i += 1) {
      const char = value.charCodeAt(i);
      if (this.#afterCR) {
        this.#afterCR = false;
        if (char === 10) {
          if (visibleCursors?.length) visibleCursors[visibleCursors.length - 1] = cursor + i;
          continue;
        }
      }
      if (this.#state === "text") {
        if (char === 27) { this.#state = "escape"; this.#length = 1; }
        else if (char === 13) { result += "\n"; visibleCursors?.push(cursor + i); this.#afterCR = true; }
        else { result += value[i]; visibleCursors?.push(cursor + i); }
      } else if (this.#state === "escape") {
        if (char === 91) { this.#state = "csi"; this.#length = 2; }
        else if (char === 93 || char === 80 || char === 88 || char === 94 || char === 95) {
          this.#state = "string"; this.#osc = char === 93; this.#length = 2;
        } else if (char === 27) { this.#length = 1; }
        else { this.#state = "text"; this.#length = 0; }
      } else if (this.#state === "csi") {
        if (char >= 64 && char <= 126) { this.#state = "text"; this.#length = 0; }
        else if (char === 27) { this.#state = "escape"; this.#length = 1; }
        else if (++this.#length >= MAX_CONTROL_SEQUENCE) { this.#state = "text"; this.#length = 0; }
      } else if (this.#state === "stringEscape") {
        if (char === 92) { this.#state = "text"; this.#length = 0; }
        else if (this.#osc && char === 7) { this.#state = "text"; this.#length = 0; }
        else {
          this.#state = char === 27 ? "stringEscape" : "string";
          if (++this.#length >= MAX_CONTROL_SEQUENCE) { this.#state = "text"; this.#length = 0; }
        }
      } else if (this.#osc && char === 7) { this.#state = "text"; this.#length = 0; }
      else if (char === 27) {
        this.#state = "stringEscape";
        if (++this.#length >= MAX_CONTROL_SEQUENCE) { this.#state = "text"; this.#length = 0; }
      } else if (++this.#length >= MAX_CONTROL_SEQUENCE) { this.#state = "text"; this.#length = 0; }
    }
    return result;
  }
}
function stripAnsi(value: string): string {
  return new TerminalControlScanner().scan(value);
}

export class TerminalHost {
  readonly #sessions = new Map<string, Session>();
  readonly #runOrder = new Map<string, { terminalId: string; operationId: string }[]>();
  /** Called once when a program tab's process exits or its tab is closed. */
  readonly #endListeners = new Map<string, () => void>();
  #foreground: string | null = null;
  #requestOpen: ((kind: "pane" | "tab") => void) | null = null;
  #module: typeof import("node-pty") | null = null;
  #loadError: string | null = null;
  constructor(private readonly dependencies: { loadPty?: () => typeof import("node-pty"); platform?: NodeJS.Platform;
    shellExists?: (path: string) => boolean; startProcess?: typeof startWithoutInheritedDescriptors } = {}) {}
  get #platform(): NodeJS.Platform { return this.dependencies.platform ?? process.platform; }

  get hasOpenSessions(): boolean { return [...this.#sessions.values()].some(s => s.state !== "exited"); }
  /** Folders of the shells still open, for the git panel's worktree cleanup. */
  openFolders(): string[] { return [...this.#sessions.values()].filter(s => s.state !== "exited").map(s => s.cwd); }
  get available(): boolean { return this.#load() !== null; }
  onRequestOpen(handler: (kind: "pane" | "tab") => void): void { this.#requestOpen = handler; }
  showOwned(owner: DesktopSurfaceOwner, id: string): void {
    const session = this.#owned(owner, id);
    this.#foreground = id;
    this.#send(owner.windowId, "agenc:terminalOpened", this.#info(session));
    this.#requestOpen?.("pane");
  }
  setForeground(id: string): void { if (this.#sessions.has(id)) this.#foreground = id; }

  #load(): typeof import("node-pty") | null {
    if (this.#module !== null) return this.#module;
    if (this.#loadError !== null) return null;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      this.#module = this.dependencies.loadPty?.() ?? require("node-pty") as typeof import("node-pty");
      return this.#module;
    } catch (error) { this.#loadError = String(error); return null; }
  }

  /** Interactive shell creation; an exited user Run may restart in its tab. */
  start(windowId: number, id: string, cwd: string | undefined, cols: number, rows: number,
    owner: DesktopSurfaceOwner | null = null, shellOverride?: RunShell,
    userProcess?: UserProcess): { ok: true } | { ok: false; error: string; noEffect?: boolean } {
    let dispatchStarted = false;
    try {
      const previous = this.#sessions.get(id);
      if (!id || (previous && (!userProcess || previous.state !== "exited" || !owner || !sameOwner(previous.owner, owner))))
        throw new Error("Terminal ID already exists or is invalid; attach instead.");
      if (owner !== null) {
        validateSurfaceOwner(owner);
        if (owner.windowId !== windowId || owner.cwd !== cwd) throw new Error("Terminal owner does not match its workspace/window.");
      }
      const pty = this.#load();
      if (pty === null) throw new Error(`Terminal unavailable: ${this.#loadError ?? "node-pty did not load"}`);
      const env = spawnPathEnv();
      const shell = userProcess?.shell ?? (this.#platform === "win32" ? shellOverride === "powershell" ? "powershell.exe"
        : shellOverride === "cmd" ? "cmd.exe" : env.COMSPEC ?? "powershell.exe"
        : shellOverride === "bash" || shellOverride === "zsh" || shellOverride === "sh"
          ? `/bin/${shellOverride}` : env.SHELL ?? (this.#platform === "darwin" ? "/bin/zsh" : "/bin/bash"));
      const directory = cwd && cwd.length > 0 ? cwd : homedir();
      const size = { cols: boundedSize(cols, 2, 1000), rows: boundedSize(rows, 1, 1000) };
      const header = userProcess ? `\x1b[2m$ ${userProcess.command.replace(/\n/g, "\r\n> ")}\x1b[0m\r\n` : "";
      if (header) this.#send(windowId, "agenc:terminalData", { id, data: header, cursor: header.length });
      dispatchStarted = true;
      const ptyEnv = { ...(userProcess?.env ?? env), TERM: "xterm-256color" } as Record<string, string>;
      // The shell, and whatever runs in it, holds none of the app's
      // descriptors, other terminals' included (inheritedDescriptors.ts).
      const start = (this.dependencies.startProcess ?? startWithoutInheritedDescriptors)(shell,
        userProcess?.args ?? (this.#platform === "win32" || shellOverride === "sh" ? [] : ["-l"]), ptyEnv,
        { platform: this.#platform });
      const child = pty.spawn(start.command, start.args, { name: "xterm-256color", ...size, cwd: directory, env: ptyEnv });
      const session: Session = { id, pty: child, windowId, owner: owner === null ? null : { ...owner }, cwd: directory,
        supportsTrackedRun: this.#platform !== "win32" && /^(?:ba|z|da|k)?sh$/.test(basename(shell)),
        shellName: basename(shell).toLowerCase(), output: header, cursor: header.length,
        state: userProcess ? "running" : "idle", operation: null,
        collecting: false, markerTail: "", userRuns: new Map(),
        userInputLine: "", userInputMasks: new Set(), userInputSize: 0, userInputOverflow: false,
        redactionBoundary: new TerminalRedactionBoundary(),
        ...(userProcess ? { userCommand: userProcess.command, userOperationId: userProcess.operationId } : {}),
        ...(userProcess?.title !== undefined ? { title: userProcess.title } : {}) };
      if (userProcess) session.userRuns.set(userProcess.operationId, { startCursor: session.cursor,
        scannedCursor: session.cursor, stripped: "", visibleCursors: [], scanner: new TerminalControlScanner() });
      this.#sessions.set(id, session);
      this.#foreground = id;
      child.onData(data => {
        if (this.#sessions.get(id) !== session) return;
        const combined = session.output + data;
        const discarded = Math.max(0, combined.length - MAX_OUTPUT);
        if (discarded) session.redactionBoundary.feed(combined.slice(0, discarded));
        session.output = combined.slice(discarded);
        session.cursor += data.length;
        // Match an exact OSC completion marker, never a prompt or quiet output.
        const markerInput = session.markerTail + data;
        session.markerTail = markerInput.slice(-512);
        const operation = session.operation;
        if (operation !== null) {
          const marker = new RegExp(`\\x1b\\]777;agenc;${operation.id};(\\d+)\\x07`).exec(markerInput);
          if (marker !== null) {
            operation.exitCode = Number(marker[1]); session.state = "idle"; session.operation = null;
          }
        }
        this.#send(windowId, "agenc:terminalData", { id, data, cursor: session.cursor });
      });
      child.onExit(({ exitCode }) => {
        if (this.#sessions.get(id) !== session) return;
        session.state = "exited";
        session.exitCode = exitCode;
        if (session.userOperationId) {
          const run = session.userRuns.get(session.userOperationId);
          if (run) run.exitCode = exitCode;
          this.#pruneRuns(session.owner?.sessionId);
        }
        this.#send(windowId, "agenc:terminalExit", { id, exitCode });
        this.#ended(id);
      });
      return { ok: true };
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error), ...(!dispatchStarted ? { noEffect: true } : {}) }; }
  }

  #ended(id: string): void {
    const listener = this.#endListeners.get(id);
    this.#endListeners.delete(id);
    try { listener?.(); } catch { /* a listener's failure never blocks the terminal */ }
  }

  /**
   * Start `program` in a new tab of `windowId`, in `cwd`, owned by no chat
   * session (no Desktop tool can read or type into it). `onEnd` runs once,
   * when the program exits or its tab is closed.
   */
  startProgram(windowId: number, cwd: string, program: TerminalProgram, onEnd: () => void): TerminalInfo {
    if (!isAbsolute(cwd)) throw new Error("A program tab needs an absolute folder.");
    const id = randomUUID();
    this.#endListeners.set(id, onEnd);
    const result = this.start(windowId, id, cwd, 100, 28, null, undefined,
      { shell: program.file, args: [...program.args], command: program.title, operationId: randomUUID(), env: program.env, title: program.title });
    if (!result.ok) { this.#endListeners.delete(id); throw new Error(result.error); }
    const info = this.#info(this.#sessions.get(id)!);
    this.#send(windowId, "agenc:terminalOpened", info);
    this.#requestOpen?.("tab");
    return info;
  }

  #pruneRuns(sessionId: string | undefined): void {
    if (!sessionId) return;
    const order = this.#runOrder.get(sessionId);
    if (!order) return;
    let completed = order.filter(entry => this.#sessions.get(entry.terminalId)?.userRuns.get(entry.operationId)?.exitCode !== undefined).length;
    for (let i = 0; i < order.length && completed > KEPT_COMPLETED_RUNS;) {
      const entry = order[i]!;
      const run = this.#sessions.get(entry.terminalId)?.userRuns.get(entry.operationId);
      if (run?.exitCode !== undefined) {
        this.#sessions.get(entry.terminalId)?.userRuns.delete(entry.operationId);
        order.splice(i, 1); completed -= 1;
      } else i += 1;
    }
  }

  #info(session: Session): TerminalInfo {
    return { id: session.id, windowId: session.windowId, ownerSessionId: session.owner?.sessionId ?? null,
      cwd: session.cwd, state: session.state, cursor: session.cursor,
      ...(session.title !== undefined ? { title: session.title }
        : session.userCommand === undefined ? {} : { title: runTabTitle(session.userCommand) }),
      ...(session.exitCode === undefined ? {} : { exitCode: session.exitCode }) };
  }
  #owned(owner: DesktopSurfaceOwner, id: string): Session {
    validateSurfaceOwner(owner);
    const session = this.#sessions.get(id);
    if (session === undefined || !sameOwner(session.owner, owner)) throw new Error("Terminal is not owned by this Desktop session.");
    return session;
  }
  assertWindowOwner(windowId: number, id: string): void {
    if (this.#sessions.get(id)?.windowId !== windowId) throw new Error("Terminal is not owned by this window.");
  }
  listForWindow(windowId: number): TerminalInfo[] {
    return [...this.#sessions.values()].filter(s => s.windowId === windowId)
      .sort((a, b) => Number(b.id === this.#foreground) - Number(a.id === this.#foreground))
      .map(s => this.#info(s));
  }
  listOwned(owner: DesktopSurfaceOwner): TerminalInfo[] {
    validateSurfaceOwner(owner);
    return [...this.#sessions.values()].filter(s => sameOwner(s.owner, owner)).map(s => this.#info(s));
  }
  runShellAvailability(language: string | undefined): RunShellAvailability {
    const tag = language?.trim().toLowerCase() ?? "";
    const env = spawnPathEnv();
    const exists = this.dependencies.shellExists ?? existsSync;
    const path = searchPathFolders(env, this.#platform);
    const find = (name: string, first: readonly string[] = []): string | null => {
      const candidates = isAbsolute(name) ? [name] : [...first, ...path.map(directory => join(directory, name))];
      return candidates.find(exists) ?? null;
    };
    if (this.#platform === "win32") {
      const executable = tag === "pwsh" ? "pwsh.exe" : /^(?:powershell|ps1)$/.test(tag) ? "powershell.exe"
        : /^(?:cmd|bat)$/.test(tag) || !tag ? "cmd.exe" : null;
      if (!executable) return { available: false, reason: `Unsupported shell: ${tag}` };
      const system = env.SystemRoot ?? env.SYSTEMROOT;
      const candidates = [...path.map(directory => win32.join(directory, executable)),
        ...(system ? [win32.join(system, "System32", executable)] : [])];
      return candidates.some(exists) ? { available: true } : { available: false, reason: `${executable} is unavailable` };
    }
    if (!["bash", "sh", "shell", "console", "zsh", ""].includes(tag))
      return { available: false, reason: `Unsupported shell: ${tag}` };
    const shell = this.#unixRunShell(tag, env.SHELL, find);
    return shell ? { available: true } : { available: false,
      reason: tag === "zsh" ? "zsh is unavailable" : `${tag === "sh" ? "/bin/sh" : "/bin/bash"} is unavailable` };
  }
  #unixRunShell(tag: string, loginShell: string | undefined,
    find: (name: string, first?: readonly string[]) => string | null): string | null {
    const name = basename(loginShell ?? "").toLowerCase();
    if (tag === "zsh") return name === "zsh" && loginShell ? find(loginShell) ?? find("zsh", ["/bin/zsh"])
      : find("zsh", ["/bin/zsh"]);
    if (/^(?:zsh|bash|sh|dash|ksh)$/u.test(name) && loginShell) {
      const installed = find(loginShell);
      if (installed) return installed;
    }
    return find(tag === "sh" ? "/bin/sh" : "/bin/bash");
  }
  #userProcess(command: string, language: string | undefined, operationId: string): UserProcess {
    const tag = language?.trim().toLowerCase() ?? "";
    const availability = this.runShellAvailability(tag);
    if (!availability.available) throw new TerminalPreDispatchError(availability.reason ?? "Shell is unavailable.");
    if (this.#platform === "win32") {
      if (/^(?:powershell|pwsh|ps1)$/.test(tag)) {
        // $? reflects the last command. A prior native failure may leave
        // LASTEXITCODE set even when the block finishes successfully.
        const script = `$global:LASTEXITCODE = $null; & {\n${command}\n}; $agencSuccess = $?; ` +
          `if ($agencSuccess) { exit 0 } ` +
          `elseif ($null -ne $global:LASTEXITCODE -and $global:LASTEXITCODE -ne 0) { exit [int]$global:LASTEXITCODE } ` +
          `else { exit 1 }`;
        return { shell: tag === "pwsh" ? "pwsh.exe" : "powershell.exe", args: ["-Command", script], command, operationId };
      }
      return { shell: "cmd.exe", args: ["/d", "/s", "/c", command], command, operationId };
    }
    const env = spawnPathEnv();
    const exists = this.dependencies.shellExists ?? existsSync;
    const path = searchPathFolders(env, this.#platform);
    const find = (name: string, first: readonly string[] = []): string | null =>
      (isAbsolute(name) ? [name] : [...first, ...path.map(directory => join(directory, name))]).find(exists) ?? null;
    const shell = this.#unixRunShell(tag, env.SHELL, find)!;
    return { shell, args: /^(?:sh|dash)$/u.test(basename(shell)) ? ["-c", command] : ["-l", "-i", "-c", command], command, operationId };
  }
  /** A click is the user's authorization. This path never uses an agent tool gate. */
  runUserBlock(owner: DesktopSurfaceOwner, command: string, language?: string): { terminalId: string; operationId: string } {
    validateSurfaceOwner(owner);
    checkInput(command);
    if (!command.trim()) throw new Error("A command is required.");
    if (unsafeRunText(command)) throw new Error("This command contains hidden characters.");
    const window = BrowserWindow.fromId(owner.windowId);
    if (window === null || window.isDestroyed()) throw new TerminalPreDispatchError("The owning Desktop window is closed.");
    const operationId = randomUUID();
    const userProcess = this.#userProcess(command, language, operationId);
    const prior = [...this.#sessions.values()].reverse().find(s => sameOwner(s.owner, owner)
      && s.state === "exited" && s.userCommand === command);
    const id = prior?.id ?? randomUUID();
    const result = this.start(owner.windowId, id, owner.cwd, 100, 28, owner, undefined, userProcess);
    if (!result.ok) throw new (result.noEffect ? TerminalPreDispatchError : Error)(result.error);
    const order = this.#runOrder.get(owner.sessionId) ?? [];
    if (prior) {
      for (let index = order.length - 1; index >= 0; index -= 1) if (order[index]?.terminalId === id) order.splice(index, 1);
    }
    order.push({ terminalId: id, operationId });
    this.#runOrder.set(owner.sessionId, order);
    this.showOwned(owner, id);
    return { terminalId: id, operationId };
  }
  readUserBlock(owner: DesktopSurfaceOwner, id: string, operationId: string): {
    text: string; state: TerminalState; commandExitCode?: number; error?: string;
  } {
    const session = this.#owned(owner, id);
    const run = session.userRuns.get(operationId);
    if (!run) throw new Error("Command run is not owned by this Desktop session.");
    const available = session.cursor - session.output.length;
    if (run.scannedCursor < available) {
      run.scannedCursor = available;
      run.stripped = "";
      run.visibleCursors = [];
      run.scanner = new TerminalControlScanner();
    }
    if (run.scannedCursor < session.cursor) {
      const raw = session.output.slice(run.scannedCursor - available);
      run.stripped += run.scanner.scan(raw, run.scannedCursor, run.visibleCursors);
      run.scannedCursor = session.cursor;
    }
    // The PTY ring may have moved since the previous poll. Keep the cached
    // visible prefix aligned with the raw bytes still retained by that ring.
    let left = 0, right = run.visibleCursors.length;
    while (left < right) {
      const middle = (left + right) >>> 1;
      if (run.visibleCursors[middle]! < available) left = middle + 1;
      else right = middle;
    }
    const remove = Math.max(left, run.stripped.length - MAX_OUTPUT);
    if (remove > 0) {
      run.stripped = run.stripped.slice(remove);
      run.visibleCursors = run.visibleCursors.slice(remove);
    }
    return { text: run.stripped, state: session.state,
      ...(run.exitCode === undefined ? {} : { commandExitCode: run.exitCode }) };
  }
  /** Human input is private even when the child process echoes it. */
  redactionInputOwned(owner: DesktopSurfaceOwner, id: string): readonly string[] | null {
    const session = this.#owned(owner, id);
    if (!session.userOperationId) return [];
    if (session.userInputOverflow) return null;
    return [...session.userInputMasks, session.userInputLine].filter(Boolean);
  }
  redactionCutOwned(owner: DesktopSurfaceOwner, id: string): TerminalRedactionCut {
    return this.#owned(owner, id).redactionBoundary.cut;
  }
  #recordUserInput(session: Session, data: string): void {
    if (session.userInputOverflow) return;
    session.userInputSize += data.length;
    if (session.userInputSize > MAX_RECORDED_USER_INPUT) {
      session.userInputOverflow = true;
      session.userInputMasks.clear();
      session.userInputLine = "";
      return;
    }
    for (const chunk of data.split(/[\r\n]/u)) if (chunk.length >= 3) session.userInputMasks.add(chunk);
    for (const char of data) {
      if (char === "\r" || char === "\n") {
        if (session.userInputLine) session.userInputMasks.add(session.userInputLine);
        session.userInputLine = "";
      } else if (char === "\b" || char === "\x7f") {
        session.userInputLine = session.userInputLine.slice(0, -1);
      } else if (char >= " ") session.userInputLine += char;
    }
    if (session.userInputMasks.size > MAX_RECORDED_USER_PATTERNS) {
      session.userInputOverflow = true;
      session.userInputMasks.clear();
      session.userInputLine = "";
    }
  }
  openOwned(owner: DesktopSurfaceOwner, options: { cols?: number; rows?: number; shell?: RunShell } = {}): TerminalInfo {
    try {
      validateSurfaceOwner(owner);
      const window = BrowserWindow.fromId(owner.windowId);
      if (window === null || window.isDestroyed()) throw new Error("The owning Desktop window is closed.");
    } catch (error) { throw new TerminalPreDispatchError(error instanceof Error ? error.message : String(error)); }
    const id = randomUUID();
    const result = this.start(owner.windowId, id, owner.cwd, options.cols ?? 100, options.rows ?? 28, owner, options.shell);
    if (!result.ok) throw new (result.noEffect ? TerminalPreDispatchError : Error)(result.error);
    const info = this.#info(this.#owned(owner, id));
    this.#send(owner.windowId, "agenc:terminalOpened", info);
    this.#requestOpen?.("pane");
    return info;
  }
  #read(session: Session, options: { cursor?: number; maxChars?: number } = {}, raw = false): TerminalRead {
    const maxChars = boundedSize(options.maxChars ?? 8000, 1, MAX_OUTPUT);
    const cursor = options.cursor ?? Math.max(0, session.cursor - maxChars);
    if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > session.cursor) throw new Error("Invalid terminal output cursor.");
    const available = session.cursor - session.output.length;
    const startCursor = Math.max(cursor, available, session.cursor - maxChars);
    const output = session.output.slice(startCursor - available);
    return { ...this.#info(session), text: raw ? output : stripAnsi(output), startCursor, truncated: startCursor > cursor };
  }
  readOwned(owner: DesktopSurfaceOwner, id: string, options: { cursor?: number; maxChars?: number } = {}): TerminalRead {
    // Desktop tools redact after interpreting terminal controls. Keep the
    // original bytes here so carriage returns cannot split a secret name.
    return this.#read(this.#owned(owner, id), options, true);
  }
  attachForWindow(windowId: number, id: string, cols: number, rows: number): TerminalRead {
    this.assertWindowOwner(windowId, id);
    this.resize(id, cols, rows);
    return this.#read(this.#sessions.get(id)!, { cursor: 0, maxChars: MAX_OUTPUT }, true);
  }
  writeOwned(owner: DesktopSurfaceOwner, id: string, data: string): TerminalInfo {
    let session: Session;
    try {
      checkInput(data);
      session = this.#owned(owner, id);
      if (session.collecting) throw new Error("A terminal run is collecting output; wait before sending more agent input.");
      if (session.state === "exited") throw new Error("Terminal is closed.");
    } catch (error) {
      throw new TerminalPreDispatchError(error instanceof Error ? error.message : String(error));
    }
    // Owned input can answer an interactive tracked command. Keep its exact
    // completion marker; input or a visible prompt alone never establishes idle.
    // Human writes still invalidate tracking because they can change the shell.
    session.state = "unknown";
    session.pty.write(data);
    return this.#info(session);
  }
  closeOwned(owner: DesktopSurfaceOwner, id: string): { id: string; closed: true } {
    try { this.#owned(owner, id); } catch (error) { throw new TerminalPreDispatchError(error instanceof Error ? error.message : String(error)); }
    this.kill(id);
    return { id, closed: true };
  }
  write(id: string, data: string): void {
    checkInput(data);
    const session = this.#sessions.get(id);
    if (session === undefined || session.state === "exited") throw new Error("Terminal is closed.");
    if (session.userOperationId && session.state === "running") {
      // User input goes only to this Run's process; only onExit completes it.
      this.#recordUserInput(session, data);
      session.pty.write(data);
      return;
    }
    // Human input remains possible, but is never proof the shell is idle.
    session.state = "unknown";
    session.operation = null;
    session.pty.write(data);
  }
  resize(id: string, cols: number, rows: number): void {
    const session = this.#sessions.get(id);
    if (session === undefined || session.state === "exited") return;
    try { session.pty.resize(boundedSize(cols, 2, 1000), boundedSize(rows, 1, 1000)); } catch { /* exited */ }
  }
  kill(id: string): void {
    const session = this.#sessions.get(id);
    if (session === undefined) return;
    this.#sessions.delete(id);
    if (session.owner) {
      const order = this.#runOrder.get(session.owner.sessionId);
      if (order) {
        const remaining = order.filter(entry => entry.terminalId !== id);
        if (remaining.length) this.#runOrder.set(session.owner.sessionId, remaining);
        else this.#runOrder.delete(session.owner.sessionId);
      }
    }
    session.state = "exited";
    if (this.#foreground === id) this.#foreground = null;
    try { session.pty.kill(); } catch { /* already gone */ }
    this.#send(session.windowId, "agenc:terminalClosed", { id });
    this.#ended(id);
  }

  async runOwned(owner: DesktopSurfaceOwner, id: string, command: string, timeoutMs = 30_000,
    operationId = randomUUID()): Promise<TerminalRead & {
    operationId: string; commandExitCode?: number; timedOut: boolean;
  }> {
    let session: Session;
    let duration: number;
    // Only these preflight checks can attest no effect. A write failure may
    // have delivered input and must remain an uncertain result.
    try {
      checkInput(command);
      if (!command.trim()) throw new Error("A command is required.");
      session = this.#owned(owner, id);
      if (session.collecting || session.state !== "idle") throw new Error("Terminal is not known idle. Read it or explicitly open another terminal; the command was not sent.");
      if (!session.supportsTrackedRun) throw new Error("Tracked terminal_run requires a supported POSIX shell; use explicit terminal_type instead.");
      duration = boundedSize(timeoutMs, 1, 600_000);
    } catch (error) {
      throw new TerminalPreDispatchError(error instanceof Error ? error.message : String(error));
    }
    const operation: Operation = { id: operationId };
    const cursor = session.cursor;
    session.collecting = true;
    session.state = "running";
    session.operation = operation;
    this.#send(session.windowId, "agenc:terminalAgent", { id, driving: true });
    try {
      // A compound command prevents the completion line becoming an interactive
      // program's stdin. Syntax errors/exit/exec may omit the marker: remain unknown.
      session.pty.write(`{\n${command}\n}; printf '\\033]777;agenc;${operation.id};%s\\007' "$?"\r`);
      const deadline = Date.now() + duration;
      const exited = (): boolean => session.state === "exited";
      let lastCursor = session.cursor;
      let quietSince = Date.now();
      while (Date.now() < deadline && operation.exitCode === undefined && !exited()) {
        await new Promise(resolve => setTimeout(resolve, 50));
        if (session.cursor !== lastCursor) { lastCursor = session.cursor; quietSince = Date.now(); }
        if (session.cursor > cursor && Date.now() - quietSince >= 600) break;
      }
      if (operation.exitCode === undefined && !exited()) session.state = "unknown";
      return { ...this.#read(session, { cursor, maxChars: 40_000 }, true), operationId: operation.id,
        ...(operation.exitCode === undefined ? {} : { commandExitCode: operation.exitCode }), timedOut: Date.now() >= deadline };
    } catch (error) { session.state = "unknown"; throw error; }
    finally { session.collecting = false; this.#send(session.windowId, "agenc:terminalAgent", { id, driving: false }); }
  }

  /** Compatibility while callers migrate. Never create or mutate a global shell. */
  async read(maxChars: number): Promise<string> {
    const session = this.#foreground === null ? undefined : this.#sessions.get(this.#foreground);
    return session === undefined ? "No terminal is open." : this.#read(session, { maxChars }).text;
  }
  async type(_data: string): Promise<string> { throw new Error("Explicit terminal ID and trusted session ownership are required."); }
  async run(_command: string, _timeoutMs: number): Promise<string> { throw new Error("Explicit terminal ID and trusted session ownership are required."); }
  killForWindow(windowId: number): void { for (const s of this.#sessions.values()) if (s.windowId === windowId) this.kill(s.id); }
  killAll(): void { for (const id of [...this.#sessions.keys()]) this.kill(id); }
  #send(windowId: number, channel: string, payload: unknown): void {
    const window = BrowserWindow.fromId(windowId);
    if (window !== null && !window.isDestroyed()) window.webContents.send(channel, payload);
  }
}

export function registerTerminalIpc(host: TerminalHost, updateWorkGate?: UpdateWorkGate,
  ownerForWindow?: (windowId: number) => DesktopSurfaceOwner | null,
  ownerForSession?: (windowId: number, sessionId: string) => DesktopSurfaceOwner | null): void {
  const windowFor = (event: IpcMainInvokeEvent): BrowserWindow => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win === null || event.senderFrame !== win.webContents.mainFrame) throw new Error("Untrusted terminal sender.");
    return win;
  };
  const ownedWindow = (event: IpcMainInvokeEvent, id: string): BrowserWindow => {
    const win = windowFor(event); host.assertWindowOwner(win.id, id); return win;
  };
  ipcMain.handle("agenc:terminalStart", (event, { id, cwd, cols, rows }: { id: string; cwd?: string; cols: number; rows: number }) => {
    const win = windowFor(event);
    const owner = ownerForWindow?.(win.id) ?? null;
    const start = () => host.start(win.id, id, owner?.cwd ?? cwd, cols, rows, owner);
    return updateWorkGate ? updateWorkGate.run(async () => start()) : start();
  });
  ipcMain.handle("agenc:terminalList", event => host.listForWindow(windowFor(event).id));
  ipcMain.handle("agenc:terminalAttach", (event, { id, cols, rows }: { id: string; cols: number; rows: number }) =>
    host.attachForWindow(ownedWindow(event, id).id, id, cols, rows));
  ipcMain.handle("agenc:terminalWrite", (event, { id, data }: { id: string; data: string }) => { ownedWindow(event, id); host.write(id, data); });
  ipcMain.handle("agenc:terminalResize", (event, { id, cols, rows }: { id: string; cols: number; rows: number }) => { ownedWindow(event, id); host.resize(id, cols, rows); });
  ipcMain.handle("agenc:terminalKill", (event, id: string) => { ownedWindow(event, id); host.kill(id); });
  ipcMain.handle("agenc:terminalFocus", (event, id: string) => { ownedWindow(event, id); host.setForeground(id); });
  const userOwner = (event: IpcMainInvokeEvent, sessionId: string): DesktopSurfaceOwner => {
    const owner = ownerForSession?.(windowFor(event).id, sessionId);
    if (!owner) throw new Error("Desktop session is unavailable.");
    return owner;
  };
  ipcMain.handle("agenc:terminalAvailable", event => { windowFor(event); return host.available; });
  ipcMain.handle("agenc:terminalRunShells", event => {
    windowFor(event);
    const tags = process.platform === "win32" ? ["powershell", "pwsh", "ps1", "cmd", "bat"]
      : ["bash", "zsh", "sh", "shell", "console"];
    return Object.fromEntries(tags.map(tag => [tag, host.runShellAvailability(tag)]));
  });
  // This is a user action from the main renderer. The renderer also has raw
  // terminalWrite IPC for the visible pane, so an IPC activation token would
  // not form a real privilege boundary. Keep keyboard button activation.
  ipcMain.handle("agenc:terminalRunBlock", (event, { sessionId, command, language }: { sessionId: string; command: string; language?: string }) =>
    host.runUserBlock(userOwner(event, sessionId), command, language));
  ipcMain.handle("agenc:terminalReadBlock", (event, { sessionId, terminalId, operationId }: { sessionId: string; terminalId: string; operationId: string }) =>
    host.readUserBlock(userOwner(event, sessionId), terminalId, operationId));
  ipcMain.handle("agenc:terminalShow", (event, { sessionId, terminalId }: { sessionId: string; terminalId: string }) =>
    host.showOwned(userOwner(event, sessionId), terminalId));
}
