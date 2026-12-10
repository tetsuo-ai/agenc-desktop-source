/**
 * The relaunch helper, run for real: plain Node plays the app's executable in
 * Node mode, and small Node scripts play the old and new app bundles. Each
 * fake app records the command line, environment and folder it was started
 * with, so these tests prove the relaunch keeps all three.
 */
import { execFileSync, spawn, type SpawnOptions } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RELAUNCH_HELPER_SOURCE, heldMessage, relaunchFiles, settleRelaunch, startRelaunchHelper, type RelaunchParameters } from "../src/main/macRelaunch.js";
import { buildSync } from "esbuild";
import { constants } from "node:fs";
import { startMacInstance } from "../src/main/macUpdateStartup.js";
import { retireBackups } from "../src/main/macRelaunchHelper.mjs";
import { stagingRoot } from "../src/main/macBundleInstall.js";

const roots: string[] = [];
const holders: Array<{ kill(): boolean }> = [];
afterEach(async () => {
  for (const holder of holders.splice(0)) holder.kill();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

interface Launch { readonly version: string; readonly argv: string[]; readonly env: Record<string, string>; readonly cwd: string; readonly pid: number }

/** macOS CoreFoundation adds this to every process that lacks it; it is not something the helper passed. */
const withoutSystemAdditions = (env: Record<string, string>): Record<string, string> => {
  const copy = { ...env };
  delete copy.__CF_USER_TEXT_ENCODING;
  return copy;
};

type Mode = "confirm" | "crash" | "exit" | "lose-lock" | "moved" | "busy-lock" | "release-lock";

async function inspectorFor(root: string): Promise<string> {
  const inspector = join(root, "bundle-processes");
  const failures = `
  const counter = ${JSON.stringify(join(root, "scans"))};
  let n = 0;
  try { n = Number(fs.readFileSync(counter, 'utf8')); } catch {}
  n += 1;
  fs.writeFileSync(counter, String(n));
  try {
    const plan = JSON.parse(fs.readFileSync(${JSON.stringify(join(root, "scan-failures"))}, 'utf8'));
    if ((plan.from !== undefined && n >= plan.from) || (plan.only && plan.only.includes(n))) { console.error('fixture scan failure'); process.exit(1); }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }`;
  if (process.platform === "darwin") {
    // The real inspector, behind a wrapper that can fail chosen scans.
    const real = join(root, "bundle-processes-real");
    execFileSync("/usr/bin/cc", [resolve("packaging/macos/bundle-processes.c"), "-o", real]);
    await writeFile(inspector, `#!${process.execPath}
const fs = require('node:fs');
if (process.argv[2] === 'all') {${failures}
}
const result = require('node:child_process').spawnSync(${JSON.stringify(real)}, process.argv.slice(2), { stdio: 'inherit' });
process.exit(result.status ?? 1);
`, { mode: 0o755 });
  } else {
    // Limit Linux inspection to processes created by this fixture.
    await writeFile(inspector, `#!${process.execPath}
const fs = require('node:fs');
const [selector, ...paths] = process.argv.slice(2);
if (selector === '--exchange') {
  const script = "import ctypes, os, sys; libc = ctypes.CDLL(None, use_errno=True); sys.exit(libc.renameat2(-100, os.fsencode(sys.argv[1]), -100, os.fsencode(sys.argv[2]), 2) != 0)";
  process.exit(require('node:child_process').spawnSync('python3', ['-c', script, ...paths]).status ?? 1);
}
if (selector === '--path') {
  // The test's process table first (pid to path); the kernel's own table only for processes it did not list.
  try { const entry = JSON.parse(fs.readFileSync(${JSON.stringify(join(root, "procs.json"))}, 'utf8'))[paths[0]]; if (entry && entry.path) { console.log(entry.path); process.exit(0); } } catch {}
  try { console.log(fs.readlinkSync('/proc/' + paths[0] + '/exe')); process.exit(0); } catch { process.exit(1); }
}
if (selector === 'all') {${failures}
}
const pids = selector === 'all' ? fs.readFileSync(${JSON.stringify(join(root, "pids"))}, 'utf8').trim().split(/\\s+/) : [selector];
for (const pid of new Set(pids.filter(Boolean))) {
  let exe;
  try { exe = fs.readlinkSync('/proc/' + pid + '/exe'); } catch { continue; }
  if (paths.some(path => exe === path || exe.startsWith(path + '/'))) console.log(pid);
}
`, { mode: 0o755 });
  }
  return inspector;
}

async function fakeApp(bundle: string, version: string, mode: Mode, root: string): Promise<void> {
  const macos = join(bundle, "Contents", "MacOS");
  await mkdir(macos, { recursive: true });
  await copyFile(process.execPath, join(macos, "AgenC"), constants.COPYFILE_FICLONE);
  const script = `
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const root = ${JSON.stringify(root)};
const version = ${JSON.stringify(version)};
const mode = ${JSON.stringify(mode)};
const bundle = path.dirname(path.dirname(path.dirname(process.execPath)));
const stage = path.join(path.dirname(bundle), ".AgenC-update.noindex");
const lock = path.join(root, "profile", "SingletonLock");
const owner = require("os").hostname() + "-" + process.pid;
fs.appendFileSync(path.join(root, "pids"), process.pid + "\\n");
fs.appendFileSync(path.join(root, "launches.jsonl"), JSON.stringify({ version, argv: process.argv.slice(1),
  env: process.env, cwd: process.cwd(), pid: process.pid }) + "\\n");
function takeLock() { fs.symlinkSync(owner, lock); }
function report() { fs.writeFileSync(path.join(stage, "started.json"), JSON.stringify({ version, pid: process.pid })); }
if (mode === "crash") process.exit(3);
if (mode === "busy-lock" || mode === "release-lock") {
  fs.symlinkSync(require("os").hostname() + "-" + ${process.pid}, lock);
  if (mode === "release-lock") {
    spawn(${JSON.stringify(process.execPath)}, ["-e", "setTimeout(() => require('fs').unlinkSync(process.argv[1]), 1100)", lock],
      { detached: true, stdio: "ignore" }).unref();
  }
  // A report from this PID would be the wrong executable as well.
  fs.writeFileSync(path.join(stage, "started.json"), JSON.stringify({ version, pid: ${process.pid} }));
  process.exit(3);
}
if (mode === "lose-lock" || mode === "moved") {
  if (process.argv.at(-1) !== "winner") {
    spawn(process.execPath, [...process.argv.slice(1), "winner"], { detached: true, stdio: "ignore" }).unref();
    const until = Date.now() + 2000;
    while (!fs.existsSync(lock + ".ready") && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    process.exit(mode === "moved" ? 3 : 0);
  }
  takeLock();
  if (mode === "lose-lock") setTimeout(report, 900);
  else {
    // The executable vnode moves. Its original argv still names the install.
    fs.mkdirSync(path.join(stage, "failed"), { recursive: true });
    fs.renameSync(bundle, path.join(stage, "failed", "AgenC.app"));
    process.on("SIGTERM", () => {
      fs.writeFileSync(path.join(root, "stopped"), fs.existsSync(path.join(stage, "failed", "AgenC.app")) ? "still in place" : "already removed");
      fs.unlinkSync(lock);
      process.exit(0);
    });
  }
  fs.writeFileSync(lock + ".ready", "");
} else {
  takeLock();
  if (mode === "confirm") report();
}
setTimeout(() => { if (fs.readlinkSync(lock) === owner) fs.unlinkSync(lock); }, 2000);
`;
  await writeFile(join(bundle, "Contents", "fixture.cjs"), script);
  await writeFile(join(bundle, "Contents", "version"), version);
}

async function lab(options: {
  newMode: Mode; stage?: boolean | "missing-executable" | "unstartable"; appLifetimeMs?: number; waitExitMs?: number; graceMs?: number;
  failParking?: boolean; holder?: "leaves" | "stays" | "tree"; busyWaitMs?: number; lateHolder?: boolean; removeStagedAfterMs?: number;
  scanFailures?: { from?: number; only?: number[] }; manyHolders?: number; psName?: string; foreignLock?: boolean; contender?: "incoming" | "legacy" | "legacy-both"; remainingContent?: boolean; changeStageAfterReady?: boolean; interruptExchange?: "before" | "after";
} = { newMode: "confirm" }) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "agenc-relaunch-")));
  roots.push(root);
  const applications = join(root, "Applications");
  const bundle = join(applications, "AgenC.app");
  const launches = join(root, "launches.jsonl");
  const log = join(root, "updates.log");
  const staging = stagingRoot(bundle);
  const staged = join(staging, "staged", "0.2.0", "AgenC.app");
  const inspector = await inspectorFor(root);
  if (options.contender) {
    buildSync({ platform: "node", bundle: true, outfile: join(root, "contender.cjs"), stdin: { resolveDir: process.cwd(), contents: `
      import fs from "node:fs";
      import { hostname } from "node:os";
      import { startMacInstance } from "./src/main/macUpdateStartup";
      const root = ${JSON.stringify(root)}, stage = ${JSON.stringify(staging)};
      const requestLock = () => { fs.symlinkSync(hostname() + "-" + process.pid, root + "/profile/SingletonLock"); return true; };
      fs.appendFileSync(root + "/pids", process.pid + "\\n");
      const won = ${options.contender !== "incoming"} ? requestLock() : startMacInstance({
        executable: process.execPath, version: "0.2.0", profile: root + "/profile", inspector: ${JSON.stringify(inspector)},
        parentPid: process.ppid, requestLock
      });
      if (won) fs.writeFileSync(stage + "/started.json", JSON.stringify({version:"0.2.0",pid:process.pid}));
      fs.writeFileSync(root + "/contender-result", String(won ? process.pid : 0));
      if (won) setTimeout(() => {}, 12000);
    ` } });
  }
  await writeFile(join(root, "pids"), "");
  await mkdir(join(root, "profile"));
  const bootstrap = join(root, "boot.cjs");
  await writeFile(bootstrap, "require(require('node:path').join(require('node:path').dirname(process.execPath), '..', 'fixture.cjs'));");
  await fakeApp(bundle, "0.1.0", "exit", root);
  if (options.stage === "missing-executable") {
    // A verified directory whose executable has disappeared.
    await mkdir(staged, { recursive: true });
  } else if (options.stage !== false) await fakeApp(staged, "0.2.0", options.newMode, root);
  if (options.stage === "unstartable") {
    await writeFile(join(staged, "Contents", "MacOS", "AgenC"), "#!/missing-fixture-interpreter\n");
  }
  await mkdir(staging, { recursive: true });
  if (options.remainingContent) await writeFile(join(staging, "keep"), "another attempt owns this");
  await writeFile(launches, "");
  // A program that runs from the installed bundle after the app has quit (an agent's Market bridge).
  // Its parent is this test process; a fake ps reads the kernel's own tables the way /bin/ps would on a Mac.
  const psTool = join(root, "ps");
  const table = join(root, "procs.json");
  // Answers `-o ppid= -p N` and `-o ucomm= -p N` from the table the test writes (pid to ppid, ucomm, path). Anything
  // the table does not say comes from the real /bin/ps, the same tool the helper uses on a Mac. Never /proc.
  await writeFile(psTool, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const field = args[1].replace('=', '');
const pid = args[args.length - 1];
fs.appendFileSync(${JSON.stringify(join(root, "ps-args"))}, args.join(' ') + '\\n');
let entry = {};
try { entry = JSON.parse(fs.readFileSync(${JSON.stringify(table)}, 'utf8'))[pid] || {}; } catch {}
if (entry[field] !== undefined) { console.log(String(entry[field])); process.exit(0); }
const real = require('node:child_process').spawnSync('/bin/ps', args, { encoding: 'utf8' });
process.stdout.write(real.stdout || '');
process.exit(real.status ?? 1);
`, { mode: 0o755 });
  const procs: Record<string, { ppid?: number; ucomm?: string; path?: string }> = {
    [process.pid]: { ucomm: options.psName ?? "node", path: process.execPath },
  };
  let holder: ReturnType<typeof spawn> | undefined;
  const appExecutable = join(bundle, "Contents", "MacOS", "AgenC");
  if (options.holder === "tree") {
    // A program of the bundle that starts another one: the child's parent is from the bundle.
    // The child lists itself in the process table before it appears in the pid list.
    const child = `const fs = require('node:fs'); const table = ${JSON.stringify(table)}; let all = {}; try { all = JSON.parse(fs.readFileSync(table, 'utf8')); } catch {} all[process.pid] = { ucomm: 'ChildName', path: process.execPath }; fs.writeFileSync(table, JSON.stringify(all)); fs.appendFileSync(${JSON.stringify(join(root, "pids"))}, process.pid + '\\n'); setTimeout(() => {}, 60000)`;
    holder = spawn(appExecutable, ["-e", `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { stdio: 'ignore' }); setTimeout(() => {}, 60000)`], { stdio: "ignore" });
    procs[holder.pid!] = { ppid: process.pid, ucomm: "HolderName", path: appExecutable };
    await writeFile(join(root, "pids"), holder.pid + "\n");
    await writeFile(table, JSON.stringify(procs));
    holders.push(holder);
  } else if (options.holder) {
    holder = spawn(appExecutable, ["-e", `setTimeout(() => {}, ${options.holder === "leaves" ? 2500 : 60_000})`], { stdio: "ignore" });
    procs[holder.pid!] = { ppid: process.pid, ucomm: "HolderName", path: appExecutable };
    await writeFile(join(root, "pids"), holder.pid + "\n");
    await writeFile(table, JSON.stringify(procs));
    holders.push(holder);
  }
  if (options.manyHolders) {
    const extra = Array.from({ length: options.manyHolders }, () => spawn(appExecutable, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" }));
    for (const one of extra) { procs[one.pid!] = { ppid: process.pid, ucomm: "HolderName", path: appExecutable }; holders.push(one); }
    await writeFile(join(root, "pids"), extra.map(one => one.pid).join("\n") + "\n");
    await writeFile(table, JSON.stringify(procs));
  }
  if (options.lateHolder) setTimeout(() => {
    const late = spawn(appExecutable, ["-e", "setTimeout(() => {}, 2000)"], { stdio: "ignore" });
    holders.push(late);
    void writeFile(join(root, "pids"), holder!.pid + "\n" + late.pid + "\n");
  }, 1000);
  if (options.removeStagedAfterMs) setTimeout(() => { void rm(staged, { recursive: true, force: true }); }, options.removeStagedAfterMs);
  if (options.scanFailures) await writeFile(join(root, "scan-failures"), JSON.stringify(options.scanFailures));
  if (options.foreignLock) await symlink("foreign-1", join(root, "profile", "SingletonLock"));
  const launchFolder = join(root, "launched from here");
  await mkdir(launchFolder);
  const cwd = await realpath(launchFolder);
  // The running app: a process the helper must wait for.
  const lifetime = options.changeStageAfterReady ? 60_000 : options.appLifetimeMs ?? 700;
  const running = spawn(process.execPath, ["-e", `setTimeout(() => {}, ${lifetime})`], { stdio: "ignore" });
  const files = relaunchFiles(staging);
  if (options.remainingContent) {
    await writeFile(join(root, "legacy-target"), "keep");
    await symlink(join(root, "legacy-target"), files.script);
  }
  const fixture = join(staged, "Contents", "fixture.cjs");
  const hash = createHash("sha256").update(await readFile(fixture).catch(() => "")).digest("hex").slice(0, 40);
  const parameters: RelaunchParameters = {
    pid: running.pid!, bundle, staged, profile: join(root, "profile"), inspector,
    previous: join(files.previous, "AgenC.app"), failed: join(files.failed, "AgenC.app"),
    executable: "Contents/MacOS/AgenC", requirement: `cdhash H"${hash}"`,
    argv: [bootstrap, "--user-data-dir=/tmp/lab profile", "--use-mock-keychain", "--remote-debugging-port=9555", "a b  c"],
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", AGENC_HOME: "/tmp/lab home", ONLY_IN_THE_LAB: "1", MULTILINE: "one\ntwo" },
    cwd, fromVersion: "0.1.0", toVersion: "0.2.0",
    swapFile: files.swapFile, startedFile: files.startedFile, rollbackFile: files.rollbackFile,
    cleanup: [join(staging, "staged.json"), files.script], log,
    waitExitMs: options.waitExitMs ?? 15_000, confirmMs: 3000, graceMs: options.graceMs ?? 200,
    ps: psTool, ...(options.holder || options.foreignLock || options.manyHolders ? { busyWaitMs: options.busyWaitMs ?? 10_000 } : {}),
  };
  const interrupt = options.interruptExchange;
  const contenderMode = options.contender;
  const failParking = options.failParking;
  const spawnHelper = (runtime: string, args: string[], options: SpawnOptions) => {
    expect(runtime.startsWith(staging + "/")).toBe(false);
    expect(args).toEqual(["--input-type=module", "-e", RELAUNCH_HELPER_SOURCE]);
    return spawn(runtime, ["--require", resolve("tests/fixtures/mac-relaunch-tools.cjs"), ...args], { ...options, env: { ...options.env, INTERRUPT_EXCHANGE: interrupt, CONTENDER_ROOT: root, CONTENDER_MODE: contenderMode, FAIL_PARKING: failParking ? "1" : undefined } });
  };
  const helper = await startRelaunchHelper({ runtime: process.execPath, parameters, spawn: spawnHelper as typeof spawn });
  if (options.changeStageAfterReady) {
    await writeFile(fixture, "// changed before activation\n");
    running.kill();
  }
  const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
  for (let waited = 0; alive(helper) && waited < 25_000; waited += 100) await new Promise(resolve => setTimeout(resolve, 100));
  expect(alive(helper)).toBe(false);
  running.kill();
  const read = async (): Promise<Launch[]> => (await readFile(launches, "utf8")).split("\n").filter(Boolean).map(line => JSON.parse(line) as Launch);
  // A copy started last runs on after the helper exits; give it time to record itself.
  const recorded = async (expected = 0): Promise<Launch[]> => {
    for (let waited = 0; waited < 5_000; waited += 100) {
      const launched = await read();
      if (launched.length >= expected) return launched;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return read();
  };
  const exists = async (path: string): Promise<boolean> => stat(path).then(() => true, () => false);
  return { root, bundle, staging, files, parameters, recorded, exists, version: async () => readFile(join(bundle, "Contents", "version"), "utf8"),
    log: async () => readFile(log, "utf8") };
}

describe("macOS relaunch helper", () => {
  it("swaps the update in after the app quits and starts it with the same arguments, environment and folder", async () => {
    const f = await lab({ newMode: "confirm" });
    expect(await f.version()).toBe("0.2.0");
    const launches = await f.recorded(1);
    expect(launches.map(launch => launch.version)).toEqual(["0.2.0"]);
    expect(launches[0]!.argv).toEqual(f.parameters.argv);
    expect(withoutSystemAdditions(launches[0]!.env)).toEqual(f.parameters.env);
    expect(launches[0]!.cwd).toBe(f.parameters.cwd);
    // The old copy is deleted only after the new one reported in.
    expect(await f.exists(f.files.previous)).toBe(false);
    expect(await f.exists(join(f.staging, "staged"))).toBe(false);
    for (const file of [f.files.swapFile, f.files.startedFile, f.files.rollbackFile, f.files.script]) expect(await f.exists(file)).toBe(false);
    expect(await f.exists(f.staging)).toBe(false);
    const log = await f.log();
    expect(log).toContain("waiting for AgenC 0.1.0");
    expect(log).toContain("moved AgenC 0.2.0 into place");
    expect(log).toMatch(/AgenC 0\.2\.0 started \(pid \d+ reported in\); removed AgenC 0\.1\.0/);
    // The parameters carry the environment; the log never does.
    expect(log).not.toContain("ONLY_IN_THE_LAB");
  }, 40_000);

  it.each(["before", "after"] as const)("keeps the installed executable launchable if killed %s the exchange", async interruptExchange => {
    const f = await lab({ newMode: "confirm", interruptExchange });
    const expected = interruptExchange === "before" ? "0.1.0" : "0.2.0";
    expect(await f.version()).toBe(expected);
    expect(await f.recorded()).toEqual([]);
    const executable = join(f.bundle, f.parameters.executable);
    expect(execFileSync(executable, ["-p", "1 + 1"], { encoding: "utf8" }).trim()).toBe("2");
  }, 40_000);

  it("keeps a staging root with remaining content after a successful update", async () => {
    const f = await lab({ newMode: "confirm", remainingContent: true });
    expect(await f.version()).toBe("0.2.0");
    expect(await readdir(f.staging)).toEqual(["keep"]);
    expect(await readFile(join(f.staging, "keep"), "utf8")).toBe("another attempt owns this");
    expect(await readFile(join(f.root, "legacy-target"), "utf8")).toBe("keep");
  }, 40_000);

  it("refuses a symlinked staging root without changing its target", async () => {
    const root = await mkdtemp(join(tmpdir(), "agenc-relaunch-link-"));
    roots.push(root);
    const bundle = join(root, "AgenC.app");
    const staging = stagingRoot(bundle);
    const target = join(root, "keep");
    await mkdir(target);
    await writeFile(join(target, "staged.json"), "keep");
    await symlink(target, staging);
    const files = relaunchFiles(staging);
    const helper = spawn(process.execPath, ["--input-type=module", "-e", RELAUNCH_HELPER_SOURCE], { stdio: ["pipe", "ignore", "ignore"] });
    const exited = once(helper, "exit");
    const parameters: RelaunchParameters = {
      ...files, pid: process.pid, bundle, staged: join(staging, "staged"), executable: "Contents/MacOS/AgenC", requirement: "test",
      argv: [], env: {}, cwd: root, profile: join(root, "profile"), inspector: join(root, "bundle-processes"), fromVersion: "0.1.0", toVersion: "0.2.0",
      cleanup: [join(staging, "staged.json")], log: join(root, "updates.log"), waitExitMs: 0, confirmMs: 0, graceMs: 0,
    };
    helper.stdin.end(JSON.stringify({ ...parameters, tools: join(root, "helper") }));
    expect((await exited)[0]).toBe(1);
    await expect(startRelaunchHelper({ runtime: process.execPath, parameters })).rejects.toThrow(/not a directory/);
    expect((await lstat(staging)).isSymbolicLink()).toBe(true);
    expect(await readdir(target)).toEqual(["staged.json"]);
    expect(await readFile(join(target, "staged.json"), "utf8")).toBe("keep");
    expect(await readFile(join(root, "updates.log"), "utf8")).toContain("the update staging folder is not a directory");
  });

  it("puts the old copy back and starts it again when the new version quits before reporting in", async () => {
    const f = await lab({ newMode: "crash" });
    expect(await f.version()).toBe("0.1.0");
    const launches = await f.recorded(2);
    expect(launches.map(launch => launch.version)).toEqual(["0.2.0", "0.1.0"]);
    for (const launch of launches) {
      expect(launch.argv).toEqual(f.parameters.argv);
      expect(withoutSystemAdditions(launch.env)).toEqual(f.parameters.env);
    }
    const rollback = JSON.parse(await readFile(f.files.rollbackFile, "utf8")) as Record<string, string>;
    expect(rollback).toMatchObject({ failedVersion: "0.2.0", restoredVersion: "0.1.0" });
    expect(rollback.reason).toContain("quit before it finished starting");
    expect(await f.exists(f.files.previous + "/AgenC.app")).toBe(false);
    expect(await f.exists(f.files.failed + "/AgenC.app")).toBe(false);
    // Nothing of the failed update is kept for a later try: only the record of it.
    for (const leftover of [join(f.staging, "staged"), f.files.script, f.files.swapFile]) expect(await f.exists(leftover)).toBe(false);
    expect(await readdir(f.staging)).toEqual(["rollback.json"]);
    expect(await f.log()).toContain("restoring AgenC 0.1.0");
    // The restored copy reads the record and will not try that version in the app again.
    const settled = await settleRelaunch({ root: f.staging, version: "0.1.0" });
    expect(settled.rollback).toMatchObject({ failedVersion: "0.2.0" });
    expect((await settleRelaunch({ root: f.staging, version: "0.2.0" })).rollback).toBeNull();
    expect(await f.exists(f.files.rollbackFile)).toBe(false);
    expect(await f.exists(f.staging)).toBe(false);
  }, 40_000);

  it("keeps the installed copy when the staged executable is missing", async () => {
    const f = await lab({ newMode: "confirm", stage: "missing-executable" });
    expect(await f.version()).toBe("0.1.0");
    expect((await f.recorded(1)).map(launch => launch.version)).toEqual(["0.1.0"]);
    expect(await f.exists(f.files.swapFile)).toBe(false);
    expect(await f.exists(f.parameters.previous)).toBe(false);
    expect(await f.log()).toContain("could not swap bundles");
  }, 40_000);

  it("restores the previous copy when the verified executable cannot start", async () => {
    const f = await lab({ newMode: "confirm", stage: "unstartable" });
    expect(await f.version()).toBe("0.1.0");
    expect((await f.recorded(1)).map(launch => launch.version)).toEqual(["0.1.0"]);
    expect(JSON.parse(await readFile(f.files.rollbackFile, "utf8"))).toMatchObject({ failedVersion: "0.2.0", restoredVersion: "0.1.0" });
    expect(await f.log()).toContain("could not start AgenC 0.2.0");
  }, 40_000);

  it("refuses a staged copy changed after the helper received the image pin", async () => {
    const f = await lab({ newMode: "confirm", changeStageAfterReady: true });
    expect(await f.version()).toBe("0.1.0");
    expect((await f.recorded(1)).map(launch => launch.version)).toEqual(["0.1.0"]);
    expect(await f.exists(f.files.swapFile)).toBe(false);
    expect(await f.exists(f.parameters.previous)).toBe(false);
    expect(await f.log()).toContain("could not swap bundles");
  }, 40_000);

  it("keeps the update when another copy of the new version reports in for the one it started", async () => {
    const f = await lab({ newMode: "lose-lock", graceMs: 50 });
    const launches = await f.recorded(2);
    expect(launches).toHaveLength(2);
    expect(await f.log()).toContain("pid " + launches[1]!.pid + " reported in");
    expect(await f.version()).toBe("0.2.0");
    expect(await f.exists(f.files.rollbackFile)).toBe(false);
    expect(await f.exists(f.files.previous)).toBe(false);
    expect(await f.log()).toMatch(/AgenC 0\.2\.0 started \(pid \d+ reported in\); removed AgenC 0\.1\.0/);
  }, 40_000);

  it.each(["incoming", "legacy", "legacy-both"] as const)("reconciles a %s launch inside the rollback exchange", async contender => {
    const f = await lab({ newMode: "crash", contender });
    const owner = Number(await readFile(join(f.root, "contender-result"), "utf8"));
    try {
      if (contender === "incoming") {
        expect(owner).toBe(0);
        expect(await f.version()).toBe("0.1.0");
        expect(await f.log()).toContain("confirmed AgenC 0.1.0 started again");
      } else {
        expect(owner).toBeGreaterThan(0);
        expect(await f.version()).toBe("0.2.0");
        expect(await f.exists(f.files.rollbackFile)).toBe(false);
        if (contender === "legacy-both") expect(await f.exists(f.parameters.previous)).toBe(true);
        expect((await f.recorded()).map(l => l.version)).toEqual(["0.2.0"]);
      }
    } finally { if (owner > 0) process.kill(owner); }
  }, 40000);

  it("keeps the private backup outside the cleanup scan when parking fails", async () => {
    const f = await lab({ newMode: "crash", failParking: true });
    expect(await f.version()).toBe("0.1.0");
    const applications = join(f.root, "Applications");
    const tools = (await readdir(applications)).find(name => name.startsWith(".agenc-relaunch-"));
    expect(tools).toBeDefined();
    expect(await readFile(join(applications, tools!, "AgenC.app/Contents/version"), "utf8")).toBe("0.2.0");
    expect(await f.log()).toContain("confirmed AgenC 0.1.0 started again");
  }, 40000);

  it("stops a competing process after its executable moves into the failed bundle", async () => {
    const f = await lab({ newMode: "moved" });
    expect(await readFile(join(f.root, "stopped"), "utf8")).toBe("still in place");
    expect(await f.version()).toBe("0.1.0");
    expect(await f.log()).toContain("confirmed AgenC 0.1.0 started again");
  }, 40_000);

  it("keeps both bundles and a foreign lock holder during restore", async () => {
    const f = await lab({ newMode: "busy-lock", waitExitMs: 1200, appLifetimeMs: 150 });
    expect(await f.version()).toBe("0.2.0");
    expect(await f.exists(f.parameters.previous)).toBe(true);
    expect(await f.exists(f.files.rollbackFile)).toBe(false);
    expect(await f.log()).toContain("restore deferred");
  }, 40_000);

  it("restores and confirms the previous app after the other owner releases the lock", async () => {
    const f = await lab({ newMode: "release-lock" });
    expect(await f.version()).toBe("0.1.0");
    expect(await f.log()).toContain("confirmed AgenC 0.1.0 started again");
    expect((await f.recorded(2)).map(launch => launch.version)).toEqual(["0.2.0", "0.1.0"]);
  }, 40_000);

  it("changes nothing and starts the old copy again when the staged update is missing", async () => {
    const f = await lab({ newMode: "confirm", stage: false });
    expect(await f.version()).toBe("0.1.0");
    expect((await f.recorded(1)).map(launch => launch.version)).toEqual(["0.1.0"]);
    expect(await f.log()).toContain("the staged update is missing");
  }, 40_000);

  it("changes nothing when the app does not quit", async () => {
    const f = await lab({ newMode: "confirm", appLifetimeMs: 4_000, waitExitMs: 800 });
    expect(await f.version()).toBe("0.1.0");
    expect(await f.recorded()).toEqual([]);
    expect(await f.exists(join(f.staging, "staged", "0.2.0", "AgenC.app"))).toBe(true);
    expect(await f.log()).toContain("did not quit");
  }, 40_000);
});

describe("a program that still runs from the bundle after the app quit", () => {
  it("waits for it to leave, then swaps the update in", async () => {
    const f = await lab({ newMode: "confirm", holder: "leaves" });
    expect(await f.version()).toBe("0.2.0");
    expect((await f.recorded(1)).map(launch => launch.version)).toEqual(["0.2.0"]);
    const log = await f.log();
    expect(log).toMatch(/waiting up to \d+ s for 1 program\(s\) to quit: pid \d+ parent \d+ \(node[^)]*\) runs Contents\/MacOS\/AgenC/);
    expect(log).toContain("moved AgenC 0.2.0 into place");
    expect(await f.exists(f.files.heldFile)).toBe(false);
  }, 40_000);

  it("keeps the update staged when it never leaves, names it in the log and leaves a record the app reads", async () => {
    const f = await lab({ newMode: "confirm", holder: "stays", busyWaitMs: 1500 });
    expect(await f.version()).toBe("0.1.0");
    expect((await f.recorded(1)).map(launch => launch.version)).toEqual(["0.1.0"]);
    expect(await f.exists(join(f.staging, "staged", "0.2.0", "AgenC.app"))).toBe(true);
    const log = await f.log();
    expect(log).toMatch(/still in use after 2 s; the update stays staged. Held by: pid \d+ parent \d+ \(node[^)]*\) runs Contents\/MacOS\/AgenC/);
    // Never arguments or environment.
    expect(log).not.toContain("setTimeout");
    expect(log).not.toContain("ONLY_IN_THE_LAB");
    const record = JSON.parse(await readFile(f.files.heldFile, "utf8"));
    expect(record).toMatchObject({ version: "0.2.0", from: "0.1.0", kinds: ["agent"] });
    expect(record.holders).toEqual([{ pid: expect.any(Number), ppid: process.pid, executable: "Contents/MacOS/AgenC", parent: expect.stringMatching(/^node/), kind: "agent" }]);
    // The relaunched app (0.1.0) reads it once, says so in one line and removes it.
    const settled = await settleRelaunch({ root: f.staging, version: "0.1.0" });
    expect(settled.held?.version).toBe("0.2.0");
    expect(heldMessage(settled.held!)).toBe("The update did not install because an agent connected to Market was still using AgenC. Close that agent's session, then relaunch to try again.");
    expect(await f.exists(f.files.heldFile)).toBe(false);
    expect((await settleRelaunch({ root: f.staging, version: "0.1.0" })).held).toBeNull();
  }, 40_000);

  it("says a program when the kind is not known or mixed", () => {
    const plain = "The update did not install because a program was still using AgenC. Relaunch to try again.";
    expect(heldMessage({ kinds: [] })).toBe(plain);
    expect(heldMessage({ kinds: ["other"] })).toBe(plain);
    expect(heldMessage({ kinds: ["agent", "other"] })).toBe(plain);
  });

  it("asks the kernel for the path and ps for the parent's accounting name, never for comm or arguments", async () => {
    const f = await lab({ newMode: "confirm", holder: "stays", busyWaitMs: 1000 });
    const calls = (await readFile(join(f.root, "ps-args"), "utf8")).trim().split("\n");
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call).toMatch(/^-o (ppid|ucomm)= -p \d+$/);
  }, 40_000);

  it("names the parent by the parent's own pid, not by the holder's name", async () => {
    const f = await lab({ newMode: "confirm", holder: "stays", busyWaitMs: 1000, psName: "ParentName" });
    const log = await f.log();
    expect(log).toMatch(/parent \d+ \(ParentName\) runs/);
    expect(log).not.toContain("(HolderName)");
    expect(JSON.parse(await readFile(f.files.heldFile, "utf8")).holders[0]).toMatchObject({ ppid: process.pid, parent: "ParentName" });
    const calls = (await readFile(join(f.root, "ps-args"), "utf8")).trim().split("\n");
    expect(calls).toContain(`-o ucomm= -p ${process.pid}`);
  }, 40_000);

  it("describes at most 5 holders and counts the rest", async () => {
    const f = await lab({ newMode: "confirm", manyHolders: 7, busyWaitMs: 1000 });
    const record = JSON.parse(await readFile(f.files.heldFile, "utf8"));
    expect(record.holders).toHaveLength(5);
    expect(record.more).toBe(2);
    expect(await f.log()).toContain(" and 2 more");
  }, 40_000);

  it("logs only plain characters and at most 64 of them for a parent that calls itself anything", async () => {
    const title = "npm exec some-agent --api-key sk/abc \"$(id)\" `x` <b>;" + "z".repeat(200);
    const f = await lab({ newMode: "confirm", holder: "stays", busyWaitMs: 1000, psName: title });
    const log = await f.log();
    const held = log.split("Held by: ")[1]!;
    const parent = /parent \d+ \((.*)\) runs/.exec(held)![1]!;
    expect(parent).toMatch(/^[A-Za-z0-9 ._()/-]{1,64}$/);
    expect(parent.length).toBe(64);
    const record = JSON.parse(await readFile(f.files.heldFile, "utf8"));
    expect(record.holders[0].parent).toBe(parent);
    expect(parent).not.toMatch(/[$`"<>;]/);
  }, 40_000);

  it("keeps a bare parent name as it is", async () => {
    const f = await lab({ newMode: "confirm", holder: "stays", busyWaitMs: 1000, psName: "claude" });
    expect(JSON.parse(await readFile(f.files.heldFile, "utf8")).holders[0].parent).toBe("claude");
  }, 40_000);

  it("does not call a program an agent when its parent runs from the bundle", async () => {
    const f = await lab({ newMode: "confirm", holder: "tree", busyWaitMs: 1500 });
    const record = JSON.parse(await readFile(f.files.heldFile, "utf8"));
    expect(record.holders.map((holder: { kind: string }) => holder.kind).sort()).toEqual(["agent", "other"]);
    expect(record.kinds.sort()).toEqual(["agent", "other"]);
    expect(heldMessage(record)).toContain("a program was still using AgenC");
  }, 40_000);

  it("names a held profile lock when no process runs from the bundle", async () => {
    const f = await lab({ newMode: "confirm", foreignLock: true, busyWaitMs: 1000 });
    expect(await f.version()).toBe("0.1.0");
    const record = JSON.parse(await readFile(f.files.heldFile, "utf8"));
    expect(record.holders).toEqual([{ pid: 0, ppid: 0, executable: "profile lock", parent: "unknown", kind: "other" }]);
    expect(await f.log()).toContain("runs profile lock");
  }, 40_000);

  it("keeps waiting when a second launch starts during the wait, and swaps once both are gone", async () => {
    const f = await lab({ newMode: "confirm", holder: "leaves", lateHolder: true });
    expect(await f.version()).toBe("0.2.0");
    expect(await f.exists(f.files.heldFile)).toBe(false);
  }, 40_000);

  it("keeps the old copy running when the staged bundle is removed during the wait", async () => {
    const f = await lab({ newMode: "confirm", holder: "leaves", removeStagedAfterMs: 800 });
    expect(await f.version()).toBe("0.1.0");
    expect(await f.log()).toMatch(/could not swap bundles|the staged update is missing/);
    expect((await f.recorded(1)).map(launch => launch.version)).toEqual(["0.1.0"]);
  }, 40_000);

  it("scans again once when the inspector fails during the wait", async () => {
    const f = await lab({ newMode: "confirm", holder: "leaves", scanFailures: { only: [2] } });
    expect(await f.version()).toBe("0.2.0");
  }, 40_000);

  it("gives up with what is known when the inspector keeps failing, and still leaves a record", async () => {
    const f = await lab({ newMode: "confirm", holder: "stays", scanFailures: { from: 2 }, busyWaitMs: 1000 });
    expect(await f.version()).toBe("0.1.0");
    const log = await f.log();
    expect(log).toContain("could not check which programs still use AgenC");
    expect(log).toContain("the update stays staged");
    // A failed scan is not told as a busy program.
    expect(log).not.toContain("still in use after");
    const record = JSON.parse(await readFile(f.files.heldFile, "utf8"));
    expect(record).toMatchObject({ version: "0.2.0", kinds: ["unknown"], holders: [] });
    expect(heldMessage(record)).toBe("The update did not install because AgenC could not check which programs were still using it. Relaunch to try again.");
    expect((await f.recorded(1)).map(launch => launch.version)).toEqual(["0.1.0"]);
  }, 40_000);

  it("stops waiting by the clock, not by counting rounds", async () => {
    const started = Date.now();
    await lab({ newMode: "confirm", holder: "stays", busyWaitMs: 1500 });
    // The lab itself takes a few seconds; the wait is 1.5 s, not a multiple of the inspector's time.
    expect(Date.now() - started).toBeLessThan(20_000);
  }, 40_000);
});

