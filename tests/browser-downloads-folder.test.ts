import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Stands in for Electron: anything asked of it answers with itself; the partition's listeners are kept. */
const electron = vi.hoisted(() => {
  const listeners = new Map<string, (...args: unknown[]) => unknown>();
  const anything = (own: Record<string, unknown> = {}): unknown => new Proxy(function () {}, {
    get: (_target, key) => typeof key === "string" && key in own ? own[key] : key === Symbol.toPrimitive ? () => "" : key === "then" ? undefined : anything(),
    apply: () => anything(),
    construct: () => anything() as object,
  });
  const contents = anything({ id: 1, getURL: () => "about:blank", getTitle: () => "", isLoading: () => false, isDestroyed: () => false,
    loadURL: async () => undefined, on: () => undefined, once: () => undefined });
  const partition = anything({ on: (name: string, listener: (...args: unknown[]) => unknown) => { listeners.set(name, listener); } });
  return { listeners, contents, partition, anything };
});
vi.mock("electron", () => ({
  app: electron.anything(), dialog: {}, shell: {}, session: { fromPartition: () => electron.partition },
  WebContentsView: class { webContents = electron.contents; setBounds() {} setVisible() {} setBackgroundColor() {} setBorderRadius() {} getBounds() { return { x: 0, y: 0, width: 0, height: 0 }; } },
}));
import { BrowserDownloads } from "../src/main/browserDownloads.js";
import { BrowserPane } from "../src/main/browserPane.js";

