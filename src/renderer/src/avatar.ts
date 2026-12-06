/**
 * Profile avatar choice: one of the six bundled stained-glass illustrations
 * (phone, camera, rocket, radio, computer, clock) or a local image imported
 * as a data URL. Persisted in localStorage: presentation
 * state, so it stays client-side like the session filter.
 */

import avatar1 from "../assets/avatars/avatar-1.png";
import avatar2 from "../assets/avatars/avatar-2.png";
import avatar3 from "../assets/avatars/avatar-3.png";
import avatar4 from "../assets/avatars/avatar-4.png";
import avatar5 from "../assets/avatars/avatar-5.png";
import avatar6 from "../assets/avatars/avatar-6.png";

export const DEFAULT_AVATARS: readonly string[] = [
  avatar1,
  avatar2,
  avatar3,
  avatar4,
  avatar5,
  avatar6,
];

/**
 * The rocket ships as the default: of the six it is the one that still reads
 * as itself at the 40px the profile card gives it. The clock's gears and the
 * radio's grille turn to texture at that size.
 */
export const DEFAULT_AVATAR_INDEX = 2;

export type AvatarChoice =
  | { readonly kind: "default"; readonly index: number }
  | { readonly kind: "custom"; readonly dataUrl: string };

const AVATAR_KEY = "agenc-desktop:avatar";

export function loadAvatarChoice(): AvatarChoice {
  try {
    const raw = window.localStorage.getItem(AVATAR_KEY);
    if (raw === null) return { kind: "default", index: DEFAULT_AVATAR_INDEX };
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null) {
      const choice = parsed as { kind?: unknown; index?: unknown; dataUrl?: unknown };
      if (
        choice.kind === "default" &&
        typeof choice.index === "number" &&
        choice.index >= 0 &&
        choice.index < DEFAULT_AVATARS.length
      ) {
        return { kind: "default", index: choice.index };
      }
      if (
        choice.kind === "custom" &&
        typeof choice.dataUrl === "string" &&
        choice.dataUrl.startsWith("data:image/")
      ) {
        return { kind: "custom", dataUrl: choice.dataUrl };
      }
    }
  } catch {
    // fall through to the default
  }
  return { kind: "default", index: DEFAULT_AVATAR_INDEX };
}

export function saveAvatarChoice(choice: AvatarChoice): void {
  try {
    window.localStorage.setItem(AVATAR_KEY, JSON.stringify(choice));
  } catch {
    // Storage unavailable: the choice just won't persist.
  }
}

export function avatarSrc(choice: AvatarChoice): string {
  return choice.kind === "custom"
    ? choice.dataUrl
    : (DEFAULT_AVATARS[choice.index] ?? (DEFAULT_AVATARS[DEFAULT_AVATAR_INDEX] as string));
}
