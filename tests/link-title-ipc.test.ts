/**
 * A local page's card is named by the page's own <title>, read as a browser
 * shows it. Lead's live check, 2026-11-20: a reply named landing/index.html,
 * whose title is "Tide &amp; Grind", and the card read "Tide &amp; Grind".
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgencPreloadApi } from "../src/preload/index.js";
import type { DaemonBridge } from "../src/main/daemon.js";
import type { BrowserPane } from "../src/main/browserPane.js";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  api: null as unknown,
}));
vi.mock("electron", () => ({
  app: { getPath: () => tmpdir(), getVersion: () => "test", isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] },
  Menu: {}, clipboard: {}, dialog: {}, nativeTheme: {}, shell: {}, net: {},
  ipcMain: { handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) => mocks.handlers.set(name, handler) },
  ipcRenderer: { on: vi.fn(), invoke: async (name: string, ...args: unknown[]) => {
    const handler = mocks.handlers.get(name);
    if (!handler) throw new Error("Missing IPC handler");
    return handler({}, ...args);
  } },
  contextBridge: { exposeInMainWorld: (_name: string, api: unknown) => { mocks.api = api; } }, webFrame: {}, webUtils: {},
}));
vi.mock("../src/main/daemon.js", () => ({ DaemonBridge: class {}, spawnPathEnv: () => ({}) }));
vi.mock("../src/main/keystore.js", () => ({
  decryptProviderKeys: () => { throw new Error("Unexpected credential read"); }, listProviderKeys: () => [],
  getProviderKey: vi.fn(), setProviderKey: vi.fn(), deleteProviderKey: vi.fn(),
}));

import { registerIpc } from "../src/main/ipc.js";
import "../src/preload/index.js";

const api = () => mocks.api as AgencPreloadApi;
let root: string;
let pages = 0;

function page(title: string): string {
  const path = join(root, `page-${pages += 1}.html`);
  writeFileSync(path, `<!doctype html>\n<html><head><meta charset="utf-8">\n<title>${title}</title></head><body></body></html>\n`);
  return path;
}

beforeEach(() => {
  mocks.handlers.clear();
  root = realpathSync(mkdtempSync(join(tmpdir(), "agenc-link-title-")));
  registerIpc({ setPush: vi.fn() } as unknown as DaemonBridge, {} as BrowserPane);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("a local page's card title", () => {
  it("reads the title as a browser shows it", async () => {
    await expect(api().linkTitle(page("Tide &amp; Grind"))).resolves.toBe("Tide & Grind");
    await expect(api().linkTitle(pathToFileURL(page("Tide &amp; Grind")).href)).resolves.toBe("Tide & Grind");
    await expect(api().linkTitle(page("Caf&eacute; &#38; Bar &#x27;Ocean&#x27;&nbsp;&copy; 2026"))).resolves.toBe("Café & Bar 'Ocean' © 2026");
  });

  it("decodes once and keeps the result plain text", async () => {
    // A browser shows "&amp;amp;" as "&amp;", and a decoded "<b>" as those three characters.
    await expect(api().linkTitle(page("Fish &amp;amp; Chips"))).resolves.toBe("Fish &amp; Chips");
    await expect(api().linkTitle(page("&lt;b&gt;Bold&lt;/b&gt; page"))).resolves.toBe("<b>Bold</b> page");
    await expect(api().linkTitle(page("Odd &bogus; name"))).resolves.toBe("Odd &bogus; name");
    await expect(api().linkTitle(page("  Spaced \n  out  "))).resolves.toBe("Spaced out");
    await expect(api().linkTitle(page("&nbsp;"))).resolves.toBeNull();
  });
});
