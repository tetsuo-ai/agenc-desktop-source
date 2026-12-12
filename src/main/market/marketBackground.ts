/**
 * Keeps the wallet running, and its agents earning, after the app closes.
 *
 * The person's own service manager runs the wallet service instead of this
 * app: a transient systemd user unit on Linux, a launchd agent on macOS. It
 * starts the service locked, holding nothing (`serve --unlock-socket`); the
 * app hands it the secret over a private socket (`vendor/agenc-wallet/unlock.ts`)
 * and later reconnects by proving it holds it. Nothing here ever sees the
 * secret: a unit carries only paths and the names of a few plain settings.
 *
 * The unit is transient on purpose. It does not start again at login: the
 * service would start locked and could not earn until the app opened anyway,
 * so the app starts it then. Nothing is added to the person's start-up.
 */

import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, openSync, closeSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { MarketNetwork } from "../../shared/market.js";

/** What the service manager runs. */
export interface BackgroundSpec {
  /** Unique per app profile and network. */
  readonly name: string;
  /** The command, absolute paths only. Never a secret. */
  readonly command: readonly string[];
  /** Plain settings the service may see (paths, language). Never a secret. */
  readonly env: Readonly<Record<string, string>>;
  /** A private folder for what a service manager needs to keep beside it. */
  readonly folder: string;
}

type UnitState = "running" | "idle" | "inactive" | "no-manager";

export interface BackgroundServiceManager {
  /** Which kind, for the log. */
  readonly kind: "systemd" | "launchd" | "process" | "task-scheduler";
  /** Start the service unless it already runs. */
  start(spec: BackgroundSpec): Promise<void>;
  /**
   * Whether the service runs now. Throws when the manager cannot say (it did
   * not answer in time, or answered with an error): unknown is never "no".
   */
  running(spec: BackgroundSpec): Promise<boolean>;
  /** An idle registration still owns its name. An inactive one is absent. */
  unitState?(spec: BackgroundSpec): Promise<UnitState>;
  /** The id of its process now, or null when it does not run. */
  pid?(spec: BackgroundSpec): Promise<number | null>;
  /** The command the running unit was started with, or null when unknown/absent. */
  command?(spec: BackgroundSpec): Promise<readonly string[] | null>;
  /** Stop it and forget it. Stopping one that is not there is fine. */
  stop(spec: BackgroundSpec): Promise<void>;
}

export async function backgroundUnitState(manager: BackgroundServiceManager, spec: BackgroundSpec): Promise<UnitState> {
  if (manager.unitState) return manager.unitState(spec);
  return await manager.running(spec) ? "running" : "inactive";
}

export function commandsEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((part, index) => part === b[index]);
}

