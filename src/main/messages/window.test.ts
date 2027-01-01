import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { messagesQuit, paneBounds, registerMessages } from "./window.js";
import { MessageConnection } from "./connection.js";
import type { Identity } from "./vault.js";

vi.mock("../secureStorage.js",()=>({secureStorage:{
  isEncryptionAvailable:()=>true,
  encryptString:(text:string)=>Buffer.from(text).reverse(),
  decryptString:(bytes:Buffer)=>Buffer.from(bytes).reverse().toString(),
}}));

const mocks = vi.hoisted(() => ({
  external: vi.fn(), report: vi.fn(), saveDraft: vi.fn(),
  checkSeller: vi.fn(),
  copyContact: vi.fn(),
  information: vi.fn(),
  front: vi.fn(),
  prompt: vi.fn(),
  canPrompt: vi.fn(),
  handle: vi.fn(),
  blockFromChat: vi.fn(),
  count: vi.fn(),
  resume: vi.fn(),
  account: vi.fn(),
  asking: vi.fn(),
  cancelResume: vi.fn(),
  stayLocked: vi.fn(),
  pause: vi.fn(),
  dispose: vi.fn(),
  notify: vi.fn(),
  focused: vi.fn(),
  filter: vi.fn(),
  construct: vi.fn(),
  create: vi.fn(),
  ipc: vi.fn(),
  notice: vi.fn(), dock: vi.fn(), history: vi.fn(), remove: vi.fn(),
  app: {} as EventEmitter,
  power: {} as EventEmitter,
}));
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    app: mocks.app = Object.assign(new EventEmitter(), { isPackaged: false, setBadgeCount:mocks.dock, getPath: () => "unused" }),
    powerMonitor: mocks.power = new EventEmitter(),
    shell: { openExternal: mocks.external },
    ipcMain: { handle: mocks.ipc },
    dialog: { showMessageBox: mocks.information },
    BrowserWindow: { getFocusedWindow: mocks.front },
    systemPreferences: { canPromptTouchID: mocks.canPrompt, promptTouchID: mocks.prompt },
    WebContentsView: class { constructor(options: unknown) { return mocks.create(options); } },
    Notification: class extends EventEmitter {
      static getHistory = mocks.history;
      static remove = mocks.remove;
      static isSupported() { return true; }
      constructor(options: unknown) { super(); mocks.notice(options, this); }
      show = vi.fn();
      close = vi.fn();
    },
    session: { fromPartition: () => Object.assign(new EventEmitter(), {
      setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn(),
      setDevicePermissionHandler: vi.fn(), webRequest: { onBeforeRequest: mocks.filter },
      clearStorageData: async () => {},
    }) },
  };
});
vi.mock("./managed.js", () => ({
  ManagedInbox: class {
    reportDraft = mocks.report;
    saveDraft = mocks.saveDraft;
    checkSeller = mocks.checkSeller;
    copyContact = mocks.copyContact;
    handle = mocks.handle;
    blockFromChat = mocks.blockFromChat;
    resume = mocks.resume;
    get openAccount() { return mocks.account(); }
    get asking() { return mocks.asking(); }
    cancelResume = mocks.cancelResume;
    stayLocked = mocks.stayLocked;
    count = mocks.count;
    pause = mocks.pause;
    quitting = vi.fn();
    dispose = mocks.dispose;
    constructor(setup: unknown, notify: (kind: "changed" | "lock") => void, focused: () => boolean) {
      mocks.construct(setup);
      mocks.notify.mockImplementation(notify);
      mocks.focused.mockImplementation(focused);
    }
  },
}));

const open = { ok: true, inbox: { state: "open", contacts: [{ unread: 2 }], current: "private" } };
const locked = { ok: false, error: "Messages is locked." };
const pins = { arc: "a".repeat(64), descriptor: "b".repeat(64) };
const bounds = { x: 300, y: 54, width: 900, height: 480 };
const tick = (ms = 150) => vi.advanceTimersByTimeAsync(ms);
function shell() {
  const mainFrame = { url: pathToFileURL(join(__dirname, "../renderer/index.html")).href };
  return Object.assign(new EventEmitter(), {
    isDestroyed: vi.fn(() => false), isMinimized: vi.fn(() => false),
    isVisible: vi.fn(() => true), isFocused: vi.fn(() => true),
    show: vi.fn(), focus: vi.fn(), restore: vi.fn(),
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
    getContentBounds: () => ({ width: 1200, height: 700 }),
    webContents: Object.assign(new EventEmitter(), {
      mainFrame, isDestroyed: () => false, getZoomFactor: (): number => 1, send: vi.fn(),
    }),
    setContentProtection: vi.fn(),
  });
}
function child() {
  const frame = { url: "" };
  const wc = Object.assign(new EventEmitter(), {
    getZoomFactor: vi.fn(() => 1), setZoomFactor: vi.fn(),
    session:{setPermissionRequestHandler:vi.fn(),setPermissionCheckHandler:vi.fn()},
    ipc: { handle: vi.fn() }, isDestroyed: () => false, mainFrame: frame,
    send: vi.fn(), setWindowOpenHandler: vi.fn(), isFocused: vi.fn(() => true),
    focus: vi.fn(), close: vi.fn(), loadURL: async (url: string) => { frame.url = url; },
  });
  return { setBackgroundColor: vi.fn(), setBorderRadius: vi.fn(), setBounds: vi.fn(), webContents: wc };
}
const sender = { account:"peer", name:"River", chat:42 };
function unread(n:number) {
  mocks.account.mockReturnValue("me");
  mocks.count.mockImplementation(async (_quiet, _totals, report) => {
    report?.("me", [{ ...sender, unread:n }]);
    return n;
  });
}
function fixture(initial: number | null = 0, late = false, speech?: Parameters<typeof registerMessages>[2]) {
  vi.useFakeTimers();
  vi.stubEnv("ELECTRON_RENDERER_URL", "");
  mocks.resume.mockResolvedValue(undefined);
  mocks.count.mockResolvedValue(initial);
  mocks.handle.mockResolvedValue(open);
  mocks.create.mockImplementation(child);
  const parent = shell();
  const current = vi.fn(() => late ? null : parent);
  registerMessages(pins, () => current() as Electron.BrowserWindow | null, speech);
  expect(mocks.ipc.mock.calls[0][0]).toBe("agenc:messagesOpen");
  const handler = mocks.ipc.mock.calls[0][1];
  const event = { sender: parent.webContents, senderFrame: parent.webContents.mainFrame };
  const show = (box: unknown = bounds, create = true, theme = "light") => handler(event, box, create, theme);
  const attach = () => {
    expect(show()).toBe(true);
    const win: ReturnType<typeof child> = mocks.create.mock.results.at(-1)!.value;
    expect(parent.contentView.addChildView).toHaveBeenCalledWith(win);
    const wc = win.webContents;
    wc.emit("did-finish-load");
    expect(wc.ipc.handle.mock.calls[0][0]).toBe("messages:request");
    const invoke = wc.ipc.handle.mock.calls[0][1];
    const frame = wc.mainFrame;
    wc.send.mockClear();
    return { wc, win, frame, invoke, event: { sender: wc, senderFrame: frame } };
  };
  return { parent, current, show, attach, handler, event, send: parent.webContents.send };
}
afterEach(() => {
  mocks.app.emit("quit");
  mocks.app.removeAllListeners();
  mocks.power.removeAllListeners();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it("refuses unpinned startup while keeping the shell IPC gate registered", () => {
  registerMessages({ ...pins, arc: "invalid" }, () => null);
  expect(mocks.ipc.mock.calls[0][1]()).toBe(false);
  expect(mocks.construct).not.toHaveBeenCalled();
});

it("resumes once before either window exists and replays the capped count only to the shell", async () => {
  const { parent, current, send } = fixture(1200, true);
  await tick();
  expect(mocks.construct).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pins }));
  expect(mocks.resume).toHaveBeenCalledOnce();
  expect(mocks.count).toHaveBeenCalledOnce();
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.handle).not.toHaveBeenCalled();
  expect(mocks.focused()).toBe(false);
  expect(mocks.notice).not.toHaveBeenCalled();
  mocks.app.emit("browser-window-created", {}, parent);
  current.mockReturnValue(parent);
  parent.webContents.emit("did-finish-load");
  expect(send.mock.calls).toEqual([["agenc:messagesCount", 999]]);
  parent.webContents.mainFrame.url += "?other";
  mocks.notify("changed");
  await tick();
  expect(send).toHaveBeenCalledOnce();
});

it("requires the real shell and a visible focused create, keeps isolation and leaves capture settings alone", () => {
  const { parent, show, handler, event, attach } = fixture();
  for (const bad of [{ sender: {} }, { senderFrame: null }, { senderFrame: { ...event.senderFrame } }])
    expect(handler({ ...event, ...bad }, bounds, true)).toBe(false);
  expect(show(bounds, false)).toBe(false);
  parent.isFocused.mockReturnValueOnce(false);
  expect(show()).toBe(false);
  expect(mocks.create).not.toHaveBeenCalled();
  const { wc, win } = attach();
  expect(mocks.create.mock.calls[0][0].webPreferences).toMatchObject({
    sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, devTools: false,
  });
  expect(wc.setWindowOpenHandler.mock.calls[0][0]()).toEqual({ action: "deny" });
  expect(show({ ...bounds, width: 800 }, false, "arbitrary")).toBe(true);
  expect(wc.send).toHaveBeenCalledWith("messages:palette", "dark");
  expect(win.setBounds).toHaveBeenLastCalledWith({ ...bounds, width: 800 });
  expect(show({ ...bounds, x: -1 }, false)).toBe(false);
  expect(mocks.focused()).toBe(false);
  expect(parent.setContentProtection).not.toHaveBeenCalled();
});

it("lets the page load its own scripts, styles and one font, and nothing else", () => {
  fixture().attach();
  const filter = mocks.filter.mock.calls[0][0];
  const allowed = (url: string, resourceType: string) => {
    const done = vi.fn();
    filter({ url, resourceType }, done);
    return !done.mock.calls[0][0].cancel;
  };
  const file = (name: string) => pathToFileURL(join(__dirname, "../renderer", name)).href;
  for (const [name, type] of [["messages.html","mainFrame"],["assets/messages-Ab_1.js","script"],["assets/messages-Ab_1.css","stylesheet"],
    ["assets/InterVariable-Ab_1.woff2","font"],["assets/whisper-capture.worklet-Ab_1.js","other"]])
    expect(allowed(file(name), type), name).toBe(true);
  for (const [url, type] of [["https://example.com/InterVariable-Ab_1.woff2","font"],[file("assets/Other-Ab_1.woff2"),"font"],
    [file("InterVariable-Ab_1.woff2"),"font"],[file("assets/InterVariable-Ab_1.woff2"),"xhr"],[file("assets/InterVariable-Ab_1.woff2?x=1"),"font"],
    [file("assets/sub/InterVariable-Ab_1.woff2"),"font"],[file("index.html"),"mainFrame"],[file("assets/messages-Ab_1.js"),"xhr"],[file("assets/a.png"),"image"]])
    expect(allowed(url, type), url).toBe(false);
});

it("accepts only the inbox main frame at its exact local page", async () => {
  const { event, frame, invoke } = fixture().attach();
  for (const bad of [{ sender: {} }, { senderFrame: null }, { senderFrame: { ...frame } }])
    await expect(invoke({ ...event, ...bad }, {})).rejects.toThrow("locked");
  frame.url += "#other";
  await expect(invoke(event, {})).rejects.toThrow("locked");
  expect(mocks.handle).not.toHaveBeenCalled();
});

it.each(["navigation", "replacement", "lock"])(
  "discards in-flight answers on %s", async (reason) => {
    const { attach, send } = fixture();
    const { wc, event, frame, invoke } = attach();
    const pending = invoke(event, { action: "show" });
    if (reason === "navigation") frame.url += "?changed";
    if (reason === "replacement") wc.mainFrame = { ...frame };
    if (reason === "lock") {
      mocks.notify("changed");
      mocks.notify("lock");
      await tick();
      expect(wc.send.mock.calls).toEqual([["messages:update", "lock"]]);
      expect(send).toHaveBeenCalledWith("agenc:messagesCount", 0);
    }
    expect(await pending).toEqual(locked);
    expect(send).not.toHaveBeenCalledWith("agenc:messagesCount", 2);
  },
);

