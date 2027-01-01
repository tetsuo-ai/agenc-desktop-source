import { EventEmitter } from "node:events";
import { renameSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { windowPlace } from "./windowPlace.js";

const area = { x: -1792, y: -70, width: 1792, height: 1100 };
const normal = { x: -1721, y: -33, width: 1237, height: 791 };
const screen = {
  getPrimaryDisplay: () => ({ workArea: area }),
  getDisplayMatching: vi.fn(() => ({ workArea: area })),
};
let dir: string;
let file: string;
beforeEach(() => {
  vi.useFakeTimers();
  dir = mkdtempSync(join(tmpdir(), "place-"));
  file = join(dir, "window.json");
});
afterEach(() => { vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }); });
function fixture() {
  return Object.assign(new EventEmitter(), {
    getNormalBounds: () => normal, isMinimized: () => false,
    isMaximized: (): boolean => false, isFullScreen: (): boolean => false,
    maximize: vi.fn(), setFullScreen: vi.fn(),
  });
}
function start() {
  const win = fixture();
  windowPlace(file, false, screen).watch(win);
  win.emit("show");
  return win;
}

it("keeps the same outer bounds for ten frameless starts without a close", () => {
  let bounds = normal;
  for (let i = 0; i < 10; i++) {
    const win = start();
    win.getNormalBounds = () => bounds;
    win.emit(i % 2 ? "move" : "resize");
    vi.advanceTimersByTime(300);
    const options = windowPlace(file, false, screen).options;
    if (options.x === undefined || options.y === undefined) throw Error("No saved position");
    bounds = { x: options.x, y: options.y, width: options.width, height: options.height };
    expect(bounds).toEqual(normal);
  }
  expect(screen.getDisplayMatching).toHaveBeenLastCalledWith(normal);
});

it("fits all four edges and both minimums on a small remaining display", () => {
  const win = start();
  win.emit("move");
  win.emit("hide");
  const workArea = { x: 200, y: 80, width: 800, height: 450 };
  const moved = { ...screen, getDisplayMatching: () => ({ workArea }) };
  expect(windowPlace(file, false, moved).options).toEqual({ ...workArea, minWidth: 800, minHeight: 450 });
  const shifted = { ...screen, getDisplayMatching: () => ({ workArea: { ...area, x: -3500, y: -1200 } }) };
  expect(windowPlace(file, false, shifted).options).toMatchObject({ ...normal, x: -2945, y: -891 });
});

it("restores both window modes after show and retains the normal rectangle", () => {
  const win = start();
  win.isMaximized = win.isFullScreen = () => true;
  win.emit("enter-full-screen");
  win.emit("close");
  const next = fixture();
  const saved = windowPlace(file, false, screen);
  expect(saved.options).toMatchObject(normal);
  expect(saved.maximized).toBe(true);
  saved.watch(next);
  expect(next.maximize).not.toHaveBeenCalled();
  next.emit("show");
  expect(next.maximize).toHaveBeenCalledOnce();
  expect(next.setFullScreen).toHaveBeenCalledWith(true);
  // Shown at its full size already (showWhenReady).
  const large = fixture();
  large.isMaximized = () => true;
  windowPlace(file, false, screen).watch(large);
  large.emit("show");
  expect(large.maximize).not.toHaveBeenCalled();
});

it("leaves the first-run window and the earlier place alone", () => {
  const saved = JSON.stringify({ ...normal, maximized: true, fullscreen: true });
  writeFileSync(file, saved);
  const setup = windowPlace(file, true, screen);
  expect(setup.options).toMatchObject({ width: 760, height: 620 });
  expect(setup.maximized).toBe(false);
  expect(screen.getDisplayMatching).not.toHaveBeenCalled();
  const win = fixture();
  setup.watch(win);
  win.emit("show");
  win.emit("resize");
  win.emit("close");
  vi.advanceTimersByTime(500);
  expect(win.maximize).not.toHaveBeenCalled();
  expect(readFileSync(file, "utf8")).toBe(saved);
});

it("rejects corrupt or huge files and leaves the previous file intact if replacement fails", () => {
  for (const raw of ["{", " ".repeat(10000), JSON.stringify({ ...normal, height: -2 })]) {
    writeFileSync(file, raw);
    expect(windowPlace(file, false, screen).options.width).toBe(1380);
  }
  const win = start();
  win.emit("resize");
  vi.advanceTimersByTime(300);
  const old = readFileSync(file, "utf8");
  const fail = vi.fn(() => { throw Error("interrupted"); });
  const other = fixture();
  other.isMaximized = () => true;
  windowPlace(file, false, screen, fail).watch(other);
  other.emit("show");
  other.emit("maximize");
  vi.advanceTimersByTime(300);
  expect(fail).toHaveBeenCalledOnce();
  expect(readFileSync(file, "utf8")).toBe(old);
});

it("saves on hide after a brief Windows sharing violation without deleting the old window", () => {
  for (const platform of ["linux", "darwin", "win32"] as const) {
    writeFileSync(file, "old");
    const win = fixture();
    const move = vi.fn(renameSync).mockImplementationOnce(() => {
      throw Object.assign(Error("busy"), { code: "EPERM" });
    });
    windowPlace(file, false, screen, move, platform).watch(win);
    win.emit("show");
    win.emit("move");
    win.emit("hide");
    if (platform === "win32") expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject(normal);
    else expect(readFileSync(file, "utf8")).toBe("old");
  }
});