export function unlockSocketFromCommand(command: readonly string[]): string | null {
  for (let i = 0; i < command.length; i += 1) {
    const token = command[i]!;
    if (token === "--unlock-socket") {
      const next = command[i + 1];
      return next && next.length > 0 ? next : null;
    }
    if (token.startsWith("--unlock-socket=")) {
      const value = token.slice("--unlock-socket=".length);
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

export async function backgroundCommandState(
  manager: BackgroundServiceManager,
  spec: BackgroundSpec,
): Promise<{ readonly match: "same" | "different" | "unknown"; readonly runningCommand: readonly string[] | null }> {
  if (!manager.command) return { match: "same", runningCommand: null };
  try {
    const runningCommand = await manager.command(spec);
    if (runningCommand === null || runningCommand.length === 0) {
      return { match: "unknown", runningCommand: null };
    }
    return {
      match: commandsEqual(runningCommand, spec.command) ? "same" : "different",
      runningCommand,
    };
  } catch {
    return { match: "unknown", runningCommand: null };
  }
}

/** The service's name for this app profile and network. */
export function backgroundName(userDataPath: string, network: MarketNetwork): string {
  const profile = createHash("sha256").update(`${userDataPath}\0${network}`).digest("hex").slice(0, 16);
  return `ai.tetsuo.agenc-market.${profile}`;
}

/**
 * Where the unlock socket goes: beside the wallet socket, in its private
 * folder, under a name no longer than the wallet socket's, so it fits
 * wherever that one does (macOS allows 103 bytes).
 */
export function unlockSocketPath(walletSocketPath: string, bundleSha?: string): string {
  if (bundleSha) {
    const name = createHash("sha256").update(walletSocketPath).update(bundleSha).digest("hex").slice(0, 16);
    return walletSocketPath.startsWith("\\\\.\\pipe\\") ? walletSocketPath + "-" + name : join(dirname(walletSocketPath), name + ".open");
  }
  if (walletSocketPath.startsWith("\\\\.\\pipe\\")) return walletSocketPath + "-unlock";
  return join(dirname(walletSocketPath), `${basename(walletSocketPath, ".sock")}.open`);
}

export interface CommandResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}
export type CommandRunner = (command: string, args: readonly string[]) => Promise<CommandResult>;

/**
 * Runs a fixed system tool, never through a shell, without holding up the
 * app meanwhile: a service manager can take seconds to answer. A tool that
 * could not start, or was stopped for taking too long, has no status.
 */
export const runCommand: CommandRunner = (command, args) =>
  new Promise((resolve) => {
    execFile(
      command,
      [...args],
      { encoding: "utf8", timeout: 20_000, windowsHide: true, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = (error as { code?: unknown } | null)?.code;
        resolve({
          status: error === null ? 0 : typeof code === "number" ? code : null,
          stdout: typeof stdout === "string" ? stdout : "",
          stderr: typeof stderr === "string" ? stderr : "",
        });
      },
    );
  });

const SYSTEMD_RUN = "/usr/bin/systemd-run";
const SYSTEMCTL = "/usr/bin/systemctl";
const LAUNCHCTL = "/bin/launchctl";

/** The settings a unit may carry: names whose values are paths or a language. */
const PLAIN_SETTINGS = new Set([
  "PATH",
  "HOME",
  "USERPROFILE",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LC_ALL",
  "LD_LIBRARY_PATH",
  "XDG_RUNTIME_DIR",
  "AGENC_HOME",
]);

/** Only the plain settings, so nothing else can ride along into a unit. */
export function plainSettings(env: NodeJS.ProcessEnv): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (PLAIN_SETTINGS.has(name) && typeof value === "string" && value.length > 0 && !/[\r\n\0]/.test(value)) {
      kept[name] = value;
    }
  }
  return kept;
}

/** The `systemd-run` arguments for a spec: a transient user service. */
export function systemdRunArgs(spec: BackgroundSpec): string[] {
  return [
    "--user",
    `--unit=${spec.name}`,
    "--description=AgenC Market: agents keep taking jobs while the app is closed",
    // Gone from systemd's list once stopped, whatever its exit.
    "--collect",
    "--property=Restart=on-failure",
    "--property=RestartSec=5",
    "--property=KillSignal=SIGTERM",
    "--property=TimeoutStopSec=20",
    "--property=UMask=0077",
    ...Object.entries(spec.env).map(([name, value]) => `--setenv=${name}=${value}`),
    "--",
    ...spec.command,
  ];
}

/** The manager could not say whether a service runs: it may, so nothing may take it as stopped. */
export class ServiceStatusUnknown extends Error {
  constructor(manager: string, status: number | null) {
    super(`${manager} could not say whether the service runs (${status === null ? "no answer" : `status ${status}`})`);
    this.name = "ServiceStatusUnknown";
  }
}

function systemdRuntimeDirs(env: NodeJS.ProcessEnv): string[] {
  const dirs = env.XDG_RUNTIME_DIR ? [env.XDG_RUNTIME_DIR] : [];
  if (process.getuid) dirs.push(`/run/user/${process.getuid()}`);
  return dirs;
}

function pathMayExist(path: string): boolean {
  try { return lstatSync(path, { throwIfNoEntry: false }) !== undefined; }
  catch { return true; }
}

function readSystemdEscape(section: string, index: number): { char: string; next: number } | null {
  if (index >= section.length) return null;
  const esc = section[index]!;
  if (esc === "n") return { char: "\n", next: index + 1 };
  if (esc === "r") return { char: "\r", next: index + 1 };
  if (esc === "t") return { char: "\t", next: index + 1 };
  if (esc === "x" && /^[0-9a-fA-F]{2}/.test(section.slice(index + 1, index + 3))) {
    return { char: String.fromCharCode(parseInt(section.slice(index + 1, index + 3), 16)), next: index + 3 };
  }
  if (/^[0-7]{1,3}/.test(section.slice(index, index + 3))) {
    const oct = /^[0-7]{1,3}/.exec(section.slice(index, index + 3))![0];
    return { char: String.fromCharCode(parseInt(oct, 8)), next: index + oct.length };
  }
  return { char: esc, next: index + 1 };
}