it.each(["render-process-gone", "closed", "navigation", "shell failure", "did-fail-load", "unresponsive"])(
  "tears down only the private document on %s", async (reason) => {
    const { attach, parent, send } = fixture(2);
    const { wc, win, event, invoke } = attach();
    await tick();
    if (reason === "navigation") parent.webContents.emit("did-start-navigation");
    else if (reason === "shell failure") parent.webContents.emit("render-process-gone");
    else if (reason === "closed") parent.emit(reason);
    else wc.emit(reason);
    await expect(invoke(event, {})).rejects.toThrow("locked");
    wc.emit("destroyed");
    expect(wc.close).toHaveBeenCalledOnce();
    expect(parent.contentView.removeChildView).toHaveBeenCalledWith(win);
    expect(mocks.pause).not.toHaveBeenCalled();
    expect(mocks.dispose).not.toHaveBeenCalled();
    expect(send).toHaveBeenLastCalledWith("agenc:messagesCount", 2);
    expect(parent.listenerCount("hide")).toBe(0);
    expect(parent.listenerCount("focus")).toBe(0);
  },
);

it.each(["detach", "minimize", "hide"])(
  "keeps counting after %s without sending new private data until the pane returns", async reason => {
    const { attach, show, parent, send } = fixture(2);
    const { wc, win, event, invoke } = attach();
    await tick(300_001);
    expect(mocks.focused()).toBe(true);
    expect(await invoke(event, { action: "start" })).toEqual(open);
    await tick();
    wc.send.mockClear();
    if (reason === "detach") {
      expect(show(null, false)).toBe(true);
      expect(parent.contentView.removeChildView).toHaveBeenCalledWith(win);
      expect(show(bounds, false)).toBe(false);
    } else parent.emit(reason);
    expect(mocks.focused()).toBe(false);
    expect(await invoke(event, { action: "show" })).toEqual({ ...locked, covered: true });
    unread(3);
    mocks.notify("changed");
    mocks.notify("changed");
    await tick();
    expect(wc.send).not.toHaveBeenCalled();
    expect(mocks.handle).toHaveBeenCalledExactlyOnceWith({ action: "start" });
    expect(send).toHaveBeenLastCalledWith("agenc:messagesCount", 3);
    expect(mocks.notice).toHaveBeenCalledOnce();
    if (reason === "detach") expect(show()).toBe(true);
    else parent.emit(reason === "minimize" ? "restore" : "show");
    expect(wc.send).toHaveBeenCalledWith("messages:update", "changed");
    expect(mocks.focused()).toBe(true);
    expect(mocks.create).toHaveBeenCalledOnce();
    expect(mocks.resume).toHaveBeenCalledOnce();
    expect(mocks.pause).not.toHaveBeenCalled();
    expect(mocks.dispose).not.toHaveBeenCalled();
    expect(wc.close).not.toHaveBeenCalled();
    expect(parent.setContentProtection).not.toHaveBeenCalled();
  },
);

it.each(["blur and focus", "detach and return"])("keeps an in-flight refresh across %s", async reason => {
  const { attach, show, parent } = fixture();
  const { event, invoke } = attach();
  const pending = invoke(event, { action: "show", chat: 1 });
  if (reason === "detach and return") {
    show(null, false);
    expect(show()).toBe(true);
  } else {
    parent.emit("blur");
    parent.emit("focus");
  }
  expect(await pending).toEqual(open);
  expect(mocks.handle).toHaveBeenCalledOnce();
});

it.each(["in front", "minimized"])("takes the keyboard back when the window returns after it was %s", async way => {
  const { attach, show, parent } = fixture();
  const { wc } = attach();
  await tick();
  const shellFrame = parent.webContents;
  function away() {
    parent.isFocused.mockReturnValue(false);
    if (way === "minimized") parent.emit("minimize");
    parent.emit("blur");
  }
  // Electron puts the keyboard into the shell first, then it tells about the focus.
  function back() {
    parent.isFocused.mockReturnValue(true);
    shellFrame.emit("focus");
    parent.emit("focus");
    if (way === "minimized") parent.emit("restore");
  }
  wc.emit("focus");
  wc.focus.mockClear();
  away();
  back();
  expect(wc.focus).toHaveBeenCalledOnce();
  // Somebody who was typing in the sidebar goes on there.
  wc.emit("focus");
  shellFrame.emit("focus");
  wc.focus.mockClear();
  away();
  back();
  expect(wc.focus).not.toHaveBeenCalled();
  // Another section was opened in the meantime.
  wc.emit("focus");
  away();
  show(null, false);
  wc.focus.mockClear();
  back();
  expect(wc.focus).not.toHaveBeenCalled();
});

it("does not come in front because its window is shown behind another program", async () => {
  const { attach, parent } = fixture();
  const { wc } = attach();
  await tick();
  wc.emit("focus");
  parent.isFocused.mockReturnValue(false);
  parent.emit("blur");
  parent.emit("hide");
  wc.focus.mockClear();
  parent.emit("show");
  parent.emit("focus"); // A late event must not activate a window that is still behind.
  expect(wc.focus).not.toHaveBeenCalled();
  parent.isFocused.mockReturnValue(true);
  parent.emit("focus");
  expect(wc.focus).toHaveBeenCalledOnce();
});

it.each(["parent", "child"])("allows visible refreshes but requires %s focus for actions", async target => {
  const { attach, parent } = fixture();
  const { wc, event, invoke } = attach();
  await tick();
  wc.focus.mockClear();
  (target === "parent" ? parent : wc).isFocused.mockReturnValue(false);
  if (target === "parent") parent.emit("blur");
  expect(mocks.focused()).toBe(false);
  expect(await invoke(event, { action: "show", chat: 1 })).toEqual(open);
  for (const action of ["read", "send", "reveal", "resume", "delete"])
    expect(await invoke(event, { action })).toMatchObject({ ok: false, unsent: true });
  expect(mocks.handle).toHaveBeenCalledExactlyOnceWith({ action: "show", chat: 1 });
  unread(1);
  mocks.notify("changed");
  await tick();
  expect(wc.focus).not.toHaveBeenCalled();
  expect(mocks.notice).toHaveBeenCalledTimes(target === "parent" ? 1 : 0);
});

it.each(["detach", "hide", "minimize"])("holds a completed send during %s and returns it exactly once", async reason => {
  const { attach, show, parent } = fixture();
  const { wc, event, invoke } = attach();
  await tick();
  wc.send.mockClear();
  const delivered = vi.fn();
  const request = { action: "send", chat: 1, text: "fixture" };
  const pending = invoke(event, request).then(delivered);
  if (reason === "detach") show(null, false);
  else parent.emit(reason);
  await tick();
  expect(delivered).not.toHaveBeenCalled();
  expect(wc.send).not.toHaveBeenCalled();
  if (reason === "detach") expect(show()).toBe(true);
  else {
    parent.isFocused.mockReturnValue(false);
    parent.emit(reason === "hide" ? "show" : "restore");
  }
  await pending;
  expect(delivered).toHaveBeenCalledExactlyOnceWith(open);
  expect(mocks.handle).toHaveBeenCalledExactlyOnceWith(request, expect.any(Function));
  expect(mocks.create).toHaveBeenCalledOnce();
});

it("rechecks visibility when hide, minimize and detach overlap", async () => {
  const { attach, show, parent } = fixture();
  const { event, invoke } = attach();
  const delivered = vi.fn();
  const pending = invoke(event, { action: "show" }).then(delivered);
  parent.emit("hide");
  parent.emit("minimize");
  await tick();
  parent.emit("restore");
  await tick();
  expect(delivered).not.toHaveBeenCalled();
  parent.emit("show");
  show(null, false);
  await tick();
  expect(delivered).not.toHaveBeenCalled();
  expect(show()).toBe(true);
  await pending;
  expect(delivered).toHaveBeenCalledExactlyOnceWith(open);
});

it.each(["show", "restore"])("checks native visibility even after %s", async reason => {
  const { attach, parent } = fixture();
  const { event, invoke } = attach();
  const delivered = vi.fn();
  const pending = invoke(event, { action: "show" }).then(delivered);
  parent.isVisible.mockReturnValue(reason !== "show");
  parent.isMinimized.mockReturnValue(reason === "restore");
  parent.emit(reason);
  await tick();
  expect(delivered).not.toHaveBeenCalled();
  expect(mocks.focused()).toBe(false);
  parent.isVisible.mockReturnValue(true);
  parent.isMinimized.mockReturnValue(false);
  parent.emit("focus");
  await pending;
  expect(delivered).toHaveBeenCalledExactlyOnceWith(open);
});

it.each(["lock", "screen", "quit", "navigation", "replacement", "changed URL", "lock on return"])(
  "drops a detached reply on %s without replaying the send", async reason => {
    const { attach, show } = fixture();
    const { wc, event, invoke } = attach();
    const delivered = vi.fn();
    const pending = invoke(event, { action: "send", text: "fixture" }).then(delivered);
    show(null, false);
    await tick();
    expect(delivered).not.toHaveBeenCalled();
    if (reason === "quit") mocks.app.emit("quit");
    if (reason === "navigation") wc.emit("did-start-navigation");
    if (reason === "screen") mocks.power.emit("lock-screen");
    if (reason === "replacement" || reason === "changed URL") {
      if (reason === "replacement") wc.mainFrame = { ...wc.mainFrame };
      else wc.mainFrame.url += "#changed";
      expect(show()).toBe(true);
    }
    if (reason === "lock on return") expect(show()).toBe(true);
    if (reason === "lock" || reason === "lock on return") mocks.notify("lock");
    await pending;
    expect(delivered).toHaveBeenCalledExactlyOnceWith(locked);
    expect(mocks.handle).toHaveBeenCalledOnce();
  },
);

it("keeps the original send failure across detachment without retrying", async () => {
  const { attach, show } = fixture();
  const { event, invoke } = attach();
  const failure = { ok: false, error: "Could not finish.", unsent: true };
  mocks.handle.mockResolvedValueOnce(failure);
  const delivered = vi.fn();
  const pending = invoke(event, { action: "send", text: "fixture" }).then(delivered);
  show(null, false);
  await tick();
  expect(delivered).not.toHaveBeenCalled();
  expect(show()).toBe(true);
  await pending;
  expect(delivered).toHaveBeenCalledExactlyOnceWith(failure);
  expect(mocks.handle).toHaveBeenCalledOnce();
});

it.each(["lock", "quit"])("ends an outstanding request on %s even before the helper responds", async reason => {
  const { attach } = fixture();
  const { event, invoke } = attach();
  let finish!: (value: unknown) => void;
  mocks.handle.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const pending = invoke(event, { action: "send", text: "fixture" });
  if (reason === "lock") mocks.notify("lock");
  else mocks.app.emit("quit");
  expect(await pending).toEqual(locked);
  finish(open);
  await tick();
  expect(mocks.handle).toHaveBeenCalledOnce();
});

it("uses a named rate-limited notification before first open and activates the minimized shell", async () => {
  const { parent, send } = fixture();
  await tick();
  parent.isMinimized.mockReturnValue(true);
  for (const n of [1, 2]) {
    unread(n);
    mocks.notify("changed");
    await tick();
  }
  expect(mocks.notice).toHaveBeenCalledOnce();
  const [options, notice] = mocks.notice.mock.calls[0];
  expect(options).toMatchObject({ title: "River", body: "New message", silent: true });
  expect(notice.show).toHaveBeenCalledOnce();
  notice.emit("click");
  expect(parent.restore).toHaveBeenCalledOnce();
  expect(parent.show).toHaveBeenCalledOnce();
  expect(parent.focus).toHaveBeenCalledOnce();
  expect(send).toHaveBeenLastCalledWith("agenc:messagesActivate");
  expect(mocks.handle).not.toHaveBeenCalled();
  mocks.power.emit("lock-screen");
  expect(notice.close).toHaveBeenCalledOnce();
  notice.emit("click");
  expect(parent.focus).toHaveBeenCalledOnce();
});

