/**
 * Operator overrides for the runtime's compaction window, forwarded per
 * session.
 *
 * The daemon clears every canonical session environment key the client does
 * not send (daemon-start values must not leak into a session), so a window
 * override set in the desktop's own environment never reached the runtime.
 * Forwarding these two keys lets an operator shrink the window on purpose
 * (to watch compaction happen in a short session) without touching the
 * product configuration. Only positive integers, or a percentage between
 * 1 and 100 for the override, are forwarded; anything else is ignored.
 */
export const COMPACTION_WINDOW_ENV_KEY = "AGENC_AUTO_COMPACT_WINDOW";
export const COMPACTION_PERCENT_ENV_KEY = "AGENC_AUTOCOMPACT_PCT_OVERRIDE";

export function compactionEnvOverrides(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const overrides: Record<string, string> = {};
  const window = env[COMPACTION_WINDOW_ENV_KEY]?.trim();
  if (window !== undefined && /^[1-9][0-9]{2,}$/u.test(window)) {
    overrides[COMPACTION_WINDOW_ENV_KEY] = window;
  }
  const percent = env[COMPACTION_PERCENT_ENV_KEY]?.trim();
  if (percent !== undefined && /^(?:[1-9]|[1-9][0-9]|100)$/u.test(percent)) {
    overrides[COMPACTION_PERCENT_ENV_KEY] = percent;
  }
  return overrides;
}
