import { describe, expect, it, vi } from "vitest";

import {
  MacosKeychain,
  type SecurityCommandRunner,
  type SecurityCommandResult,
} from "./macosKeychain.js";

function result(
  status: number | null,
  stdout = "",
  error?: unknown,
): SecurityCommandResult {
  return { status, stdout, ...(error === undefined ? {} : { error }) };
}

describe("MacosKeychain command boundary", () => {
  it("writes a generic password through stdin, never argv", () => {
    const secret = "sk-provider-secret";
    const run = vi.fn<SecurityCommandRunner>(() => result(0));
    const keychain = new MacosKeychain(run);

    keychain.set("service-id", "DASHSCOPE_API_KEY", secret);

    expect(run).toHaveBeenCalledOnce();
    const [args, input] = run.mock.calls[0]!;
    expect(args).toEqual([
      "add-generic-password",
      "-a",
      "DASHSCOPE_API_KEY",
      "-s",
      "service-id",
      "-U",
      "-w",
    ]);
    expect(args).not.toContain(secret);
    expect(input).toBe(`${secret}\n${secret}\n`);
  });

  it("reads the exact secret and removes only security's final newline", () => {
    const run = vi.fn<SecurityCommandRunner>(() =>
      result(0, "sk-provider-secret\n"),
    );
    const keychain = new MacosKeychain(run);

    expect(keychain.get("service-id", "MODEL_API_KEY")).toBe(
      "sk-provider-secret",
    );
    expect(run).toHaveBeenCalledWith([
      "find-generic-password",
      "-a",
      "MODEL_API_KEY",
      "-s",
      "service-id",
      "-w",
    ]);
  });

  it("keeps missing-item deletion idempotent", () => {
    const run = vi.fn<SecurityCommandRunner>(() => result(44));
    const keychain = new MacosKeychain(run);

    expect(() => keychain.delete("service-id", "MODEL_API_KEY")).not.toThrow();
    expect(keychain.get("service-id", "MODEL_API_KEY")).toBeUndefined();
  });

  it("redacts command failures even if the boundary exposes sensitive text", () => {
    const secret = "sk-must-not-escape";
    const run = vi.fn<SecurityCommandRunner>(() =>
      result(1, secret, new Error(secret)),
    );
    const keychain = new MacosKeychain(run);

    let message = "";
    try {
      keychain.set("service-id", "MODEL_API_KEY", secret);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toBe("macOS Keychain could not store the provider key safely");
    expect(message).not.toContain(secret);
  });
});