it("routes a click after shell closure to the next shell, without opening a private view itself", async () => {
  const { current, send } = fixture();
  await tick();
  current.mockReturnValue(null);
  const activate = vi.fn();
  mocks.app.on("activate", activate);
  unread(1);
  mocks.notify("changed");
  await tick();
  mocks.notice.mock.calls[0][1].emit("click");
  expect(activate).toHaveBeenCalledOnce();
  const next = shell();
  mocks.app.emit("browser-window-created", {}, next);
  current.mockReturnValue(next);
  next.webContents.emit("did-finish-load");
  expect(next.webContents.send.mock.calls).toEqual([["agenc:messagesCount", 1], ["agenc:messagesActivate"]]);
  expect(send).not.toHaveBeenCalledWith("agenc:messagesActivate");
  expect(mocks.create).not.toHaveBeenCalled();
});

it("delivers a click only to the private page even when it was already attached", async () => {
  const { parent, attach, send } = fixture();
  const {wc} = attach();
  parent.isFocused.mockReturnValue(false);
  await tick();
  unread(1);
  mocks.notify("changed");
  await tick();
  parent.isFocused.mockReturnValue(true);
  mocks.notice.mock.calls[0][1].emit("click");
  expect(wc.send).toHaveBeenCalledWith("messages:update",{owner:"me",account:"peer",chat:42});
  expect(send.mock.calls.every(([key,...args]) => key === "agenc:messagesCount" ? typeof args[0] === "number" : !args.length)).toBe(true);
  expect(mocks.handle).not.toHaveBeenCalled();
  mocks.construct.mock.calls[0][0].report("signedOut");
  expect(mocks.notice.mock.calls[0][1].close).toHaveBeenCalled();
  expect(send).toHaveBeenLastCalledWith("agenc:messagesCount",0);
});

it("uses only Messages history and the Dock on macOS", async () => {
  const platform = Object.getOwnPropertyDescriptor(process,"platform")!;
  Object.defineProperty(process,"platform",{value:"darwin"});
  try {
    mocks.history.mockResolvedValue([{groupId:"agenc-messages",id:"old"},{groupId:"elsewhere",id:"other"}]);
    fixture();
    unread(4);
    await tick();
    expect(mocks.remove).toHaveBeenCalledWith("old");
    expect(mocks.remove).not.toHaveBeenCalledWith("other");
    expect(mocks.dock).toHaveBeenLastCalledWith(4);
    const id = mocks.notice.mock.calls[0][0].id;
    expect(id).not.toContain("peer");
    mocks.power.emit("suspend");
    expect(mocks.remove).toHaveBeenCalledWith(id);
    expect(mocks.dock).toHaveBeenLastCalledWith(0);
  } finally { Object.defineProperty(process,"platform",platform); }
});

it("leaves the chat on the screen out of the number beside Messages, also behind another window, and never out of the Dock's", async () => {
  const platform = Object.getOwnPropertyDescriptor(process,"platform")!;
  Object.defineProperty(process,"platform",{value:"darwin"});
  try {
    mocks.history.mockResolvedValue([]);
    const { parent, show, attach, send } = fixture();
    const { wc, event, frame } = attach();
    const viewing = wc.ipc.handle.mock.calls.find(([key]) => key === "messages:viewing")![1];
    const number = (n: number) => expect(send).toHaveBeenLastCalledWith("agenc:messagesCount", n);
    parent.isFocused.mockReturnValue(false);
    unread(2);
    mocks.notify("changed");
    await tick();
    number(2);
    for (const bad of [{ sender: {} }, { senderFrame: null }, { senderFrame: { ...frame } }]) viewing({ ...event, ...bad }, 42);
    viewing(event, 7);
    viewing(event, "42");
    number(2);
    viewing(event, 42);
    number(0);
    // Somebody who works in another window still hears of it from the system.
    expect(mocks.dock).toHaveBeenLastCalledWith(2);
    expect(mocks.notice).toHaveBeenCalledOnce();
    expect(mocks.handle).not.toHaveBeenCalled();
    // Another page of the app instead of Messages, and back.
    parent.isFocused.mockReturnValue(true);
    show(null);
    number(2);
    expect(show()).toBe(true);
    number(0);
    parent.emit("minimize");
    mocks.app.emit("browser-window-focus");
    number(2);
    parent.emit("restore");
    number(0);
    viewing(event, null);
    number(2);
  } finally { Object.defineProperty(process,"platform",platform); }
});

it("suppresses alerts in the focused pane and still refreshes when a UI count was queued first", async () => {
  const { attach, send } = fixture();
  const { wc, event, invoke } = attach();
  await tick();
  wc.send.mockClear();
  await invoke(event, { action: "start" });
  unread(1);
  mocks.notify("changed");
  await tick();
  expect(mocks.notice).not.toHaveBeenCalled();
  expect(wc.send).toHaveBeenCalledWith("messages:update", "changed");
  expect(send).toHaveBeenLastCalledWith("agenc:messagesCount", 1);
});

it.each([null, 2])("coalesces changes while a slow count returning %s is pending", async result => {
  const { send } = fixture(2);
  await tick();
  let resolve!: (count: number | null) => void;
  mocks.count.mockReturnValueOnce(new Promise(done => { resolve = done; })).mockResolvedValue(3);
  mocks.notify("changed");
  await tick();
  mocks.notify("changed");
  await tick(500);
  expect(mocks.count).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenLastCalledWith("agenc:messagesCount", 2);
  resolve(result);
  await tick(500);
  expect(send).toHaveBeenLastCalledWith("agenc:messagesCount", 3);
  expect(mocks.count).toHaveBeenCalledTimes(3);
});

it("keeps the badge on busy, retries just the count and does not poll an unconfigured profile", async () => {
  const { send } = fixture(null);
  await tick(120_000);
  expect(mocks.count).toHaveBeenCalledOnce();
  expect(mocks.resume).toHaveBeenCalledOnce();
  mocks.count.mockResolvedValueOnce(4);
  mocks.notify("changed");
  await tick();
  mocks.notify("changed");
  await tick(120_000);
  expect(send.mock.calls).toEqual([["agenc:messagesCount", 4]]);
  expect(mocks.count).toHaveBeenCalledTimes(4);
  expect(mocks.handle).not.toHaveBeenCalled();
});

it("pauses through overlapping sleep and screen lock, ignores stale counts and resumes once", async () => {
  const { attach, send } = fixture();
  const { wc, event, invoke } = attach();
  await tick();
  let resolve!: (count: number) => void;
  mocks.count.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  mocks.notify("changed");
  await tick();
  const pending = invoke(event, { action: "show" });
  mocks.power.emit("suspend");
  mocks.power.emit("lock-screen");
  resolve(8);
  expect(await pending).toEqual(locked);
  expect(mocks.pause).toHaveBeenCalledOnce();
  expect(wc.send).toHaveBeenCalledWith("messages:update", "lock");
  mocks.power.emit("resume");
  await tick(60_000);
  expect(mocks.resume).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalledWith("agenc:messagesCount", 8);
  expect(await invoke(event, { action: "start" })).toEqual({ ...locked, covered: true });
  unread(4);
  mocks.power.emit("unlock-screen");
  await tick();
  expect(mocks.resume).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenLastCalledWith("agenc:messagesCount", 4);
  expect(mocks.dispose).not.toHaveBeenCalled();
});

it("rests from a quit that waits for a paid job until the app opens again, also through sleep", async () => {
  const { attach, parent, send } = fixture(3);
  const { wc, event, invoke } = attach();
  await tick();
  // Without the quit, this line would be read, counted and announced.
  parent.isFocused.mockReturnValue(false);
  unread(4);
  mocks.notify("changed");
  await tick();
  expect(mocks.notice).toHaveBeenCalledOnce();
  const stop = vi.spyOn(MessageConnection.prototype, "stop");
  messagesQuit(true);
  expect(mocks.pause).toHaveBeenCalledOnce();
  expect(stop).toHaveBeenCalledOnce();
  expect(wc.send).toHaveBeenLastCalledWith("messages:update", "lock");
  expect(mocks.notice.mock.calls[0][1].close).toHaveBeenCalledOnce();
  const counts = mocks.count.mock.calls.length;
  mocks.count.mockResolvedValue(9);
  mocks.notify("changed");
  mocks.power.emit("suspend");
  mocks.power.emit("lock-screen");
  mocks.power.emit("resume");
  mocks.power.emit("unlock-screen");
  await tick(8_100_000);
  expect(mocks.resume).toHaveBeenCalledOnce();
  expect(mocks.count).toHaveBeenCalledTimes(counts);
  expect(mocks.notice).toHaveBeenCalledOnce();
  expect(send).toHaveBeenLastCalledWith("agenc:messagesCount", 0);
  expect(await invoke(event, { action: "start" })).toEqual({ ...locked, covered: true });
  // Opened behind a locked screen, it waits for that too.
  mocks.power.emit("lock-screen");
  messagesQuit(false);
  await tick();
  expect(mocks.resume).toHaveBeenCalledOnce();
  mocks.power.emit("unlock-screen");
  await tick();
  expect(mocks.resume).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenLastCalledWith("agenc:messagesCount", 9);
  expect(mocks.dispose).not.toHaveBeenCalled();
});

it("backs off automatic helper recovery without ever replaying a UI request", async () => {
  const { attach, send } = fixture();
  const { invoke, event } = attach();
  await tick();
  mocks.resume.mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(new Error("offline"));
  const pending = invoke(event, { action: "send", text: "fixture" });
  mocks.notify("lock");
  expect(await pending).toEqual(locked);
  for (const [i, wait] of [1_000, 2_000, 4_000].entries()) {
    await tick(wait - 1);
    expect(mocks.resume).toHaveBeenCalledTimes(i + 1);
    await tick(1);
    expect(mocks.resume).toHaveBeenCalledTimes(i + 2);
  }
  await tick(120_000);
  expect(mocks.resume).toHaveBeenCalledTimes(4);
  expect(mocks.handle).toHaveBeenCalledOnce();
  expect(send).toHaveBeenLastCalledWith("agenc:messagesCount", 0);
});

it("never forwards helper exceptions or resubmits a failed send after reconnect", async () => {
  const { attach } = fixture();
  const { invoke, event } = attach();
  await tick();
  mocks.handle.mockRejectedValueOnce(new Error("helper detail"));
  const result = await invoke(event, { action: "send", text: "fixture" });
  expect(result).toEqual(locked);
  mocks.notify("lock");
  await tick(60_000);
  expect(mocks.handle).toHaveBeenCalledOnce();
  expect(mocks.resume).toHaveBeenCalledTimes(2);
});

it("respects manual lock across detachment, new views and power cycles", async () => {
  const { attach, show, send } = fixture(2);
  const { invoke, event } = attach();
  await tick();
  mocks.handle.mockImplementationOnce(async () => {
    mocks.notify("lock");
    return { ok: true, inbox: { state: "locked" } };
  });
  expect(await invoke(event, { action: "lock" })).toEqual({ ok: true, inbox: { state: "locked" } });
  show(null, false);
  mocks.power.emit("suspend");
  mocks.power.emit("resume");
  messagesQuit(true);
  messagesQuit(false);
  show();
  await tick(120_000);
  expect(mocks.resume).toHaveBeenCalledOnce();
  expect(mocks.stayLocked).toHaveBeenCalledTimes(2);
  expect(mocks.handle).toHaveBeenCalledOnce();
  expect(send).toHaveBeenLastCalledWith("agenc:messagesCount", 0);
  expect(mocks.dispose).not.toHaveBeenCalled();
});

