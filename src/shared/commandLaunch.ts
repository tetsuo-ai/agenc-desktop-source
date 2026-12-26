import { accessSync, closeSync, constants, fstatSync, openSync, readSync, statSync } from "node:fs";
import { posix, win32 } from "node:path";

interface LaunchOptions {
  platform?: NodeJS.Platform;
  nodeCommand?: string;
  /** Bounded file-header reader, injectable for platform fixtures. */
  readHeader?: (path: string) => Buffer | undefined;
}
export interface CommandLaunch { command: string; args: string[]; env: NodeJS.ProcessEnv }

/**
 * The search path of an environment. Windows reads the name without regard to
 * case, and a copy of its environment (what `spawnPathEnv()` hands out) keeps
 * it as written, usually `Path`, so there `env.PATH` is missing. Read the search
 * path through this, never as `env.PATH`.
 */
export function searchPath(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string {
  return env[platform === "win32" ? Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "Path" : "PATH"] ?? "";
}

/** The folders on the search path, in order. Windows lets a folder be written in quotes. */
export function searchPathFolders(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string[] {
  const windows = platform === "win32";
  return searchPath(env, platform).split(windows ? ";" : ":")
    .map((entry) => windows ? entry.replace(/^"|"$/gu, "") : entry)
    .filter((entry) => entry.length > 0);
}

/** A folder may be entered as a program may be run, so the right alone does not tell them apart. */
function canRun(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** Find an executable on the search path without running a shell. */
export function findOnPath(
  command: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  isExecutable: (file: string) => boolean = canRun,
): string | null {
  const paths = platform === "win32" ? win32 : posix;
  if (paths.isAbsolute(command)) return isExecutable(command) ? command : null;
  const extensions = platform === "win32" ? [".exe", ".cmd", ""] : [""];
  for (const directory of searchPathFolders(env, platform)) {
    for (const extension of extensions) {
      const candidate = paths.join(directory, `${command}${extension}`);
      if (isExecutable(candidate)) return candidate;
    }
  }
  return null;
}

/** Windows environment names are case insensitive; never hand Node duplicate Path/PATH keys. */
export function mergeSearchPath(env: NodeJS.ProcessEnv, prepend: readonly string[], append: readonly string[] = [], platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const key = platform === "win32" ? Object.keys(env).find((name) => name.toLowerCase() === "path") ?? "Path" : "PATH";
  const separator = platform === "win32" ? ";" : ":";
  const seen = new Set<string>();
  const entries = [...prepend, ...searchPath(env, platform).split(separator), ...append].filter((entry) => {
    if (!entry) return false;
    const canonical = platform === "win32" ? entry.toLowerCase() : entry;
    if (seen.has(canonical)) return false;
    seen.add(canonical); return true;
  });
  const result = { ...env };
  if (platform === "win32") for (const name of Object.keys(result)) if (name.toLowerCase() === "path") delete result[name];
  result[key] = entries.join(separator);
  return result;
}

function header(path: string): Buffer | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    if (!fstatSync(fd).isFile()) return undefined;
    const buffer = Buffer.alloc(65536);
    return buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, 0));
  } catch { return undefined; } finally { if (fd !== undefined) closeSync(fd); }
}

function windowsCandidate(command: string, env: NodeJS.ProcessEnv, read: NonNullable<LaunchOptions["readHeader"]>): string {
  if (!command || /[\0\r\n]/u.test(command)) throw new Error("Invalid executable path");
  const located = /[\\/]/u.test(command) || win32.isAbsolute(command);
  const names = win32.extname(command) ? [command] : [`${command}.exe`, command, `${command}.cmd`];
  const roots = located ? [""] : searchPath(env, "win32").split(";").filter(Boolean);
  for (const root of roots) for (const name of names) {
    const candidate = root ? win32.join(root.replace(/^"|"$/gu, ""), name) : name;
    if (read(candidate) !== undefined) return candidate;
  }
  throw Object.assign(new Error(`Executable not found: ${command}`), { code: "ENOENT" });
}

export function resolveWindowsExecutable(command: string, env: NodeJS.ProcessEnv, read: NonNullable<LaunchOptions["readHeader"]> = header): string {
  return windowsCandidate(command, env, read);
}

function nativeExecutable(command: string, env: NodeJS.ProcessEnv, read: NonNullable<LaunchOptions["readHeader"]>): string {
  const executable = windowsCandidate(command, env, read);
  const bytes = read(executable);
  if (!/\.exe$/iu.test(executable) || bytes?.subarray(0, 2).toString("ascii") !== "MZ") throw new Error("Windows launch requires a native executable");
  return executable;
}

