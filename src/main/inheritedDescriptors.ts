/**
 * Children that hold none of the app's descriptors, on Linux.
 *
 * Node's spawn and node-pty's forkpty hand a child every descriptor the main
 * process holds without close-on-exec, and on Linux it holds many: Chromium's
 * DevTools listening socket, the IPC channels to its network service and
 * renderers, its Local Storage files and shared memory, and the master side of
 * every open terminal (openpty sets no close-on-exec). A Node child marks what
 * it inherited close-on-exec only up to the first gap after fd 15 (libuv's
 * uv_disable_stdio_inheritance), so the rest stays open for its whole life and
 * passes on to everything it runs. The Core daemon the app started held the
 * DevTools socket and Chromium's channels this way. Once the app was gone it
 * was their only holder: the next copy could not open its DevTools port, and
 * the old network service and a renderer stayed alive as long as Core did.
 *
 * So a child that can outlive the app, or lives as long as it (the Core
 * daemon, the local model server, a terminal's shell), starts through bash,
 * which closes every descriptor but 0, 1 and 2 and then runs it. bash, because
 * dash cannot close descriptors above 9 (bash is essential on Debian and
 * Ubuntu); in POSIX mode, because otherwise it first runs the file BASH_ENV
 * names, whose output would land in what the app reads from the child. A
 * command that cannot be found starts directly and fails as it always did, and
 * so does every child on a system without /bin/bash. macOS and Windows start
 * children as before; on macOS, Node and node-pty already spawn with
 * POSIX_SPAWN_CLOEXEC_DEFAULT.
 */
import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { basename, delimiter, isAbsolute, join } from "node:path";
import type { AgencSpawnFn } from "../vendor/agenc-sdk/index.js";

export const CLEAN_START_SHELL = "/bin/bash";

/** Closes every descriptor but 0, 1 and 2, then runs its arguments. */
export const CLEAN_START_SCRIPT = 'for fd in /proc/$$/fd/*; do n=${fd##*/}; ' +
  'case $n in 0|1|2|*[!0-9]*) ;; *) eval "exec $n>&-" ;; esac; done; exec "$@"';

export interface CleanStartOptions {
  readonly platform?: NodeJS.Platform;
  /** Injectable for tests. */
  readonly isExecutable?: (path: string) => boolean;
}

function executableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** The file a direct start would run for `command`, as execvp finds it; a relative path is left to the direct start. */
function locate(command: string, env: NodeJS.ProcessEnv, isExecutable: (path: string) => boolean): string | undefined {
  if (command.includes("/")) return isAbsolute(command) && isExecutable(command) ? command : undefined;
  for (const directory of (env.PATH ?? "/usr/bin:/bin").split(delimiter)) {
    if (isAbsolute(directory) && isExecutable(join(directory, command))) return join(directory, command);
  }
  return undefined;
}

/**
 * What to start so that `command` runs with `args` holding only descriptors
 * 0, 1 and 2: on Linux, bash running CLEAN_START_SCRIPT; anywhere else, or
 * when bash or the command is missing, `command` itself. `env` is the child's
 * environment, whose PATH finds a bare command the way a direct start would.
 */
export function startWithoutInheritedDescriptors(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  options: CleanStartOptions = {},
): { command: string; args: string[] } {
  const isExecutable = options.isExecutable ?? executableFile;
  const file = (options.platform ?? process.platform) === "linux" && isExecutable(CLEAN_START_SHELL)
    ? locate(command, env, isExecutable)
    : undefined;
  return file === undefined
    ? { command, args: [...args] }
    : { command: CLEAN_START_SHELL, args: ["--posix", "-c", CLEAN_START_SCRIPT, basename(command), file, ...args] };
}

/**
 * How the SDK's autostart runs `agenc daemon start` on Linux: as its own
 * spawner does, but holding none of the app's descriptors, so the daemon it
 * starts holds none either.
 */
export const spawnDaemonStart: AgencSpawnFn = (command, args, options) => {
  const start = startWithoutInheritedDescriptors(command, args, options.env);
  return spawn(start.command, start.args, {
    env: options.env,
    stdio: options.stdio === "ignore" ? "ignore" : [...options.stdio],
  });
};