function parseSystemdArgv(section: string): readonly string[] | null {
  const args: string[] = [];
  let i = 0;
  while (i < section.length) {
    while (i < section.length && /\s/.test(section[i]!)) i += 1;
    if (i >= section.length) break;
    const ch = section[i]!;
    if (ch === ";" || ch === "}") break;
    if (ch === '"') {
      i += 1;
      let current = "";
      let closed = false;
      while (i < section.length) {
        const c = section[i]!;
        if (c === '"') {
          closed = true;
          i += 1;
          break;
        }
        if (c === "\\") {
          const decoded = readSystemdEscape(section, i + 1);
          if (!decoded) return null;
          current += decoded.char;
          i = decoded.next;
          continue;
        }
        current += c;
        i += 1;
      }
      if (!closed) return null;
      args.push(current);
      continue;
    }
    let current = "";
    while (i < section.length) {
      const c = section[i]!;
      if (/\s/.test(c) || c === ";" || c === "}") break;
      if (c === "\\") {
        const decoded = readSystemdEscape(section, i + 1);
        if (!decoded) return null;
        current += decoded.char;
        i = decoded.next;
        continue;
      }
      current += c;
      i += 1;
    }
    if (current.length > 0) args.push(current);
  }
  return args.length > 0 ? args : null;
}

/** Parse `ExecStartEx` / `ExecStart` from `systemctl --user show`. */
export function parseSystemdExecCommand(stdout: string): readonly string[] | null {
  const fields: Record<string, string> = {};
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    fields[line.slice(0, eq)] = line.slice(eq + 1);
  }

  const ex = fields.ExecStartEx;
  if (ex) {
    const marker = ex.indexOf("argv[]=");
    if (marker !== -1) {
      const parsed = parseSystemdArgv(ex.slice(marker + "argv[]=".length));
      if (parsed) return parsed;
    }
  }

  const plain = fields.ExecStart;
  if (plain) {
    const marker = plain.indexOf("argv[]=");
    if (marker !== -1) {
      const rest = plain.slice(marker + "argv[]=".length);
      const endMatch = /\s(?:;|\})/.exec(rest);
      const argvText = (endMatch ? rest.slice(0, endMatch.index) : rest).trim();
      if (argvText.length > 0) {
        return argvText.split(/\s+/);
      }
    }
  }

  return null;
}

