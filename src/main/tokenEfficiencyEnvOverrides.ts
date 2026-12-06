/**
 * Core's token-efficiency switches, forwarded per session.
 *
 * Core reads each of these from the session's environment. The daemon clears
 * every canonical session environment key the client does not send (values
 * from the daemon's own start environment must not leak into a session), so a
 * switch set in the desktop's own environment reaches a session only when the
 * desktop forwards it, as it does for the compaction window. Only the on and
 * off spellings Core accepts are forwarded; anything else is ignored.
 *
 * - `AGENC_CACHE_SESSION_TAIL`: on by default for Grok; `0` turns it off, `1`
 *   also turns it on for OpenAI and Anthropic.
 * - `AGENC_LEAN_SYSTEM_PROMPT`: on by default for OpenAI and Grok; `0` keeps
 *   the standard system prompt head, `1` selects the lean one everywhere.
 * - `AGENC_SHARED_PREFIX_TAIL`: on by default for DeepSeek; `0` turns it off.
 * - `AGENC_SPARSE_LINE_NUMBERS`, `AGENC_DEFER_RARE_TOOLS`: off by default; `1`
 *   turns them on.
 *
 * Every key must be on Core's client session allowlist
 * (AGENC_DAEMON_CLIENT_ENV_KEYS): the daemon rejects a session whose env
 * overrides carry a key it does not know.
 */
export const TOKEN_EFFICIENCY_ENV_KEYS = [
  "AGENC_CACHE_SESSION_TAIL",
  "AGENC_LEAN_SYSTEM_PROMPT",
  "AGENC_SHARED_PREFIX_TAIL",
  "AGENC_SPARSE_LINE_NUMBERS",
  "AGENC_DEFER_RARE_TOOLS",
] as const;

/** The spellings Core's isEnvTruthy and isEnvDefinedFalsy accept. */
const ON_OFF_VALUE = /^(?:1|true|yes|on|0|false|no|off)$/iu;

export function tokenEfficiencyEnvOverrides(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const overrides: Record<string, string> = {};
  for (const key of TOKEN_EFFICIENCY_ENV_KEYS) {
    const value = env[key]?.trim();
    if (value !== undefined && ON_OFF_VALUE.test(value)) {
      overrides[key] = value;
    }
  }
  return overrides;
}
