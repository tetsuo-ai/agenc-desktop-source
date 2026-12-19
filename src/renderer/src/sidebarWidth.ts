/**
 * The sidebar's width as the user dragged it. Nothing is stored until they
 * drag or step it, so a profile that never resized keeps the stylesheet's
 * widths exactly as they are. Double-click on the handle forgets it again.
 */

export const SIDEBAR_WIDTH_KEY = "agenc-desktop:sidebar-width";
export const SIDEBAR_MIN_WIDTH = 220;
export const SIDEBAR_MAX_WIDTH = 480;
/** One Left or Right arrow press. */
export const SIDEBAR_WIDTH_STEP = 16;
/** Room kept for the chat beside the sidebar, so a wide sidebar never pushes it off the window. */
export const SIDEBAR_CHAT_RESERVE = 520;

export function clampSidebarWidth(width: number, max = SIDEBAR_MAX_WIDTH): number {
  const top = Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, max));
  return Math.round(Math.min(top, Math.max(SIDEBAR_MIN_WIDTH, width)));
}

/** The widest the sidebar may be in a window this wide. */
export function sidebarMaxFor(windowWidth: number): number {
  return clampSidebarWidth(windowWidth - SIDEBAR_CHAT_RESERVE);
}

/** The stored width, or null when the user never resized (or storage is unreadable). */
export function readSidebarWidth(): number | null {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_WIDTH_KEY);
    if (raw === null || raw.trim() === "") return null;
    const width = Number(raw);
    return Number.isFinite(width) ? clampSidebarWidth(width) : null;
  } catch {
    return null;
  }
}

/** Store a width, or forget it with null. */
export function saveSidebarWidth(width: number | null): void {
  try {
    if (width === null) window.localStorage.removeItem(SIDEBAR_WIDTH_KEY);
    else window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(clampSidebarWidth(width)));
  } catch {
    // The width just will not persist.
  }
}

/** The width a key moves the handle to, or null for a key the handle ignores. */
export function sidebarWidthForKey(key: string, current: number, max = SIDEBAR_MAX_WIDTH): number | null {
  switch (key) {
    case "ArrowLeft": return clampSidebarWidth(current - SIDEBAR_WIDTH_STEP, max);
    case "ArrowRight": return clampSidebarWidth(current + SIDEBAR_WIDTH_STEP, max);
    case "Home": return SIDEBAR_MIN_WIDTH;
    case "End": return clampSidebarWidth(SIDEBAR_MAX_WIDTH, max);
    default: return null;
  }
}
