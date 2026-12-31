/**
 * Settings > About opens two license files with the system's default app. The renderer names one of
 * two notices; the main process alone decides the path: Resources/legal in a packaged app, the
 * repository's build/legal or its own files in a development copy.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  openPath: vi.fn<(path: string) => Promise<string>>(),
  packaged: false,
  appPath: "",
}));

vi.mock("electron", () => ({
  app: { get isPackaged() { return mocks.packaged; }, getAppPath: () => mocks.appPath },
  ipcMain: { handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => mocks.handlers.set(channel, handler) },
  shell: { openPath: (path: string) => mocks.openPath(path) },
}));

import { isLegalNotice, legalNoticePath, registerLegalNoticesIpc } from "../src/main/legalNotices.js";

const RESOURCES = "/Applications/AgenC.app/Contents/Resources";
const trusted = { trusted: true };
const stranger = { trusted: false };
let repository: string;
let resourcesPath: PropertyDescriptor | undefined;

function open(event: unknown, notice: unknown): Promise<unknown> {
  const handler = mocks.handlers.get("agenc:openLegalNotice");
  if (handler === undefined) throw new Error("agenc:openLegalNotice is not registered");
  return Promise.resolve(handler(event, notice));
}

beforeEach(() => {
  mocks.handlers.clear();
  mocks.openPath.mockReset().mockResolvedValue("");
  mocks.packaged = false;
  repository = realpathSync(mkdtempSync(join(tmpdir(), "agenc-legal-notices-")));
  mocks.appPath = repository;
  resourcesPath = Object.getOwnPropertyDescriptor(process, "resourcesPath");
  Object.defineProperty(process, "resourcesPath", { value: RESOURCES, configurable: true, writable: true });
  registerLegalNoticesIpc((event) => (event as { trusted?: boolean }).trusted === true);
});

afterEach(() => {
  rmSync(repository, { recursive: true, force: true });
  if (resourcesPath === undefined) Reflect.deleteProperty(process, "resourcesPath");
  else Object.defineProperty(process, "resourcesPath", resourcesPath);
});

describe("the names the renderer may send", () => {
  it("are the three notices and nothing else", async () => {
    expect(isLegalNotice("license")).toBe(true);
    expect(isLegalNotice("eula")).toBe(true);
    expect(isLegalNotice("third-party-licenses")).toBe(true);
    const refused = ["", "EULA.txt", "THIRD-PARTY-LICENSES.txt", "LICENSE", "../../../../etc/passwd", "/etc/passwd",
      "eula/../../secret", "constructor", "__proto__", "toString", null, undefined, 7, ["eula"], { notice: "eula" }];
    for (const notice of refused) {
      expect(isLegalNotice(notice)).toBe(false);
      await expect(open(trusted, notice)).rejects.toThrow("This license cannot be opened.");
    }
    expect(mocks.openPath).not.toHaveBeenCalled();
  });

  it("are refused from anything but the app's own window", async () => {
    await expect(open(stranger, "eula")).rejects.toThrow("This license cannot be opened.");
    expect(mocks.openPath).not.toHaveBeenCalled();
  });
});

describe("a packaged app", () => {
  it("opens the files in Resources/legal", async () => {
    mocks.packaged = true;
    await open(trusted, "eula");
    await open(trusted, "third-party-licenses");
    expect(mocks.openPath.mock.calls).toEqual([
      [join(RESOURCES, "legal", "EULA.txt")],
      [join(RESOURCES, "legal", "THIRD-PARTY-LICENSES.txt")],
    ]);
  });

  it("says when the system could not open one", async () => {
    mocks.packaged = true;
    mocks.openPath.mockResolvedValue("No application knows how to open this file.");
    await expect(open(trusted, "third-party-licenses")).rejects.toThrow("The license could not be opened: No application knows how to open this file.");
  });
});

describe("a development copy", () => {
  it("opens the repository's build/legal once it is written", async () => {
    mkdirSync(join(repository, "build", "legal"), { recursive: true });
    writeFileSync(join(repository, "build", "legal", "EULA.txt"), "end user license\n");
    writeFileSync(join(repository, "build", "legal", "THIRD-PARTY-LICENSES.txt"), "packages\n");
    await open(trusted, "eula");
    await open(trusted, "third-party-licenses");
    expect(mocks.openPath.mock.calls).toEqual([
      [join(repository, "build", "legal", "EULA.txt")],
      [join(repository, "build", "legal", "THIRD-PARTY-LICENSES.txt")],
    ]);
  });

  it("opens the repository's own files before build/legal is written", async () => {
    await open(trusted, "eula");
    await open(trusted, "third-party-licenses");
    expect(mocks.openPath.mock.calls).toEqual([[join(repository, "EULA.md")], [join(repository, "NOTICE.md")]]);
  });

  it("never reads Resources/legal, and a packaged app never reads the repository", () => {
    const exists = () => true;
    expect(legalNoticePath("eula", { packaged: false, resourcesPath: RESOURCES, appPath: "/repo", exists })).toBe(join("/repo", "build", "legal", "EULA.txt"));
    expect(legalNoticePath("eula", { packaged: true, resourcesPath: RESOURCES, appPath: "/repo", exists })).toBe(join(RESOURCES, "legal", "EULA.txt"));
  });
});

it("includes Messages in the official build terms starting with 0.1.51", () => {
  const terms = readFileSync("EULA.md", "utf8");
  expect(terms).toContain("Version 2.1, effective with AgenC Desktop 0.1.51.");
  expect(terms).toContain("You must be at least 18 years old to use the marketplace connection or Messages.");
  expect(terms).toContain("the AgenC protocol and Messages is also covered by the terms at https://agenc.ag/terms.");
});
