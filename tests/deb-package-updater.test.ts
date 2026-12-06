import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync } from "node:fs";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { load as parseYaml } from "js-yaml";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ constructed: [] as unknown[] }));

// electron-updater's DebUpdater, reduced to what the subclass relies on: the
// download event it dispatches, the app adapter and the download cache.
vi.mock("electron-updater", async () => {
  const { EventEmitter: Emitter } = await import("node:events");
  class DebUpdater extends Emitter {
    readonly app = { relaunch: vi.fn(), quit: vi.fn() };
    readonly downloadedUpdateHelper = { clear: vi.fn(async () => undefined) };
    constructor(readonly options: unknown) {
      super();
      mocks.constructed.push(options);
    }
    dispatchUpdateDownloaded(event: unknown): void { this.emit("update-downloaded", event); }
    install(): boolean { return true; }
    doInstall(): boolean { return true; }
    quitAndInstall(): void { throw new Error("electron-updater's synchronous install must not run"); }
  }
  return { default: { DebUpdater } };
});

import {
  createDebPackageUpdater,
  DEB_UPDATE_HELPER,
  debInstallArguments,
  debInstallError,
  debInstallFailure,
  debManifestProof,
  downloadedPackage,
  PKEXEC,
  runDebInstall,
  startDebRelaunchHelper,
  type DebInstallRequest,
} from "../src/main/debPackageUpdater.js";
import { UpdateInstallError } from "../src/main/updateInstallError.js";

const repoRoot = resolve(import.meta.dirname, "..");
const digestBytes = createHash("sha512").update("agenc").digest();
const digest = digestBytes.toString("base64");
const request: DebInstallRequest = {
  packageFile: "/home/ada/.cache/agenc-desktop-updater/pending/AgenC-0.1.7-test.2-linux-amd64.deb",
  version: "0.1.7-test.2",
  proof: { manifestBase64: Buffer.from("signed channel bytes").toString("base64"), signatureBase64: Buffer.alloc(64, 5).toString("base64") },
};
const log = { info: vi.fn(), warn: vi.fn() };

afterEach(() => {
  mocks.constructed.length = 0;
  log.info.mockClear();
  log.warn.mockClear();
});

describe("what the .deb updater hands to the root helper", () => {
  it("runs only the packaged helper, with no shell, and never pkexec's terminal prompt", () => {
    expect(PKEXEC).toBe("/usr/bin/pkexec");
    expect(DEB_UPDATE_HELPER).toBe("/usr/lib/agenc-desktop/install-update");
    expect(debInstallArguments(request)).toEqual(["--disable-internal-agent", DEB_UPDATE_HELPER, request.packageFile,
      request.proof.manifestBase64, request.proof.signatureBase64]);
    // A path with spaces stays one argument: nothing goes through a shell.
    expect(debInstallArguments({ ...request, packageFile: "/home/Ada Lovelace/p.deb" })[2]).toBe("/home/Ada Lovelace/p.deb");
    for (const packageFile of ["relative/p.deb", "/tmp/a\nb.deb"]) {
      expect(() => debInstallArguments({ ...request, packageFile })).toThrow(/not usable/);
    }
  });

  it("requires the proof from the verified offer on the download event", () => {
    const event = {
      [debManifestProof]: request.proof, version: "0.1.7-test.2", downloadedFile: request.packageFile,
      files: [{ url: "AgenC-0.1.7-test.2-linux-amd64.deb", sha512: digest, size: 162_208_704 }],
    };
    expect(downloadedPackage(event)).toEqual(request);
    const { [debManifestProof]: _proof, ...withoutProof } = event;
    expect(downloadedPackage(withoutProof)).toBeNull();
    expect(downloadedPackage({ ...event, files: [{ url: "AgenC-0.1.7-test.2-linux-amd64.deb", sha512: digest }] } as never)).toBeNull();
    expect(downloadedPackage({ ...event, downloadedFile: "/tmp/AgenC.AppImage", files: [{ url: "AgenC.AppImage", sha512: digest, size: 1 }] })).toBeNull();
    expect(downloadedPackage({ ...event, files: [{ url: "other.deb", sha512: digest, size: 1 }] })).toBeNull();
  });
});

