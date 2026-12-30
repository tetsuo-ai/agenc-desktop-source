import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { registerMessages } from "../src/main/messages/window.js";
import { PANEL_METHODS, registerMarketIpc } from "../src/main/market/marketIpc.js";
import { movesMoney } from "../src/main/market/marketHost.js";
import { AGENT_METHODS } from "../src/vendor/agenc-wallet/protocol.js";

const mock = vi.hoisted(() => ({ handle: vi.fn(), read: vi.fn(), press: vi.fn(), focused: vi.fn() }));
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return { app: Object.assign(new EventEmitter(), { getPath: () => "unused", isPackaged: false }),
    ipcMain: { handle: mock.handle }, powerMonitor: new EventEmitter(), BrowserWindow: { getFocusedWindow: mock.focused } };
});
vi.mock("../src/main/messages/managed.js", () => ({
  ManagedInbox: class {
    bindListing() { return { read: mock.read, press: mock.press }; }
    async resume() {}
    async count() { return null; }
  },
}));

it("uses the vendored protocol and keeps both owner methods out of the panel and agent connections", async () => {
  expect(movesMoney("agents.setContact", {})).toBe(true);
  const call = vi.fn(), frame = {};
  const event = { sender: { isDestroyed: () => false, mainFrame: frame }, senderFrame: frame };
  registerMarketIpc({ call } as never, () => true);
  const panel = mock.handle.mock.calls.find(([key]) => key === "agenc:market:call")![1];
  for (const method of ["agents.contact", "agents.setContact"]) {
    expect(PANEL_METHODS.has(method)).toBe(false);
    expect(AGENT_METHODS).not.toContain(method);
    expect(await panel(event, method, { agentId: "Pine" })).toMatchObject({ ok: false, error: { code: "BAD_REQUEST" } });
  }
  expect(call).not.toHaveBeenCalled();
  const source = readFileSync(new URL("../src/main/messages/listing.ts", import.meta.url), "utf8");
  expect(source).toContain("vendor/agenc-wallet/protocol.js");
  expect(source).not.toMatch(/"(agents\.(setContact|contact)|market\.contacts)"\s*:\s*\{/);
});

it("binds a press to the focused shell main frame, through a window change, navigation or loss of focus", () => {
  const url = "https://desktop.invalid/";
  vi.stubEnv("ELECTRON_RENDERER_URL", url);
  const frame = { url };
  const sender = { mainFrame: frame, isDestroyed: () => false, isFocused: () => true };
  const parent = { isDestroyed: () => false, isVisible: () => true, isMinimized: () => false,
    isFocused: vi.fn(() => true), webContents: sender };
  const shell = vi.fn(() => parent);
  mock.focused.mockReturnValue(parent);
  const pin = "f".repeat(64);
  registerMessages({ arc: pin, descriptor: pin }, shell as never, undefined, undefined, undefined, {} as never);
  const handler = mock.handle.mock.calls.find(([key]) => key === "agenc:messagesListing")?.[1];
  expect(handler).toBeTypeOf("function");
  const event = { sender, senderFrame: frame };
  handler(event);
  expect(mock.read).toHaveBeenCalledOnce();
  for (const foreign of [{ sender: {} }, { senderFrame: null }, { senderFrame: { url } }])
    expect(() => handler({ ...event, ...foreign }, "button")).toThrow();
  parent.isFocused.mockReturnValue(false);
  expect(() => handler(event, "button")).toThrow();
  expect(mock.press).not.toHaveBeenCalled();
  parent.isFocused.mockReturnValue(true);
  handler(event, "button");
  const valid = mock.press.mock.calls[0][2];
  expect(valid()).toBe(true);
  frame.url += "?elsewhere";
  expect(valid()).toBe(false);
  frame.url = url;
  shell.mockReturnValue({ ...parent });
  expect(valid()).toBe(false);
  vi.unstubAllEnvs();
});
