/**
 * A walled program started with pipes (a chat, a sign-in check, a plan check) runs in a session of its own on
 * macOS. It then has no controlling terminal, so it cannot type into the terminal Desktop was started from
 * (TIOCSTI, measured from inside the wall on macOS 27.2), and it leads its own process group, so Desktop stops it
 * and every process it left in that group with one signal. Linux gets the session from bubblewrap's --new-session
 * (confinement.ts), and a stopped bwrap takes its whole PID namespace with it.
 */

import { spawn, type ChildProcess } from "node:child_process";

/** Whether a piped launch starts in a session of its own here. */
export const OWN_SESSION = process.platform === "darwin";

/** Sends `signal` to a program started here, and with OWN_SESSION to every process left in its process group. */
export function signalStarted(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    if (OWN_SESSION) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch { /* already gone */ }
}

export interface PipedRun {
  readonly stdout: string;
  /** The exit code, or null when it was ended by a signal or could not start. */
  readonly code: number | null;
  readonly timedOut: boolean;
  /** It wrote more than `maxBuffer` bytes, so it was ended. */
  readonly overflow: boolean;
}

/**
 * Runs a walled check to its end: no input, at most `maxBuffer` bytes of output read, ended with its group at
 * `timeoutMs`. What it leaves in its group when it exits is ended too.
 */
export function runPiped(file: string, args: readonly string[],
  options: { cwd: string; env: Record<string, string>; timeoutMs: number; maxBuffer: number }): Promise<PipedRun> {
  return new Promise(resolve => {
    let child: ChildProcess;
    try {
      child = spawn(file, [...args], { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "ignore"], detached: OWN_SESSION });
    } catch {
      resolve({ stdout: "", code: null, timedOut: false, overflow: false });
      return;
    }
    let stdout = "";
    let size = 0;
    let timedOut = false;
    let overflow = false;
    let done = false;
    const timer = setTimeout(() => { timedOut = true; signalStarted(child, "SIGKILL"); }, options.timeoutMs);
    child.stdout?.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > options.maxBuffer) {
        if (!overflow) { overflow = true; signalStarted(child, "SIGKILL"); }
        return;
      }
      stdout += chunk.toString("utf8");
    });
    const finish = (code: number | null): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ stdout, code, timedOut, overflow });
    };
    // Its group outlives it only by what it started: end that, so its output closes and nothing stays behind.
    child.on("exit", () => { if (OWN_SESSION) signalStarted(child, "SIGKILL"); });
    child.on("error", () => finish(null));
    child.on("close", code => finish(code));
  });
}