describe("held.json is read as untrusted", () => {
  const staging = async () => {
    const root = await mkdtemp(join(tmpdir(), "agenc-held-"));
    roots.push(root);
    const dir = join(root, "x-update.noindex");
    await mkdir(dir);
    return dir;
  };

  it("cleans a planted record instead of failing, and removes it", async () => {
    const dir = await staging();
    const planted = { version: "9.9.9", kinds: ["agent", "any text", 7], holders: [
      { pid: "x", kind: "any text", executable: "a\nb", parent: "p" },
      { pid: 42, ppid: -3, kind: "agent", executable: "Contents/MacOS/AgenC\u0000$(id)", parent: "claude" },
      ...Array.from({ length: 50 }, (_, index) => ({ pid: index + 1, ppid: 1, kind: "other", executable: "e", parent: "p" })),
    ] };
    await writeFile(join(dir, "held.json"), JSON.stringify(planted));
    const { held } = await settleRelaunch({ root: dir, version: "0.1.0" });
    expect(held!.kinds).toEqual(["agent"]);
    expect(held!.holders.length).toBeLessThanOrEqual(20);
    expect(held!.holders[0]).toEqual({ pid: 42, ppid: 0, executable: "Contents/MacOS/AgenC(id)", parent: "claude", kind: "agent" });
    await expect(lstat(join(dir, "held.json"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps the time only as an ISO time, and accepts the unknown kind", async () => {
    const dir = await staging();
    await writeFile(join(dir, "held.json"), JSON.stringify({ version: "9.9.9", kinds: ["unknown"], at: "2026-12-10T17:14:15.161Z; rm -rf $(id)" }));
    const { held } = await settleRelaunch({ root: dir, version: "0.1.0" });
    expect(held!.kinds).toEqual(["unknown"]);
    expect(held!.at).toBe("2026-12-10T17:14:15.161Z-");
  });

  it("accepts a record with no holders at all", async () => {
    const dir = await staging();
    await writeFile(join(dir, "held.json"), JSON.stringify({ version: "9.9.9", kinds: [] }));
    expect((await settleRelaunch({ root: dir, version: "0.1.0" })).held).toMatchObject({ version: "9.9.9", kinds: [], holders: [] });
  });

  it("does not block on a pipe or read a large file", async () => {
    const dir = await staging();
    execFileSync("mkfifo", [join(dir, "held.json")]);
    expect((await settleRelaunch({ root: dir, version: "0.1.0" })).held).toBeNull();
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "held.json"), JSON.stringify({ version: "9.9.9", kinds: [], pad: "x".repeat(100_000) }));
    expect((await settleRelaunch({ root: dir, version: "0.1.0" })).held).toBeNull();
  });
});

describe("settling a relaunch at startup", () => {
  it("removes an empty root left by an older version and tolerates it already being gone", async () => {
    const root = await mkdtemp(join(tmpdir(), "agenc-relaunch-settle-"));
    roots.push(root);
    const bundle = join(root, "AgenC.app");
    const staging = stagingRoot(bundle);
    await mkdir(staging);
    const options = { root: staging, bundle, version: "0.1.12", pid: 1 };
    await settleRelaunch(options);
    await expect(lstat(staging)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(settleRelaunch(options)).resolves.toEqual({ rollback: null, held: null });
  });

  it("does not follow a staging root symlink during startup cleanup", async () => {
    const root = await mkdtemp(join(tmpdir(), "agenc-relaunch-settle-"));
    roots.push(root);
    const bundle = join(root, "AgenC.app");
    const staging = stagingRoot(bundle);
    const target = join(root, "keep");
    await mkdir(join(target, "previous"), { recursive: true });
    await symlink(target, staging);
    await settleRelaunch({ root: staging + "/", version: "0.1.12" });
    expect((await lstat(staging)).isSymbolicLink()).toBe(true);
    expect(await readdir(target)).toEqual(["previous"]);
  });

  it("keeps a backup when a process appears between the first and final scans", async () => {
    const root = await mkdtemp(join(tmpdir(), "agenc-last-scan-"));
    roots.push(root);
    const previous = join(root, "previous");
    await mkdir(previous, { mode: 0o750 });
    const mode = (await stat(previous)).mode;
    const inspector = join(root, "bundle-processes");
    await writeFile(inspector, `#!${process.execPath}
const fs = require("node:fs");
try { fs.accessSync(${JSON.stringify(previous)}, fs.constants.X_OK); }
catch { console.log(1234); }
`, { mode: 0o755 });
    expect(await retireBackups(root, inspector)).toBe(false);
    expect((await stat(previous)).mode).toBe(mode);
    expect(await readdir(root)).toEqual(expect.arrayContaining(["previous"]));
  });

  it("preserves a live helper's report and reclaims the backup after that helper exits", async () => {
    const root = await mkdtemp(join(tmpdir(), "agenc-late-report-"));
    roots.push(root);
    const bundle = join(root, "AgenC.app");
    const staging = stagingRoot(bundle);
    const files = relaunchFiles(staging);
    await mkdir(join(files.previous, "AgenC.app"), { recursive: true });
    const inspector = join(root, "bundle-processes");
    await writeFile(inspector, "#!/bin/sh\nif [ \"$1\" != all ]; then echo \"$1\"; fi\n", { mode: 0o755 });
    const version = "0.1.26";
    const swap = { from: "0.1.25", to: version, bundle, profile: root, helperPid: process.pid };
    await writeFile(files.swapFile, JSON.stringify(swap));
    await symlink(hostname() + "-" + process.pid, join(root, "SingletonLock"));
    await writeFile(files.startedFile, JSON.stringify({ version, pid: process.pid }));
    const options = { root: staging, version, install: { bundle, executable: "Contents/MacOS/AgenC", inspector, profile: root } };
    await settleRelaunch(options);
    expect(await readdir(staging)).toEqual(expect.arrayContaining(["started.json", "previous", "swap.json"]));
    await writeFile(files.swapFile, JSON.stringify({ ...swap, helperPid: 2147483647 }));
    await settleRelaunch(options);
    await expect(lstat(staging)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("takes over a legacy swap from the lock owner now running in previous", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "agenc-legacy-lock-")));
    roots.push(root);
    const inspector = await inspectorFor(root);
    const bundle = join(root, "AgenC.app");
    const executable = join(bundle, "Contents/MacOS/AgenC");
    const files = relaunchFiles(stagingRoot(bundle));
    await mkdir(join(bundle, "Contents/MacOS"), { recursive: true });
    await copyFile(process.execPath, executable, constants.COPYFILE_FICLONE);
    const old = spawn(executable, ["-e", "setTimeout(() => {}, 20000)"], { stdio: "ignore" });
    const exited = once(old, "exit");
    try {
      await once(old, "spawn");
      await mkdir(files.previous, { recursive: true });
      await rename(bundle, join(files.previous, "AgenC.app"));
      await mkdir(join(bundle, "Contents/MacOS"), { recursive: true });
      await copyFile(process.execPath, executable, constants.COPYFILE_FICLONE);
      await symlink(hostname() + "-" + old.pid, join(root, "SingletonLock"));
      await writeFile(files.swapFile, JSON.stringify({ from: "0.1.24", to: "0.1.26", bundle }));
      const boot = join(root, "boot.cjs");
      buildSync({ stdin: { resolveDir: process.cwd(), contents: `
        import { startMacInstance } from "./src/main/macUpdateStartup";
        import { lockOwner } from "./src/main/macRelaunchHelper.mjs";
        const [profile, inspector] = process.argv.slice(2);
        startMacInstance({ executable: process.execPath, version: "0.1.26", profile, inspector, parentPid: process.ppid,
          requestLock: () => lockOwner(profile) === 0 });
      ` }, platform: "node", bundle: true, outfile: boot });
      const incoming = spawn(executable, [boot, root, inspector], { stdio: "ignore" });
      expect((await once(incoming, "exit"))[0]).toBe(0);
      expect((await exited)[1]).toBe("SIGTERM");
      expect(JSON.parse(await readFile(files.startedFile, "utf8"))).toEqual({ version: "0.1.26", pid: incoming.pid });
      expect(await readFile(join(root, "updates.log"), "utf8")).toContain("stopping previous bundle lock owner pid=" + old.pid);
    } finally { old.kill(); }
  });

  it.each(["wrong version", "another bundle", "another profile"])("ignores a swap for %s", async mismatch => {
    const root = await mkdtemp(join(tmpdir(), "agenc-wrong-swap-"));
    roots.push(root);
    const bundle = join(root, "AgenC.app");
    const files = relaunchFiles(stagingRoot(bundle));
    await mkdir(stagingRoot(bundle));
    await writeFile(files.swapFile, JSON.stringify({ from: "0.1.24", to: mismatch === "wrong version" ? "0.1.25" : "0.1.26",
      bundle: mismatch === "another bundle" ? root : bundle, profile: mismatch === "another profile" ? bundle : root }));
    startMacInstance({ executable: join(bundle, "Contents/MacOS/AgenC"), profile: root, version: "0.1.26", parentPid: process.ppid,
      requestLock: () => true, inspector: "/bin/false" });
    await expect(stat(files.startedFile)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("reports when a legacy helper writes its swap record after the winner starts", async () => {
    const root = await mkdtemp(join(tmpdir(), "agenc-late-swap-"));
    roots.push(root);
    const bundle = join(root, "AgenC.app");
    const executable = join(bundle, "Contents/MacOS/AgenC");
    const files = relaunchFiles(stagingRoot(bundle));
    await mkdir(files.previous, { recursive: true });
    await mkdir(join(bundle, "Contents/MacOS"), { recursive: true });
    await writeFile(executable, "");
    const inspector = join(root, "bundle-processes");
    await writeFile(inspector, "#!/bin/sh\necho \"$1\"\n", { mode: 0o755 });
    await symlink(hostname() + "-" + process.pid, join(root, "SingletonLock"));
    startMacInstance({ executable, profile: root, version: "0.1.26", parentPid: process.ppid, requestLock: () => true, inspector });
    await expect(lstat(files.startedFile)).rejects.toMatchObject({ code: "ENOENT" });
    await writeFile(files.swapFile, JSON.stringify({ from: "0.1.24", to: "0.1.26", bundle }));
    await expect.poll(async () => readFile(files.startedFile, "utf8").then(JSON.parse, () => null))
      .toEqual({ version: "0.1.26", pid: process.pid });
  });

  it.each([true, false])("writes the legacy marker only for the lock winner (won=%s)", async won => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "agenc-relaunch-settle-")));
    roots.push(root);
    const bundle = join(root, "AgenC.app");
    const staging = stagingRoot(bundle);
    const files = relaunchFiles(staging);
    await mkdir(join(files.previous, "AgenC.app"), { recursive: true });
    await writeFile(files.swapFile, JSON.stringify({ from: "0.1.24", to: "0.1.26", bundle }));
    await mkdir(join(bundle, "Contents/MacOS"), { recursive: true });
    await writeFile(join(bundle, "Contents/MacOS/AgenC"), "");
    const inspector = join(root, "bundle-processes");
    await writeFile(inspector, "#!/bin/sh\nprintf '%s\\n' \"$1\"\n", { mode: 0o755 });
    const options = { executable: join(bundle, "Contents/MacOS/AgenC"), profile: root, version: "0.1.26",
      parentPid: process.ppid, requestLock: () => won, inspector };
    expect(startMacInstance(options)).toBe(won);
    if (won) {
      expect(JSON.parse(await readFile(files.startedFile, "utf8"))).toEqual({ version: "0.1.26", pid: process.pid });
      await settleRelaunch({ root: staging, version: "0.1.26" });
      expect(await readdir(staging)).toEqual(expect.arrayContaining(["started.json", "swap.json", "previous"]));
    } else await expect(stat(files.startedFile)).rejects.toThrow();
    expect(await readFile(join(root, "updates.log"), "utf8")).toContain(`ppid=${process.ppid} source=`);
  });
});
