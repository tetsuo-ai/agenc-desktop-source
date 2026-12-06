import { spawn } from "node:child_process";
import {
  closeSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface FileBackedCommandResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly outputExceeded: boolean;
}

function readDescriptor(descriptor: number, bytes: number): string {
  const output = Buffer.allocUnsafe(bytes);
  let offset = 0;
  while (offset < bytes) {
    const count = readSync(descriptor, output, offset, bytes - offset, offset);
    if (count === 0) break;
    offset += count;
  }
  return output.subarray(0, offset).toString("utf8");
}

/**
 * Capture a short-lived CLI through regular files instead of pipes.
 *
 * Some Node CLIs call process.exit() immediately after writing a large JSON
 * document. Writes to a pipe are asynchronous, so the process can exit after
 * only one OS buffer reached the parent. A regular file is synchronous at
 * that boundary and preserves the complete document. On Unix the files are
 * unlinked immediately after opening, so a crash cannot leave their contents
 * behind. Windows keeps them in a private temp directory until completion.
 */
export async function runFileBackedCommand(options: {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly stdin?: string;
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  readonly signal?: AbortSignal;
}): Promise<FileBackedCommandResult> {
  options.signal?.throwIfAborted();
  let root: string | undefined;
  let stdoutFd: number | undefined;
  let stderrFd: number | undefined;

  try {
    root = mkdtempSync(join(tmpdir(), "agenc-cli-output-"));
    const stdoutPath = join(root, "stdout");
    const stderrPath = join(root, "stderr");
    stdoutFd = openSync(stdoutPath, "wx+", 0o600);
    stderrFd = openSync(stderrPath, "wx+", 0o600);
    if (process.platform !== "win32") {
      unlinkSync(stdoutPath);
      unlinkSync(stderrPath);
      rmSync(root, { recursive: true, force: true });
      root = undefined;
    }

    const result = await new Promise<{
      readonly code: number | null;
      readonly timedOut: boolean;
    }>((resolve, reject) => {
      const child = spawn(options.command, [...options.args], {
        windowsHide: true,
        cwd: options.cwd,
        env: options.env,
        stdio: [
          options.stdin !== undefined ? "pipe" : "ignore",
          stdoutFd!,
          stderrFd!,
        ],
      });
      if (options.stdin !== undefined && child.stdin !== null) {
        child.stdin.write(options.stdin);
        child.stdin.end();
      }

      let settled = false;
      let timedOut = false;
      let stopRequested = false;
      let forceKillTimer: NodeJS.Timeout | undefined;
      const requestStop = (): void => {
        if (
          stopRequested ||
          child.exitCode !== null ||
          child.signalCode !== null
        ) {
          return;
        }
        stopRequested = true;
        child.kill("SIGTERM");
        forceKillTimer = setTimeout(() => child.kill("SIGKILL"), 2_000);
        forceKillTimer.unref?.();
      };
      const cancel = (): void => requestStop();
      options.signal?.addEventListener("abort", cancel, { once: true });
      if (options.signal?.aborted) cancel();
      const timeoutTimer = setTimeout(() => {
        timedOut = true;
        requestStop();
      }, options.timeoutMs);
      timeoutTimer.unref?.();
      // Keep the file-backed transport bounded while the command is alive,
      // not only when it closes. The interval is deliberately coarse enough
      // to avoid main-process churn while still stopping runaway output long
      // before the command timeout.
      const outputLimitTimer = setInterval(() => {
        try {
          if (
            fstatSync(stdoutFd!).size + fstatSync(stderrFd!).size >
            options.maxOutputBytes
          ) {
            requestStop();
          }
        } catch {
          // Descriptor cleanup after close wins the race; close settles the
          // promise and the post-close size check remains authoritative.
        }
      }, 100);
      outputLimitTimer.unref?.();
      const clearTimers = (): void => {
        options.signal?.removeEventListener("abort", cancel);
        clearTimeout(timeoutTimer);
        clearInterval(outputLimitTimer);
        if (forceKillTimer !== undefined) clearTimeout(forceKillTimer);
      };

      child.once("error", (error) => {
        if (settled) return;
        settled = true;
        clearTimers();
        reject(error);
      });
      child.once("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimers();
        resolve({ code, timedOut });
      });
    });

    const stdoutBytes = fstatSync(stdoutFd).size;
    const stderrBytes = fstatSync(stderrFd).size;
    const outputExceeded = stdoutBytes + stderrBytes > options.maxOutputBytes;
    return {
      code: result.code,
      stdout: outputExceeded ? "" : readDescriptor(stdoutFd, stdoutBytes),
      stderr: outputExceeded ? "" : readDescriptor(stderrFd, stderrBytes),
      timedOut: result.timedOut,
      outputExceeded,
    };
  } finally {
    if (stdoutFd !== undefined) {
      try {
        closeSync(stdoutFd);
      } catch {
        // already closed
      }
    }
    if (stderrFd !== undefined) {
      try {
        closeSync(stderrFd);
      } catch {
        // already closed
      }
    }
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
  }
}
