import type { BrowserWindow, BrowserWindowConstructorOptions } from "electron";

import { MAC_TRAFFIC_LIGHT_POSITION } from "../shared/windowChromeGeometry.js";

/** How long a loaded page has to paint before its window is shown without it. */
const PAINT_WAIT_MS = 2_000;

/**
 * Shows a window that was made hidden, once: when it is ready to show, or a
 * little after its page loaded. Without working graphics nothing is painted
 * while the window is hidden, so ready-to-show never comes.
 */
export function showWhenReady(win: BrowserWindow, maximized = false): void {
  let shown = false;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  // Shown here or by opening AgenC again, the window is the person's to hide
  // from then on. A hosted view can also emit ready-to-show again.
  const end = (): void => {
    shown = true;
    clearTimeout(waiting);
  };
  const show = (): void => {
    if (shown || win.isDestroyed()) return;
    end();
    // Enlarged before it is seen. The other way round it would jump to its size.
    if (maximized) win.maximize();
    win.show();
  };
  win.on("show", () => { if (win.isVisible()) end(); });
  win.once("closed", end);
  win.once("ready-to-show", show);
  // The empty error page of a failed load finishes loading too, but only the
  // page itself emits did-navigate.
  win.webContents.once("did-navigate", () => {
    win.webContents.once("did-finish-load", () => {
      if (!shown) waiting = setTimeout(show, PAINT_WAIT_MS);
    });
  });
}

/** Recheck Linux window state even if the window manager missed a show event. */
export function watchWindowVisibility(
  win: BrowserWindow,
  platform: NodeJS.Platform,
  publish: (visible: boolean) => void,
): void {
  let visible = false;
  let pending: ReturnType<typeof setTimeout> | undefined;
  const set = (next: boolean): void => {
    clearTimeout(pending);
    visible = next;
    publish(visible);
  };
  const isShown = (): boolean => win.isVisible() && !win.isMinimized();
  // On Linux the restore event can arrive before isMinimized() changes.
  // A later hide or minimize cancels this second read.
  const refresh = (): void => {
    if (win.isDestroyed()) return;
    set(isShown());
    if (platform === "linux") pending = setTimeout(() => {
      if (win.isDestroyed()) return;
      const next = isShown();
      if (next !== visible) set(next);
    }, 0);
  };
  win.on("hide", () => set(false));
  win.on("minimize", () => set(false));
  win.on("show", platform === "linux" ? refresh : () => set(true));
  // macOS show and hide reflect native occlusion, even while isVisible() is true.
  if (platform !== "darwin") {
    win.on("restore", refresh);
    win.on("maximize", refresh);
  }
  if (platform === "linux") {
    win.once("ready-to-show", refresh);
    win.on("focus", refresh);
    win.on("blur", refresh);
    win.once("closed", () => clearTimeout(pending));
  }
  win.webContents.on("dom-ready", platform === "linux" ? refresh : () => set(visible));
}

/** Platform chrome kept separate so tests exercise the production options. */
export function windowChromeOptions(
  platform: NodeJS.Platform,
): BrowserWindowConstructorOptions {
  if (platform === "darwin") {
    return {
      // Keep native traffic lights and window behavior, but let the renderer
      // own the full top strip instead of drawing a separate titled bar.
      titleBarStyle: "hiddenInset",
      trafficLightPosition: MAC_TRAFFIC_LIGHT_POSITION,
      vibrancy: "under-window",
      visualEffectState: "active",
      backgroundColor: "#00000000",
    };
  }

  if (platform === "linux") {
    return {
      // Rounded corners on Linux: frameless + transparent, the renderer
      // draws its own radius and window controls.
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
    };
  }

  if (platform === "win32") {
    return {
      // Same topbar as Linux: no native caption, the renderer draws the
      // window controls next to the pane tools. The window stays opaque so
      // Windows keeps snap, native resize edges and its own rounded corners.
      frame: false,
      backgroundColor: "#000000",
    };
  }

  return { backgroundColor: "#f4f5f9" };
}