describe("how pkexec and the helper ended, in words the person can act on", () => {
  it.each([
    [126, "", false, "prompt-dismissed", "retry", /password prompt was closed/],
    [null, "", true, "prompt-unanswered", "retry", /not answered/],
    [127, "Error executing command as another user: No authentication agent found.\n", false, "no-prompt", "download-page", /cannot show the administrator password prompt/],
    [127, "pkexec must be setuid root\n", false, "no-prompt", "download-page", /cannot install the update itself\.$/],
    [127, "Error executing command as another user: Not authorized\n\nThis incident has been reported.\n", false, "not-authorized", "retry", /password was not accepted/],
    [11, "agenc-update: the package does not match the verified update\n", false, "package-mismatch", "download-again", /Download the update again/],
    [12, "agenc-update: the package is other, not agenc-desktop\n", false, "package-mismatch", "download-again", /discarded/],
    [14, "agenc-update: apt-get could not install the package\n", false, "package-manager", "retry", /package manager could not install AgenC 0\.1\.7/],
    [15, "", false, "package-manager", "retry", /Try again in a few minutes/],
    [10, "agenc-update: must run as root\n", false, "failed", "retry", /could not be installed/],
  ] as const)("exit %s", (code, stderr, timedOut, kind, next, words) => {
    expect(debInstallFailure(code, stderr, timedOut)).toBe(kind);
    const error = debInstallError(kind, "0.1.7", "detail for the log");
    expect(error).toBeInstanceOf(UpdateInstallError);
    expect(error.next).toBe(next);
    expect(error.message).toBe("detail for the log");
    expect(error.userMessage).toMatch(words);
    expect(error.userMessage).not.toContain(String.fromCodePoint(0x2014));
  });
});

class FakeChild extends EventEmitter {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly kill = vi.fn((signal?: string) => {
    queueMicrotask(() => this.emit("close", null, signal ?? "SIGTERM"));
    return true;
  });
}

function spawned() {
  const child = new FakeChild();
  const spawnProcess = vi.fn(() => child);
  return { child, spawnProcess: spawnProcess as unknown as typeof import("node:child_process").spawn, calls: spawnProcess.mock.calls as unknown[][] };
}

