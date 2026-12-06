/**
 * Quitting while an agent may be doing a paid job, in a real Electron: the
 * quit wired as the app wires it (`createPaidJobQuit`, `endWithSystem`) holds
 * a person's quit while a job runs, and goes straight to the teardown when the
 * system ends it with a SIGTERM, so the system is never held up. Also: every
 * way the person opens the app again calls a waiting quit off.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

const MAIN = `
import { app, powerMonitor } from "electron";
import { createPaidJobQuit, endWithSystem } from "./src/main/paidJobQuit";
app.setPath("userData", process.env.FIXTURE_PROFILE);
const say = (line) => process.stdout.write(line + "\\n");
const quit = createPaidJobQuit({
  hideWindows() {},
  // A paid job that does not end by itself.
  finishPaidJobs(waiting) { waiting(); return new Promise(() => {}); },
  notify() { say("WAITING"); },
  show() {},
  tearDown() { say("TEARDOWN"); app.exit(0); },
});
endWithSystem(quit, { whenReady: () => app.whenReady(), onShutdown: (listener) => powerMonitor.on("shutdown", listener) });
app.on("before-quit", (event) => { event.preventDefault(); quit.quit(); });
app.whenReady().then(() => {
  process.stdin.on("data", (chunk) => { if (String(chunk).includes("quit")) app.quit(); });
  say("READY");
});
`;

const pause = (ms: number) => new Promise((resolveWait) => setTimeout(resolveWait, ms));

it("holds a person's quit for a paid job, and ends at once on SIGTERM", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-quit-signal-"));
  try {
    await build({
      stdin: { contents: MAIN, resolveDir: repo, sourcefile: "quit-main.ts", loader: "ts" },
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      outfile: join(directory, "main.cjs"),
      logLevel: "silent",
    });
    const env: NodeJS.ProcessEnv = { ...process.env, FIXTURE_PROFILE: join(directory, "profile") };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(electron, ["--headless", "--no-sandbox", "--disable-gpu", join(directory, "main.cjs")], {
      cwd: repo,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (data) => {
      out += String(data);
    });
    const exited = new Promise<number | null>((resolveExit) => child.once("exit", (code) => resolveExit(code)));
    const until = async (text: string, ms: number): Promise<boolean> => {
      for (const end = Date.now() + ms; Date.now() < end; ) {
        if (out.includes(text)) return true;
        await pause(50);
      }
      return out.includes(text);
    };
    try {
      expect(await until("READY", 40_000)).toBe(true);
      // The person quits while a job runs: the app waits, and says so.
      child.stdin.write("quit\n");
      expect(await until("WAITING", 10_000)).toBe(true);
      await pause(700);
      expect(out).not.toContain("TEARDOWN");
      // The system ends it: no wait, straight to the teardown.
      child.kill("SIGTERM");
      const code = await Promise.race([exited, pause(10_000).then(() => "still running")]);
      expect(out).toContain("TEARDOWN");
      expect(code).toBe(0);
    } finally {
      if (child.exitCode === null) child.kill("SIGKILL");
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 90_000);

it("calls a waiting quit off from every way the person opens the app again", async () => {
  const index = await readFile(join(repo, "src/main/index.ts"), "utf8");
  /** The body of the arrow or handler that starts at `start`, up to its first line that closes it. */
  const body = (start: string): string => {
    const at = index.indexOf(start);
    expect(at, start).toBeGreaterThan(-1);
    return index.slice(at, index.indexOf("\n    };", at) === -1 ? at + 600 : Math.min(index.indexOf("\n    };", at), at + 600));
  };
  // A second launch, the Dock, and the Market and update notices.
  expect(body('app.on("second-instance"')).toContain("stayOpenAfterAll()");
  expect(body('app.on("activate"')).toContain("stayOpenAfterAll()");
  expect(body("const openUpdateSettings")).toContain("stayOpenAfterAll()");
  // The notice now opens the exact job (F's deep link), and still keeps the app open.
  expect(body("openMarket: job =>")).toContain("stayOpenAfterAll()");
  // The quit's own notice, and the system's ending.
  expect(index).toContain("resume: () => marketHost.resumeAfterQuit()");
  const teardown = index.slice(index.indexOf("const tearDown ="), index.indexOf("const quitting = createPaidJobQuit"));
  expect(teardown).toMatch(/await marketHost\.beforeCoreShutdown\(\)[\s\S]*stopCore && bridge\.stop\(\)/);
  expect(teardown.indexOf("beforeCoreShutdown")).toBeLessThan(teardown.indexOf("const deadline"));
  expect(teardown.indexOf("app.releaseSingleInstanceLock()")).toBeGreaterThan(teardown.indexOf("release();"));
  expect(index).toMatch(/endWithSystem\(quitting, \{[\s\S]*powerMonitor\.on\("shutdown", listener\)/);
});
