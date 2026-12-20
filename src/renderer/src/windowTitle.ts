/** Views App can show. "main" is the start screen, or an open chat. */
export type ShellView = "main" | "plugins" | "routines" | "market" | "settings";

const VIEW_TITLES = {
  plugins: "Plugins",
  routines: "Routines",
  market: "Market",
  settings: "Settings",
} as const satisfies Record<Exclude<ShellView, "main">, string>;

/**
 * Bare document title for the open view. The native window follows it.
 * An open chat passes the name the sidebar row shows; anything else on
 * the start screen stays AgenC. Nothing is added before or after the name.
 */
export function windowTitle(view: ShellView, chatTitle: string | undefined): string {
  if (view !== "main") return VIEW_TITLES[view];
  const name = chatTitle?.trim() ?? "";
  return name.length > 0 ? name : "AgenC";
}