describe("running the helper through pkexec", () => {
  it("resolves when the helper installed the package, and knows when the password was accepted", async () => {
    const { child, spawnProcess, calls } = spawned();
    const onAuthorized = vi.fn();
    const running = runDebInstall(request, { spawnProcess, log, onAuthorized });
    expect(calls[0][0]).toBe(PKEXEC);
    expect(calls[0][1]).toEqual(debInstallArguments(request));
    const spawnOptions = calls[0][2] as { stdio: unknown; env: Record<string, string> };
    expect(spawnOptions.stdio).toEqual(["ignore", "pipe", "pipe"]);
    // pkexec's messages decide "no prompt on this desktop" versus "not authorized".
    expect(spawnOptions.env.LC_ALL).toBe("C");
    expect(onAuthorized).not.toHaveBeenCalled();
    child.stdout.emit("data", Buffer.from("agenc-update: checking agenc-desktop 0.1.7~te"));
    expect(onAuthorized).not.toHaveBeenCalled();
    child.stdout.emit("data", Buffer.from("st.2\nReading package lists...\nagenc-update: installing agenc-desktop 0.1.7~test.2\n"));
    expect(onAuthorized).toHaveBeenCalledTimes(1);
    child.stdout.emit("data", Buffer.from("agenc-update: installed agenc-desktop 0.1.7~test.2\n"));
    child.emit("close", 0, null);
    await expect(running).resolves.toBeUndefined();
    expect(onAuthorized).toHaveBeenCalledTimes(1);
    expect(log.info.mock.calls.map(([line]) => line)).toEqual(expect.arrayContaining([
      "helper: checking agenc-desktop 0.1.7~test.2", "helper: installed agenc-desktop 0.1.7~test.2"]));
  });

  it("rejects with the reason when the prompt is dismissed", async () => {
    const { child, spawnProcess } = spawned();
    const running = runDebInstall(request, { spawnProcess, log });
    child.stderr.emit("data", Buffer.from("Error executing command as another user: Request dismissed\n"));
    child.emit("close", 126, null);
    await expect(running).rejects.toMatchObject({ next: "retry", message: expect.stringContaining("exited 126") });
  });

  it("falls back to the download page when the desktop has no polkit agent or no pkexec", async () => {
    const first = spawned();
    const noAgent = runDebInstall(request, { spawnProcess: first.spawnProcess, log });
    first.child.stderr.emit("data", Buffer.from("Error executing command as another user: No authentication agent found.\n"));
    first.child.emit("close", 127, null);
    await expect(noAgent).rejects.toMatchObject({ next: "download-page" });
    const second = spawned();
    const noPkexec = runDebInstall(request, { spawnProcess: second.spawnProcess, log });
    second.child.emit("error", Object.assign(new Error("spawn /usr/bin/pkexec ENOENT"), { code: "ENOENT" }));
    second.child.emit("close", -2, null);
    await expect(noPkexec).rejects.toMatchObject({ next: "download-page" });
    const throwing = runDebInstall(request, { spawnProcess: (() => { throw new Error("EACCES"); }) as never, log });
    await expect(throwing).rejects.toMatchObject({ next: "download-page" });
  });

  it("closes a prompt nobody answers, but never interrupts an install that is running", async () => {
    vi.useFakeTimers();
    try {
      const unanswered = spawned();
      const waiting = runDebInstall(request, { spawnProcess: unanswered.spawnProcess, log, promptTimeoutMs: 1_000 });
      // Attach the expectation first: the rejection arrives while the timers advance.
      const refused = expect(waiting).rejects.toMatchObject({ next: "retry", userMessage: expect.stringContaining("not answered") });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(unanswered.child.kill).toHaveBeenCalledWith("SIGTERM");
      await refused;
      const authorized = spawned();
      const installing = runDebInstall(request, { spawnProcess: authorized.spawnProcess, log, promptTimeoutMs: 1_000 });
      authorized.child.stdout.emit("data", Buffer.from("agenc-update: checking agenc-desktop 0.1.7~test.2\n"));
      await vi.advanceTimersByTimeAsync(5_000);
      expect(authorized.child.kill).not.toHaveBeenCalled();
      authorized.child.emit("close", 0, null);
      await expect(installing).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses to start with a request it cannot pass on safely", async () => {
    const { spawnProcess, calls } = spawned();
    await expect(runDebInstall({ ...request, packageFile: "relative.deb" }, { spawnProcess, log })).rejects.toBeInstanceOf(UpdateInstallError);
    expect(calls).toHaveLength(0);
  });
});

describe("the .deb updater", () => {
  const config = { provider: "generic" as const, url: "http://127.0.0.1:8890/", channel: "latest-deb", useMultipleRangeRequest: false };
  const downloaded = {
    [debManifestProof]: request.proof, version: "0.1.7-test.2", downloadedFile: request.packageFile,
    files: [{ url: "AgenC-0.1.7-test.2-linux-amd64.deb", sha512: digest, size: 162_208_704 }],
  };
  const launch = Object.freeze({ argv: Object.freeze(["/opt/AgenC/agenc-desktop", "--remote-debugging-port=0", "--user-data-dir=/home/ada/.agenc-lab"]),
    env: Object.freeze({ HOME: "/home/ada", DISPLAY: ":0" }), cwd: "/home/ada" });
  type Internals = {
    readonly waitingToQuit: boolean;
    dispatchUpdateDownloaded(event: unknown): void;
    app: { relaunch: ReturnType<typeof vi.fn>; quit: ReturnType<typeof vi.fn> };
    downloadedUpdateHelper: { clear: ReturnType<typeof vi.fn> };
  };
  function updaterWith(run: unknown, startRelaunch: unknown = vi.fn(async () => 4242)) {
    const quit = vi.fn();
    const updater = createDebPackageUpdater(config, { log, launch, quit, run: run as never, startRelaunch: startRelaunch as never,
      logFile: "/home/ada/.config/AgenC/updates.log", pid: 1234, helperRuntime: "/opt/AgenC/agenc-desktop" });
    return { updater, quit, internals: updater as unknown as Internals, startRelaunch: startRelaunch as ReturnType<typeof vi.fn> };
  }

  it("installs the verified download through the helper, then starts the new version the way this one started", async () => {
    const run = vi.fn(async (_request: DebInstallRequest, options: { onAuthorized?: () => void }) => { options.onAuthorized?.(); });
    const f = updaterWith(run);
    expect(mocks.constructed).toEqual([config]);
    const statuses: string[] = [];
    f.updater.on("install-status" as never, ((message: string) => statuses.push(message)) as never);
    f.internals.dispatchUpdateDownloaded(downloaded);
    await f.updater.quitAndInstall(true, true);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][0]).toEqual(request);
    expect(statuses).toEqual(["Waiting for the administrator password. Enter it in the prompt to install the update.", "Installing AgenC 0.1.7-test.2."]);
    // Not Electron's relauncher: the new process would inherit no_new_privs and lose the setuid sandbox.
    expect(f.internals.app.relaunch).not.toHaveBeenCalled();
    expect(f.startRelaunch).toHaveBeenCalledWith({ runtime: "/opt/AgenC/agenc-desktop", parameters: {
      pid: 1234, executable: "/opt/AgenC/agenc-desktop", argv: ["--user-data-dir=/home/ada/.agenc-lab"],
      env: { HOME: "/home/ada", DISPLAY: ":0" }, cwd: "/home/ada", version: "0.1.7-test.2",
      log: "/home/ada/.config/AgenC/updates.log", waitExitMs: 120_000 } });
    expect(f.quit).toHaveBeenCalledTimes(1);
    expect(f.startRelaunch.mock.invocationCallOrder[0]).toBeLessThan(f.quit.mock.invocationCallOrder[0]);
  });

  it("keeps the window through the password prompt, package install and relaunch setup", async () => {
    let finishInstall!: () => void;
    let helperReady!: () => void;
    const run = new Promise<void>(resolve => { finishInstall = resolve; });
    const helper = new Promise<void>(resolve => { helperReady = resolve; });
    const f = updaterWith(() => run, vi.fn(() => helper));
    f.internals.dispatchUpdateDownloaded(downloaded);
    const installing = f.updater.quitAndInstall();
    expect(f.internals.waitingToQuit).toBe(true);
    finishInstall();
    await vi.waitFor(() => expect(f.startRelaunch).toHaveBeenCalledOnce());
    expect(f.internals.waitingToQuit).toBe(true);
    expect(f.quit).not.toHaveBeenCalled();
    helperReady();
    await installing;
    expect(f.internals.waitingToQuit).toBe(false);
    expect(f.quit).toHaveBeenCalledOnce();
  });

  it("quits into the installed version even when the relaunch helper cannot start", async () => {
    const f = updaterWith(vi.fn(async () => undefined), vi.fn(async () => { throw new Error("spawn EACCES"); }));
    f.internals.dispatchUpdateDownloaded(downloaded);
    await f.updater.quitAndInstall();
    expect(f.quit).toHaveBeenCalledTimes(1);
    expect(log.warn.mock.calls.map(([line]) => line).join("\n")).toMatch(/relaunch helper did not start \(spawn EACCES\)/);
  });

  it("never installs on quit, which would put a password prompt in front of someone leaving", () => {
    expect(updaterWith(vi.fn()).updater.install(true, false)).toBe(false);
  });

  it("rejects without quitting when the install fails, and can try again", async () => {
    const failure = debInstallError("prompt-dismissed", "0.1.7-test.2", "pkexec exited 126");
    const f = updaterWith(vi.fn().mockRejectedValueOnce(failure).mockResolvedValueOnce(undefined));
    f.internals.dispatchUpdateDownloaded(downloaded);
    await expect(f.updater.quitAndInstall()).rejects.toBe(failure);
    expect(f.quit).not.toHaveBeenCalled();
    expect(f.startRelaunch).not.toHaveBeenCalled();
    await f.updater.quitAndInstall();
    expect(f.quit).toHaveBeenCalledTimes(1);
  });

  it("drops the cached package when it no longer matched, so the next download fetches it again", async () => {
    const failure = debInstallError("package-mismatch", "0.1.7-test.2", "helper exited 11");
    const run = vi.fn().mockRejectedValue(failure);
    const f = updaterWith(run);
    f.internals.dispatchUpdateDownloaded(downloaded);
    await expect(f.updater.quitAndInstall()).rejects.toBe(failure);
    expect(f.internals.downloadedUpdateHelper.clear).toHaveBeenCalledTimes(1);
    // Nothing is installed from a package that is gone.
    await expect(f.updater.quitAndInstall()).rejects.toMatchObject({ next: "retry" });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("says so instead of installing when nothing was downloaded", async () => {
    const run = vi.fn();
    const f = updaterWith(run);
    await expect(f.updater.quitAndInstall()).rejects.toBeInstanceOf(UpdateInstallError);
    expect(run).not.toHaveBeenCalled();
    expect(f.quit).not.toHaveBeenCalled();
  });
});

describe("the relaunch helper", () => {
  it("waits for the old process, then starts the new version with the same arguments, environment and folder", async () => {
    const directory = await mkdtemp(join(tmpdir(), "agenc-deb-relaunch-"));
    try {
      const marker = join(directory, "started.json");
      const logFile = join(directory, "updates.log");
      const fakeApp = join(directory, "fake-app.cjs");
      await writeFile(fakeApp, `require("node:fs").writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ argv: process.argv.slice(2), ` +
        `env: process.env.AGENC_LAB_MARK, cwd: process.cwd() }));\n`);
      // The app that quits: a process the helper must wait for.
      const old = spawn(process.execPath, ["-e", "setTimeout(() => {}, 600)"], { stdio: "ignore" });
      const oldPid = old.pid!;
      const exited = new Promise<void>((resolve) => old.once("exit", () => resolve()));
      const started = Date.now();
      const pid = await startDebRelaunchHelper({ runtime: process.execPath, parameters: {
        pid: oldPid, executable: process.execPath, argv: [fakeApp, "--user-data-dir=/tmp/x"],
        env: { AGENC_LAB_MARK: "kept", PATH: process.env.PATH ?? "/usr/bin:/bin" }, cwd: directory,
        version: "0.1.7-test.2", log: logFile, waitExitMs: 10_000 } });
      expect(pid).toBeGreaterThan(0);
      await exited;
      const launched = await vi.waitFor(async () => JSON.parse(await readFile(marker, "utf8")) as unknown,
        { timeout: 10_000, interval: 100 });
      // A process reports its folder by its real path: on macOS the temporary
      // folder is under /var, a link to /private/var.
      expect(launched).toEqual({ argv: ["--user-data-dir=/tmp/x"], env: "kept", cwd: await realpath(directory) });
      expect(Date.now() - started).toBeGreaterThanOrEqual(400);
      expect(await readFile(logFile, "utf8")).toMatch(/relaunch helper: started AgenC 0\.1\.7-test\.2 \(pid \d+\)/);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== "linux" || !existsSync("/bin/bash"))(
    "starts the new version with none of the descriptors the old one held", async () => {
      const directory = await mkdtemp(join(tmpdir(), "agenc-deb-relaunch-"));
      const held = join(directory, "old-copy-connection");
      await writeFile(held, "a connection only the old copy should hold");
      const fd = openSync(held, "r");
      try {
        const fakeApp = join(directory, "fake-app.cjs");
        await writeFile(fakeApp, `const fs = require("node:fs"); const open = [];\n` +
          `for (const n of fs.readdirSync("/proc/self/fd")) { try { open.push(fs.readlinkSync("/proc/self/fd/" + n)); } catch {} }\n` +
          `fs.writeFileSync(process.argv[2], JSON.stringify(open));\n`);
        // Node's spawn hands the child every descriptor opened without close-on-exec, as
        // Chromium opens its sockets; this one reaches the helper as fd 40 the same way. Node
        // marks inherited descriptors close-on-exec only up to the first gap after fd 15
        // (libuv's uv_disable_stdio_inheritance), so the helper would pass fd 40 on.
        const leaky = ((file: string, args: readonly string[], options: { stdio: unknown[] }) =>
          spawn(file, args, { ...options, stdio: [...options.stdio, ...Array(40 - options.stdio.length).fill("ignore"), fd] } as never)
        ) as unknown as typeof spawn;
        const quit = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
        await new Promise<void>((done) => quit.once("exit", () => done()));
        const relaunch = async (cleanStartShell: string | null, marker: string): Promise<string[]> => {
          await startDebRelaunchHelper({ runtime: process.execPath, spawnProcess: leaky, cleanStartShell, parameters: {
            pid: quit.pid!, executable: process.execPath, argv: [fakeApp, marker], env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
            cwd: directory, version: "0.1.7-test.2", log: join(directory, "updates.log"), waitExitMs: 10_000 } });
          let open: string[] = [];
          await vi.waitFor(async () => { open = JSON.parse(await readFile(marker, "utf8")) as string[]; }, { timeout: 10_000, interval: 100 });
          return open;
        };
        // Started directly, the new version would keep it.
        expect(await relaunch(null, join(directory, "direct.json"))).toContain(held);
        // Started the way the updater starts it, it keeps only its own.
        expect(await relaunch("/bin/bash", join(directory, "clean.json"))).not.toContain(held);
      } finally {
        closeSync(fd);
        await rm(directory, { recursive: true, force: true });
      }
    });

  it("never starts a second copy next to one that did not quit", async () => {
    const directory = await mkdtemp(join(tmpdir(), "agenc-deb-relaunch-"));
    try {
      const marker = join(directory, "started.json");
      const logFile = join(directory, "updates.log");
      await startDebRelaunchHelper({ runtime: process.execPath, parameters: {
        pid: process.pid, executable: process.execPath, argv: ["-e", `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "x")`],
        env: {}, cwd: directory, version: "0.1.7-test.2", log: logFile, waitExitMs: 300 } });
      await vi.waitFor(async () => expect(await readFile(logFile, "utf8")).toMatch(/did not quit; not starting 0\.1\.7-test\.2/),
        { timeout: 10_000, interval: 100 });
      await expect(readFile(marker, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("the .deb packaging", () => {
  it("installs the helper and the polkit action that names it", async () => {
    const config = parseYaml(await readFile(join(repoRoot, "electron-builder.yml"), "utf8")) as { deb: { fpm: string[] } };
    expect(config.deb.fpm).toEqual(expect.arrayContaining([
      `build/linux/install-update=${DEB_UPDATE_HELPER}`,
      "build/linux/ai.tetsuo.agenc.desktop.install-update.policy=/usr/share/polkit-1/actions/ai.tetsuo.agenc.desktop.install-update.policy",
    ]));
    const policy = await readFile(join(repoRoot, "build", "linux", "ai.tetsuo.agenc.desktop.install-update.policy"), "utf8");
    expect(policy).toContain('<action id="ai.tetsuo.agenc.desktop.install-update">');
    expect(policy).toContain(`<annotate key="org.freedesktop.policykit.exec.path">${DEB_UPDATE_HELPER}</annotate>`);
    // Always the administrator's password: never cached, never granted without asking.
    for (const setting of ["allow_any", "allow_inactive", "allow_active"]) {
      expect(policy).toContain(`<${setting}>auth_admin</${setting}>`);
    }
    expect(policy).not.toMatch(/auth_admin_keep|<allow_\w+>yes</);
    expect(policy).not.toContain(String.fromCodePoint(0x2014));
  });
});
