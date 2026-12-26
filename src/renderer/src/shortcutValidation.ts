import type { AppSettings } from "./settings.js";

export const SHORTCUT_NAMES = {
  shortcutNewSession: "New session",
  shortcutReconnect: "Reconnect",
  shortcutModelPicker: "Model picker",
} as const;
export type ShortcutSetting = keyof typeof SHORTCUT_NAMES;

export function matchesShortcut(value: string, event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">, platform: string): boolean {
  const parts = value.toLowerCase().split("+");
  const key = parts.pop();
  const mod = parts.some(part => ["commandorcontrol", "cmdorctrl"].includes(part));
  const ctrl = parts.some(part => ["control", "ctrl"].includes(part)) || (mod && platform !== "darwin");
  const meta = parts.some(part => ["command", "cmd", "super", "meta"].includes(part)) || (mod && platform === "darwin");
  return event.key.toLowerCase() === key && event.ctrlKey === ctrl && event.metaKey === meta
    && event.altKey === parts.includes("alt") && event.shiftKey === parts.includes("shift");
}

function canonical(value: string, platform: string): string {
  return value.toLowerCase().split("+").map(part => {
    if (["commandorcontrol", "cmdorctrl"].includes(part)) return platform === "darwin" ? "meta" : "ctrl";
    if (["command", "cmd", "super"].includes(part)) return "meta";
    if (part === "control") return "ctrl";
    return part;
  }).sort().join("+");
}

export function shortcutConflict(settings: Pick<AppSettings, ShortcutSetting>, key: ShortcutSetting, value: string, platform = "darwin"): string | null {
  const chord = canonical(value, platform);
  for (const other of Object.keys(SHORTCUT_NAMES) as ShortcutSetting[]) {
    if (other !== key && canonical(settings[other], platform) === chord) return `Already used by ${SHORTCUT_NAMES[other]}.`;
  }
  const reserved = [
    "K", "A", "C", "V", "X", "Z", "Y", "W", "Q", "H", "Shift+Z", "Shift+V", "Alt+H", "Alt+I", "Shift+I", "Control+F",
    "=", "Plus", "-", "0",
  ];
  if (reserved.some(value => canonical(`CommandOrControl+${value}`, platform) === chord)
    || ["Alt+F4", "Control+K", "Command+K"].some(value => canonical(value, platform) === chord)) {
    return "Reserved by the app or system.";
  }
  return null;
}