it("allows only a locked confirmation after account deletion closes the session", async () => {
  const { attach } = fixture();
  const { invoke, event } = attach();
  const confirmation = { ok: true, inbox: { state: "locked", mode: "new", notice: "Account deleted." } };
  for (const result of [confirmation, open]) {
    mocks.handle.mockImplementationOnce(async () => {
      await Promise.resolve();
      mocks.notify("lock");
      return result;
    });
    const reply = await invoke(event, { action: "delete", account: "fixture" });
    expect(reply).toEqual(result === confirmation ? confirmation : locked);
  }
});

it.each(["will-quit", "quit"])("disposes once on %s and cancels all future reconnects", async name => {
  const { attach } = fixture();
  const { wc } = attach();
  mocks.notify("lock");
  mocks.app.emit(name);
  mocks.app.emit("quit");
  mocks.power.emit("resume");
  mocks.notify("changed");
  await tick(120_000);
  expect(mocks.dispose).toHaveBeenCalledOnce();
  expect(wc.close).toHaveBeenCalledOnce();
  expect(mocks.resume).toHaveBeenCalledOnce();
  expect(mocks.power.eventNames()).toEqual([]);
});

it("fits the native view to the content slot at the shell zoom and refuses invalid rectangles", () => {
  const parent = { webContents: { getZoomFactor: () => 1.25 }, getContentBounds: () => ({width:1000,height:750}) } as unknown as Electron.BrowserWindow;
  const slot = {x: 200, y: 40, width: 600, height: 560};
  expect(paneBounds(slot, parent)).toEqual({ x:250, y:50, width:750, height:700 });
  for (const bad of [null, {x:undefined}, {x:-4}, {width:NaN}, {height:0}, {width:602.5}, {y:Infinity}])
    expect(paneBounds(bad && {...slot,...bad}, parent)).toBeNull();
});

it("tells the page that a send went out although the person switched windows meanwhile", async () => {
  const { parent, attach } = fixture();
  const { invoke, event } = attach();
  let finish!: (value: unknown) => void;
  mocks.handle.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const sent = invoke(event, { action: "send", chat: 1, account: "a_" + "x".repeat(22), text: "hello" });
  parent.isFocused.mockReturnValue(false);
  parent.emit("blur");
  finish(open);
  expect(await sent).toEqual(open);
});

it("shows a new message in a window that is visible beside the one the person works in", async () => {
  const { parent, attach } = fixture();
  const { wc } = attach();
  await tick();
  parent.isFocused.mockReturnValue(false);
  parent.emit("blur");
  wc.send.mockClear();
  mocks.notify("changed");
  await tick();
  expect(wc.send).toHaveBeenCalledWith("messages:update", "changed");
});

it("stops scheduling background reconnects once the account has been deleted", async () => {
  const { attach } = fixture();
  const { invoke, event } = attach();
  mocks.handle.mockImplementationOnce(async () => {
    mocks.notify("lock");
    return {ok:true,inbox:{state:"locked",mode:"new",notice:"Account deleted."}};
  });
  const result = await invoke(event, {action:"delete",account:"fixture"});
  expect(result).toMatchObject({ok:true,inbox:{state:"locked",mode:"new"}});
  const resumes = mocks.resume.mock.calls.length;
  await vi.advanceTimersByTimeAsync(5000);
  expect(mocks.resume).toHaveBeenCalledTimes(resumes);
});

it("binds Copy contact to the requesting document until the clipboard write", async () => {
  const { attach } = fixture();
  const { wc, event, invoke } = attach();
  const pending = invoke(event, { action: "copy" });
  const bound = mocks.handle.mock.calls.at(-1)?.[1];
  expect(bound()).toBe(true);
  wc.emit("destroyed");
  expect(bound()).toBe(false);
  expect(await pending).toEqual(locked);
});

it.each(["lock", "destroyed", "navigation", "suspend"])("revokes the original send's document check on %s", async reason => {
  const { attach, parent, show } = fixture();
  const { wc, event, invoke } = attach();
  const pending = invoke(event, {action:"send", chat:1, text:"fixture"});
  const bound = mocks.handle.mock.calls.at(-1)?.[1];
  expect(bound).toBeTypeOf("function");
  parent.isFocused.mockReturnValue(false);
  parent.emit("blur");
  show(null, false);
  expect(bound()).toBe(true);
  if (reason === "lock") mocks.notify("lock");
  if (reason === "destroyed") wc.emit("destroyed");
  if (reason === "navigation") parent.webContents.emit("did-start-navigation");
  if (reason === "suspend") mocks.power.emit("suspend");
  expect(bound()).toBe(false);
  expect(await pending).toEqual(locked);
});

it("arms only a writable top frame once and drops a late local transcript on detach", async () => {
  type Reply = {provider:"local"; text:string; model:string};
  let finish!: (value: Reply) => void;
  const wait = new Promise<Reply>(resolve => { finish = resolve; });
  const speech = {
    status: vi.fn(async () => ({available:true,engine:"whisper.cpp" as const,models:[{id:"base" as const, installed:true,bytes:100}]})),
    transcribe: vi.fn(() => wait), releaseOwner: vi.fn(),
  };
  const { attach, show } = fixture(0, false, speech);
  const {wc,event,invoke} = attach();
  const voice = wc.ipc.handle.mock.calls.find(([key]) => key === "messages:voice")![1];
  expect(await voice(event,"start")).toBeNull();
  mocks.handle.mockResolvedValue({ok:true,inbox:{state:"open",account:"me",current:{account:"other",chat:1,safety:"123"}}});
  await invoke(event,{action:"show",chat:1});
  await voice({...event,senderFrame:{...event.senderFrame}},"start");
  wc.isFocused.mockReturnValue(false);
  await voice(event,"start");
  expect(speech.status).not.toHaveBeenCalled();
  wc.isFocused.mockReturnValue(true);
  expect(await voice(event,"start")).toBe("ready");
  const pending = voice(event,"transcribe","sample");
  await voice(event,"transcribe","ignored");
  expect(speech.transcribe).toHaveBeenCalledExactlyOnceWith(expect.anything(),{requestId:"draft",model:"base",language:"auto",data:"sample"});
  show(null);
  expect(speech.releaseOwner).toHaveBeenCalledOnce();
  finish({provider:"local",text:"temporary",model:"base"});
  expect(await pending).toBeNull();
  expect(await voice(event,"start")).toBeNull();
});

it("keeps the separate Messages document at the same scale as the shell on load and resize", () => {
  const {parent,attach,show} = fixture();
  parent.webContents.getZoomFactor = () => .925;
  const {wc} = attach();
  expect(wc.setZoomFactor).toHaveBeenLastCalledWith(.925);
  parent.webContents.getZoomFactor = () => 1.1;
  show({x:100,y:30,width:600,height:500},false);
  expect(wc.setZoomFactor).toHaveBeenLastCalledWith(1.1);
});

it("only relays named Desktop theme choices to the private document", () => {
  const { show, attach } = fixture();
  const { wc } = attach();
  for (const id of ["light:mocha:classic:flat", "dark:midnight:look:glass", "light:midnight:classic:glass:underline", "dark:original:look:flat:ibeam"]) {
    expect(show(bounds, false, id)).toBe(true);
    expect(wc.send).toHaveBeenLastCalledWith("messages:palette", id);
  }
  for (const id of ["light:invalid:look:flat", "light:mocha:look:flat;url(foo)", "dark:arc:look:flat", "light:mocha:look:flat\n", "dark:original:look:flat:beam", "dark:original:pill"]) {
    expect(show(bounds, false, id)).toBe(true);
    expect(wc.send).toHaveBeenLastCalledWith("messages:palette", "dark");
  }
  expect(mocks.create).toHaveBeenCalledOnce();
});

it("gives the pane the theme's own background before its page has painted", () => {
  const { parent, show } = fixture();
  expect(show(bounds, true, "light:original:look:flat:underline:aurora:balanced")).toBe(true);
  const { setBackgroundColor } = mocks.create.mock.results.at(-1)!.value as ReturnType<typeof child>;
  expect(setBackgroundColor.mock.calls).toEqual([["#ffffff"]]);
  expect(setBackgroundColor.mock.invocationCallOrder[0]).toBeLessThan(parent.contentView.addChildView.mock.invocationCallOrder[0]!);
  for (const [theme, color] of [["dark:original:look:glass", "#212121"], ["dark:original:classic:flat", "#141416"], ["light:mocha:look:flat", "#fffcf8"], ["light:arc:look:flat", "#141416"]]) {
    show(bounds, false, theme);
    expect(setBackgroundColor, theme).toHaveBeenLastCalledWith(color);
  }
});

it.each(["linux", "darwin", "win32"])("gives the pane the round corners of the window where the app draws them itself (%s)", async (platform) => {
  const { readFileSync } = await import("node:fs");
  const system = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...system, value: platform });
  try {
    const { parent, show, attach } = fixture();
    const { win } = attach();
    if (platform !== "linux") return expect(win.setBorderRadius).not.toHaveBeenCalled();
    // Inside the window's own line, and with the size of the app.
    const window = Number(readFileSync("src/renderer/styles.css", "utf8").match(/--radius-window: (\d+)px;/)![1]);
    expect(win.setBorderRadius).toHaveBeenLastCalledWith(window - 1);
    parent.webContents.getZoomFactor = () => 1.4;
    show({ x: 100, y: 30, width: 600, height: 400 }, false);
    expect(win.setBorderRadius).toHaveBeenLastCalledWith(Math.round((window - 1) * 1.4));
  } finally { Object.defineProperty(process, "platform", system); }
});

it("sends the theme ahead of the first answer when the page asks before it has loaded", async () => {
  const { show } = fixture();
  expect(show(bounds, true, "light:moss:look:flat")).toBe(true);
  const { webContents: wc } = mocks.create.mock.results.at(-1)!.value as ReturnType<typeof child>;
  wc.send.mockClear();
  expect(await wc.ipc.handle.mock.calls[0]![1]({ sender: wc, senderFrame: wc.mainFrame }, { action: "start" })).toEqual(open);
  expect(wc.send.mock.calls[0]).toEqual(["messages:palette", "light:moss:look:flat"]);
});

