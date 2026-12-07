/** Native window visibility still matters for work that needs someone at the screen. */
export function isWindowVisible(): boolean {
  if (document.hidden || document.visibilityState === "hidden") return false;
  const bridge = window.agenc;
  return bridge && "windowVisible" in bridge ? bridge.windowVisible() : true;
}

export function onWindowVisibility(listener: () => void): () => void {
  document.addEventListener("visibilitychange", listener);
  const bridge = window.agenc;
  const unsubscribe = bridge && "onWindowVisibility" in bridge
    ? bridge.onWindowVisibility(listener)
    : undefined;
  return () => {
    document.removeEventListener("visibilitychange", listener);
    unsubscribe?.();
  };
}

/**
 * Calls the listener when the window comes back to the screen (shown, restored, the page visible again) or
 * gets focus. Timers that read the wallet stop while the window is hidden and read once from here.
 */
export function onWindowShown(listener: () => void): () => void {
  const offVisibility = onWindowVisibility(() => { if (isWindowVisible()) listener(); });
  const onFocus = (): void => { if (isWindowVisible()) listener(); };
  window.addEventListener("focus", onFocus);
  return () => {
    offVisibility();
    window.removeEventListener("focus", onFocus);
  };
}
