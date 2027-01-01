import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import type { BrowserWindow } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { showWhenReady } from "./windowChrome.js";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

/** A window made hidden. As in Electron, showing and hiding it says so at once. */
function hiddenWindow(maximized?: boolean) {
  const win = Object.assign(new EventEmitter(), {
    webContents: new EventEmitter(),
    destroyed: false,
    visible: false,
    isDestroyed: (): boolean => win.destroyed,
    isVisible: (): boolean => win.visible,
    maximize: vi.fn(),
    show: vi.fn((): void => { win.visible = true; win.emit("show"); }),
    hide: (): void => { win.visible = false; win.emit("hide"); },
  });
  showWhenReady(win as unknown as BrowserWindow, maximized);
  return win;
}
type Win = ReturnType<typeof hiddenWindow>;

function pageLoads(win: Win): void {
  win.webContents.emit("did-navigate");
  win.webContents.emit("did-finish-load");
}

/** Electron ends a failed load with the empty error page, which finishes loading too. */
function pageFails(win: Win): void {
  win.webContents.emit("did-fail-load", {}, -6, "ERR_FILE_NOT_FOUND", "file:///index.html", true);
  win.webContents.emit("did-finish-load");
}

describe("showWhenReady", () => {
  it("shows the window once, as soon as it is ready", () => {
    const win = hiddenWindow();
    vi.advanceTimersByTime(10_000);
    expect(win.show).not.toHaveBeenCalled();
    win.emit("ready-to-show");
    expect(win.show).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(win.show).toHaveBeenCalledTimes(1);
  });

  it("enlarges a maximized window before anybody sees it", () => {
    const win = hiddenWindow(true), usual = hiddenWindow();
    win.show.mockImplementation(() => { expect(win.maximize).toHaveBeenCalledOnce(); win.visible = true; win.emit("show"); });
    win.emit("ready-to-show");
    usual.emit("ready-to-show");
    expect(win.show).toHaveBeenCalledOnce();
    expect(usual.maximize).not.toHaveBeenCalled();
  });

  it("shows a loaded window that never gets ready after two seconds, once", () => {
    const win = hiddenWindow();
    pageLoads(win);
    vi.advanceTimersByTime(1_999);
    expect(win.show).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(win.show).toHaveBeenCalledTimes(1);
    pageLoads(win);
    vi.advanceTimersByTime(60_000);
    expect(win.show).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["ready, then loaded", ["ready", "load"]],
    ["loaded, then ready", ["load", "ready"]],
  ])("shows the window once and at once: %s", (_order, steps) => {
    const win = hiddenWindow();
    for (const step of steps) {
      if (step === "ready") win.emit("ready-to-show");
      else pageLoads(win);
    }
    expect(win.show).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(win.show).toHaveBeenCalledTimes(1);
  });

  it("does not show the window again when it gets ready after all", () => {
    const win = hiddenWindow();
    pageLoads(win);
    vi.advanceTimersByTime(2_000);
    expect(win.show).toHaveBeenCalledTimes(1);
    win.hide();
    win.emit("ready-to-show");
    vi.advanceTimersByTime(60_000);
    expect(win.show).toHaveBeenCalledTimes(1);
  });

  it("leaves a window alone that the person hid after it was shown another way", () => {
    const win = hiddenWindow();
    pageLoads(win);
    // AgenC was opened a second time, which shows the hidden window.
    win.show();
    win.hide();
    win.emit("ready-to-show");
    vi.advanceTimersByTime(60_000);
    expect(win.show).toHaveBeenCalledTimes(1);
  });

  it("still shows a window that only reported being shown", () => {
    const win = hiddenWindow();
    win.emit("show");
    win.emit("ready-to-show");
    expect(win.show).toHaveBeenCalledTimes(1);
  });

  it("does nothing for a window that was closed while it waited", () => {
    const closed = hiddenWindow();
    pageLoads(closed);
    closed.destroyed = true;
    closed.emit("closed");
    expect(vi.getTimerCount()).toBe(0);
    const destroyed = hiddenWindow();
    pageLoads(destroyed);
    destroyed.destroyed = true;
    vi.advanceTimersByTime(60_000);
    destroyed.emit("ready-to-show");
    expect(closed.show).not.toHaveBeenCalled();
    expect(destroyed.show).not.toHaveBeenCalled();
  });

  it("does not show the empty page of a failed load, and shows the page that loads after it", () => {
    const win = hiddenWindow();
    pageFails(win);
    vi.advanceTimersByTime(60_000);
    expect(win.show).not.toHaveBeenCalled();
    pageLoads(win);
    vi.advanceTimersByTime(2_000);
    expect(win.show).toHaveBeenCalledTimes(1);
  });

  it("is how the window that starts hidden is shown", () => {
    const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
    expect(source.match(/show: false/g)).toHaveLength(1);
    expect(source.match(/showWhenReady\(/g)).toHaveLength(1);
    expect(source).not.toContain('"ready-to-show"');
  });
});