/** Linux: a transient service of the person's systemd user manager. */
export function systemdUserManager(
  run: CommandRunner = runCommand,
  runtimeDirs = systemdRuntimeDirs(process.env),
): BackgroundServiceManager {
  const unit = (spec: BackgroundSpec): string => `${spec.name}.service`;
  const unitState = async (spec: BackgroundSpec): Promise<UnitState> => {
    const { status, stdout } = await run(SYSTEMCTL, ["--user", "show", "--all",
      "--property=LoadState,ActiveState,SubState,MainPID,ControlPID,Job", unit(spec)]);
    if (status === 0 || status === 4) {
      const fields: Record<string, string | undefined> = Object.fromEntries(stdout.trim().split("\n").map(line => line.split("=", 2)));
      const active = fields.ActiveState;
      const loaded = fields.LoadState;
      const sub = fields.SubState;
      const quiet = fields.MainPID === "0" && fields.ControlPID === "0" && fields.Job === "";
      if (loaded === "not-found" && active === "inactive" && sub === "dead" && quiet) return "inactive";
      if (status === 0 && loaded === "loaded") {
        const exited = (active === "inactive" && sub === "dead") || (active === "active" && sub === "exited") ||
          (active === "failed" && sub === "failed");
        if (quiet && exited) return "idle";
        if (/^[1-9]\d*$/.test(fields.MainPID ?? "")) return "running";
      }
      // A pending restart can have no PID yet. Leave its registration alone.
      throw new ServiceStatusUnknown("systemd", status);
    }
    // A session bus can run without systemd. It can also be private to this
    // session while the user manager listens on its own socket.
    if (runtimeDirs.some(dir => pathMayExist(join(dir, "systemd", "private")))) throw new ServiceStatusUnknown("systemd", status);
    const owner = await run("/usr/bin/busctl", ["--user", "call", "org.freedesktop.DBus", "/org/freedesktop/DBus",
      "org.freedesktop.DBus", "NameHasOwner", "s", "org.freedesktop.systemd1"]);
    if (owner.status === 0 && owner.stdout.trim() === "b false") return "no-manager";
    throw new ServiceStatusUnknown("systemd", status);
  };
  return {
    kind: "systemd",
    unitState,
    async running(spec) {
      const state = await unitState(spec);
      return state === "running" || state === "idle";
    },
    async pid(spec) {
      const shown = await run(SYSTEMCTL, ["--user", "show", "--property=MainPID", "--value", unit(spec)]);
      const value = shown.stdout.trim();
      if ((shown.status === 0 || shown.status === 4) && value === "0") return null;
      const pid = Number(value);
      if (shown.status === 0 && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(pid)) return pid;
      throw new ServiceStatusUnknown("systemd", shown.status);
    },
    async command(spec) {
      const shown = await run(SYSTEMCTL, ["--user", "show", "--property=ExecStartEx,ExecStart", unit(spec)]);
      if (shown.status === 4) return null;
      if (shown.status !== 0) throw new ServiceStatusUnknown("systemd", shown.status);
      return parseSystemdExecCommand(shown.stdout);
    },
    async start(spec) {
      const state = await unitState(spec);
      if (state === "running" || state === "idle") return;
      if (state === "no-manager") throw new Error("No systemd user manager is running.");
      const started = await run(SYSTEMD_RUN, systemdRunArgs(spec));
      if (started.status !== 0) {
        throw new Error(`systemd-run failed: ${started.stderr.trim().slice(0, 300)}`);
      }
    },
    async stop(spec) {
      await run(SYSTEMCTL, ["--user", "stop", unit(spec)]);
      await run(SYSTEMCTL, ["--user", "reset-failed", unit(spec)]);
    },
  };
}

function xml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** The launchd property list for a spec. */
export function launchdPlist(spec: BackgroundSpec): string {
  const strings = (values: readonly string[]): string => values.map((value) => `    <string>${xml(value)}</string>`).join("\n");
  const env = Object.entries(spec.env)
    .map(([name, value]) => `    <key>${xml(name)}</key>\n    <string>${xml(value)}</string>`)
    .join("\n");
  const log = join(spec.folder, `${spec.name}.log`);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xml(spec.name)}</string>
  <key>ProgramArguments</key>
  <array>
${strings(spec.command)}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${env}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ProcessType</key>
  <string>Background</string>
  <key>Umask</key>
  <integer>63</integer>
  <key>StandardOutPath</key>
  <string>${xml(log)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(log)}</string>