it("keeps the switches independent, checks the shell and never publishes message details", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "messages-prefs-"));
  const path = vi.spyOn(mocks.app as EventEmitter & { getPath: () => string }, "getPath").mockReturnValue(dir);
  try {
    const { parent, send, event } = fixture();
    await tick();
    const settings = mocks.ipc.mock.calls.find(([key]) => key === "agenc:messagesAlerts")![1];
    const off = { notifications: false, badge: true, names:true, sound:false };
    const on = { notifications: true, badge: false, names:false, sound:true };
    expect(settings({ ...event, senderFrame: { ...event.senderFrame } }, off)).toBeNull();
    expect(settings(event, { ...off, account: "test" })).toBeNull();
    parent.isFocused.mockReturnValue(false);
    expect(settings(event, off)).toBeNull();
    parent.isFocused.mockReturnValue(true);
    expect(settings(event)).toEqual({ ...off, notifications:true });
    expect(settings(event, off)).toEqual(off);
    unread(1);
    mocks.notify("changed");
    await tick();
    expect(send).toHaveBeenLastCalledWith("agenc:messagesCount", 1);
    expect(mocks.notice).not.toHaveBeenCalled();
    expect(settings(event, on)).toEqual(on);
    expect(send).toHaveBeenLastCalledWith("agenc:messagesCount", 0);
    unread(2);
    mocks.notify("changed");
    await tick();
    expect(send).toHaveBeenLastCalledWith("agenc:messagesCount", 0);
    expect(mocks.notice).toHaveBeenCalledOnce();
    expect(mocks.notice.mock.calls[0][0]).toMatchObject({title:"AgenC Messages", body:"New message", silent:false});
    expect(settings(event, off)).toEqual(off);
    expect(mocks.notice.mock.calls[0][1].close).toHaveBeenCalledOnce();
    expect(send).toHaveBeenLastCalledWith("agenc:messagesCount", 2);
    expect(settings(event)).toEqual(off);
    expect(mocks.handle).not.toHaveBeenCalled();
  } finally {
    path.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("opens the account page once, in the private pane, after it finishes loading", () => {
  const { handler, event, send } = fixture();
  expect(handler(event, bounds, true, "light", true)).toBe(true);
  const wc = mocks.create.mock.results.at(-1)!.value.webContents;
  expect(wc.send).not.toHaveBeenCalledWith("messages:update", "settings");
  wc.emit("did-finish-load");
  expect(handler(event, bounds, false, "dark", true)).toBe(true);
  expect(wc.send.mock.calls.filter((args: string[]) => args[1] === "settings")).toEqual([["messages:update","settings"]]);
  expect(send).not.toHaveBeenCalledWith("messages:update", "settings");
});

it("hands only the selected account to the private pane once, after a focused check", async () => {
  const { event, send, show } = fixture();
  const write = mocks.ipc.mock.calls.find(([key]) => key === "agenc:messageSeller")?.[1];
  expect(write).toBeTypeOf("function");
  const { readSellers, sellerForRow } = await import("../market/marketContacts.js");
  const agents = ["A".repeat(32), "B".repeat(32)];
  const contacts = agents.map((agent, i) => ({ agent, authority: "C".repeat(32), finished: 1,
    contact: { name: "poet", account: "a_" + (i ? "y" : "x").repeat(22), code: "g".repeat(43) } }));
  const read = vi.fn(async () => ({ contacts }));
  await readSellers(agents.map(provider => ({ provider, name: "Poem" })), read);
  const token = sellerForRow(agents[1])!.token;
  read.mockClear();
  await write({ ...event, senderFrame: { ...event.senderFrame } }, token);
  await write(event, contacts[0].contact);
  expect(mocks.checkSeller).not.toHaveBeenCalled();
  mocks.checkSeller.mockResolvedValueOnce("You blocked this contact.");
  await write(event, token);
  expect(mocks.information.mock.calls.at(-1)?.[1].message).toBe("You blocked this contact.");
  expect(send).not.toHaveBeenCalledWith("agenc:messagesActivate");
  mocks.checkSeller.mockResolvedValueOnce("ready");
  await write(event, token);
  expect(mocks.checkSeller).toHaveBeenLastCalledWith(expect.objectContaining(contacts[1].contact));
  expect(send).toHaveBeenCalledWith("agenc:messagesActivate");
  expect(JSON.stringify(send.mock.calls)).not.toContain("poet");
  show();
  const wc = mocks.create.mock.results.at(-1)!.value.webContents;
  wc.emit("did-finish-load");
  show(bounds, false);
  expect(wc.send.mock.calls.filter((args: unknown[]) => args[0] === "messages:update" && typeof args[1] === "object"))
    .toEqual([["messages:update", { name: "poet", account: contacts[1].contact.account }]]);
  show(null);
  mocks.checkSeller.mockResolvedValueOnce("setup");
  await write(event, token);
  wc.send.mockClear();
  show();
  expect(wc.send).not.toHaveBeenCalledWith("messages:update", expect.any(Object));
  expect(send.mock.calls.filter(([name]) => name === "agenc:messagesActivate")).toHaveLength(2);
  expect(read).toHaveBeenCalledWith([agents[1]]);
});

it("allows only the attached private window to reveal the hidden rail without sharing chat state", () => {
  const { parent, attach, show, send } = fixture();
  const { wc, event } = attach();
  const control = wc.ipc.handle.mock.calls.find(([key]) => key === "messages:window")![1];
  send.mockClear();
  control(event, "show-sidebar");
  expect(send).not.toHaveBeenCalled();
  parent.webContents.getZoomFactor = () => .8;
  show({ ...bounds, x:0, y:0, navigation:"show" }, false);
  expect(wc.send).toHaveBeenCalledWith("messages:strip", expect.objectContaining({
    height:55, paddingTop:10, navigation:"show",
  }));
  control({ ...event, senderFrame: { ...event.senderFrame } }, "show-sidebar");
  control({ ...event, sender: parent.webContents }, "show-sidebar");
  control(event, { action:"show-sidebar" });
  wc.isFocused.mockReturnValue(false);
  control(event, "show-sidebar");
  wc.isFocused.mockReturnValue(true);
  expect(send).not.toHaveBeenCalled();
  control(event, "show-sidebar");
  expect(send.mock.calls).toEqual([["agenc:messagesActivate"]]);
  show(null);
  control(event, "show-sidebar");
  expect(send).toHaveBeenCalledOnce();
});

it("routes Block only from the focused agent window with a session ID", async () => {
  const { parent, event, attach } = fixture();
  const block = mocks.ipc.mock.calls.find(([key]) => key === "agenc:messagesBlock")?.[1];
  expect(block).toBeTypeOf("function");
  expect(await block(attach().event, "agent-session")).toBe(false);
  expect(await block(event, { account:"a_" + "Z".repeat(22) })).toBe(false);
  parent.isFocused.mockReturnValueOnce(false);
  expect(await block(event, "agent-session")).toBe(false);
  mocks.blockFromChat.mockResolvedValueOnce(true);
  expect(await block(event, "agent-session")).toBe(true);
  expect(mocks.blockFromChat).toHaveBeenCalledExactlyOnceWith("agent-session", parent);
});

it("limits new request alerts to one a minute without slowing contact alerts", async () => {
  fixture();
  await tick();
  const post = async (requests:number, contacts = 0) => {
    mocks.count.mockImplementation(async (_quiet, _totals, report) => {
      report?.("me", [{account:"other",chat:3,request:true,unread:requests},{...sender,unread:contacts}]);
      return requests + contacts;
    });
    mocks.notify("changed");
    await tick();
  };
  await post(1);
  await tick(16000);
  await post(2);
  expect(mocks.notice).toHaveBeenCalledOnce();
  await post(2,1);
  expect(mocks.notice).toHaveBeenCalledTimes(2);
  await tick(44000);
  await post(3,1);
  expect(mocks.notice).toHaveBeenCalledTimes(3);
});

it("discards a held private response and clears the badge on an agent chat block", async () => {
  const {attach,show,send} = fixture(2);
  const {invoke,event,wc} = attach();
  await tick();
  const pending = invoke(event,{action:"show",chat:1});
  show(null,false);
  const account = "a_" + "Z".repeat(22);
  mocks.notify("blocked",account);
  expect(send).toHaveBeenLastCalledWith("agenc:messagesCount",0);
  expect(wc.send).toHaveBeenCalledWith("messages:update","blocked",account);
  show();
  expect(await pending).not.toHaveProperty("inbox");
});

it("does not restore a blocked count from an earlier background refresh", async () => {
  const {send,attach} = fixture(1);
  const {wc} = attach();
  await tick();
  let resolve!: (n:number) => void;
  mocks.count.mockImplementationOnce(() => new Promise(done => {resolve = done;})).mockResolvedValue(0);
  mocks.notify("changed");
  await tick();
  mocks.notify("blocked","a_"+"Z".repeat(22));
  expect(wc.send).not.toHaveBeenCalledWith("messages:update","lock");
  send.mockClear();
  resolve(8);
  await tick(500);
  expect(send.mock.calls).not.toContainEqual(["agenc:messagesCount",8]);
  expect(mocks.notice).not.toHaveBeenCalled();
});

it("still announces a contact when requests have filled the badge", async () => {
  const {send} = fixture();
  await tick();
  const post = async (total:number) => {
    mocks.count.mockImplementation(async (_quiet, _totals, report) => {
      report?.("me", [{account:"other",chat:3,request:true,unread:1000},{...sender,unread:total-1000}]);
      _totals?.(1000,total);
      return 999;
    });
    mocks.notify("changed");
    await tick();
  };
  await post(1000);
  await tick(16000);
  await post(1001);
  expect(mocks.notice).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenLastCalledWith("agenc:messagesCount",999);
});

it("checks focus and native consent, stops the old session and keeps the address decision in main",async()=>{
  const {mkdtempSync,rmSync} = await import("node:fs");
  const {tmpdir} = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(),"address-choice-"));
  vi.spyOn(mocks.app as EventEmitter & {getPath:()=>string},"getPath").mockReturnValue(dir);
  try {
    const {parent,attach,send} = fixture();
    const {wc,event} = attach();
    const change = wc.ipc.handle.mock.calls.find(([key])=>key==="messages:connection")![1];
    const setup = mocks.construct.mock.calls[0][0];
    await expect(setup.route()).rejects.toThrow("cannot connect privately");
    expect(await change({...event,senderFrame:{}},false)).toBe(false);
    expect(await change(event,"false")).toBe(false);
    parent.isFocused.mockReturnValueOnce(false);
    expect(await change(event,false)).toBe(false);
    expect(mocks.information).not.toHaveBeenCalled();
    mocks.information.mockResolvedValueOnce({response:0});
    expect(await change(event,false)).toBe(false);
    expect(mocks.information).toHaveBeenCalledWith(parent,expect.objectContaining({
      buttons:["Cancel","Show it"],message:"Show your internet address to the chat server?",cancelId:0,defaultId:0,
    }));
    expect(mocks.pause).not.toHaveBeenCalled();
    await expect(setup.route()).rejects.toThrow();
    mocks.information.mockResolvedValueOnce({response:1});
    expect(await change(event,false)).toBe(true);
    expect(mocks.pause).toHaveBeenCalledOnce();
    expect(await setup.route()).toBe("direct");
    mocks.pause.mockRejectedValueOnce(Error("old session took too long to close"));
    expect(await change(event,true)).toBe(true);
    expect(mocks.pause).toHaveBeenCalledTimes(2);
    expect(mocks.information).toHaveBeenCalledTimes(2);
    await expect(setup.route()).rejects.toThrow();
    expect(send.mock.calls.some(([key])=>key==="messages:update")).toBe(false);
    mocks.information.mockResolvedValueOnce({response:1});
    mocks.pause.mockImplementationOnce(async () => {
      mocks.power.emit("suspend");
      mocks.power.emit("resume");
    });
    expect(await change(event,false)).toBe(false);
    await expect(setup.route()).rejects.toThrow();
    mocks.information.mockImplementationOnce(async()=>{ mocks.power.emit("suspend"); return {response:1}; });
    expect(await change(event,false)).toBe(false);
    await expect(setup.route()).rejects.toThrow();
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

it("copies a contact only from focused Settings and returns only a notice", async () => {
  const { event, parent } = fixture();
  expect(mocks.ipc.mock.calls.filter(([key]) => key === "agenc:messagesCopyContact")).toHaveLength(1);
  const copy = mocks.ipc.mock.calls.find(([key]) => key === "agenc:messagesCopyContact")?.[1];
  expect(copy).toBeTypeOf("function");
  mocks.copyContact.mockResolvedValue("Contact copied.");
  await copy({ ...event, senderFrame: { ...event.senderFrame } });
  parent.isFocused.mockReturnValue(false);
  await copy(event);
  expect(mocks.copyContact).not.toHaveBeenCalled();
  parent.isFocused.mockReturnValue(true);
  expect(await copy(event, "untrusted")).toBe("Contact copied.");
  const stillFocused = mocks.copyContact.mock.calls[0][0];
  expect(stillFocused()).toBe(true);
  parent.webContents.mainFrame.url += "?elsewhere";
  expect(stillFocused()).toBe(false);
});

it("refreshes the open chat before counting even with a count already queued", async () => {
  const { attach } = fixture();
  const { wc, event, invoke } = attach();
  await tick();
  await invoke(event, { action: "show", chat: 1 });
  wc.send.mockClear();
  mocks.count.mockClear();
  mocks.notify("message");
  expect(wc.send).toHaveBeenCalledWith("messages:update", "changed");
  expect(mocks.count).not.toHaveBeenCalled();
  await vi.runOnlyPendingTimersAsync();
  expect(mocks.count).toHaveBeenCalledOnce();
  expect(wc.send).toHaveBeenCalledBefore(mocks.count);
  expect(wc.send).toHaveBeenCalledOnce();
});

async function addressFixture() {
  const {mkdtempSync, rmSync} = await import("node:fs");
  const {tmpdir} = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(),"route-choice-"));
  const path = vi.spyOn(mocks.app as EventEmitter & {getPath:()=>string},"getPath").mockReturnValue(dir);
  const f = fixture();
  const pane = f.attach();
  const change = (choice: boolean) => pane.wc.ipc.handle.mock.calls
    .find(([key])=>key==="messages:connection")![1](pane.event,choice);
  const setup = mocks.construct.mock.calls[0][0];
  const direct: string[] = [];
  const attempt = async () => {
    const route = await setup.route().catch(()=>undefined);
    if (route === "direct") direct.push(route);
  };
  const clean = () => {
    mocks.app.emit("quit");
    path.mockRestore();
    rmSync(dir,{recursive:true,force:true});
  };
  return {...f, ...pane, dir, change, attempt, direct, clean};
}

