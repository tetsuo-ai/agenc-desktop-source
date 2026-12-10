import { isWindowVisible, onWindowVisibility } from "./windowVisibility.js";

/**
 * Tells Market's main side whether the window is on screen and whether Market or Earns is open in it.
 * The wallet polls less when nobody looks (`polls.set`, wallet/poll-policy.ts). Screens call
 * `watchMarketScreen` while they are mounted; `startMarketPresence` runs once for the whole window.
 */
let watching = 0;
let report: (() => void) | null = null;
const lookers = new Set<() => void>();

/** Called when a Market screen opens or closes (not on window visibility). Returns the stop function. */
export function onMarketScreenChange(fn: () => void): () => void {
  lookers.add(fn);
  return () => { lookers.delete(fn); };
}

/** A screen that shows Market or Earns is open until the returned function is called. */
export function watchMarketScreen(): () => void {
  watching++;
  report?.();
  for (const fn of [...lookers]) fn();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    watching--;
    report?.();
    for (const fn of [...lookers]) fn();
  };
}

/** What is sent now: whether the window is shown and whether a Market screen is in it. */
export function marketPresence(): { visible: boolean; looking: boolean } {
  const visible = isWindowVisible();
  return { visible, looking: visible && watching > 0 };
}

/** Send the presence when it changes (a short wait folds a burst of changes into one). Returns the stop function. */
export function startMarketPresence(wait = 250): () => void {
  let sent = "";
  let timer: ReturnType<typeof setTimeout> | null = null;
  const send = (): void => {
    timer = null;
    const now = marketPresence();
    const text = JSON.stringify(now);
    if (text === sent) return;
    sent = text;
    void window.agenc.marketPresence?.(now.visible, now.looking)?.catch?.(() => { sent = ""; });
  };
  const soon = (): void => {
    if (timer === null) timer = setTimeout(send, wait);
  };
  report = soon;
  const off = onWindowVisibility(soon);
  window.addEventListener("focus", soon);
  window.addEventListener("blur", soon);
  send();
  return () => {
    report = null;
    off();
    window.removeEventListener("focus", soon);
    window.removeEventListener("blur", soon);
    if (timer !== null) clearTimeout(timer);
  };
}
