/**
 * The job room's check run by this app (`MarketHost.recheckRoom`): the program, arguments and environment the wallet
 * uses before it claims a stranger's public job, with this app in the wallet's place (jobRoom/walletLife.ts), so what
 * it finds is kept beside the wallet's own checks (`keepRoomCheckResult`) and read the same way (`readRoomCheck`).
 */
import { spawn } from "node:child_process";
import { selfTestFailure } from "./roomCheckWords.js";
import type { EarnReadiness } from "./earnReadiness.js";
import { MODEL_ADMISSION } from "../../shared/paidAgent.js";

/** A check told to stop closes its virtual computer first; one that has not after this long is ended. */
const STOP_MS = 15_000;

/** Run one check. Return a safe fallback if the launcher fails before it can save a result. */
export function runRoomCheck(readiness: EarnReadiness, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<ReturnType<typeof selfTestFailure> | null> {
  return new Promise((resolve) => {
    const [command, ...args] = readiness.argv;
    const check = spawn(command!, [...args, MODEL_ADMISSION, "admit", "external", "public"], {
      // The pipe closes with this app, whatever ends it, and that stops the check too.
      stdio: ["ignore", "pipe", "pipe", "pipe"],
      env: { ...env, AGENC_ROOM_CHECK_LOG_PID: String(process.pid), AGENC_JOB_WALLET_PID: String(process.pid) },
    });
    let stdout = "", stderr = "";
    check.stdout?.setEncoding("utf8").on("data", (chunk: string) => { stdout = (stdout + chunk).slice(-65536); });
    check.stderr?.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-4096); });
    let kill: NodeJS.Timeout | undefined;
    const stop = (): void => {
      check.kill("SIGTERM");
      kill ??= setTimeout(() => check.kill("SIGKILL"), STOP_MS);
    };
    const timer = setTimeout(stop, readiness.timeoutMs);
    const done = (): void => {
      clearTimeout(timer);
      clearTimeout(kill);
      signal.removeEventListener("abort", stop);
    };
    check.once("error", (error) => { done(); resolve(selfTestFailure(error)); });
    check.once("close", code => {
      done();
      resolve(code === 0 || signal.aborted ? null : selfTestFailure({ code, stdout, stderr, killed: !!kill }));
    });
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
}
