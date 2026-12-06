import { describe, expect, it } from "vitest";

import {
  parseConfigValidationOutput,
  safeConfigError,
  supportsConfigValidation,
} from "../src/main/configDiagnostics.js";

const ROOT_HELP = [
  "Usage: agenc [options] [PROMPT]",
  "       agenc config <command> [args]",
  "Commands:",
  "  config                                  Show, mutate, validate, or edit config.toml",
  "Examples:",
  "  agenc config validate",
].join("\n");

describe("safe configuration diagnostics", () => {
  it("preserves a TOML line number without quoting source text or arbitrary paths", () => {
    const result = safeConfigError(new Error(
      'agenc: invalid TOML at /private/sensitive/config.toml: TOML parse error at line 27: expected \'=\' after key "private-session-value", got "x"',
    ));
    expect(result).toBe("Invalid TOML syntax in config.toml at line 27.");
    expect(result).not.toContain("private");
  });

  it.each(["0", "-2", "999999999999999999999", "12-secret"])(
    "does not echo an unsafe or invalid line number %s",
    (line) => {
      expect(safeConfigError(`TOML parse error at line ${line}: private-value`))
        .toBe("Invalid TOML syntax in config.toml.");
    },
  );

  it("names only allowlisted permission and canonical fields", () => {
    expect(safeConfigError("Invalid permissions.defaultMode: unknown mode 'private-value'"))
      .toBe("Invalid configuration field: permissions.defaultMode.");
    expect(safeConfigError("invalid schema-v2 config at /private/config.toml: Invalid approval_policy: expected one of: never, on-request"))
      .toBe("Invalid configuration field: approval_policy.");
    expect(safeConfigError("Invalid permissions.private-value: expected string"))
      .toBe("The configuration contains invalid permission settings.");
  });

  it.each([
    ["duplicate TOML keys are not allowed in schema-v2 config: /private/config.toml", "contains duplicate keys"],
    ["/private/config.toml must declare config_version = 2", "must declare config_version = 2"],
    ["config.toml contains unknown schema-v2 key: private-value", "unsupported setting"],
    ["Invalid providers.private-value: expected plain object", "does not match the Core schema"],
    ["invalid schema-v2 config at /private/config.toml: private-value", "does not match the Core schema"],
    ["unknown provider 'private-value'. Expected one of: grok", "unknown provider"],
    ["Unknown profile \"private-value\". Available: private-other", "profile does not exist"],
    ["Unknown model 'private-value'", "model could not be resolved"],
    ["Retired configuration input detected: /private/config.json", "Retired configuration was detected"],
    ["configuration authorities user and project resolve to the same physical file (inode)", "layers refer to the same file"],
    ["agenc: config validation produced 2 warning(s)", "reported configuration warnings"],
  ])("classifies %s without exposing its dynamic values", (error, category) => {
    const result = safeConfigError(error);
    expect(result).toContain(category);
    expect(result).not.toContain("private");
    expect(result).not.toContain("—");
  });

  it.each([
    new Error("ENOENT: no such file or directory, open '/private/config.toml'"),
    { code: "ENOENT", message: "private-value" },
    "config.toml is missing",
  ])("reports a missing configuration file", (error) => {
    expect(safeConfigError(error)).toContain("config.toml could not be found");
  });

  it.each([
    new Error("EACCES: permission denied, open '/private/config.toml'"),
    { code: "EPERM", message: "private-value" },
    { code: "EISDIR", message: "private-value" },
    "configuration is unreadable: private-value",
  ])("reports configuration access failures", (error) => {
    expect(safeConfigError(error)).toContain("configuration could not be read");
  });

  it.each([
    "agenc: unknown config command: validate",
    "agenc: unrecognized command 'config'",
    "This AgenC Core does not support configuration validation.",
    "configuration validation is not supported",
    "unexpected argument 'validate' found",
  ])("recognizes unavailable validation support", (error) => {
    expect(safeConfigError(error)).toBe("This AgenC Core version does not support configuration validation.");
  });

  it.each(["agenc config timed out", { code: "ETIMEDOUT", message: "private-value" }])(
    "reports validation timeouts", (error) => {
      expect(safeConfigError(error)).toBe("Configuration validation timed out. Try again.");
    },
  );

  it("distinguishes a missing Core executable from a missing config", () => {
    expect(safeConfigError(new Error("spawn /private/bin/agenc ENOENT")))
      .toBe("AgenC Core could not be found.");
  });

  it.each([
    "sk-provider-secret",
    "Bearer unrelated-secret",
    "password=arbitrary-string-that-has-no-token-prefix",
    "private value with newlines\nthat should never be rendered",
    undefined,
    null,
    { code: "arbitrary-secret", message: "arbitrary-secret" },
    { toString: () => { throw new Error("must not stringify errors"); } },
  ])("returns a fixed fallback for unknown error data", (error) => {
    expect(safeConfigError(error)).toBe("Configuration validation failed. Try again.");
  });
});

