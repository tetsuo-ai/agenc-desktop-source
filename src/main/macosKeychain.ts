import { spawnSync } from "node:child_process";

const SECURITY_TOOL = "/usr/bin/security";
const COMMAND_TIMEOUT_MS = 15_000;
const ITEM_NOT_FOUND_STATUS = 44;

export interface SecurityCommandResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly error?: unknown;
}

export type SecurityCommandRunner = (
  args: readonly string[],
  input?: string,
) => SecurityCommandResult;

/** The only production boundary that invokes macOS' Keychain CLI. */
export const runSecurityCommand: SecurityCommandRunner = (args, input) => {
  const result = spawnSync(SECURITY_TOOL, [...args], {
    encoding: "utf8",
    input,
    maxBuffer: 1024 * 1024,
    timeout: COMMAND_TIMEOUT_MS,
    windowsHide: true,
  });
  return {
    status: result.status,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    ...(result.error === undefined ? {} : { error: result.error }),
  };
};

function succeeded(result: SecurityCommandResult): boolean {
  return result.error === undefined && result.status === 0;
}

function withoutFinalNewline(value: string): string {
  if (value.endsWith("\r\n")) return value.slice(0, -2);
  if (value.endsWith("\n")) return value.slice(0, -1);
  return value;
}

/**
 * A small generic-password adapter. Secrets are supplied on stdin to the
 * final `-w` prompt, never in argv, stderr, logs, or thrown messages. The
 * tool asks twice when creating an item (and ignores the second line when
 * updating one), so both prompt responses are provided up front.
 */
export class MacosKeychain {
  constructor(private readonly run: SecurityCommandRunner = runSecurityCommand) {}

  set(service: string, account: string, secret: string): void {
    // The prompt is line-oriented. Provider tokens never contain newlines;
    // rejecting one is safer than silently storing a truncated credential.
    if (/[\r\n]/.test(secret)) {
      throw new Error("macOS Keychain could not store the provider key safely");
    }
    const result = this.run(
      [
        "add-generic-password",
        "-a",
        account,
        "-s",
        service,
        "-U",
        "-w",
      ],
      `${secret}\n${secret}\n`,
    );
    if (!succeeded(result)) {
      throw new Error("macOS Keychain could not store the provider key safely");
    }
  }

  get(service: string, account: string): string | undefined {
    const result = this.run([
      "find-generic-password",
      "-a",
      account,
      "-s",
      service,
      "-w",
    ]);
    if (result.error === undefined && result.status === ITEM_NOT_FOUND_STATUS) {
      return undefined;
    }
    if (!succeeded(result)) {
      throw new Error("macOS Keychain could not read the provider key safely");
    }
    return withoutFinalNewline(result.stdout);
  }

  delete(service: string, account: string): void {
    const result = this.run([
      "delete-generic-password",
      "-a",
      account,
      "-s",
      service,
    ]);
    if (result.error === undefined && result.status === ITEM_NOT_FOUND_STATUS) {
      return;
    }
    if (!succeeded(result)) {
      throw new Error("macOS Keychain could not delete the provider key safely");
    }
  }
}

export const macosKeychain = new MacosKeychain();
