import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Where distributions install libsecret's command-line tool. Only these fixed
 * system locations are tried. The tool is handed the secret, so it is never
 * looked up on PATH, where anything could answer to its name.
 */
const SECRET_TOOL_PATHS = [
  "/usr/bin/secret-tool",
  "/bin/secret-tool",
  "/run/current-system/sw/bin/secret-tool",
] as const;
const COMMAND_TIMEOUT_MS = 15_000;
/** The tool exits with this, and prints nothing, when no item matches. */
const NO_MATCH_STATUS = 1;

export interface SecretToolResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly error?: unknown;
}

export type SecretToolRunner = (
  args: readonly string[],
  input?: string,
) => SecretToolResult;

/** The first fixed location that holds the tool, or null when it is not installed. */
export function secretToolPath(
  exists: (path: string) => boolean = existsSync,
): string | null {
  return SECRET_TOOL_PATHS.find((path) => exists(path)) ?? null;
}

/** What the tool needs to find this session's keyring, and nothing else. */
function toolEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin", LC_ALL: "C" };
  for (const name of ["HOME", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR"]) {
    const value = source[name];
    if (typeof value === "string" && value.length > 0) env[name] = value;
  }
  return env;
}

/** The only production boundary that invokes the keyring's CLI. */
export const runSecretTool: SecretToolRunner = (args, input) => {
  const tool = secretToolPath();
  if (tool === null) {
    return { status: null, stdout: "", stderr: "", error: new Error("secret-tool is not installed") };
  }
  const result = spawnSync(tool, [...args], {
    encoding: "utf8",
    env: toolEnvironment(process.env),
    input,
    maxBuffer: 1024 * 1024,
    timeout: COMMAND_TIMEOUT_MS,
    windowsHide: true,
  });
  return {
    status: result.status,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : "",
    ...(result.error === undefined ? {} : { error: result.error }),
  };
};

/**
 * Whether this run can reach a desktop keyring: Linux, the tool installed, and
 * a session bus to find the keyring on. A copy started with
 * `--use-mock-keychain` (a test profile) never touches the real one.
 */
export function linuxKeyringAvailable(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  argv: readonly string[] = process.argv,
  exists: (path: string) => boolean = existsSync,
): boolean {
  if (platform !== "linux") return false;
  if (
    argv.some(
      (argument) =>
        argument === "--use-mock-keychain" ||
        argument.startsWith("--use-mock-keychain="),
    )
  ) {
    return false;
  }
  if (secretToolPath(exists) === null) return false;
  if ((env.DBUS_SESSION_BUS_ADDRESS ?? "").trim().length > 0) return true;
  const runtimeDir = (env.XDG_RUNTIME_DIR ?? "").trim();
  return runtimeDir.length > 0 && exists(join(runtimeDir, "bus"));
}

function succeeded(result: SecretToolResult): boolean {
  return result.error === undefined && result.status === 0;
}

/** A real failure always comes with a message; "no such item" comes with none. */
function matchedNothing(result: SecretToolResult): boolean {
  return (
    result.error === undefined &&
    result.status === NO_MATCH_STATUS &&
    result.stderr.trim().length === 0
  );
}

function withoutFinalNewline(value: string): string {
  if (value.endsWith("\r\n")) return value.slice(0, -2);
  if (value.endsWith("\n")) return value.slice(0, -1);
  return value;
}

/**
 * A small adapter for the desktop keyring: GNOME Keyring, KWallet, KeePassXC,
 * anything that speaks the Secret Service. The secret is supplied on stdin,
 * never in argv, stderr, logs, or thrown messages. `label` is the name the
 * item carries in the person's password manager.
 */
export class LinuxKeyring {
  constructor(
    private readonly label: string,
    private readonly run: SecretToolRunner = runSecretTool,
  ) {}

  set(service: string, account: string, secret: string): void {
    // The tool stores stdin byte for byte. An empty or multi-line value is
    // never a secret this app wrote, so it is refused instead of mangled.
    if (secret.length === 0 || /[\r\n]/.test(secret)) {
      throw new Error("The keyring could not store the secret safely");
    }
    const stored = this.run(
      ["store", `--label=${this.label}`, "service", service, "account", account],
      secret,
    );
    if (!succeeded(stored)) {
      throw new Error("The keyring could not store the secret safely");
    }
    // Read it back before anything depends on it: a secret that did not
    // really land in the keyring would lock its owner out for good.
    if (this.get(service, account) !== secret) {
      throw new Error("The keyring did not keep the secret");
    }
  }

  get(service: string, account: string): string | undefined {
    const result = this.run(["lookup", "service", service, "account", account]);
    if (succeeded(result)) return withoutFinalNewline(result.stdout);
    if (matchedNothing(result)) return undefined;
    throw new Error("The keyring could not be read");
  }

  delete(service: string, account: string): void {
    const result = this.run(["clear", "service", service, "account", account]);
    // Clearing an item that is already gone is not a failure.
    if (!succeeded(result) && !matchedNothing(result)) {
      throw new Error("The keyring could not delete the secret");
    }
  }
}
