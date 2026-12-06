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
