import { replaceFileSync } from "./replaceFile.js";
import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import type { BrowserWindow, Rectangle } from "electron";
import {
  FIRST_RUN_WINDOW_HEIGHT, FIRST_RUN_WINDOW_WIDTH, MAIN_WINDOW_MIN_HEIGHT, MAIN_WINDOW_MIN_WIDTH,
  mainWindowBoundsForWorkArea,
} from "./firstRun.js";

interface Place extends Rectangle { maximized: boolean; fullscreen: boolean }
interface Displays {
  getPrimaryDisplay(): { workArea: Rectangle };
  getDisplayMatching(bounds: Rectangle): { workArea: Rectangle };
}
type Window = Pick<BrowserWindow, "getNormalBounds" | "isMinimized" | "isMaximized" | "isFullScreen"
  | "maximize" | "setFullScreen"> & {
  on(event: string, handler: () => void): unknown;
  once(event: string, handler: () => void): unknown;
};

function readPlace(file: string): Place | undefined {
  try {
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > 4096) return;
    const { x, y, width, height, maximized, fullscreen } = JSON.parse(readFileSync(file, "utf8"));
    if (![x, y, width, height].every(n => Number.isInteger(n) && Math.abs(n) < 1000000)
      || width <= 0 || height <= 0) return;
    return { x, y, width, height, maximized: maximized === true, fullscreen: fullscreen === true };
  } catch { return; }
}

const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));

/** Keep outer bounds in Electron's screen coordinates throughout. In particular
 * a frameless window gets no frame, content or scale correction on each start. */
export function windowPlace(file: string, setup: boolean, screen: Displays, replace = renameSync, platform = process.platform) {
  if (setup) return {
    options: { width: FIRST_RUN_WINDOW_WIDTH, height: FIRST_RUN_WINDOW_HEIGHT,
      minWidth: FIRST_RUN_WINDOW_WIDTH, minHeight: FIRST_RUN_WINDOW_HEIGHT },
    maximized: false,
    watch(_win: Window) {},
  };
  const saved = readPlace(file);
  const bounds = saved && { x: saved.x, y: saved.y, width: saved.width, height: saved.height };
  const area = (bounds ? screen.getDisplayMatching(bounds) : screen.getPrimaryDisplay()).workArea;
  const rect = bounds ?? mainWindowBoundsForWorkArea(area);
  const minWidth = Math.min(MAIN_WINDOW_MIN_WIDTH, area.width);
  const minHeight = Math.min(MAIN_WINDOW_MIN_HEIGHT, area.height);
  const width = clamp(rect.width, minWidth, area.width);
  const height = clamp(rect.height, minHeight, area.height);
  const x = clamp(rect.x, area.x, area.x + area.width - width);
  const y = clamp(rect.y, area.y, area.y + area.height - height);

  function watch(win: Window): void {
    let pending: Place | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function save(): void {
      clearTimeout(timer);
      timer = undefined;
      if (!pending) return;
      const temp = file + "." + randomUUID();
      try {
        writeFileSync(temp, JSON.stringify(pending), { flag: "wx", mode: 0o600 });
        replaceFileSync(temp, file, replace, platform);
        pending = undefined;
      } catch {
        try { unlinkSync(temp); } catch { /* No temporary file. */ }
      }
    }
    function changed(): void {
      if (win.isMinimized()) return;
      pending = { ...win.getNormalBounds(), maximized: win.isMaximized(), fullscreen: win.isFullScreen() };
      timer ??= setTimeout(save, 250);
    }
    win.once("show", () => {
      if (saved?.maximized && !win.isMaximized()) win.maximize();
      if (saved?.fullscreen) win.setFullScreen(true);
      for (const event of ["move", "resize", "maximize", "unmaximize", "enter-full-screen", "leave-full-screen"]) {
        win.on(event, changed);
      }
    });
    // Normal quit hides the window and can bypass close entirely.
    win.on("hide", save);
    win.on("close", save);
    win.once("closed", save);
  }
  return { options: { x, y, width, height, minWidth, minHeight }, maximized: saved?.maximized === true, watch };
}