it("keeps a confirmed address choice when only the keyboard returns to the shell", async () => {
  const f = await addressFixture();
  try {
    f.wc.isFocused.mockReturnValue(false);
    expect(await f.change(false)).toBe(false);
    expect(mocks.information).not.toHaveBeenCalled();
    f.wc.isFocused.mockReturnValue(true);
    mocks.information.mockImplementationOnce(async () => {
      f.wc.isFocused.mockReturnValue(false);
      return { response: 1 };
    });
    const pending = f.change(false);
    await tick(1700);
    expect(await pending).toBe(true);
    expect(mocks.pause).toHaveBeenCalledOnce();
  } finally { f.clean(); }
});

it.each(["replace","detach","hide","quit","update","sleep","lock","keep hidden"])(
  "drops a direct decision interrupted by %s even if the answer comes late",async reason=>{
    const f = await addressFixture();
    try {
      const answer = heldAnswer<{response:number}>();
      mocks.information.mockReturnValueOnce(answer.promise);
      const pending = f.change(false);
      const signal = mocks.information.mock.calls[0][1].signal;
      if (reason === "replace") f.parent.emit("closed");
      if (reason === "detach") { f.show(null); f.show(); }
      if (reason === "hide") { f.parent.emit("hide"); f.parent.emit("show"); }
      if (reason === "quit") mocks.app.emit("quit");
      if (reason === "update") mocks.app.emit("before-quit");
      if (reason === "sleep") { mocks.power.emit("suspend"); mocks.power.emit("resume"); }
      if (reason === "lock") await f.invoke(f.event,{action:"lock"});
      if (reason === "keep hidden") await f.change(true);
      const done = vi.fn();
      void pending.then(done);
      await tick(1);
      const settled = done.mock.calls.length;
      answer.resolve({response:1});
      await tick(1700);
      await f.attempt();
      expect(f.direct).toHaveLength(0);
      expect(await pending).toBe(false);
      expect(settled).toBe(1);
      expect(signal?.aborted).toBe(true);
    } finally { f.clean(); }
  });

async function bindInbox(platform: NodeJS.Platform = "linux") {
  const { ManagedInbox } = await vi.importActual<typeof import("./managed.js")>("./managed.js");
  let profile: Identity = { local: "invented local phrase", name: "river", password: "fixture", owner: "a_" + "X".repeat(22),
    locked: false, discoverable: true, pending: "ready", peers: {} };
  const vault = { exists: () => true, profile: () => true, deletion: () => undefined,
    read: () => structuredClone(profile), write: (next: Identity) => { profile = next; } };
  const values: Record<string, unknown> = { settings: { route: "direct", relay: "test" }, chats: [],
    account: { id: profile.owner, login_name: profile.name, is_removed: false }, status: { status: "online", has_chats: true },
    retention: { retention: "forever" } };
  const launch = vi.fn<NonNullable<ConstructorParameters<typeof ManagedInbox>[3]>>(async () =>
    ({ call: async method => values[method] ?? null, stop() {} }));
  const setup = { route: () => "direct" as const, home: "unused", path: "unused",
    pins: { ...pins, descriptor: createHash("sha256").update("test").digest("hex") } };
  const prepare = vi.fn(async () => {});
  const host = new ManagedInbox({ ...setup, report: mocks.construct.mock.calls[0][0].report },
    mocks.notify, mocks.focused, launch, vault as never, prepare, platform);
  mocks.handle.mockImplementation((request, samePage) => host.handle(request, samePage));
  mocks.count.mockImplementation(() => host.count());
  mocks.pause.mockImplementation(drain => host.pause(drain));
  mocks.resume.mockImplementation(account => host.resume(account));
  mocks.account.mockImplementation(() => host.openAccount);
  mocks.cancelResume.mockImplementation(() => host.cancelResume());
  mocks.stayLocked.mockImplementation(() => host.stayLocked());
  mocks.dispose.mockImplementation(() => host.dispose());
  return { host, launch, vault, values, prepare };
}

async function touchPane() {
  const { attach, parent, show } = fixture(null);
  const { wc, invoke, event } = attach();
  const { host, launch, vault } = await bindInbox("darwin");
  mocks.front.mockReturnValue(parent);
  mocks.canPrompt.mockReturnValue(true);
  await host.resume();
  await tick();
  launch.mockClear();
  const press = (action: string) => invoke(event, { action });
  return { wc, parent, show, press, vault, launch };
}

it.each(["reveal", "resume"])("finishes %s in the original window without taking the keyboard", async action => {
  const { wc, parent, press } = await touchPane();
  if (action === "resume") await press("lock");
  wc.focus.mockClear();
  mocks.prompt.mockImplementationOnce(async () => {
    parent.isFocused.mockReturnValue(false);
    wc.isFocused.mockReturnValue(false);
    parent.emit("blur");
  });
  const pending = press(action);
  await tick(3000);
  expect(mocks.prompt).toHaveBeenCalledOnce();
  expect(mocks.information).not.toHaveBeenCalled();
  parent.isFocused.mockReturnValue(true);
  parent.webContents.emit("focus");
  parent.emit("focus");
  await tick(50);
  expect(await pending).toMatchObject({ ok: true, inbox: { state: "open" } });
  if (action === "reveal") expect(mocks.information).toHaveBeenCalledExactlyOnceWith(parent,
    expect.objectContaining({ detail: expect.stringContaining("river\nfixture") }));
  for (const fn of [parent.show, parent.focus, parent.restore, wc.focus]) expect(fn).not.toHaveBeenCalled();
  expect(await press("read")).toMatchObject({ ok: false, unsent: true });
});

it.each(["detach", "hide", "minimize", "closed", "suspend", "lock-screen", "lock", "navigation", "replacement"])(
  "stops waiting for the sign-in code across even a brief %s", async reason => {
    const { parent, show, wc, press } = await touchPane();
    mocks.prompt.mockImplementationOnce(async () => { parent.isFocused.mockReturnValue(false); });
    const done = vi.fn();
    const pending = press("reveal").then((answer: unknown) => { done(answer); return answer; });
    await tick(3000);
    expect(mocks.prompt).toHaveBeenCalledOnce();
    expect(done).not.toHaveBeenCalled();
    parent.isFocused.mockReturnValue(true);
    if (reason === "detach") { show(null); show(); }
    if (reason === "hide") { parent.emit("hide"); parent.emit("show"); }
    if (reason === "minimize") { parent.emit("minimize"); parent.emit("restore"); }
    if (reason === "closed") parent.emit("closed");
    if (reason === "suspend") { mocks.power.emit("suspend"); mocks.power.emit("resume"); }
    if (reason === "lock-screen") { mocks.power.emit("lock-screen"); mocks.power.emit("unlock-screen"); }
    if (reason === "lock") await press("lock");
    if (reason === "navigation") wc.emit("did-start-navigation");
    if (reason === "replacement") wc.mainFrame = { ...wc.mainFrame };
    await tick(100);
    expect(mocks.information).not.toHaveBeenCalled();
    const answer = await pending;
    expect(answer.ok).toBe(false);
    if (["detach", "hide", "minimize"].includes(reason)) expect(answer.error).toBe("Sign-in code stayed hidden.");
  });

it.each(["closed", "before-quit", "quit", "suspend", "lock-screen", "detach", "hide", "minimize"])(
  "keeps Messages locked after %s while the Touch ID sheet is open", async reason => {
    const { parent, show, press, launch, vault } = await touchPane();
    await press("lock");
    const proof = heldAnswer<void>();
    mocks.prompt.mockReturnValueOnce(proof.promise);
    const pending = press("resume");
    await tick(1);
    if (reason === "closed") parent.emit("closed");
    if (reason === "before-quit") mocks.app.emit("before-quit");
    if (reason === "quit") messagesQuit(true);
    if (reason === "suspend") { mocks.power.emit("suspend"); mocks.power.emit("resume"); }
    if (reason === "lock-screen") { mocks.power.emit("lock-screen"); mocks.power.emit("unlock-screen"); }
    if (reason === "detach") { show(null); show(); }
    if (reason === "hide") { parent.emit("hide"); parent.emit("show"); }
    if (reason === "minimize") { parent.emit("minimize"); parent.emit("restore"); }
    proof.resolve();
    await tick(100);
    expect(launch).not.toHaveBeenCalled();
    expect(vault.read().locked).toBe(true);
    expect((await pending).ok).toBe(false);
    expect(mocks.prompt).toHaveBeenCalledOnce();
  });

it.each(["address off and on", "route change", "new window", "sleep", "screen lock", "Lock during a change", "keyboard in the shell"])(
  "requires Mac proof even when the sensor becomes unavailable (%s)", async reason => {
    const f = await addressFixture();
    try {
      const { host, launch, vault } = await bindInbox("darwin");
      mocks.front.mockReturnValue(f.parent);
      mocks.canPrompt.mockReturnValue(true);
      await host.resume();
      await tick();
      launch.mockClear();
      let press = (action: string) => f.invoke(f.event, { action });
      if (reason === "Lock during a change") {
        const drain = heldAnswer<void>();
        mocks.pause.mockImplementationOnce(() => { host.pause(); return drain.promise; });
        mocks.information.mockResolvedValueOnce({ response: 1 });
        const changing = f.change(false);
        await tick(1);
        expect(mocks.pause).toHaveBeenCalledOnce();
        await press("lock");
        drain.resolve();
        expect(await changing).toBe(false);
      } else {
        if (reason === "keyboard in the shell") f.wc.isFocused.mockReturnValue(false);
        expect(await press("lock")).toMatchObject({ inbox: { state: "locked" } });
        f.wc.isFocused.mockReturnValue(true);
      }
      mocks.canPrompt.mockReturnValue(false);
      if (reason === "address off and on" || reason === "route change") {
        mocks.information.mockResolvedValueOnce({ response: 1 });
        expect(await f.change(false)).toBe(true);
        if (reason === "address off and on") expect(await f.change(true)).toBe(true);
        else {
          expect(await mocks.construct.mock.calls[0][0].route()).toBe("direct");
          new MessageConnection(f.dir, "", undefined, undefined, vi.fn()).save(true);
          await tick(300);
          expect(mocks.pause).toHaveBeenCalledTimes(2);
        }
      }
      if (reason === "new window") {
        const next = shell();
        f.current.mockReturnValue(next);
        expect(f.handler({ sender: next.webContents, senderFrame: next.webContents.mainFrame }, bounds, true, "light")).toBe(true);
        const wc = mocks.create.mock.results.at(-1)!.value.webContents;
        wc.emit("did-finish-load");
        mocks.front.mockReturnValue(next);
        await expect(press("resume")).rejects.toThrow("Messages is locked.");
        press = action => wc.ipc.handle.mock.calls[0][1]({ sender: wc, senderFrame: wc.mainFrame }, { action });
      }
      if (reason === "sleep") { mocks.power.emit("suspend"); mocks.power.emit("resume"); }
      if (reason === "screen lock") { mocks.power.emit("lock-screen"); mocks.power.emit("unlock-screen"); }
      await tick(60_000);
      expect(mocks.prompt).not.toHaveBeenCalled();
      expect(launch).not.toHaveBeenCalled();
      const saved = await press("start");
      mocks.prompt.mockRejectedValueOnce(Error("cancel"));
      expect(await press("resume")).toMatchObject({ error: "Messages stayed locked." });
      expect(saved).toMatchObject({ inbox: { state: "locked", touchID: true } });
      expect(mocks.prompt).toHaveBeenCalledExactlyOnceWith("open your private messages");
      expect(launch).not.toHaveBeenCalled();
      expect(vault.read().locked).toBe(true);
    } finally { f.clean(); }
  });

