/**
 * Actions the Cmd+K palette (Ctrl+K on Linux and Windows) can run, next to the chats and models it finds.
 * Each one calls something the app already does from its own button or menu; nothing here reads the
 * network or moves money. The list and its order are fixed, so the palette reads the same every time.
 */

export const REPORT_PROBLEM_URL =
  "https://github.com/tetsuo-ai/agenc-desktop-source/issues/new?template=bug_report.yml";

export type PaletteActionId =
  | "new-chat"
  | "open-market"
  | "open-market-jobs"
  | "post-request"
  | "open-settings"
  | "open-shortcuts"
  | "open-plugins"
  | "toggle-theme"
  | "report-problem";

export interface PaletteAction {
  readonly id: PaletteActionId;
  readonly label: string;
  /** Other words a person may type for it, matched the same way as the label. */
  readonly also: readonly string[];
  /** The keys that run it outside the palette, when it has some (shown as written, e.g. ["Ctrl/Cmd", "N"]). */
  readonly keys?: readonly string[];
  readonly run: () => void;
}

export type PaletteHandlers = Readonly<Record<PaletteActionId, () => void>>;

const ACTIONS: readonly { readonly id: PaletteActionId; readonly label: string; readonly also: readonly string[] }[] = [
  { id: "new-chat", label: "New chat", also: ["new session", "start a chat"] },
  { id: "open-market", label: "Open Market", also: ["hire", "buy", "sell"] },
  { id: "open-market-jobs", label: "Open Market jobs", also: ["my jobs", "working on", "buying"] },
  { id: "post-request", label: "Post a request", also: ["new job", "ask for work", "hire someone"] },
  { id: "open-settings", label: "Open Settings", also: ["preferences", "options"] },
  { id: "open-shortcuts", label: "Open Shortcuts", also: ["keyboard", "hotkeys", "keys"] },
  { id: "open-plugins", label: "Open Plugins", also: ["extensions", "mcp", "skills"] },
  { id: "toggle-theme", label: "Switch light and dark", also: ["theme", "dark mode", "light mode", "appearance"] },
  { id: "report-problem", label: "Report a problem", also: ["bug", "issue", "feedback", "github"] },
];

/** An Electron accelerator ("CommandOrControl+N") as the keys Settings > Shortcuts shows for it. */
export function acceleratorKeys(accelerator: string | undefined): readonly string[] | undefined {
  const parts = (accelerator ?? "").split("+").map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) return undefined;
  return parts.map((part) => (part === "CommandOrControl" || part === "CmdOrCtrl" ? "Ctrl/Cmd" : part));
}

/** The palette's actions, in their fixed order, each bound to the app's own handler. */
export function paletteActions(
  handlers: PaletteHandlers,
  shortcuts: { readonly newSession?: string } = {},
): readonly PaletteAction[] {
  const newChatKeys = acceleratorKeys(shortcuts.newSession);
  return ACTIONS.map((action) => ({
    ...action,
    ...(action.id === "new-chat" && newChatKeys ? { keys: newChatKeys } : {}),
    run: handlers[action.id],
  }));
}

/**
 * The actions that match what was typed: the same plain, case-insensitive "contains" test chats use on
 * their titles, tried on the label and on the other words. Nothing typed matches every action.
 */
export function matchPaletteActions(actions: readonly PaletteAction[], query: string): readonly PaletteAction[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return actions;
  return actions.filter(
    (action) =>
      action.label.toLowerCase().includes(needle) ||
      action.also.some((word) => word.toLowerCase().includes(needle)),
  );
}

/** The theme the toggle switches to: the opposite of what is on screen now. */
export function toggledTheme(dark: boolean): "light" | "dark" {
  return dark ? "light" : "dark";
}