const temporary = process.env.TMPDIR;
let root: string;
let project: string;
let elsewhere: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "browser-downloads-folder-")));
  project = join(root, "project");
  elsewhere = join(root, "elsewhere");
  mkdirSync(project);
  mkdirSync(elsewhere);
  // What a test saves without a project stays in its own folder too.
  process.env.TMPDIR = root;
});
afterEach(() => {
  if (temporary === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = temporary;
  rmSync(root, { recursive: true, force: true });
});

/** A page in a user tab hands over a file with this name. */
async function download(pane: BrowserPane, name: string) {
  const item = { path: null as string | null, cancelled: false, getFilename: () => name, getURLChain: () => [`https://site.example/${name}`],
    setSavePath(path: string) { this.path = path; }, cancel() { this.cancelled = true; }, once: () => undefined };
  electron.listeners.get("will-download")!({}, item, electron.contents);
  await vi.waitFor(() => { if (item.path === null && !item.cancelled) throw new Error("Neither saved nor cancelled."); });
  return item;
}
function pane(): BrowserPane {
  const made = new BrowserPane();
  made.attach(electron.anything({ id: 1, isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, getContentSize: () => [1280, 800] }) as never, () => {});
  made.newTab();
  return made;
}
/** The folder a path is in, with every link resolved. */
const place = (path: string | null): string | null => path === null ? null : realpathSync(dirname(path));

describe("a user tab's download", () => {
  it("is saved in the project's .agenc/downloads", async () => {
    const browser = pane();
    browser.setDownloadDir(project);
    const item = await download(browser, "report.pdf");
    expect(item.path).toBe(join(project, ".agenc", "downloads", "report.pdf"));
    expect(item.cancelled).toBe(false);
  });

  it("is cancelled where the project's folder is a link to another place", async () => {
    const browser = pane();
    browser.setDownloadDir(project);
    symlinkSync(elsewhere, join(project, ".agenc"));
    let item = await download(browser, "notes.txt");
    expect([place(item.path), item.cancelled]).toEqual([null, true]);
    rmSync(join(project, ".agenc"));
    mkdirSync(join(project, ".agenc"));
    symlinkSync(elsewhere, join(project, ".agenc", "downloads"));
    item = await download(browser, "notes.txt");
    expect([place(item.path), item.cancelled]).toEqual([null, true]);
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it("is cancelled where a link has the file's name, or the name Chromium writes first", async () => {
    const browser = pane();
    browser.setDownloadDir(project);
    const folder = join(project, ".agenc", "downloads");
    mkdirSync(folder, { recursive: true });
    for (const link of ["notes.txt", "notes.txt.crdownload"]) {
      symlinkSync(join(elsewhere, "target.txt"), join(folder, link));
      expect((await download(browser, "notes.txt")).cancelled).toBe(true);
      rmSync(join(folder, link));
    }
    expect((await download(browser, "notes.txt")).cancelled).toBe(false);
  });

  it("never replaces a file of the same name, whether it is finished or still on its way", async () => {
    const browser = pane();
    browser.setDownloadDir(project);
    const folder = join(project, ".agenc", "downloads"), names = async (name: string) => basename((await download(browser, name)).path!);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "report.pdf"), "the person's own");
    expect(await names("report.pdf")).toBe("report (1).pdf");
    expect(await names("report.pdf")).toBe("report (2).pdf");
    expect([await names("data.tar.gz"), await names("data.tar.gz")]).toEqual(["data.tar.gz", "data (1).tar.gz"]);
    expect([await names(".env"), await names(".env"), await names("README"), await names("README")]).toEqual([".env", ".env (1)", "README", "README (1)"]);
    writeFileSync(join(folder, "film.mp4.crdownload"), "half of it");
    expect(await names("film.mp4")).toBe("film (1).mp4");
  });

  it("gives a name free again when the download ended without a file", () => {
    const saves = new BrowserDownloads();
    saves.use(project);
    const first = saves.pathFor("report.pdf")!;
    saves.done(first);
    expect(saves.pathFor("report.pdf")).toBe(first);
  });

  it("goes to a private folder of this run while no chat has a project", async () => {
    const { path } = await download(pane(), "report.pdf");
    expect(place(path)).toBe(join(root, basename(dirname(path!))));
    expect(statSync(dirname(path!)).mode & 0o777).toBe(0o700);
  });
});

describe("the folder for the pane's pictures", () => {
  it("is the same one, made again when it was removed", () => {
    const saves = new BrowserDownloads();
    const first = saves.folder();
    expect(dirname(first)).toBe(root);
    expect(saves.folder()).toBe(first);
    rmSync(first, { recursive: true });
    expect(existsSync(saves.folder())).toBe(true);
    saves.use(project);
    expect(saves.folder()).toBe(join(project, ".agenc", "downloads"));
    saves.use("relative");
    expect(saves.project).toBe(project);
  });

  it("says why when the project's folder leads elsewhere", () => {
    const saves = new BrowserDownloads();
    saves.use(project);
    symlinkSync(elsewhere, join(project, ".agenc"));
    expect(() => saves.folder()).toThrow("This project's .agenc/downloads is a link to another folder");
    rmSync(join(project, ".agenc"));
    writeFileSync(join(project, ".agenc"), "a file");
    expect(() => saves.folder()).toThrow();
    expect(saves.pathFor("x.txt")).toBeNull();
  });
});

it("keeps a numbered path and its temporary name apart from other downloads", () => {
  const saves = new BrowserDownloads();
  saves.use(project);
  writeFileSync(join(saves.folder(), "report.pdf"), "original");
  const partial = saves.pathFor("report (1).pdf.crdownload")!;
  const numbered = saves.pathFor("report.pdf")!;
  expect(numbered + ".crdownload").not.toBe(partial);
  expect(basename(numbered)).toBe("report (2).pdf");
  expect(saves.pathFor("report (2).pdf.crdownload")).not.toBe(numbered + ".crdownload");
  saves.done(partial);
  expect(basename(saves.pathFor("report.pdf")!)).toBe("report (1).pdf");
});

it("keeps a numbered download apart from an equivalent running name on a Mac", () => {
  const saves = new BrowserDownloads();
  saves.use(project);
  writeFileSync(join(saves.folder(), "café.pdf"), "original");
  const platform = vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
  try {
    saves.pathFor("CAFE\u0301 (1).pdf");
    expect(basename(saves.pathFor("café.pdf")!)).toBe("café (2).pdf");
  } finally { platform.mockRestore(); }
});