function nodeScript(path: string, read: NonNullable<LaunchOptions["readHeader"]>): boolean {
  const bytes = read(path);
  return bytes !== undefined && (/\.(?:mjs|cjs|js)$/iu.test(path) || /^#![^\r\n]*(?:\/|\s)node(?:\s|\r?$)/mu.test(bytes.toString("utf8").split("\n")[0] ?? ""));
}

/**
 * The line Core's install.ps1 wrapper has carried since Core 0.19.0: it records
 * the install prefix (the folder above the wrapper's own) unless it is already
 * set. Core's Windows service finds agenc.cmd through it.
 */
const INSTALL_PREFIX_LINE = 'if not defined AGENC_INSTALL_PREFIX for %%I in ("%~dp0..") do set "AGENC_INSTALL_PREFIX=%%~fI"';

interface InstalledWrapper { nodeBin: string; runtimeBin: string; agencHome: string; recordsInstallPrefix: boolean }

/**
 * Read only an AgenC install.ps1 wrapper; never execute cmd.exe or arbitrary
 * batch. Every line must be one Core writes, rebuilt here from the wrapper's
 * own metadata, so the command it runs is exactly the metadata's node.exe and
 * runtime script. What may differ is harmless: the install-prefix line (Core
 * 0.19.0 and later write it, earlier wrappers do not), LF instead of CRLF line
 * ends, and a missing final line end. An unknown or changed line is refused.
 */
function installedWrapper(bytes: Buffer): InstalledWrapper | undefined {
  if (bytes.length >= 65536) return undefined;
  const text = bytes.toString("utf8"), encoded = text.match(/^rem AgenC wrapper metadata v1: ([A-Za-z0-9_-]+)\r?$/mu)?.[1];
  if (!encoded) return undefined;
  try {
    const decoded = Buffer.from(encoded, "base64url");
    if (decoded.toString("base64url") !== encoded) return undefined;
    const metadata = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(decoded)) as Record<string, unknown>;
    if (Object.keys(metadata).join(",") !== "nodeBin,runtimeBin,agencHome") return undefined;
    for (const name of ["nodeBin", "runtimeBin", "agencHome"]) {
      const value = metadata[name];
      if (typeof value !== "string" || !win32.isAbsolute(value) || /[\x00-\x1f\x7f"]/u.test(value)) return undefined;
    }
    const value = metadata as { nodeBin: string; runtimeBin: string; agencHome: string };
    const batch = (path: string): string => path.replaceAll("%", "%%");
    const head = ["@echo off", "setlocal DisableDelayedExpansion", "rem Generated by AgenC install.ps1 - rewritten on every install/upgrade.",
      `rem AgenC wrapper metadata v1: ${encoded}`, `if not defined AGENC_HOME set "AGENC_HOME=${batch(value.agencHome)}"`];
    const tail = [`set "PATH=${batch(win32.dirname(value.nodeBin))};%PATH%"`, `"${batch(value.nodeBin)}" "${batch(value.runtimeBin)}" %*`];
    // An empty line runs nothing in a batch file.
    const lines = text.split(/\r?\n/u).filter((line) => line !== "");
    const same = (expected: readonly string[]): boolean =>
      lines.length === expected.length && expected.every((line, index) => lines[index] === line);
    if (same([...head, ...tail])) return { ...value, recordsInstallPrefix: false };
    if (same([...head, INSTALL_PREFIX_LINE, ...tail])) return { ...value, recordsInstallPrefix: true };
    return undefined;
  } catch { return undefined; }
}

/** Translate a Windows Node CLI into native node.exe + literal argv. POSIX launches stay unchanged. */
export function commandLaunch(command: string | readonly string[], args: readonly string[], env: NodeJS.ProcessEnv, options: LaunchOptions = {}): CommandLaunch {
  const [name, ...prefix] = typeof command === "string" ? [command] : command;
  if (!name) throw new Error("Command must name an executable");
  if ((options.platform ?? process.platform) !== "win32") return { command: name, args: [...prefix, ...args], env };
  const read = options.readHeader ?? header;
  let launchEnv = mergeSearchPath(env, [], [], "win32");
  const executable = windowsCandidate(name, launchEnv, read);
  if (/\.exe$/iu.test(executable)) return { command: nativeExecutable(executable, launchEnv, read), args: [...prefix, ...args], env: launchEnv };
  if (/\.cmd$/iu.test(executable)) {
    const wrapper = installedWrapper(read(executable)!);
    if (!wrapper || !nodeScript(wrapper.runtimeBin, read)) throw new Error("Unsupported Windows CLI wrapper; install a current AgenC Core or configure its Node script");
    launchEnv = mergeSearchPath(launchEnv, [win32.dirname(wrapper.nodeBin)], [], "win32");
    const homeKey = Object.keys(launchEnv).find((key) => key.toUpperCase() === "AGENC_HOME");
    if (!homeKey || !launchEnv[homeKey]) launchEnv[homeKey ?? "AGENC_HOME"] = wrapper.agencHome;
    // What the wrapper's install-prefix line would have set: the folder above its own.
    const prefixKey = Object.keys(launchEnv).find((key) => key.toUpperCase() === "AGENC_INSTALL_PREFIX");
    if (wrapper.recordsInstallPrefix && (!prefixKey || !launchEnv[prefixKey])) {
      launchEnv[prefixKey ?? "AGENC_INSTALL_PREFIX"] = win32.resolve(win32.dirname(executable), "..");
    }
    return { command: nativeExecutable(wrapper.nodeBin, launchEnv, read), args: [wrapper.runtimeBin, ...prefix, ...args], env: launchEnv };
  }
  if (!nodeScript(executable, read)) throw new Error("Unsupported Windows CLI script; a Node entrypoint is required");
  return { command: nativeExecutable(options.nodeCommand ?? "node.exe", launchEnv, read), args: [executable, ...prefix, ...args], env: launchEnv };
}
