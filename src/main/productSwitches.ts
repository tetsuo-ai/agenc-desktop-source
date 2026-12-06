/**
 * The chat look (AGENC_DESKTOP_TIMELINE) and outside agents
 * (AGENC_DESKTOP_OUTSIDE_AGENTS) are the product: both are on unless a
 * person turns one off with "0". They began as opt-in switches; the owner's
 * own build ran with both since 2026-11-17, and 0.1.13 shipped with both off,
 * so it showed the old home (product decision, 2026-11-22).
 *
 * index.ts imports this right after the launch snapshot, before any module
 * reads either switch, so every later `=== "1"` check sees the default. The
 * Core daemon and outside agents inherit the same values, as in the owner's
 * build.
 */
export const PRODUCT_SWITCHES = ["AGENC_DESKTOP_TIMELINE", "AGENC_DESKTOP_OUTSIDE_AGENTS"] as const;

export function applyProductSwitchDefaults(env: NodeJS.ProcessEnv = process.env): void {
  for (const name of PRODUCT_SWITCHES) {
    const value = env[name];
    if (value === undefined || value.trim() === "") env[name] = "1";
  }
}

applyProductSwitchDefaults();