// Window and host each keep a mark of a Lock, so this runs the host itself.
it.each([["failed", "sleep"], ["is still running", "sleep"], ["failed", "a new address choice"]])(
  "opens on the next press if an Unlock after Lock %s before %s", async (unlock, event) => {
    const f = await addressFixture();
    try {
      const { launch } = await bindInbox();
      const press = (action: string) => f.invoke(f.event, { action });
      expect(await press("lock")).toMatchObject({ ok: true, inbox: { state: "locked" } });
      if (unlock === "failed") {
        launch.mockRejectedValueOnce(Error("offline"));
        expect(await press("resume")).toMatchObject({ ok: false });
      } else {
        launch.mockImplementationOnce((_setup, _secret, _create, signal) => new Promise((_done, stop) =>
          signal.addEventListener("abort", () => stop(Error("stopped")))));
        void press("resume");
        await tick(1);
      }
      if (event === "sleep") {
        mocks.power.emit("suspend");
        mocks.power.emit("resume");
      } else {
        mocks.information.mockResolvedValueOnce({ response: 1 });
        expect(await f.change(false)).toBe(true);
      }
      await tick(60_000);
      expect(launch).toHaveBeenCalledOnce(); // After a Lock only a press opens it.
      expect(await press("resume")).toMatchObject({ ok: true, inbox: { state: "open" } });
    } finally { f.clean(); }
  });

it("cannot carry a direct approval from a closing window to a new one during shutdown",async()=>{
  const f = await addressFixture();
  try {
    const drain = heldAnswer<void>();
    mocks.pause.mockReturnValueOnce(drain.promise);
    mocks.information.mockResolvedValueOnce({response:1});
    const pending = f.change(false);
    await tick(1);
    expect(mocks.pause).toHaveBeenCalledOnce();
    f.parent.emit("closed");
    const next = shell();
    f.current.mockReturnValue(next);
    expect(f.handler({sender:next.webContents,senderFrame:next.webContents.mainFrame},bounds,true,"light")).toBe(true);
    drain.resolve();
    await pending;
    await f.attempt();
    expect(f.direct).toHaveLength(0);
  } finally { f.clean(); }
});

it("persists Hide before waiting for a helper that never reports its exit",async()=>{
  const f = await addressFixture();
  try {
    mocks.information.mockResolvedValueOnce({response:1});
    expect(await f.change(false)).toBe(true);
    const drain = heldAnswer<void>();
    mocks.pause.mockReturnValueOnce(drain.promise);
    const pending = f.change(true);
    await f.attempt();
    mocks.app.emit("quit");
    const onRestart = new MessageConnection(f.dir,"",undefined,undefined,vi.fn()).hidden;
    drain.resolve();
    await pending;
    expect(f.direct).toHaveLength(0);
    expect(onRestart).toBe(true);
  } finally { f.clean(); }
});

function heldAnswer<T>() {
  let resolve!: (value:T)=>void;
  const promise = new Promise<T>(done=>{ resolve = done; });
  return {resolve,promise};
}

it.each(["gone","truncated","permissions","link","hidden"])("stops a running direct helper when the address choice becomes %s", async damage=>{
  const f = await addressFixture();
  try {
    const fs = await import("node:fs");
    mocks.information.mockResolvedValueOnce({response:1});
    expect(await f.change(false)).toBe(true);
    const file = join(f.dir,"messages-address");
    expect(await mocks.construct.mock.calls[0][0].route()).toBe("direct");
    mocks.pause.mockClear();
    if (damage === "gone") fs.unlinkSync(file);
    if (damage === "truncated") fs.truncateSync(file,4);
    if (damage === "permissions") fs.chmodSync(file,0o700);
    if (damage === "link") fs.linkSync(file,file+".other");
    if (damage === "hidden") new MessageConnection(f.dir,"",undefined,undefined,vi.fn()).save(true);
    await vi.waitFor(()=>expect(mocks.pause).toHaveBeenCalledOnce());
    await f.attempt();
    expect(f.direct).toHaveLength(0);
    expect(f.wc.send).toHaveBeenCalledWith("messages:update",{connection:"hidden"});
  } finally { f.clean(); }
});

it("expires a direct approval if stopping the previous session never finishes",async()=>{
  const f = await addressFixture();
  try {
    const drain = heldAnswer<void>();
    mocks.pause.mockReturnValueOnce(drain.promise);
    mocks.information.mockResolvedValueOnce({response:1});
    const done = vi.fn();
    const pending = f.change(false).then(done);
    await tick(5_000);
    const settled = done.mock.calls.length;
    drain.resolve();
    await pending;
    await f.attempt();
    expect(f.direct).toHaveLength(0);
    expect(settled).toBe(1);
    expect(done).toHaveBeenCalledWith(false);
  } finally { f.clean(); }
});

it("reports direct to a new pane before answering its first request, even before the load event",async()=>{
  const {mkdtempSync,rmSync} = await import("node:fs");
  const {tmpdir} = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(),"route-start-"));
  const path = vi.spyOn(mocks.app as EventEmitter & {getPath:()=>string},"getPath").mockReturnValue(dir);
  try {
    new MessageConnection(dir,"",undefined,undefined,vi.fn()).save(false);
    const f = fixture();
    f.show();
    const win: ReturnType<typeof child> = mocks.create.mock.results.at(-1)!.value;
    const wc = win.webContents;
    wc.send.mockClear();
    const reply = wc.ipc.handle.mock.calls[0][1]({sender:wc,senderFrame:wc.mainFrame},{action:"start"});
    expect(wc.send).toHaveBeenCalledWith("messages:update",expect.objectContaining({connection:"direct"}));
    await reply;
  } finally { path.mockRestore(); rmSync(dir,{recursive:true,force:true}); }
});

it.each(["another window in front", "a hidden window", "a locked screen"])("remembers Lock when %s comes before the press arrives", async why => {
  const { parent, press, vault, launch, wc } = await touchPane();
  if (why === "another window in front") {
    parent.isFocused.mockReturnValue(false);
    parent.emit("blur");
  } else if (why === "a hidden window") parent.emit("hide");
  else mocks.power.emit("lock-screen");
  // The page emptied itself on the click. The call comes from this same page.
  void press("lock");
  await tick();
  if (why === "another window in front") { parent.isFocused.mockReturnValue(true); parent.emit("focus"); }
  else if (why === "a hidden window") parent.emit("show");
  else mocks.power.emit("unlock-screen");
  await tick();
  wc.send.mockClear();
  mocks.notify("message");
  await tick();
  expect((await press("start")).inbox.state).toBe("locked");
  expect(vault.read().locked).toBe(true);
  expect(wc.send).not.toHaveBeenCalledWith("messages:update","changed");
  expect(launch).not.toHaveBeenCalled();
});

it.each([["suspend", "resume"], ["lock-screen", "unlock-screen"]])("gives Messages the keyboard back when the window is in front before the end of %s", async (pause, resume) => {
  const { wc, parent } = await touchPane();
  wc.emit("focus");
  parent.isFocused.mockReturnValue(false);
  parent.emit("blur");
  mocks.power.emit(pause);
  wc.focus.mockClear();
  wc.isFocused.mockReturnValue(false);
  parent.isFocused.mockReturnValue(true);
  parent.webContents.emit("focus");
  parent.emit("focus");
  expect(wc.focus).not.toHaveBeenCalled();
  mocks.power.emit(resume);
  await tick(500);
  expect(wc.focus).toHaveBeenCalledOnce();
});

it("binds local removal to the same visit and returns only the setup page across its lock", async () => {
  const { attach, show } = fixture();
  const { invoke, event } = attach();
  const request = {action:"removeLocal", account:"fixture"};
  const result = {ok:true,inbox:{state:"locked",mode:"new",notice:"Messages was removed from this computer."}};
  const pending = invoke(event,request);
  const samePage = mocks.handle.mock.calls.at(-1)?.[1];
  expect(samePage?.()).toBe(true);
  show(null);
  show();
  expect(samePage()).toBe(false);
  await pending;
  for (const reply of [open,result]) {
    mocks.handle.mockImplementationOnce(async () => {
      mocks.notify("lock");
      return reply;
    });
    expect(await invoke(event,request)).toEqual(reply === result ? result : locked);
  }
  const resumes = mocks.resume.mock.calls.length;
  await tick(5000);
  expect(mocks.resume).toHaveBeenCalledTimes(resumes);
});

it("only the focused private page can open the fixed Terms or ask to report a chat", async () => {
  const { attach } = fixture();
  const { wc, invoke, event } = attach();
  mocks.external.mockResolvedValue(undefined);
  mocks.report.mockReturnValue("mailto:legal@agenc.ag?subject=fixture");
  const terms = { action:"terms", url:"https://example.org" };
  const report = { action:"report", chat:4, name:"unexpected" };
  wc.isFocused.mockReturnValue(false);
  for (const request of [terms, report]) {
    await invoke(event, request);
    await expect(invoke({...event, senderFrame:{}}, request)).rejects.toThrow();
  }
  expect(mocks.external).not.toHaveBeenCalled();
  expect(mocks.report).not.toHaveBeenCalled();
  wc.isFocused.mockReturnValue(true);
  await invoke(event, terms);
  await invoke(event, report);
  expect(mocks.external.mock.calls).toEqual([["https://agenc.ag/terms"], ["mailto:legal@agenc.ag?subject=fixture"]]);
  expect(mocks.report).toHaveBeenCalledExactlyOnceWith(4);
  expect(mocks.handle).not.toHaveBeenCalled();
});

it.each(["Hide", "Show it"])("marks only the address pause for %s and ends the old helper and questions", async choice => {
  const f = await addressFixture();
  try {
    mocks.information.mockResolvedValue({ response: 1 });
    if (choice === "Hide") await f.change(false);
    const { host, vault, launch } = await bindInbox();
    const { Conversations } = await import("./conversations.js");
    const parent = f.parent as unknown as Electron.BrowserWindow;
    const chats = new Conversations({ valid: () => true, restrictToAsk: async () => true }, () => parent);
    host.bindConversations(chats);
    await host.resume();
    await tick();
    const owner = vault.read().owner!;
    const pin = { owner, peer: "friend", chat: 1, sender: "me", safety: "fixed", verified: true };
    const question = chats.begin("question", new AbortController());
    chats.pendingShares.set("handoff", pin);
    for (const id of ["handoff", "allowed"]) chats.add({ sessionId: id, parent, label: id, agent: "core",
      contact: id, pin: { ...pin, chat: id === "allowed" ? 2 : 1 }, cursor: 3, controller: new AbortController() });
    const signal = launch.mock.calls[0][3];
    f.wc.send.mockClear();
    expect(await f.change(choice === "Hide")).toBe(true);
    expect(f.wc.send).toHaveBeenCalledWith("messages:update", "address", owner);
    expect(f.wc.send).not.toHaveBeenCalledWith("messages:update", "lock");
    expect(signal.aborted).toBe(true);
    expect(question.controller.signal.aborted).toBe(true);
    expect(chats.grants.has("handoff")).toBe(false);
    expect(chats.active("allowed", "core")).toBe(true);
    question.finish();
    await tick();
    expect(f.wc.send).toHaveBeenCalledWith("messages:update", "address-ready");
    expect(await f.invoke(f.event, {action:"show",chat:null})).toMatchObject({ inbox: { state:"open",account:owner } });
    await tick(20_000);
    expect(f.wc.send).not.toHaveBeenCalledWith("messages:update", "lock");
    await f.invoke(f.event, { action:"lock" });
    expect(chats.grants.size).toBe(0);
  } finally { f.clean(); }
});

