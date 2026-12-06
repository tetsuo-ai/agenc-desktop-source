import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { basename } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import type { DaemonBridge } from "../src/main/daemon.js";
import type { BrowserPane } from "../src/main/browserPane.js";
import type { AgencPreloadApi } from "../src/preload/index.js";

const mocks = vi.hoisted(() => ({ handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(), exposed: null as unknown, invoke: vi.fn(),
  shell: { showItemInFolder: vi.fn(), openPath: vi.fn(async () => "") },
  execFile: vi.fn((...args: unknown[]) => { (args.at(-1) as (error: Error | null) => void)(null); }) }));
vi.mock("node:child_process", async importOriginal => ({ ...await importOriginal<typeof import("node:child_process")>(), execFile: mocks.execFile }));
vi.mock("electron", async () => ({
  app: { getPath: (await import("node:os")).tmpdir, getVersion: () => "test" },
  BrowserWindow: { getAllWindows: () => [] }, Menu: {}, clipboard: {}, dialog: {}, nativeTheme: {}, shell: mocks.shell,
  ipcMain: { handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) => mocks.handlers.set(name, handler) },
  ipcRenderer: { on: vi.fn(), invoke: mocks.invoke },
  contextBridge: { exposeInMainWorld: (_name: string, api: unknown) => { mocks.exposed = api; } },
  webFrame: {}, webUtils: {},
}));
vi.mock("../src/main/daemon.js", () => ({ DaemonBridge: class {}, spawnPathEnv: () => ({}) }));
vi.mock("../src/main/keystore.js", () => ({ getProviderKey: vi.fn(), decryptProviderKeys: vi.fn(), listProviderKeys: () => [], setProviderKey: vi.fn(), deleteProviderKey: vi.fn() }));
import { registerIpc } from "../src/main/ipc.js";
import "../src/preload/index.js";

const id = "a".repeat(64);
const request = { id, kind: "image" as const, mimeType: "image/png", size: 1, title: "Sample" };
const readDisplayArtifact = vi.fn(async (sessionId: string, requested: typeof request) => {
  if (sessionId !== "own" || requested.id !== id) throw new Error("Display artifact is unavailable for this session");
  return { data: "AA==", mimeType: "image/png", size: 1, kind: "image", title: "Sample" };
});
beforeEach(() => {
  mocks.handlers.clear(); mocks.invoke.mockReset(); readDisplayArtifact.mockClear(); mocks.execFile.mockClear();
  mocks.shell.showItemInFolder.mockClear(); mocks.shell.openPath.mockClear();
  mocks.invoke.mockImplementation((channel: string, ...args: unknown[]) => Promise.resolve().then(() => mocks.handlers.get(channel)!({}, ...args)));
  registerIpc({ readDisplayArtifact, setPush: vi.fn() } as unknown as DaemonBridge, {} as BrowserPane);
});

it("preload forwards the requested occurrence metadata to the guarded artifact read", async () => {
  const api = mocks.exposed as AgencPreloadApi;
  await expect(api.displayArtifactRead("own", request)).resolves.toMatchObject({ mimeType: "image/png", size: 1 });
  expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith("agenc:displayArtifactRead", "own", request);
  expect(readDisplayArtifact).toHaveBeenCalledExactlyOnceWith("own", request);
  await expect(api.displayArtifactRead("other", request)).rejects.toThrow("unavailable");
  await expect(api.displayArtifactRead("own", { ...request, id: "/tmp/file.png" })).rejects.toThrow("unavailable");
});

it("never opens a display artifact; a file is only revealed", async () => {
  const api = mocks.exposed as AgencPreloadApi;
  await expect(api.displayArtifactAction("own", request, "open" as never)).resolves.toBe(false);
  expect(readDisplayArtifact).not.toHaveBeenCalled();
  expect(mocks.shell.openPath).not.toHaveBeenCalled();
});

it("reveals a quarantined copy whose extension comes from its MIME type, not its title", async () => {
  const bytes = Buffer.from("MZ!!");
  const file = { id: createHash("sha256").update(bytes).digest("hex"), kind: "file" as const, mimeType: "application/octet-stream", size: 4, title: "Report.pdf.exe" };
  readDisplayArtifact.mockImplementationOnce(async () => ({ data: bytes.toString("base64"), mimeType: file.mimeType, size: 4, kind: "file", title: file.title }));
  const api = mocks.exposed as AgencPreloadApi;
  await expect(api.displayArtifactAction("own", file, "reveal")).resolves.toBe(true);
  const revealed = mocks.shell.showItemInFolder.mock.calls[0]?.[0] as string;
  try {
    expect(basename(revealed)).toBe("Report.pdf.bin");
    if (process.platform === "darwin") {
      expect(mocks.execFile).toHaveBeenCalledWith("/usr/bin/xattr", ["-w", "com.apple.quarantine", expect.stringMatching(/^0081;[0-9a-f]{8};AgenC;$/u), revealed], expect.any(Function));
    }
  } finally {
    // Remove only this run's own temporary folder.
    const folder = /^(.+[\\/]agenc-display-[^\\/]+)[\\/]/u.exec(revealed ?? "")?.[1];
    if (folder !== undefined) await rm(folder, { recursive: true, force: true });
  }
});
