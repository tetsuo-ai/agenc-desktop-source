/**
 * Core diagnostics can quote configuration values and arbitrary table names.
 * Only fixed messages, bounded line numbers, and known fields cross into UI.
 */
const SAFE_CONFIG_FIELDS = new Set([
  "config_version",
  "model",
  "model_provider",
  "approval_policy",
  "approvals_reviewer",
  "sandbox_mode",
  "reasoning_effort",
  "reasoning_summary",
  "model_verbosity",
  "service_tier",
  "personality",
  "web_search",
  "tools",
  "tools_config",
  "daemon",
  "gateway",
  "auth",
  "providers",
  "profiles",
  "plugins",
  "mcp_servers",
  "hooks",
  "browser",
  "tui",
  "permissions.defaultMode",
  "permissions.bypassPermissionsMode",
  "permissions.allow",
  "permissions.deny",
  "permissions.ask",
  "permissions.additionalDirectories",
]);

function diagnosticText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    return typeof error.message === "string" ? error.message : "";
  }
  return "";
}

function diagnosticCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    return typeof error.code === "string" ? error.code : "";
  }
  return "";
}

export function safeConfigError(
  error: unknown,
  operation: "validation" | "reload" = "validation",
): string {
  const detail = diagnosticText(error);
  const code = diagnosticCode(error);

  if (operation === "reload") {
    if (/daemon (?:is )?not connected|not connected to (?:the )?daemon/i.test(detail)) {
      return "Daemon is not connected. Reconnect and try again.";
    }
    if (/too many (?:in-flight|queued) requests|rate limit|overload/i.test(detail)) {
      return "Daemon is busy. Try again shortly.";
    }
    if (code === "ECONNREFUSED" || /ECONNREFUSED|connection refused/i.test(detail)) {
      return "Daemon connection was refused. Reconnect and try again.";
    }
    if (
      code === "ECONNRESET" || code === "EPIPE" ||
      /ECONNRESET|EPIPE|connection reset|socket hang up|broken pipe/i.test(detail)
    ) {
      return "Daemon connection was interrupted. Reconnect and try again.";
    }
    if (/(?:daemon connection|SDK client|socket|transport) (?:is )?closed/i.test(detail)) {
      return "Daemon connection is closed. Reconnect and try again.";
    }
    if (/connect[^\n]*ENOENT|ENOENT[^\n]*(?:daemon\.sock|socket)|socket[^\n]*(?:missing|not found|does not exist)/i.test(detail)) {
      return "Daemon socket could not be found. Reconnect and try again.";
    }
    if (
      /(?:connect|socket)[^\n]*(?:EACCES|EPERM)|(?:EACCES|EPERM)[^\n]*(?:daemon\.sock|socket)/i.test(detail)
    ) {
      return "Daemon socket access was denied. Check its permissions.";
    }
    if (/daemon\.reload[^\n]*(?:not implemented|not supported|unknown)|(?:not implemented|not supported|unknown method)[^\n]*daemon\.reload/i.test(detail)) {
      return "This AgenC Core version does not support configuration reload.";
    }
  }
  if (
    /(?:unknown|unrecognized|unsupported) (?:config )?(?:command|subcommand)[^\n]*(?:config|validate)|(?:config|validation|validate)[^\n]*(?:not supported|does not support|unsupported)|does not support[^\n]*(?:config|validation|validate)|unexpected argument ['"]?(?:config|validate)\b/i.test(detail)
  ) {
    return "This AgenC Core version does not support configuration validation.";
  }
  if (code === "ETIMEDOUT" || /\btimed? ?out\b|\btimeout\b/i.test(detail)) {
    return `Configuration ${operation} timed out. Try again.`;
  }
  if (/\bspawn\b[^\n]*\bENOENT\b|AgenC Core runtime is missing/i.test(detail)) {
    return "AgenC Core could not be found.";
  }
  if (
    code === "ENOENT" ||
    /\bENOENT\b|config\.toml[^\n]*(?:not found|missing|does not exist)|config(?:uration)? file[^\n]*(?:not found|missing|does not exist)/i.test(detail)
  ) {
    return "config.toml could not be found.";
  }
  if (
    code === "EACCES" || code === "EPERM" || code === "EISDIR" ||
    /\b(?:EACCES|EPERM|EISDIR)\b|permission denied|operation not permitted|config(?:uration)?[^\n]*(?:unreadable|not a file)|could not read configuration/i.test(detail)
  ) {
    return "The configuration could not be read. Check its access permissions.";
  }
  if (/duplicate TOML keys|duplicate[- ]key/i.test(detail)) {
    return "config.toml contains duplicate keys.";
  }
  if (/TOML parse error|invalid TOML/i.test(detail)) {
    const match = /TOML parse error at line ([1-9]\d{0,8}):/.exec(detail);
    const location = match === null ? "" : ` at line ${Number(match[1])}`;
    return `Invalid TOML syntax in config.toml${location}.`;
  }
  if (/must declare config_version|invalid config_version|invalid-version/i.test(detail)) {
    return "config.toml must declare config_version = 2.";
  }
  if (/retired configuration input|retired-input|AGENC_CONFIG_DIR is no longer/i.test(detail)) {
    return "Retired configuration was detected. Core configuration migration is required.";
  }
  if (/configuration authorities[^\n]*same physical file/i.test(detail)) {
    return "Configuration layers refer to the same file.";
  }
  if (/unknown schema-v2 keys?|unknown keys?:|unknown field/i.test(detail)) {
    return "The configuration contains an unsupported setting.";
  }

  const field = /\bInvalid ([A-Za-z_][A-Za-z0-9_.]*):/.exec(detail)?.[1];
  if (field !== undefined && SAFE_CONFIG_FIELDS.has(field)) {
    return `Invalid configuration field: ${field}.`;
  }
  if (/\bunknown provider\b/i.test(detail)) {
    return "The configuration selects an unknown provider.";
  }
  if (/\b(?:unknown|ambiguous) model\b/i.test(detail)) {
    return "The configured model could not be resolved.";
  }
  if (/\bunknown profile\b/i.test(detail)) {
    return "The selected configuration profile does not exist.";
  }
  if (/\bInvalid permissions(?:\.|:)|InvalidPermissionsConfigError/i.test(detail)) {
    return "The configuration contains invalid permission settings.";
  }
  if (/config validation produced \d+ warning|config validation[^\n]*warning/i.test(detail)) {
    return "Core reported configuration warnings.";
  }
  if (/invalid schema-v2 config|invalid[- ]config|config(?:uration)?[^\n]*(?:is invalid|validation failed)|\bInvalid [A-Za-z_][^\n]*:/i.test(detail)) {
    return "The configuration does not match the Core schema.";
  }
  return `Configuration ${operation} failed. Try again.`;
}

/** A zero exit code may also be an older CLI printing help. */
export function parseConfigValidationOutput(output: string): boolean {
  return /^Config valid: \d+ layer\(s\), home [^\r\n]+\r?$/m.test(output);
}

/** The official root help lists both this command and its validation example. */
export function supportsConfigValidation(help: string): boolean {
  return /^Usage: agenc \[options\] \[PROMPT\][ \t]*\r?$/m.test(help) &&
    /^[ \t]+config[ \t]+Show, mutate, validate, or edit config\.toml[ \t]*\r?$/m.test(help) &&
    /^[ \t]+agenc config validate[ \t]*\r?$/m.test(help);
}