it.each(["another page", "hide", "minimize"])("ends an address change by itself while nobody is on the page (%s)", async away => {
  const f = await addressFixture();
  try {
    const { host, vault } = await bindInbox();
    await host.resume();
    await tick();
    const owner = vault.read().owner!;
    const told = (kind: string) => f.wc.send.mock.calls.some(([, sent]) => sent === kind);
    f.wc.send.mockClear();
    mocks.information.mockResolvedValueOnce({ response: 1 });
    expect(await f.change(false)).toBe(true);
    if (away === "another page") f.show(null);
    else f.parent.emit(away);
    await tick(120_000);
    expect(told("address-ready")).toBe(true);
    expect(told("lock")).toBe(false);
    expect(host.openAccount).toBe(owner);
    expect(mocks.resume.mock.lastCall).toEqual([undefined]);
    if (away === "another page") f.show();
    else f.parent.emit(away === "hide" ? "show" : "restore");
    expect(await f.invoke(f.event, { action: "show", chat: null })).toMatchObject({ inbox: { state: "open", account: owner } });
    await tick(30_000);
    expect(told("lock")).toBe(false);
  } finally { f.clean(); }
});

it("still locks when the page on the screen does not read after an address change", async () => {
  const f = await addressFixture();
  try {
    const { host } = await bindInbox();
    await host.resume();
    await tick();
    f.wc.send.mockClear();
    mocks.information.mockResolvedValueOnce({ response: 1 });
    expect(await f.change(false)).toBe(true);
    await tick(18_000);
    expect(f.wc.send).toHaveBeenCalledWith("messages:update", "address-ready");
    expect(f.wc.send).not.toHaveBeenCalledWith("messages:update", "lock");
    await tick(2_000);
    expect(f.wc.send).toHaveBeenCalledWith("messages:update", "lock");
    expect(host.openAccount).toBeUndefined();
  } finally { f.clean(); }
});

it.each(["Lock", "Lock during old read", "sleep", "screen", "quit", "before-quit", "refused", "removed", "deleted",
  "profile locked", "changed account", "different helper account", "timeout"])(
  "ends an address pause immediately on %s and ignores a late resume", async why => {
    const f = await addressFixture();
    try {
      const { host, vault, values, launch, prepare } = await bindInbox();
      await host.resume();
      await tick();
      f.wc.send.mockClear();
      const gate = heldAnswer<void>();
      prepare.mockReturnValueOnce(gate.promise);
      if (why === "Lock during old read") {
        const status = values.status;
        values.status = gate.promise.then(() => status);
        void f.invoke(f.event, { action: "show", chat: null });
        await tick();
      }
      if (why === "deleted") vi.spyOn(vault, "deletion").mockReturnValue("confirmed" as never);
      mocks.information.mockResolvedValueOnce({ response: 1 });
      expect(await f.change(false)).toBe(true);
      expect(f.wc.send).toHaveBeenCalledWith("messages:update", "address", vault.read().owner);
      const locked = () => f.wc.send.mock.calls.some(([, kind]) => kind === "lock");
      if (why !== "deleted") expect(locked()).toBe(false);
      if (why.startsWith("Lock")) await f.invoke(f.event, { action: "lock" });
      if (why === "sleep") mocks.power.emit("suspend");
      if (why === "screen") mocks.power.emit("lock-screen");
      if (why === "quit") messagesQuit(true);
      if (why === "before-quit") mocks.app.emit("before-quit");
      if (why === "timeout") {
        await tick(19_999);
        expect(locked()).toBe(false);
        await tick(1);
      }
      if (why === "refused") launch.mockImplementationOnce(async setup => {
        setup.report?.("signedOut");
        return { call: async method => values[method] ?? null, stop() {} };
      });
      if (why === "removed") Object.assign(values.account as object, { is_removed: true });
      if (why === "profile locked") vault.write({ ...vault.read(), locked: true });
      if (why === "changed account" || why === "different helper account") {
        const owner = "a_" + "Z".repeat(22);
        if (why === "changed account") vault.write({ ...vault.read(), owner });
        Object.assign(values.account as object, { id: owner });
      }
      if (why.startsWith("Lock") || ["sleep","screen","quit","before-quit","timeout"].includes(why)) expect(locked()).toBe(true);
      gate.resolve();
      await tick(1);
      expect(locked()).toBe(true);
      await tick(30_000);
      expect(host.openAccount).toBeUndefined();
      expect(f.wc.send).not.toHaveBeenCalledWith("messages:update", "address-ready");
      expect(f.wc.send).not.toHaveBeenCalledWith("messages:update", "changed");
      if (why.startsWith("Lock")) {
        expect(vault.read().locked).toBe(true);
        expect(await f.invoke(f.event, { action: "resume" })).toMatchObject({ inbox: { state: "open" } });
      }
    } finally { f.clean(); }
  });

it("attaches a covered first visit on focus with the newest bounds, unless the person left", () => {
  const { parent, show } = fixture();
  parent.isFocused.mockReturnValue(false);
  show();
  show(null, false);
  parent.isFocused.mockReturnValue(true);
  parent.emit("focus");
  expect(mocks.create).not.toHaveBeenCalled();
  parent.isFocused.mockReturnValue(false);
  show();
  show({ ...bounds, width: 800 }, false);
  expect(mocks.create).not.toHaveBeenCalled();
  parent.isFocused.mockReturnValue(true);
  parent.emit("focus");
  parent.emit("focus");
  expect(mocks.create).toHaveBeenCalledOnce();
  expect(mocks.create.mock.results[0].value.setBounds).toHaveBeenLastCalledWith({ ...bounds, width: 800 });
});

it("returns the prepared report for copying without a mail app, unless locked", async () => {
  const { invoke, event } = fixture().attach();
  mocks.report.mockReturnValue("mailto:legal@agenc.ag?subject=Report&body=One%0D%0ATwo");
  mocks.external.mockRejectedValueOnce(Error("no mail app"));
  const request = { action:"report", chat:4 };
  expect(await invoke(event, request)).toBe("Report\n\nOne\r\nTwo");
  mocks.external.mockImplementationOnce(async () => { mocks.notify("lock"); });
  expect(await invoke(event, request)).toBeUndefined();
});

it("takes the last letters from the private page alone, also when its window was just left", async () => {
  const { attach, show } = fixture();
  const { wc, invoke, event } = attach();
  mocks.saveDraft.mockResolvedValue(true);
  const edit = { action:"draft", owner:"me", account:"peer", chat:4, safety:"123", text:"" };
  await expect(invoke({ ...event, senderFrame:{} }, edit)).rejects.toThrow();
  expect(mocks.saveDraft).not.toHaveBeenCalled();
  wc.isFocused.mockReturnValue(false);
  expect(await invoke(event, edit)).toBe(true);
  show(null, false);
  expect(await invoke(event, edit)).toBe(true);
  expect(mocks.saveDraft.mock.calls).toEqual([[edit], [edit]]);
  expect(mocks.handle).not.toHaveBeenCalled();
});

it("holds an in-flight click across manual lock until the matching account opens", async () => {
  const {attach, parent, send} = fixture();
  unread(1);
  await tick();
  const {wc,invoke,event} = attach();
  mocks.handle.mockResolvedValueOnce({ok:true,inbox:{state:"locked",mode:"saved"}});
  await invoke(event,{action:"lock"});
  wc.send.mockClear();
  mocks.notice.mock.calls[0][1].emit("click");
  expect(parent.focus).toHaveBeenCalled();
  expect(send).toHaveBeenLastCalledWith("agenc:messagesActivate");
  expect(wc.send).not.toHaveBeenCalled();
  mocks.account.mockReturnValue("me");
  await invoke(event,{action:"resume"});
  expect(wc.send).toHaveBeenCalledWith("messages:update",{owner:"me",account:"peer",chat:42});
  expect(mocks.handle.mock.calls.map(([r])=>r.action)).toEqual(["lock","resume"]);
});

it("keeps a cold contact out of the shell and hands only the latest to the private page", async () => {
  const { openMessageContact } = await import("./window.js");
  const { parent, current, show, send } = fixture(0,true);
  const contact = "agenc:river:" + "A".repeat(43);
  openMessageContact("agenc:prior:" + "s".repeat(43));
  openMessageContact(contact);
  mocks.app.emit("browser-window-created", {}, parent);
  current.mockReturnValue(parent);
  parent.webContents.emit("did-finish-load");
  expect(send.mock.calls.filter(([name])=>name==="agenc:messagesActivate")).toEqual([["agenc:messagesActivate"]]);
  expect(show()).toBe(true);
  const wc = mocks.create.mock.results[0].value.webContents;
  wc.emit("did-finish-load");
  parent.emit("focus");
  expect(wc.send.mock.calls.filter(([,v]:unknown[])=>v && typeof v==="object" && "contact" in v)).toEqual([
    ["messages:update",{contact}],
  ]);
  expect(send.mock.calls.every(call => call.length === 1 || typeof call[1] === "number")).toBe(true);
  expect(mocks.handle).not.toHaveBeenCalled();
});

it("limits focus to once per two seconds while replacing the pending contact", async () => {
  const { openMessageContact } = await import("./window.js");
  const { parent, attach } = fixture();
  const { wc } = attach();
  for (let i=0;i<100;i++) openMessageContact("agenc:river" + i + ":" + "A".repeat(43));
  await tick(1999);
  expect(parent.focus).toHaveBeenCalledOnce();
  expect(wc.send).toHaveBeenCalledWith("messages:update",{contact:"agenc:river99:"+"A".repeat(43)});
  expect(wc.send.mock.calls.filter(([,v])=>v?.contact).length).toBeLessThanOrEqual(2);
  await tick(1);
  openMessageContact(null);
  expect(parent.focus).toHaveBeenCalledTimes(2);
  expect(wc.send).toHaveBeenCalledWith("messages:update",{contact:null});
  expect(mocks.information).not.toHaveBeenCalled();
});

it.each(["sleep","lock","accountChanged","quit","signedOut"])("retains a waiting contact only across sleep (%s)", async why => {
  const { openMessageContact } = await import("./window.js");
  const { parent, attach } = fixture();
  const { wc, invoke, event } = attach();
  parent.isFocused.mockReturnValue(false);
  const contact = "agenc:river:"+"A".repeat(43);
  openMessageContact(contact);
  if (why === "sleep") { mocks.power.emit("suspend"); mocks.power.emit("resume"); }
  if (why === "accountChanged") mocks.notify("accountChanged");
  if (why === "signedOut") mocks.construct.mock.calls[0][0].report("signedOut");
  if (why === "quit") { messagesQuit(true); messagesQuit(false); }
  if (why === "lock") await invoke(event,{action:"lock"});
  await tick();
  parent.isFocused.mockReturnValue(true);
  parent.emit("focus");
  expect(wc.send.mock.calls.some(([,v])=>v?.contact===contact)).toBe(why === "sleep");
});

it("waits behind the native agent permission question without activating Messages", async () => {
  const { openMessageContact } = await import("./window.js");
  const { event, parent, send } = fixture();
  const allow = mocks.ipc.mock.calls.find(([key])=>key==="agenc:messagesAgents")![1];
  let answer!: (result: {response:number}) => void;
  mocks.information.mockReturnValueOnce(new Promise(resolve=>{answer=resolve;}));
  const asked = allow(event,true);
  expect(mocks.information).toHaveBeenCalledOnce();
  openMessageContact("agenc:river:"+"A".repeat(43));
  await tick(500);
  expect(parent.focus).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalledWith("agenc:messagesActivate");
  answer({response:0});
  await asked;
  await tick(500);
  expect(send).toHaveBeenCalledWith("agenc:messagesActivate");
});

it("delivers a cold link when the private page loads during a native question", async () => {
  const { openMessageContact } = await import("./window.js");
  const { attach } = fixture();
  const contact = "agenc:river:"+"A".repeat(43);
  openMessageContact(contact);
  mocks.asking.mockReturnValue(true);
  const {wc} = attach();
  await tick();
  expect(wc.send).not.toHaveBeenCalledWith("messages:update",{contact});
  mocks.asking.mockReturnValue(false);
  await tick();
  expect(wc.send).toHaveBeenCalledWith("messages:update",{contact});
});