describe("safe daemon reload diagnostics", () => {
  it.each([
    "AgenC daemon is not connected",
    "Not connected to the daemon",
  ])("recognizes disconnected clients", (error) => {
    expect(safeConfigError(new Error(error), "reload"))
      .toBe("Daemon is not connected. Reconnect and try again.");
  });

  it.each([
    ["connect ECONNREFUSED /private/daemon.sock", "Daemon connection was refused. Reconnect and try again."],
    [{ code: "ECONNREFUSED", message: "private-value" }, "Daemon connection was refused. Reconnect and try again."],
    ["read ECONNRESET private-value", "Daemon connection was interrupted. Reconnect and try again."],
    [{ code: "EPIPE", message: "private-value" }, "Daemon connection was interrupted. Reconnect and try again."],
    ["socket hang up private-value", "Daemon connection was interrupted. Reconnect and try again."],
    ["AgenC daemon connection closed", "Daemon connection is closed. Reconnect and try again."],
    ["AgenC daemon connection is closed", "Daemon connection is closed. Reconnect and try again."],
    ["AgenC SDK client is closed", "Daemon connection is closed. Reconnect and try again."],
    ["socket closed at /private/daemon.sock", "Daemon connection is closed. Reconnect and try again."],
    ["connect ENOENT /private/daemon.sock", "Daemon socket could not be found. Reconnect and try again."],
    ["daemon socket not found: /private/daemon.sock", "Daemon socket could not be found. Reconnect and try again."],
    ["connect EACCES /private/daemon.sock", "Daemon socket access was denied. Check its permissions."],
    ["EPERM /private/daemon.sock", "Daemon socket access was denied. Check its permissions."],
    ["too many in-flight requests private-value", "Daemon is busy. Try again shortly."],
    ["too many queued requests private-value", "Daemon is busy. Try again shortly."],
    ["rate limit exceeded private-value", "Daemon is busy. Try again shortly."],
    ["daemon overloaded private-value", "Daemon is busy. Try again shortly."],
    ["Method not implemented: daemon.reload", "This AgenC Core version does not support configuration reload."],
  ])("classifies daemon transport errors without exposing paths or values", (error, expected) => {
    const result = safeConfigError(error, "reload");
    expect(result).toBe(expected);
    expect(result).not.toContain("private");
  });

  it("uses reload-specific timeout and fallback copy", () => {
    expect(safeConfigError("Timed out waiting for daemon response to daemon.reload", "reload"))
      .toBe("Configuration reload timed out. Try again.");
    expect(safeConfigError({ code: "ETIMEDOUT", message: "private-value" }, "reload"))
      .toBe("Configuration reload timed out. Try again.");
    expect(safeConfigError("arbitrary-secret-value", "reload"))
      .toBe("Configuration reload failed. Try again.");
  });

  it("retains concrete configuration diagnostics when reload rejects the file", () => {
    expect(safeConfigError("TOML parse error at line 6: private-value", "reload"))
      .toBe("Invalid TOML syntax in config.toml at line 6.");
    expect(safeConfigError("ENOENT: open /private/config.toml", "reload"))
      .toBe("config.toml could not be found.");
    expect(safeConfigError("Invalid permissions.defaultMode: private-value", "reload"))
      .toBe("Invalid configuration field: permissions.defaultMode.");
  });

  it("does not mislabel a validation subprocess failure as daemon transport", () => {
    expect(safeConfigError({ code: "EPIPE", message: "private-value" }))
      .toBe("Configuration validation failed. Try again.");
  });
});

describe("Core configuration validation capability", () => {
  it("recognizes the official root help, including Windows newlines", () => {
    expect(supportsConfigValidation(ROOT_HELP)).toBe(true);
    expect(supportsConfigValidation(ROOT_HELP.replaceAll("\n", "\r\n"))).toBe(true);
  });

  it.each([
    "",
    "Usage: agenc [options] [PROMPT]\nCommands:\n  help  Show help",
    ROOT_HELP.replace("  agenc config validate", "  agenc config show"),
    ROOT_HELP.replace("Show, mutate, validate, or edit config.toml", "Show or edit config.toml"),
    "agenc config validate",
    "Usage: agenc config <command> [args]\n  validate  Validate config.toml and schema blocks\n  agenc config validate",
    "unrecognized command: config\nvalidate config.toml",
  ])("does not infer validation support from unrelated or older help", (help) => {
    expect(supportsConfigValidation(help)).toBe(false);
  });
});

describe("Core configuration validation success", () => {
  it.each([
    "Config valid: 2 layer(s), home /tmp/agenc\n",
    "Config valid: 1 layer(s), home /\n",
    "Config valid: 3 layer(s), home C:\\Users\\AgenC\r\n",
    "notice\nConfig valid: 2 layer(s), home /tmp/agenc\n",
  ])("accepts the actual CLI success marker", (output) => {
    expect(parseConfigValidationOutput(output)).toBe(true);
  });

  it.each([
    "",
    ROOT_HELP,
    "config valid",
    "Config valid: true",
    "Config valid: many layer(s), home /tmp/agenc",
    "Config valid: 2 layer(s), home ",
    "Config valid: 2 layer(s), home \n",
    "example: Config valid: 2 layer(s), home /tmp/agenc",
    "agenc: config validation failed",
  ])("does not treat help, empty output, or malformed success as validation", (output) => {
    expect(parseConfigValidationOutput(output)).toBe(false);
  });
});
