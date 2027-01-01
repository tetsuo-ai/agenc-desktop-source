import { spawn as spawnChild } from "node:child_process";
import { OWN_SESSION, signalStarted } from "./ownSession.js";
import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import type { AgentProcess } from "./chat/engine.js";

/**
 * Hands on each line of a program that writes one JSON message per line. Only "\n" ends one: readline also cuts at
 * U+2028 and U+2029, which JSON leaves as they are inside a text, so such a message came as two unreadable halves.
 */
export function eachLine(input: Readable, listener: (line: string) => void): void {
  const decoder = new StringDecoder("utf8");
  let rest = "";
  const done = (line: string) => listener(line.endsWith("\r") ? line.slice(0, -1) : line);
  input.on("data", (chunk: Buffer | string) => {
    const text = typeof chunk === "string" ? chunk : decoder.write(chunk);
    let from = 0;
    for (let end = text.indexOf("\n"); end !== -1; end = text.indexOf("\n", from)) {
      const line = rest + text.slice(from, end);
      rest = "";
      from = end + 1;
      done(line);
    }
    rest += text.slice(from);
  });
  input.once("end", () => {
    const last = rest + decoder.end();
    rest = "";
    if (last !== "") done(last);
  });
}

/**
 * Starts a program with pipes, one line per message, and a bounded stderr tail. On macOS it gets a session of its own
 * (ownSession.ts): no terminal of Desktop's, and a stop reaches every process it left in its group.
 */
export function spawnPiped(file: string, args: readonly string[], options: { cwd: string; env: Record<string, string> }): AgentProcess {
  const child = spawnChild(file, [...args], { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"], detached: OWN_SESSION, windowsHide: true });
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString("utf8")).slice(-8000); });
  const lineListeners: Array<(line: string) => void> = [];
  const exitListeners: Array<(code: number | null, signal: NodeJS.Signals | null) => void> = [];
  let exited: { code: number | null; signal: NodeJS.Signals | null } | null = null;
  eachLine(child.stdout!, line => { for (const listener of lineListeners) listener(line); });
  const finish = (code: number | null, signal: NodeJS.Signals | null) => {
    if (exited !== null) return;
    exited = { code, signal };
    // What it left running in its group goes with it, even what ignored the stop's SIGTERM.
    if (OWN_SESSION) signalStarted(child, "SIGKILL");
    for (const listener of exitListeners) listener(code, signal);
  };
  child.on("exit", (code, signal) => finish(code, signal));
  child.on("error", (error) => { stderr += `\n${error.message}`; finish(null, null); });
  child.stdin?.on("error", () => { /* the process is gone: its exit is reported */ });
  return {
    write: line => { if (exited === null && child.stdin?.writable) child.stdin.write(`${line}\n`); },
    closeInput: () => { child.stdin?.end(); },
    onLine: listener => { lineListeners.push(listener); },
    onExit: listener => { if (exited !== null) listener(exited.code, exited.signal); else exitListeners.push(listener); },
    stderrTail: () => stderr,
    kill: signal => { if (exited === null) signalStarted(child, signal ?? "SIGTERM"); },
  };
}