</dict>
</plist>
`;
}

/**
 * macOS: a launchd agent in the person's login session, loaded from the
 * app's own private folder (not LaunchAgents), so it is not started again
 * at the next login. `launchctl print` answers 0 for a loaded agent and 113
 * for one it does not have; anything else, or no answer in time, says
 * nothing.
 */
export function launchdManager(
  run: CommandRunner = runCommand,
  uid: number = typeof process.getuid === "function" ? process.getuid() : 0,
): BackgroundServiceManager {
  const target = (spec: BackgroundSpec): string => `gui/${uid}/${spec.name}`;
  const plistFile = (spec: BackgroundSpec): string => join(spec.folder, `${spec.name}.plist`);
  return {
    kind: "launchd",
    async unitState(spec) {
      const { status, stdout } = await run(LAUNCHCTL, ["print", target(spec)]);
      if (status === 113) return "inactive";
      if (status === 0) {
        if (/^\s*pid = [1-9]\d*\s*$/m.test(stdout)) return "running";
        if (!/^\s*pid =/m.test(stdout) && /^\s*state = (?:not running|exited)\s*$/m.test(stdout) &&
            /^\s*last exit code = 0\s*$/m.test(stdout)) return "idle";
      }
      throw new ServiceStatusUnknown("launchd", status);
    },
    async running(spec) {
      const { status } = await run(LAUNCHCTL, ["print", target(spec)]);
      if (status === 0) return true;
      if (status === 113) return false;
      throw new ServiceStatusUnknown("launchd", status);
    },
    async pid(spec) {
      const printed = await run(LAUNCHCTL, ["print", target(spec)]);
      if (printed.status === 113) return null;
      if (printed.status === 0) {
        const pid = Number(/^\s*pid = (\d+)\s*$/m.exec(printed.stdout)?.[1]);
        if (Number.isSafeInteger(pid) && pid > 0) return pid;
        if (/^\s*state = (?:not running|exited)\s*$/m.test(printed.stdout)) return null;
      }
      throw new ServiceStatusUnknown("launchd", printed.status);
    },
    async start(spec) {
      const { status } = await run(LAUNCHCTL, ["print", target(spec)]);
      if (status === 0) return;
      if (status !== 113) throw new ServiceStatusUnknown("launchd", status);
      mkdirSync(spec.folder, { recursive: true, mode: 0o700 });
      writeFileSync(plistFile(spec), launchdPlist(spec), { mode: 0o600 });
      const loaded = await run(LAUNCHCTL, ["bootstrap", `gui/${uid}`, plistFile(spec)]);
      if (loaded.status !== 0) {
        throw new Error(`launchctl bootstrap failed: ${loaded.stderr.trim().slice(0, 300)}`);
      }
    },
    async stop(spec) {
      await run(LAUNCHCTL, ["bootout", target(spec)]);
      rmSync(plistFile(spec), { force: true });
    },
  };
}

/**
 * A stand-in for a service manager in checks: the service runs as a process
 * of its own, apart from this app's, and outlives it. Not for people's
 * computers: nothing would start it again after a crash.
 */
export function processManager(): BackgroundServiceManager {
  const pidFile = (spec: BackgroundSpec): string => join(spec.folder, `${spec.name}.pid`);
  const alive = (spec: BackgroundSpec): number | null => {
    try {
      const pid = Number(readFileSync(pidFile(spec), "utf8").trim());
      if (!Number.isSafeInteger(pid) || pid <= 0) return null;
      process.kill(pid, 0);
      return pid;
    } catch {
      return null;
    }
  };
  return {
    kind: "process",
    async running(spec) {
      return alive(spec) !== null;
    },
    async pid(spec) {
      return alive(spec);
    },
    async start(spec) {
      if (alive(spec) !== null) return;
      mkdirSync(spec.folder, { recursive: true, mode: 0o700 });
      const log = openSync(join(spec.folder, `${spec.name}.log`), "a", 0o600);
      const child = spawn(spec.command[0]!, spec.command.slice(1), {
        detached: true,
        stdio: ["ignore", log, log],
        env: { ...spec.env },
      });
      closeSync(log);
      child.unref();
      writeFileSync(pidFile(spec), `${child.pid}\n`, { mode: 0o600 });
    },
    async stop(spec) {
      const pid = alive(spec);
      if (pid !== null) {
        process.kill(pid, "SIGTERM");
        for (let waited = 0; waited < 100 && alive(spec) !== null; waited += 1) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      rmSync(pidFile(spec), { force: true });
    },
  };
}

/** The person's service manager on this computer, or null when there is none to use. */
export function personServiceManager(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = platform === "linux" ? pathMayExist : existsSync,
): BackgroundServiceManager | null {
  // No background wallet on Windows: it takes no paid jobs (there is no job room), so the wallet runs as
  // the app's child and stops with it, as in 0.1.15. Stopping a Task Scheduler task ended only its
  // PowerShell wrapper, which left the wallet running, unlocked, after quit and even after uninstall.
  if (platform === "win32") return null;
  if (platform === "darwin") return exists(LAUNCHCTL) ? launchdManager() : null;
  if (platform !== "linux") return null;
  if (!exists(SYSTEMD_RUN) || !exists(SYSTEMCTL)) return null;
  // A user manager is reached through the session bus or the runtime folder.
  const runtime = (env.XDG_RUNTIME_DIR ?? "").trim();
  const dirs = systemdRuntimeDirs(env);
  if (!env.DBUS_SESSION_BUS_ADDRESS?.trim() && (!runtime || !exists(join(runtime, "bus"))) &&
      !dirs.some(dir => exists(join(dir, "systemd", "private")))) {
    return null;
  }
  return systemdUserManager(runCommand, dirs);
}
