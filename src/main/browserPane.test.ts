import { BrowserPreDispatchError, BrowserCompletedActionError } from "./navigationError.js";
import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserWindow } from "electron";
import type { DesktopSurfaceOwner } from "./terminal.js";

const native = vi.hoisted(() => ({ views: [] as any[], partitions: new Map<string, any>(),
  /** The default app for each scheme, as app.getApplicationNameForProtocol names it on macOS. */
  apps: new Map<string, string>(), dialog: vi.fn(), openExternal: vi.fn(),
  /** What the empty page of a new tab waits for, where a test holds it back. */
  home: undefined as Promise<void> | undefined }));
const files = vi.hoisted(() => ({ mkdir: vi.fn(async () => {}), writeFile: vi.fn(async () => {}),
  /** Symlinks a test declares, resolved the way realpath does; other paths resolve to themselves. */
  links: new Map<string, string>(), realpath: vi.fn() }));
vi.mock("node:fs/promises", () => files);
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  let nextContentsId = 1;
  class Contents extends EventEmitter {
    readonly id = nextContentsId++;
    url = "";
    /** The tab's history entries and the one on screen, as navigationHistory reports them. */
    entries: string[] = [];
    active = 0;
    title = "page";
    /** Frames inside the page, as WebFrameMain reports them. */
    frames: { url: string; origin: string }[] = [];
    get mainFrame() {
      const origin = (() => { try { return new URL(this.url).origin; } catch { return "null"; } })();
      const top = { url: this.url, origin };
      return { ...top, framesInSubtree: [top, ...this.frames] };
    }
    loadURL = vi.fn(async (url: string) => { if (native.home && url === "about:blank") await native.home; this.url = url; this.emit("did-navigate", {}, url); });
    getURL = () => this.url;
    getTitle = () => this.title;
    getZoomFactor = () => 1;
    isLoading = () => false;
    navigationHistory = { canGoBack: () => true, canGoForward: () => true, goBack: vi.fn(), goForward: vi.fn(),
      getActiveIndex: () => this.active,
      getEntryAtIndex: (index: number) => this.entries[index] === undefined ? null : { url: this.entries[index], title: "" } };
    executeJavaScript = vi.fn(async (_script: string) => ({ url: this.url, title: this.title, elements: [] }));
    executeJavaScriptInIsolatedWorld = vi.fn(async () => {});
    setWindowOpenHandler = vi.fn();
    sendInputEvent = vi.fn();
    reload = vi.fn();
    setUserAgent = vi.fn();
    close = vi.fn(() => this.emit("destroyed"));
    isDestroyed = () => false;
    constructor(private throttled: boolean) { super(); }
    getBackgroundThrottling = () => this.throttled;
    setBackgroundThrottling = (throttled: boolean) => { this.throttled = throttled; };
    /** A view brought back on screen on macOS is captured once, hidden, to show its page again. */
    capturePage = vi.fn(async (_rect?: unknown, _options?: unknown) => ({ isEmpty: () => true }) as unknown);
    debuggerAttached = false;
    debugger = { isAttached: () => this.debuggerAttached, attach: vi.fn(() => { this.debuggerAttached = true; }),
      detach: vi.fn(() => { this.debuggerAttached = false; }), sendCommand: vi.fn(async () => ({ data: "png" })) };
  }
  return {
    WebContentsView: class {
      webContents: Contents;
      bounds = { x: 0, y: 0, width: 0, height: 0 };
      setBounds = vi.fn((bounds: typeof this.bounds) => { this.bounds = bounds; });
      getBounds = () => this.bounds;
      setVisible = vi.fn();
      constructor(readonly options: { webPreferences: { backgroundThrottling: boolean } }) {
        this.webContents = new Contents(options.webPreferences.backgroundThrottling);
        native.views.push(this);
      }
    },
    session: { fromPartition: (name: string) => {
      if (!native.partitions.has(name)) {
        const partition = new EventEmitter() as any;
        partition.setPermissionRequestHandler = vi.fn(); partition.setPermissionCheckHandler = vi.fn();
        partition.clearStorageData = vi.fn(async () => {}); partition.clearCache = vi.fn(async () => {});
        partition.webRequest = { onBeforeRequest: vi.fn() }; partition.setUserAgent = vi.fn();
        native.partitions.set(name, partition);
      }
      return native.partitions.get(name);
    } },
    app: { getApplicationNameForProtocol: (url: string) => native.apps.get(new URL(url).protocol) ?? "" },
    dialog: { showMessageBox: (...args: unknown[]) => native.dialog(...args) },
    shell: { openExternal: (...args: unknown[]) => native.openExternal(...args) },
  };
});
import { BrowserPane, DesktopNavigationError } from "./browserPane.js";
const owner: DesktopSurfaceOwner = { sessionId: "session-a", windowId: 1, cwd: "/work/a" };
const other: DesktopSurfaceOwner = { sessionId: "session-b", windowId: 1, cwd: "/work/b" };
/** Off macOS by default: a view coming back on screen is captured there (see "a page coming back on screen"). */
function fixture(onContext = vi.fn(), onImage = vi.fn(), platform: NodeJS.Platform = "linux",
  address?: { read(): string | undefined; write(value: string | undefined): void }) {
  const pane = new BrowserPane({ platform, address });
  const children: unknown[] = [];
  const contentView = {
    children,
    addChildView: (view: unknown) => { children.push(view); },
    removeChildView: (view: unknown) => { children.splice(children.indexOf(view), 1); },
  };
  pane.attach({ id: 1, isDestroyed: () => false, contentView, getContentSize: () => [1280, 800] } as unknown as BrowserWindow, vi.fn(), onContext, onImage);
  pane.setWindowVisible(true);
  return pane;
}
beforeEach(() => {
  vi.useRealTimers(); native.home = undefined; native.views.length = 0; native.partitions.clear(); native.apps.clear(); files.mkdir.mockClear(); files.writeFile.mockClear();
  files.links.clear(); files.realpath.mockImplementation(async (path: string) => files.links.get(path) ?? path);
});

describe("owned browser tabs", () => {
  it("gives a new tab its first address only when its empty page has loaded", async () => {
    let loaded = () => {};
    native.home = new Promise<void>(resolve => { loaded = resolve; });
    const pane = fixture(); pane.newTab();
    const contents = native.views[0].webContents;
    const first = pane.navigate("https://a.test/");
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(contents.loadURL.mock.calls).toEqual([["about:blank"]]);
    loaded();
    await expect(first).resolves.toMatchObject({ url: "https://a.test/" });
    void pane.navigate("https://b.test/").catch(() => {});
    // The empty page is done, so the next address goes out at once.
    expect(contents.loadURL.mock.calls).toEqual([["about:blank"], ["https://a.test/"], ["https://b.test/"]]);
  });

  it.each([
    ["[::1]", "http://[::1]"], ["LOCALHOST/docs", "http://LOCALHOST/docs"],
    ["localhost:8099", "http://localhost:8099"], ["localhost", "http://localhost"], ["app.localhost:3000/a", "http://app.localhost:3000/a"],
    ["127.0.0.1:5173/x?y", "http://127.0.0.1:5173/x?y"], ["[::1]:3000", "http://[::1]:3000"],
    ["localhost.example.com", "https://localhost.example.com"], ["example.com:8443", "https://example.com:8443"], ["https://localhost:8099", "https://localhost:8099"],
  ])("opens %s as %s", async (typed, address) => {
    const pane = fixture(); pane.newTab();
    void pane.navigate(typed).catch(() => {});
    await vi.waitFor(() => expect(native.views[0].webContents.loadURL.mock.calls.at(-1)).toEqual([address]));
  });

  it("lists without creating and never adopts user/foreign tabs or changed workspaces", async () => {
    const pane = fixture();
    expect(pane.listTabs(owner)).toEqual([]);
    await expect(pane.snapshot({ owner, tabId: "missing" })).rejects.toThrow("not owned");
    expect(native.views).toHaveLength(0);
    const userTab = pane.newTab();
    await expect(pane.snapshot({ owner, tabId: userTab })).rejects.toThrow("not owned");
    const tab = await pane.openTab(owner, "https://a.test/");
    expect(tab).toMatchObject({ url: "https://a.test/", ownerSessionId: owner.sessionId });
    expect(tab.id).toMatch(/^[a-f0-9-]{36}$/);
    expect(pane.listTabs(other)).toEqual([]);
    await expect(pane.snapshot({ owner: other, tabId: tab.id })).rejects.toThrow("not owned");
    expect(() => pane.closeOwnedTab({ ...owner, cwd: "/new" }, tab.id)).toThrow("not owned");
    expect(() => pane.listTabs({ ...owner, windowId: 2 })).toThrow("attached window");
  });

  it("isolates session cookies, console output and exact target actions from global selection", async () => {
    const pane = fixture(); const a = await pane.openTab(owner); const b = await pane.openTab(other);
    const first = native.views[0].webContents; const second = native.views[1].webContents;
    expect(native.partitions.size).toBe(2);
    first.emit("console-message", {}, 1, "only a", 10, "a.js");
    second.emit("console-message", {}, 1, "only b", 11, "b.js");
    const target = { owner, tabId: a.id };
    expect(pane.consoleMessages(target).join()).toContain("only a");
    expect(pane.consoleMessages(target).join()).not.toContain("only b");
    pane.selectOwnedTab(other, b.id);
    await pane.snapshot(target); await pane.goBack(target); await pane.goForward(target); pane.reload(target);
    expect(first.executeJavaScript).toHaveBeenCalled(); expect(second.executeJavaScript).not.toHaveBeenCalled();
    expect(first.navigationHistory.goBack).toHaveBeenCalledOnce(); expect(first.navigationHistory.goForward).toHaveBeenCalledOnce();
    expect(first.reload).toHaveBeenCalledOnce(); expect(second.reload).not.toHaveBeenCalled();
    expect(pane.downloads(target)).toEqual([]);
  });

  it("reads a page again whose frame was exchanged in the moment it had loaded, and nothing else twice", async () => {
    const pane = fixture(); const tab = await pane.openTab(owner);
    const contents = native.views[0].webContents, target = { owner, tabId: tab.id };
    const left = () => new Error("Render frame was disposed before WebFrameMain could be accessed");
    contents.executeJavaScript.mockClear(); contents.loadURL.mockClear();
    contents.executeJavaScript.mockRejectedValueOnce(left()).mockRejectedValueOnce(left());
    await expect(pane.navigate("https://a.test/", true, target)).resolves.toMatchObject({ url: "https://a.test/" });
    expect(contents.executeJavaScript).toHaveBeenCalledTimes(3);
    expect(contents.loadURL).toHaveBeenCalledTimes(1);
    contents.executeJavaScript.mockRejectedValueOnce(left()).mockResolvedValueOnce("words");
    await expect(pane.readText(8000, target)).resolves.toBe("words");
    contents.executeJavaScript.mockClear();
    contents.executeJavaScript.mockRejectedValueOnce(new Error("Script failed to execute"));
    await expect(pane.snapshot(target)).rejects.toThrow("Script failed to execute");
    expect(contents.executeJavaScript).toHaveBeenCalledTimes(1);
  });

  it("says so when the page's frame does not come back", async () => {
    const pane = fixture(); const tab = await pane.openTab(owner);
    native.views[0].webContents.executeJavaScript.mockRejectedValue(new Error("Render frame was disposed before WebFrameMain could be accessed"));
    await expect(pane.navigate("https://a.test/", true, { owner, tabId: tab.id })).rejects.toThrow("The navigation completed. Reading its snapshot failed: Render frame was disposed");
  });

  it("captures a tab across async navigation when another tab becomes active", async () => {
    const pane = fixture(); const a = await pane.openTab(owner); const b = await pane.openTab(other);
    const first = native.views[0].webContents; const second = native.views[1].webContents;
    let finish!: () => void;
    first.loadURL.mockImplementationOnce((url: string) => { first.url = url; return new Promise<void>(resolve => { finish = resolve; }); });
    const pending = pane.navigate("https://a.test/later", true, { owner, tabId: a.id });
    pane.selectOwnedTab(other, b.id); finish();
    expect(await pending).toMatchObject({ url: "https://a.test/later" });
    expect(second.executeJavaScript).not.toHaveBeenCalled();
  });

  it("retains a failed tab, returns only authoritative Electron failures, and allows a second URL", async () => {
    const pane = fixture(); const tab = await pane.openTab(owner); const contents = native.views[0].webContents;
    const target = { owner, tabId: tab.id };
    contents.loadURL.mockRejectedValueOnce(Object.assign(new Error("net::ERR_HTTP2_PROTOCOL_ERROR"), { errno: -337, code: "ERR_HTTP2_PROTOCOL_ERROR" }));
    let failed: unknown;
    try { await pane.navigate("https://first.test/", true, target); } catch (error) { failed = error; }
    expect(failed).toBeInstanceOf(DesktopNavigationError);
    expect(failed).toMatchObject({ tabId: tab.id, requestedUrl: "https://first.test/", errno: -337, code: "ERR_HTTP2_PROTOCOL_ERROR" });
    expect(pane.state.agentDriving).toBe(false);
    expect(pane.listTabs(owner)).toHaveLength(1);
    expect(await pane.navigate("https://second.test/", true, target)).toMatchObject({ url: "https://second.test/" });
    contents.loadURL.mockRejectedValueOnce(new Error("ERR_HTTP2_PROTOCOL_ERROR"));
    await expect(pane.navigate("https://third.test/", true, target)).rejects.not.toBeInstanceOf(DesktopNavigationError);
    contents.executeJavaScript.mockRejectedValueOnce(Object.assign(new Error("snapshot failed"), { errno: -337, code: "ERR_HTTP2_PROTOCOL_ERROR" }));
    await expect(pane.navigate("https://fourth.test/", true, target)).rejects.not.toBeInstanceOf(DesktopNavigationError);
  });

  it("removes download listeners when owned tabs close and cannot retarget a closed ID", async () => {
    const pane = fixture(); const tab = await pane.openTab(owner);
    const partition = [...native.partitions.values()][0] as EventEmitter;
    expect(partition.listenerCount("will-download")).toBe(1);
    pane.closeOwnedTab(owner, tab.id);
    expect(partition.listenerCount("will-download")).toBe(0);
    expect(pane.listTabs(owner)).toEqual([]);
    await expect(pane.navigate("https://a.test/", true, { owner, tabId: tab.id })).rejects.toThrow("not owned");
  });

  it("cancels owned-tab downloads before selecting or writing a filesystem path", async () => {
    const pane = fixture(); const tab = await pane.openTab(owner);
    const partition = [...native.partitions.values()][0] as EventEmitter;
    const item = { cancel: vi.fn(), getFilename: vi.fn(() => "payload"), setSavePath: vi.fn(), once: vi.fn() };
    partition.emit("will-download", {}, item, native.views[0].webContents);
    expect(item.cancel).toHaveBeenCalledOnce();
    expect(item.getFilename).not.toHaveBeenCalled();
    expect(item.setSavePath).not.toHaveBeenCalled();
    expect(item.once).not.toHaveBeenCalled();
    expect(pane.downloads({ owner, tabId: tab.id })).toEqual([]);
    const unrelated = { ...item, cancel: vi.fn() };
    partition.emit("will-download", {}, unrelated, {});
    expect(unrelated.cancel).not.toHaveBeenCalled();
  });

  it("rejects local/custom protocols and device permissions on every owned navigation path", async () => {
    const pane = fixture(); const tab = await pane.openTab(owner);
    const contents = native.views[0].webContents;
    const target = { owner, tabId: tab.id };
    for (const url of ["file:///tmp/secret", "/tmp/secret", "agenc-media://secret", "data:text/html,secret"]) {
      await expect(pane.navigate(url, true, target)).rejects.toThrow("only HTTP(S)");
    }
    // The visible toolbar cannot turn an owned tab into a local-file capability.
    await expect(pane.navigate("file:///tmp/secret")).rejects.toThrow("only HTTP(S)");
    // Refused before any load: Core must read it as a known no-effect, not an unknown outcome.
    await expect(pane.navigate("file:///tmp/secret", true, target)).rejects.toBeInstanceOf(BrowserPreDispatchError);
    // ...and the same refusal on open_tab happens before any tab exists.
    const before = native.views.length;
    await expect(pane.openTab(owner, "file:///tmp/secret")).rejects.toBeInstanceOf(BrowserPreDispatchError);
    expect(native.views).toHaveLength(before);
    const popup = contents.setWindowOpenHandler.mock.calls[0][0];
    const calls = contents.loadURL.mock.calls.length;
    expect(popup({ url: "file:///tmp/secret" })).toEqual({ action: "deny" });
    expect(contents.loadURL.mock.calls).toHaveLength(calls);
    for (const eventName of ["will-navigate", "will-redirect", "will-frame-navigate"]) {
      const event = { url: "file:///tmp/secret", preventDefault: vi.fn() };
      contents.emit(eventName, event, event.url);
      expect(event.preventDefault).toHaveBeenCalledOnce();
    }
    const partition = [...native.partitions.values()][0];
    const request = partition.webRequest.onBeforeRequest.mock.calls[0][0];
    for (const url of ["file:///tmp/secret", "agenc-media://secret", "custom://app"]) {
      const callback = vi.fn(); request({ url }, callback); expect(callback).toHaveBeenCalledWith({ cancel: true });
    }
    const callback = vi.fn(); request({ url: "https://site.test/image" }, callback); expect(callback).toHaveBeenCalledWith({ cancel: false });
    const permission = partition.setPermissionRequestHandler.mock.calls[0][0];
    const granted = vi.fn(); permission(contents, "fileSystem", granted); expect(granted).toHaveBeenCalledWith(false);
  });

  it("registers an owned tab before its initial navigation fails", async () => {
    const pane = fixture();
    const first = await pane.openTab(owner);
    // Existing-tab failures and the initial-open path share navigate; inject at that seam.
    const navigate = vi.spyOn(pane, "navigate").mockImplementationOnce(async () => {
      expect(pane.listTabs(owner)).toHaveLength(2);
      throw new Error("unexpected renderer failure");
    });
    await expect(pane.openTab(owner, "https://failed.test/")).rejects.toThrow("unexpected renderer failure");
    const tabs = pane.listTabs(owner);
    expect(tabs).toHaveLength(2);
    expect(tabs[1]!.id).not.toBe(first.id);
    expect(navigate).toHaveBeenCalledOnce();
  });

  it("clears data for owned partitions as well as the user's default partition", async () => {
    const pane = fixture(); await pane.openTab(owner); await pane.openTab(other);
    await pane.clearBrowsingData();
    expect(native.partitions.size).toBe(3);
    for (const partition of native.partitions.values()) {
      expect(partition.clearStorageData).toHaveBeenCalledOnce(); expect(partition.clearCache).toHaveBeenCalledOnce();
    }
  });

  it("dispatches real input to the explicit tab in CSS coordinates, not the window's active contents", async () => {
    const pane = fixture(); const a = await pane.openTab(owner); await pane.openTab(other);
    const first = native.views[0].webContents; const second = native.views[1].webContents;
    first.executeJavaScript.mockResolvedValue({ x: 43.25, y: 17.75, viewportWidth: 628, viewportHeight: 728 });
    expect(await pane.click("ref_1", { owner, tabId: a.id })).toBe("clicked ref_1");
    expect(first.debugger.sendCommand.mock.calls).toEqual([
      ["Page.bringToFront", {}],
      ["Input.dispatchMouseEvent", { type: "mouseMoved", x: 43.25, y: 17.75 }],
      ["Input.dispatchMouseEvent", { type: "mousePressed", x: 43.25, y: 17.75, button: "left", buttons: 1, clickCount: 1 }],
      ["Input.dispatchMouseEvent", { type: "mouseReleased", x: 43.25, y: 17.75, button: "left", buttons: 0, clickCount: 1 }],
    ]);
    expect(first.sendInputEvent).not.toHaveBeenCalled();
    expect(second.debugger.sendCommand).not.toHaveBeenCalled();
    expect(first.debugger.detach).toHaveBeenCalledOnce();
    expect(first.executeJavaScript.mock.calls[0][0]).not.toContain(".click(");
  });

  it("inserts complete Unicode text and submits with a target-bound Enter", async () => {
    const pane = fixture(); const tab = await pane.openTab(owner); const contents = native.views[0].webContents;
    const target = { owner, tabId: tab.id };
    contents.executeJavaScript.mockResolvedValue({ x: 12, y: 20, viewportWidth: 628, viewportHeight: 728 });
    await pane.type("ref_2", "voz 🟣\n日本語", true, target);
    expect(contents.debugger.sendCommand).toHaveBeenCalledWith("Input.insertText", { text: "voz 🟣\n日本語" });
    expect(contents.debugger.sendCommand).toHaveBeenCalledWith("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", windowsVirtualKeyCode: 13, modifiers: 0, text: "\r" });
    expect(contents.debugger.sendCommand).toHaveBeenCalledWith("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", windowsVirtualKeyCode: 13, modifiers: 0 });
    expect(contents.sendInputEvent).not.toHaveBeenCalled();
    contents.debugger.sendCommand.mockClear();
    await pane.type(null, "continued", false, target);
    expect(contents.debugger.sendCommand.mock.calls).toEqual([["Page.bringToFront", {}], ["Input.insertText", { text: "continued" }]]);
  });

  it("preserves named key aliases and modifiers without emitting shortcut text", async () => {
    const pane = fixture(); const tab = await pane.openTab(owner); const contents = native.views[0].webContents;
    const target = { owner, tabId: tab.id };
    await pane.pressKey("Return", target);
    await pane.pressKey("Control+a", target);
    expect(contents.debugger.sendCommand).toHaveBeenCalledWith("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "a", windowsVirtualKeyCode: 65, modifiers: 2 });
    expect(contents.debugger.sendCommand).toHaveBeenCalledWith("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", windowsVirtualKeyCode: 13, modifiers: 0, text: "\r" });
    const count = contents.debugger.sendCommand.mock.calls.length;
    await expect(pane.pressKey("NotAKey", target)).rejects.toThrow("Unsupported browser key");
    for (const name of ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf", "prototype"]) {
      await expect(pane.pressKey(name, target)).rejects.toThrow("Unsupported browser key");
      await expect(pane.pressKey(`${name}+a`, target)).rejects.toThrow("Unsupported browser key modifier");
    }
    expect(contents.debugger.sendCommand.mock.calls).toHaveLength(count);
  });

  it("serializes screenshots with input and does not detach an externally attached debugger", async () => {
    const pane = fixture(); const tab = await pane.openTab(owner); const contents = native.views[0].webContents;
    const target = { owner, tabId: tab.id };
    contents.executeJavaScript.mockResolvedValue({ x: 12, y: 20, viewportWidth: 628, viewportHeight: 728 });
    let release!: () => void;
    contents.debugger.sendCommand.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    const click = pane.click("ref_1", target);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    const capture = pane.screenshot(undefined, target);
    expect(contents.debugger.sendCommand).not.toHaveBeenCalledWith("Page.captureScreenshot", expect.anything());
    release();
    await expect(click).resolves.toBe("clicked ref_1");
    await expect(capture).resolves.toBe("png");
    expect(contents.debugger.sendCommand.mock.calls.at(-1)[0]).toBe("Page.captureScreenshot");
    expect(contents.debugger.detach).toHaveBeenCalledTimes(2);
    contents.debuggerAttached = true; contents.debugger.detach.mockClear();
    await pane.type(null, "text", false, target);
    expect(contents.debugger.detach).not.toHaveBeenCalled();
  });

  it("shows an inactive tab for the capture only and puts the user's tab back", async () => {
    // Inactive tabs wait at zero size with no surface. Capturing one waited for a
    // frame, then failed with "Current display surface not available for capture".
    const pane = fixture(); const a = await pane.openTab(owner); const b = await pane.openTab(other);
    const first = native.views[0]; const second = native.views[1];
    expect(first.bounds).toMatchObject({ width: 0, height: 0 });
    let widthAtCapture = 0;
    first.webContents.debugger.sendCommand.mockImplementation(async (command: string) => {
      if (command === "Page.captureScreenshot") widthAtCapture = first.bounds.width;
      return { data: "png" };
    });
    await expect(pane.screenshot(undefined, { owner, tabId: a.id })).resolves.toBe("png");
    expect(widthAtCapture).toBeGreaterThan(0);
    expect(pane.state.activeTabId).toBe(b.id);
    expect(first.bounds).toMatchObject({ width: 0, height: 0 });
    expect(second.bounds.width).toBeGreaterThan(0);
  });

  it("opens a closed panel for the capture and closes it again", async () => {
    const pane = fixture(); const a = await pane.openTab(owner); const view = native.views[0];
    pane.setVisible(false);
    expect(view.bounds).toMatchObject({ width: 0, height: 0 });
    let widthAtCapture = 0;
    view.webContents.debugger.sendCommand.mockImplementation(async (command: string) => {
      if (command === "Page.captureScreenshot") widthAtCapture = view.bounds.width;
      return { data: "png" };
    });
    await expect(pane.screenshot(undefined, { owner, tabId: a.id })).resolves.toBe("png");
    expect(widthAtCapture).toBeGreaterThan(0);
    expect(pane.state.visible).toBe(false);
  });

  it("refuses a covered panel at once instead of waiting on a missing surface", async () => {
    const pane = fixture(); const a = await pane.openTab(owner);
    pane.setSuspended(true);
    await expect(pane.screenshot(undefined, { owner, tabId: a.id })).rejects.toThrow(/covered by an app dialog/);
    expect(native.views[0].webContents.debugger.sendCommand)
      .not.toHaveBeenCalledWith("Page.captureScreenshot", expect.anything());
  });

  it("never switches away from a tab the user is drawing on", async () => {
    const pane = fixture(); const a = await pane.openTab(owner);
    pane.newTab(); pane.setAnnotating(true);
    const userTab = pane.state.activeTabId;
    await expect(pane.screenshot(undefined, { owner, tabId: a.id })).rejects.toThrow(/annotating or inspecting another browser tab/);
    expect(pane.state).toMatchObject({ activeTabId: userTab, annotating: true });
    expect(native.views[0].webContents.debugger.sendCommand)
      .not.toHaveBeenCalledWith("Page.captureScreenshot", expect.anything());
  });

  it("keeps a selection or an opened panel requested while the capture was in flight", async () => {
    const pane = fixture(); const a = await pane.openTab(owner); const b = await pane.openTab(other);
    const first = native.views[0].webContents;
    let release!: () => void;
    first.debugger.sendCommand.mockImplementation((command: string) => command === "Page.captureScreenshot"
      ? new Promise(resolve => { release = () => resolve({ data: "png" }); }) : Promise.resolve({}));
    const capture = pane.screenshot(undefined, { owner, tabId: a.id });
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    pane.selectTab(a.id);
    release();
    await expect(capture).resolves.toBe("png");
    expect(pane.state.activeTabId).toBe(a.id);

    pane.selectTab(b.id); pane.setVisible(false);
    release = undefined as unknown as () => void;
    const second = pane.screenshot(undefined, { owner, tabId: a.id });
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    pane.selectOwnedTab(other, b.id);
    release();
    await expect(second).resolves.toBe("png");
    expect(pane.state).toMatchObject({ activeTabId: b.id, visible: true });
  });

  it("restores the view after a failed capture and runs overlapping screenshots one at a time", async () => {
    const pane = fixture(); const a = await pane.openTab(owner); const b = await pane.openTab(other);
    const first = native.views[0].webContents; const second = native.views[1].webContents;
    first.debugger.sendCommand.mockRejectedValue(new Error("timed out"));
    (first as any).capturePage = vi.fn(async () => { throw new Error("no surface"); });
    await expect(pane.screenshot(undefined, { owner, tabId: a.id })).rejects.toThrow(/timed out/);
    expect(pane.state.activeTabId).toBe(b.id);

    first.debugger.sendCommand.mockReset();
    let release!: () => void;
    first.debugger.sendCommand.mockImplementation((command: string) => command === "Page.captureScreenshot"
      ? new Promise(resolve => { release = () => resolve({ data: "a" }); }) : Promise.resolve({}));
    second.debugger.sendCommand.mockImplementation(async () => ({ data: "b" }));
    const one = pane.screenshot(undefined, { owner, tabId: a.id });
    const two = pane.screenshot(undefined, { owner: other, tabId: b.id });
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    expect(second.debugger.sendCommand).not.toHaveBeenCalledWith("Page.captureScreenshot", expect.anything());
    release();
    await expect(one).resolves.toBe("a");
    await expect(two).resolves.toBe("b");
    expect(pane.state.activeTabId).toBe(b.id);
  });

  it("lets a cancelled screenshot release the queue while its fallback hangs", async () => {
    const pane = fixture(); const a = await pane.openTab(owner); const b = await pane.openTab(other);
    const first = native.views[0].webContents; const second = native.views[1].webContents;
    first.debugger.sendCommand.mockRejectedValue(new Error("timed out"));
    (first as any).capturePage = vi.fn(() => new Promise(() => {}));
    second.debugger.sendCommand.mockImplementation(async () => ({ data: "b" }));
    const controller = new AbortController();
    const stuck = pane.screenshot(undefined, { owner, tabId: a.id, signal: controller.signal });
    await vi.waitFor(() => expect((first as any).capturePage).toHaveBeenCalled());
    const next = pane.screenshot(undefined, { owner: other, tabId: b.id });
    controller.abort();
    await expect(stuck).rejects.toThrow();
    await expect(next).resolves.toBe("b");
    expect(pane.state.activeTabId).toBe(b.id);
  });

  it("bounds a fallback capture that never answers", async () => {
    vi.useFakeTimers();
    try {
      const pane = fixture(); const a = await pane.openTab(owner); const contents = native.views[0].webContents;
      contents.debugger.sendCommand.mockRejectedValue(new Error("timed out"));
      (contents as any).capturePage = vi.fn(() => new Promise(() => {}));
      const capture = pane.screenshot(undefined, { owner, tabId: a.id });
      const settled = expect(capture).rejects.toThrow("Capturing the page failed (timed out), and so did the fallback capture (timed out).");
      await vi.advanceTimersByTimeAsync(8_000);
      await settled;
    } finally {
      vi.useRealTimers();
    }
  });

  it("names both causes when the capture and its fallback fail", async () => {
    const pane = fixture(); const a = await pane.openTab(owner); const contents = native.views[0].webContents;
    contents.debugger.sendCommand.mockRejectedValue(new Error("timed out"));
    (contents as any).capturePage = vi.fn(async () => { throw new Error("Current display surface not available for capture"); });
    await expect(pane.screenshot(undefined, { owner, tabId: a.id }))
      .rejects.toThrow("Capturing the page failed (timed out), and so did the fallback capture (Current display surface not available for capture).");
    (contents as any).capturePage = vi.fn(async () => ({ isEmpty: () => true }));
    await expect(pane.screenshot(undefined, { owner, tabId: a.id }))
      .rejects.toThrow("Capturing the page failed (timed out), and the fallback capture was empty.");
  });

  it("surfaces input transport failures without replay or a fake click fallback", async () => {
    const pane = fixture(); const tab = await pane.openTab(owner); const contents = native.views[0].webContents;
    contents.executeJavaScript.mockResolvedValue({ x: 12, y: 20, viewportWidth: 628, viewportHeight: 728 });
    contents.debugger.sendCommand.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("target closed"));
    await expect(pane.click("ref_1", { owner, tabId: tab.id })).rejects.toThrow("target closed");
    expect(contents.debugger.sendCommand).toHaveBeenCalledTimes(2);
    expect(contents.sendInputEvent).not.toHaveBeenCalled();
    expect(contents.executeJavaScript).toHaveBeenCalledTimes(2);
    expect(contents.debugger.detach).toHaveBeenCalledOnce();
    expect(pane.state.agentDriving).toBe(false);
  });

  it("does not create a tab or queue browser input after cancellation", async () => {
    const pane = fixture(); const abort = new AbortController(); abort.abort();
    await expect(pane.openTab(owner, "https://test.invalid", abort.signal)).rejects.toThrow("cancelled");
    expect(native.views).toHaveLength(0);
    const tab = await pane.openTab(owner); const contents = native.views[0].webContents;
    await expect(pane.pressKey("Enter", { owner, tabId: tab.id, signal: abort.signal })).rejects.toThrow("cancelled");
    expect(contents.debugger.sendCommand).not.toHaveBeenCalled();
  });

  it("rejects cancelled input waiting behind another tab transaction before bringing it forward", async () => {
    const pane = fixture(); const tab = await pane.openTab(owner); const contents = native.views[0].webContents;
    const target = { owner, tabId: tab.id }; const abort = new AbortController();
    let release!: () => void;
    contents.debugger.sendCommand.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    const first = pane.type(null, "first", false, target);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    const queued = pane.type(null, "forbidden", false, { ...target, signal: abort.signal });
    const rejected = expect(queued).rejects.toThrow("cancelled"); abort.abort(); release();
    await first; await rejected;
    expect(contents.debugger.sendCommand.mock.calls).toEqual([["Page.bringToFront", {}], ["Input.insertText", { text: "first" }]]);
  });

  it("releases a pressed mouse after cancellation without typing or submitting afterward", async () => {
    const pane = fixture(); const tab = await pane.openTab(owner); const contents = native.views[0].webContents;
    const abort = new AbortController();
    contents.executeJavaScript.mockResolvedValue({ x: 12, y: 20, viewportWidth: 628, viewportHeight: 728 });
    contents.debugger.sendCommand.mockImplementation(async (command: string, params: { type?: string }) => {
      if (command === "Input.dispatchMouseEvent" && params.type === "mousePressed") abort.abort();
      return {};
    });
    await expect(pane.type("ref_1", "forbidden", true, { owner, tabId: tab.id, signal: abort.signal })).rejects.toThrow("cancelled");
    expect(contents.debugger.sendCommand).toHaveBeenCalledWith("Input.dispatchMouseEvent", expect.objectContaining({ type: "mouseReleased" }));
    expect(contents.debugger.sendCommand).not.toHaveBeenCalledWith("Input.insertText", expect.anything());
    expect(contents.debugger.sendCommand).not.toHaveBeenCalledWith("Input.dispatchKeyEvent", expect.anything());
  });

  it("does not click after cancellation while geometry is still being read", async () => {
    const pane = fixture(); const tab = await pane.openTab(owner); const contents = native.views[0].webContents;
    const abort = new AbortController(); let release!: (point: unknown) => void;
    contents.executeJavaScript.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const clicked = pane.click("ref_1", { owner, tabId: tab.id, signal: abort.signal });
    const rejected = expect(clicked).rejects.toThrow("cancelled");
    await vi.waitFor(() => expect(release).toBeTypeOf("function")); abort.abort();
    release({ x: 12, y: 20, viewportWidth: 628, viewportHeight: 728 }); await rejected;
    expect(contents.debugger.sendCommand.mock.calls).toEqual([["Page.bringToFront", {}]]);
    expect(pane.state.agentDriving).toBe(false);
  });
});

describe("user overlay authority", () => {
  const pick = { selector: "button", text: "Apply", html: "<button>Apply</button>", role: "button", name: "Apply", width: 50, height: 25, url: "https://user.test" };
  const annotation = { region: null, scrollX: 0, scrollY: 0 };
  function prefix(contents: any): string {
    const injection = contents.executeJavaScriptInIsolatedWorld.mock.calls.findLast((call: any[]) => call[1][0].code.includes("__agenc_overlay__"));
    expect(injection[0]).toBe(1002);
    return injection[1][0].code.match(/__agenc_overlay__[a-f0-9-]+:/)[0];
  }
  function emit(contents: any, message: string) { contents.emit("console-message", {}, 1, message, 1, "page.js"); }

  it("ignores reserved messages from owned tabs even when a user overlay is armed", async () => {
    const context = vi.fn(); const image = vi.fn(); const pane = fixture(context, image);
    const owned = await pane.openTab(owner); const agent = native.views[0].webContents;
    pane.newTab(); pane.setAnnotating(true); const user = native.views[1].webContents;
    const token = prefix(user);
    for (const message of ["__agenc_annotate__" + JSON.stringify(annotation), "__agenc_pick__" + JSON.stringify(pick), "__agenc_annotate_closed__",
      token + "annotate:" + JSON.stringify(annotation), token + "closed:null", token + "pick:" + JSON.stringify(pick)]) emit(agent, message);
    await Promise.resolve();
    expect(pane.annotating).toBe(true); expect(context).not.toHaveBeenCalled(); expect(image).not.toHaveBeenCalled();
    expect(agent.debugger.sendCommand).not.toHaveBeenCalled(); expect(user.debugger.sendCommand).not.toHaveBeenCalled();
    expect(files.mkdir).not.toHaveBeenCalled(); expect(files.writeFile).not.toHaveBeenCalled();
    pane.selectOwnedTab(owner, owned.id); pane.setAnnotating(true); pane.setInspecting(true);
    expect(pane.annotating).toBe(false); expect(pane.inspecting).toBe(false);
    expect(agent.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
  });

  it("requires an armed isolated-world nonce, current user tab and matching mode", async () => {
    const context = vi.fn(); const image = vi.fn(); const pane = fixture(context, image);
    const firstId = pane.newTab(); pane.setVisible(true); const first = native.views[0].webContents;
    emit(first, "__agenc_pick__" + JSON.stringify(pick)); emit(first, "__agenc_annotate__" + JSON.stringify(annotation));
    pane.setInspecting(true); const firstToken = prefix(first);
    const script = first.executeJavaScriptInIsolatedWorld.mock.calls.at(-1)[1][0].code;
    expect(script).toContain("event.isTrusted"); expect(first.executeJavaScript).not.toHaveBeenCalled();
    emit(first, "__agenc_overlay__wrong:pick:" + JSON.stringify(pick));
    emit(first, firstToken + "annotate:" + JSON.stringify(annotation));
    const secondId = pane.newTab(); const second = native.views[1].webContents; pane.setInspecting(true); const secondToken = prefix(second);
    emit(first, firstToken + "pick:" + JSON.stringify(pick)); emit(first, secondToken + "pick:" + JSON.stringify(pick));
    expect(context).not.toHaveBeenCalled(); expect(files.writeFile).not.toHaveBeenCalled();
    emit(second, secondToken + "pick:" + JSON.stringify(pick));
    expect(context).toHaveBeenCalledOnce(); expect(context.mock.calls[0][0]).toContain("Apply"); expect(pane.inspecting).toBe(false);
    emit(second, secondToken + "pick:" + JSON.stringify(pick)); expect(context).toHaveBeenCalledOnce();
    pane.selectTab(firstId); pane.setInspecting(true); const renewed = prefix(first);
    expect(renewed).not.toBe(firstToken); pane.selectTab(secondId);
    emit(first, renewed + "pick:" + JSON.stringify(pick)); expect(context).toHaveBeenCalledOnce();
  });

  it("captures only a valid active user annotation and refuses malformed payloads", async () => {
    const image = vi.fn(); const pane = fixture(vi.fn(), image); pane.newTab(); pane.setVisible(true);
    pane.setAnnotating(true); const contents = native.views[0].webContents; const token = prefix(contents);
    expect(contents.executeJavaScriptInIsolatedWorld.mock.calls.at(-1)[1][0].code).toContain("if (!e.isTrusted) return");
    emit(contents, token + "annotate:{}"); emit(contents, token + "annotate:not-json");
    emit(contents, token + "annotate:" + JSON.stringify({ ...annotation, region: { x1: 10, x2: 0, y1: 0, y2: 10 } }));
    await Promise.resolve(); expect(files.writeFile).not.toHaveBeenCalled();
    emit(contents, token + "annotate:" + JSON.stringify(annotation));
    await vi.waitFor(() => expect(image).toHaveBeenCalledOnce());
    expect(contents.debugger.sendCommand).toHaveBeenCalledWith("Page.captureScreenshot", expect.anything());
    expect(files.writeFile).toHaveBeenCalledOnce();
    emit(contents, token + "closed:null"); expect(pane.annotating).toBe(false);
    emit(contents, token + "annotate:" + JSON.stringify(annotation));
    await Promise.resolve(); expect(files.writeFile).toHaveBeenCalledOnce();
  });

  it("does not capture or inject another tab when the user switches during the overlay await", async () => {
    const image = vi.fn(); const pane = fixture(vi.fn(), image); pane.newTab(); pane.setVisible(true);
    pane.setAnnotating(true); const first = native.views[0].webContents; const token = prefix(first);
    let release!: () => void;
    first.executeJavaScriptInIsolatedWorld.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    emit(first, token + "annotate:" + JSON.stringify(annotation));
    pane.newTab(); const second = native.views[1].webContents; release();
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(first.debugger.sendCommand).not.toHaveBeenCalled(); expect(second.debugger.sendCommand).not.toHaveBeenCalled();
    expect(files.writeFile).not.toHaveBeenCalled(); expect(image).not.toHaveBeenCalled();
  });
});

describe("entry refusals versus effects already made", () => {
  it("acknowledges a completed load even when its tab closes before the snapshot", async () => {
    const pane = fixture(); const tab = await pane.openTab(owner); const contents = native.views[0].webContents;
    contents.loadURL.mockImplementationOnce(async (url: string) => {
      contents.url = url; pane.closeOwnedTab(owner, tab.id);
      contents.executeJavaScript.mockImplementation(async () => { throw new Error("Object has been destroyed"); });
    });
    let failure: unknown = null;
    try { await pane.navigate("https://a.test/", true, { owner, tabId: tab.id }); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(BrowserCompletedActionError);
    expect(failure).not.toBeInstanceOf(BrowserPreDispatchError);
  });

  it("acknowledges a created tab when its nested navigation is refused", async () => {
    const abort = new AbortController();
    const pane = new BrowserPane({ platform: "linux" });
    // A state callback that cancels the moment the pane becomes visible: the tab is already created
    // and its blank page loading, so the nested navigation's refusal must not certify a no-effect.
    pane.attach({ id: 1, isDestroyed: () => false, contentView: { children: [], addChildView: vi.fn(), removeChildView: vi.fn() }, getContentSize: () => [1280, 800] } as unknown as BrowserWindow,
      vi.fn((state: { visible: boolean }) => { if (state.visible) abort.abort(); }), vi.fn(), vi.fn());
    let failure: unknown = null;
    try { await pane.openTab(owner, "https://a.test/", abort.signal); } catch (error) { failure = error; }
    expect(native.views).toHaveLength(1);
    expect(failure).toBeInstanceOf(BrowserCompletedActionError);
    expect(failure).not.toBeInstanceOf(BrowserPreDispatchError);
  });

  it("rejects a malformed URL before creating a tab", async () => {
    const pane = fixture();
    await expect(pane.openTab(owner, "\uD800")).rejects.toBeInstanceOf(BrowserPreDispatchError);
    expect(native.views).toHaveLength(0);
  });

  it("acknowledges completed layout scripts without claiming a click", async () => {
    const pane = fixture(); const tab = await pane.openTab(owner); const contents = native.views[0].webContents;
    let calls = 0;
    contents.executeJavaScript.mockImplementation(async () => ({ x: 1, y: 1, viewportWidth: 628 + (calls++ % 2), viewportHeight: 728 }));
    let failure: unknown = null;
    try { await pane.click("ref_1", { owner, tabId: tab.id }); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(BrowserCompletedActionError);
    expect(failure).not.toBeInstanceOf(BrowserPreDispatchError);
    expect((failure as Error).message).toContain("still changing");
  }, 20_000);

  it("refuses a foreign tab and a cancelled request at entry as known no-effects, before any input", async () => {
    const pane = fixture(); const tab = await pane.openTab(owner); const contents = native.views[0].webContents;
    await expect(pane.click("ref_1", { owner: other, tabId: tab.id })).rejects.toBeInstanceOf(BrowserPreDispatchError);
    const abort = new AbortController(); abort.abort();
    await expect(pane.pressKey("Enter", { owner, tabId: tab.id, signal: abort.signal })).rejects.toBeInstanceOf(BrowserPreDispatchError);
    expect(() => pane.selectOwnedTab(other, tab.id)).toThrow(BrowserPreDispatchError);
    expect(() => pane.closeOwnedTab(other, tab.id)).toThrow(BrowserPreDispatchError);
    expect(contents.debugger.sendCommand).not.toHaveBeenCalled();
  });
});

describe("pages in user tabs", () => {
  async function userTab(pane: BrowserPane, url = "https://site.test/page") {
    const id = pane.newTab(); pane.setVisible(true);
    const contents = native.views.at(-1).webContents;
    // Typed into the address bar.
    await pane.navigate(url, false, undefined, "any");
    return { id, contents };
  }
  const userPartition = () => [...native.partitions.values()][0];
  /** What Chromium does when a page asks to hand a link to the OS: an openExternal permission request. */
  function ask(contents: unknown, externalURL: string, requestingUrl = "https://site.test/page", isMainFrame = true) {
    const callback = vi.fn();
    userPartition().setPermissionRequestHandler.mock.calls.at(-1)[0](contents, "openExternal", callback, { externalURL, requestingUrl, isMainFrame });
    return callback;
  }
  /** A click in the page: real input, the only thing that lets a page ask about another app. */
  const click = (contents: EventEmitter) => contents.emit("input-event", {}, { type: "mouseDown" });
  const openButton = (options: { buttons: string[] }) => options.buttons.indexOf("Open");
  const settle = () => new Promise(resolve => setTimeout(resolve, 10));

  it("allows fullscreen and denies clipboard, media and unknown permissions in both callbacks", async () => {
    const { contents } = await userTab(fixture());
    const partition = userPartition();
    for (const permission of ["fullscreen", "clipboard-read", "media", "future-permission"]) {
      const callback = vi.fn();
      partition.setPermissionRequestHandler.mock.calls.at(-1)[0](contents, permission, callback, {});
      expect(callback).toHaveBeenCalledWith(permission === "fullscreen");
      expect(partition.setPermissionCheckHandler.mock.calls.at(-1)[0](contents, permission, "", {})).toBe(permission === "fullscreen");
    }
  });

  it("asks before a page hands a link to another app, naming the page, the scheme and the app", async () => {
    const pane = fixture(); const { contents } = await userTab(pane);
    native.apps.set("mailto:", "Mail.app");
    let answer!: (result: { response: number }) => void;
    native.dialog.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    click(contents);
    const first = ask(contents, "mailto:person@site.test");
    // Nothing is granted before the user answers.
    expect(first).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(native.dialog).toHaveBeenCalledOnce());
    const [parent, options] = native.dialog.mock.calls[0];
    expect(parent).toMatchObject({ id: 1 });
    expect(options.message).toBe("Open Mail?");
    expect(options.detail).toContain("site.test");
    expect(options.detail).toContain("mailto:");
    expect(options.buttons[options.cancelId]).toBe("Cancel");
    expect(options.defaultId).toBe(options.cancelId);
    answer({ response: options.cancelId });
    await vi.waitFor(() => expect(first).toHaveBeenCalledWith(false));
    // The question used up the click: asking again without another one is refused, so a page cannot loop it.
    const looped = ask(contents, "mailto:person@site.test");
    await vi.waitFor(() => expect(looped).toHaveBeenCalledWith(false));
    expect(native.dialog).toHaveBeenCalledOnce();
    // After another click it asks again, and only Open grants the request. Each request is its own decision.
    click(contents);
    native.dialog.mockResolvedValue({ response: openButton(options) });
    const second = ask(contents, "mailto:person@site.test");
    await vi.waitFor(() => expect(second).toHaveBeenCalledWith(true));
    expect(native.dialog).toHaveBeenCalledTimes(2);
    expect(first).toHaveBeenCalledOnce(); expect(second).toHaveBeenCalledOnce();
  });

  it("never lets a page ask on its own: only a click or key press in that tab, in the last five seconds, allows a question", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const pane = fixture(); const { id, contents } = await userTab(pane);
    native.apps.set("mailto:", "Mail.app");
    native.dialog.mockImplementation(async (_window: unknown, options: { cancelId: number }) => ({ response: options.cancelId }));
    // A request made as the page loads, with no input in it, right after the user typed its address.
    const onLoad = ask(contents, "mailto:someone@site.test");
    await vi.waitFor(() => expect(onLoad).toHaveBeenCalledWith(false));
    // Moving the mouse or scrolling is not a click, and a click in another tab is not a click in this one.
    contents.emit("input-event", {}, { type: "mouseMove" }); contents.emit("input-event", {}, { type: "mouseWheel" });
    const moved = ask(contents, "mailto:someone@site.test");
    await vi.waitFor(() => expect(moved).toHaveBeenCalledWith(false));
    pane.newTab(); click(native.views.at(-1).webContents); pane.selectTab(id);
    const elsewhere = ask(contents, "mailto:someone@site.test");
    await vi.waitFor(() => expect(elsewhere).toHaveBeenCalledWith(false));
    // A click more than five seconds before the request no longer counts.
    click(contents);
    vi.setSystemTime(Date.now() + 5_001);
    const stale = ask(contents, "mailto:someone@site.test");
    await vi.waitFor(() => expect(stale).toHaveBeenCalledWith(false));
    expect(native.dialog).not.toHaveBeenCalled();
    // A key press just before the request does.
    contents.emit("input-event", {}, { type: "keyDown" });
    const pressed = ask(contents, "mailto:someone@site.test");
    await vi.waitFor(() => expect(pressed).toHaveBeenCalledWith(false));
    expect(native.dialog).toHaveBeenCalledOnce();
  });

  it("refuses without asking when nothing can open the link, the link stays in the app, or the user cannot see the page", async () => {
    const pane = fixture(); const { id, contents } = await userTab(pane);
    native.apps.set("mailto:", "Mail.app").set("file:", "Finder.app").set("https:", "Safari.app").set("blob:", "Safari.app");
    native.dialog.mockResolvedValue({ response: 1 });
    // No app for the scheme, a local file, the app's own scheme, and links a tab loads itself.
    for (const url of ["unknownscheme://x", "file:///etc/hosts", "agenc-media:///Users/me/secret.png", "https://site.test/other", "blob:https://site.test/0f1e", "not a url"]) {
      click(contents);
      const callback = ask(contents, url);
      await vi.waitFor(() => expect(callback, url).toHaveBeenCalledWith(false));
    }
    // A background tab or a hidden panel never raises a dialog over the user's work.
    pane.newTab();
    click(contents);
    const background = ask(contents, "mailto:someone@site.test");
    await vi.waitFor(() => expect(background).toHaveBeenCalledWith(false));
    pane.selectTab(id); pane.setVisible(false);
    click(contents);
    const hidden = ask(contents, "mailto:someone@site.test");
    await vi.waitFor(() => expect(hidden).toHaveBeenCalledWith(false));
    expect(native.dialog).not.toHaveBeenCalled();
    // One dialog at a time: a second request while one is open is refused at once.
    pane.setVisible(true);
    native.dialog.mockImplementation(() => new Promise(() => {}));
    click(contents);
    const open = ask(contents, "mailto:someone@site.test");
    await vi.waitFor(() => expect(native.dialog).toHaveBeenCalledOnce());
    click(contents);
    const stacked = ask(contents, "mailto:someone@site.test");
    await vi.waitFor(() => expect(stacked).toHaveBeenCalledWith(false));
    expect(open).not.toHaveBeenCalled(); expect(native.dialog).toHaveBeenCalledOnce();
    // A permission check cannot ask the user, so it never grants.
    expect(userPartition().setPermissionCheckHandler.mock.calls.at(-1)[0](contents, "openExternal", "https://site.test", {})).toBe(false);
    // Agent-owned tabs never hand links to the OS.
    await pane.openTab(owner, "https://a.test/");
    const agentRequest = [...native.partitions.values()][1].setPermissionRequestHandler.mock.calls.at(-1)[0];
    const agent = vi.fn(); agentRequest(native.views.at(-1).webContents, "openExternal", agent, { externalURL: "mailto:someone@site.test", requestingUrl: "https://a.test/", isMainFrame: true });
    expect(agent).toHaveBeenCalledWith(false);
    expect(native.dialog).toHaveBeenCalledOnce();
  });

  it("asks only for the page on screen: a request or popup that may come from another site's frame is refused, and the whole link is shown", async () => {
    const pane = fixture(); const { contents } = await userTab(pane);
    native.apps.set("mailto:", "Mail.app");
    native.dialog.mockImplementation(async (_window: unknown, options: { cancelId: number }) => ({ response: options.cancelId }));
    const popup = contents.setWindowOpenHandler.mock.calls[0][0];
    // A frame from another site is on the page, and window.open does not say which frame called it.
    contents.frames = [{ url: "https://ads.test/frame", origin: "https://ads.test" }];
    click(contents);
    expect(popup({ url: "mailto:someone@site.test" })).toEqual({ action: "deny" });
    // That frame asking for itself is refused as well, rather than shown as the page.
    click(contents);
    const fromFrame = ask(contents, "mailto:someone@site.test", "https://ads.test/frame", false);
    await vi.waitFor(() => expect(fromFrame).toHaveBeenCalledWith(false));
    await settle();
    expect(native.dialog).not.toHaveBeenCalled();
    // With only the page's own site in its frames (an about:blank frame reports its parent's origin), the page asked.
    contents.frames = [{ url: "", origin: "https://site.test" }, { url: "https://site.test/embed", origin: "https://site.test" }];
    const link = `mailto:someone@site.test?body=${"a".repeat(300)}`;
    click(contents); popup({ url: link });
    await vi.waitFor(() => expect(native.dialog).toHaveBeenCalledOnce());
    const options = native.dialog.mock.calls[0][1];
    expect(options.detail).toContain("site.test wants to open a mailto: link in Mail.");
    // The whole link, on lines short enough for any dialog.
    expect(options.detail.replace(/\n/g, "")).toContain(link);
    expect(Math.max(...options.detail.split("\n").map((line: string) => line.length))).toBeLessThanOrEqual(80);
    // A frame of the page's own site may ask, and is named as the page.
    click(contents);
    const sameSite = ask(contents, "mailto:someone@site.test", "https://site.test/embed", false);
    await vi.waitFor(() => expect(sameSite).toHaveBeenCalledWith(false));
    expect(native.dialog).toHaveBeenCalledTimes(2);
    expect(native.dialog.mock.calls[1][1].detail).toContain("site.test wants to open a mailto: link in Mail.");
    // A link too long to show in full is refused without a question.
    click(contents); popup({ url: `mailto:someone@site.test?body=${"b".repeat(2000)}` });
    click(contents);
    const long = ask(contents, `mailto:someone@site.test?body=${"c".repeat(2000)}`);
    await vi.waitFor(() => expect(long).toHaveBeenCalledWith(false));
    await settle();
    expect(native.dialog).toHaveBeenCalledTimes(2);
  });

  it("loads only web pages from window.open, never a local file, an internal page or a data URL", async () => {
    const pane = fixture(); const { contents } = await userTab(pane);
    const popup = contents.setWindowOpenHandler.mock.calls[0][0];
    contents.loadURL.mockClear();
    for (const url of ["file:///etc/hosts", "data:text/html,<script>alert(1)</script>", "data:image/png;base64,iVBORw0KGgo=", "about:blank",
      "agenc-media:///Users/me/secret.png", "chrome://version", "devtools://devtools/bundled/inspector.html", "view-source:https://site.test/",
      "filesystem:https://site.test/temporary/x", "blob:null/0f1e", "blob:https://other.test/0f1e", "javascript:alert(1)", "not a url"]) {
      expect(popup({ url }), url).toEqual({ action: "deny" });
    }
    expect(contents.loadURL).not.toHaveBeenCalled();
    // A blob the page made itself is its own content; web pages still open in the same tab.
    popup({ url: "blob:https://site.test/0f1e" });
    expect(contents.loadURL).toHaveBeenLastCalledWith("blob:https://site.test/0f1e");
    popup({ url: "https://docs.test/a" });
    expect(contents.loadURL).toHaveBeenLastCalledWith("https://docs.test/a");
    // A site the user blocked stays blocked when a page opens it, in user and agent tabs alike.
    pane.setSiteBlocked("https://blocked.test", true);
    popup({ url: "https://blocked.test/x" });
    expect(contents.loadURL).not.toHaveBeenCalledWith("https://blocked.test/x");
    await pane.openTab(owner, "https://a.test/");
    const agent = native.views.at(-1).webContents; const agentPopup = agent.setWindowOpenHandler.mock.calls[0][0];
    agent.loadURL.mockClear();
    expect(agentPopup({ url: "https://blocked.test/x" })).toEqual({ action: "deny" });
    expect(agentPopup({ url: "https://b.test/" })).toEqual({ action: "deny" });
    expect(agent.loadURL.mock.calls).toEqual([["https://b.test/"]]);
    expect(native.dialog).not.toHaveBeenCalled(); expect(native.openExternal).not.toHaveBeenCalled();
  });

  it("sends window.open toward another app through the same question, and opens it only on Open", async () => {
    const pane = fixture(); const { contents } = await userTab(pane);
    const popup = contents.setWindowOpenHandler.mock.calls[0][0];
    native.apps.set("mailto:", "Mail.app");
    native.openExternal.mockResolvedValue(undefined);
    native.dialog.mockImplementation(async (_window: unknown, options: { cancelId: number }) => ({ response: options.cancelId }));
    contents.loadURL.mockClear();
    click(contents);
    expect(popup({ url: "mailto:someone@site.test" })).toEqual({ action: "deny" });
    await vi.waitFor(() => expect(native.dialog).toHaveBeenCalledOnce());
    const options = native.dialog.mock.calls[0][1];
    expect(options.message).toBe("Open Mail?");
    expect(options.detail).toContain("mailto:");
    await settle();
    expect(native.openExternal).not.toHaveBeenCalled();
    click(contents);
    native.dialog.mockImplementation(async (_window: unknown, next: { buttons: string[] }) => ({ response: openButton(next) }));
    popup({ url: "mailto:someone@site.test" });
    await vi.waitFor(() => expect(native.openExternal).toHaveBeenCalledWith("mailto:someone@site.test"));
    expect(native.openExternal).toHaveBeenCalledOnce();
    expect(contents.loadURL).not.toHaveBeenCalled();
  });

  it("keeps page navigation on web pages, the blank page and the page's own blobs", async () => {
    const pane = fixture(); const { contents } = await userTab(pane);
    const navigates = (url: string, initiator: string | null = "https://site.test/page") => {
      const event = { url, initiator: initiator === null ? null : { url: initiator }, preventDefault: vi.fn() };
      contents.emit("will-navigate", event, url);
      return event.preventDefault.mock.calls.length === 0;
    };
    for (const url of ["file:///etc/hosts", "agenc-media:///Users/me/secret.png", "chrome://version", "devtools://devtools/bundled/inspector.html",
      "view-source:https://site.test/", "data:text/html,<b>x</b>", "data:image/png;base64,iVBORw0KGgo=", "filesystem:https://site.test/temporary/x",
      "blob:https://other.test/0f1e", "about:version", "about:srcdoc"]) {
      expect(navigates(url), url).toBe(false);
    }
    expect(navigates("https://docs.test/")).toBe(true);
    expect(navigates("about:blank")).toBe(true);
    expect(navigates("blob:https://site.test/0f1e")).toBe(true);
    // A link to another app is not loaded in the tab; it goes on to the openExternal question.
    expect(navigates("mailto:someone@site.test")).toBe(true);
    // A page never reaches a local file, not even a local page linking to its neighbour.
    expect(navigates("file:///tmp/report/details.html", "file:///tmp/report/index.html")).toBe(false);
    expect(navigates("file:///etc/hosts", null)).toBe(false);
    // The address bar still loads local files.
    contents.loadURL.mockClear();
    await pane.navigate("/tmp/report/index.html", false, undefined, "any");
    expect(contents.loadURL).toHaveBeenCalledWith("file:///tmp/report/index.html");
  });

  it("keeps the frames and the server redirects of a user tab on the web", async () => {
    const pane = fixture(); const { contents } = await userTab(pane);
    const frameGoes = (url: string, initiator: string | null = "https://site.test/page") => {
      const event = { url, isMainFrame: false, initiator: initiator === null ? null : { url: initiator }, preventDefault: vi.fn() };
      contents.emit("will-frame-navigate", event);
      return event.preventDefault.mock.calls.length === 0;
    };
    for (const url of ["data:text/html,<b>x</b>", "file:///etc/hosts", "agenc-media:///Users/me/a.png", "chrome://version", "view-source:https://site.test/",
      "filesystem:https://site.test/temporary/x", "blob:https://other.test/0f1e", "about:version"]) {
      expect(frameGoes(url), url).toBe(false);
    }
    expect(frameGoes("file:///tmp/report/part.html", "file:///tmp/report/index.html")).toBe(false);
    for (const url of ["https://ads.test/frame", "about:blank", "about:srcdoc", "blob:https://site.test/0f1e", "mailto:someone@site.test"]) {
      expect(frameGoes(url), url).toBe(true);
    }
    const redirectGoes = (url: string, isMainFrame = true) => {
      const event = { url, isMainFrame, preventDefault: vi.fn() };
      contents.emit("will-redirect", event, url);
      return event.preventDefault.mock.calls.length === 0;
    };
    for (const url of ["ws://127.0.0.1:9/", "agenc-media://x", "file:///etc/hosts", "data:text/html,x", "about:blank", "chrome://gpu", "blob:https://site.test/0f1e"]) {
      expect(redirectGoes(url), url).toBe(false);
      expect(redirectGoes(url, false), url).toBe(false);
    }
    expect(redirectGoes("https://cdn.test/a")).toBe(true);
    expect(redirectGoes("https://cdn.test/a", false)).toBe(true);
    // A redirect to another app goes on to the question.
    expect(redirectGoes("vscode://file/x")).toBe(false);
    // A site the user blocked stays blocked behind a redirect.
    pane.setSiteBlocked("https://blocked.test", true);
    expect(redirectGoes("https://blocked.test/x")).toBe(false);
  });

  it("loads directly only web pages, the blank page and local files the user chose, and never local files for the agent", async () => {
    const pane = fixture(); pane.newTab(); pane.setVisible(true);
    const contents = native.views[0].webContents; contents.loadURL.mockClear();
    for (const url of ["data:text/html,<b>x</b>", "chrome://gpu", "devtools://devtools/bundled/inspector.html",
      "agenc-media:///Users/me/a.png", "about:version", "blob:https://site.test/0f1e", "vscode://file/x"]) {
      await expect(pane.navigate(url, false, undefined, "any"), url).rejects.toBeInstanceOf(BrowserPreDispatchError);
    }
    expect(contents.loadURL).not.toHaveBeenCalled();
    // The address bar reads view-source: and filesystem: text as a search, never as those schemes.
    await pane.navigate("view-source:https://site.test/", false, undefined, "any");
    expect(contents.loadURL.mock.calls.every(([url]: string[]) => url.startsWith("https://duckduckgo.com/"))).toBe(true);
    contents.loadURL.mockClear();
    // A local file typed into the address bar or picked with Open file loads; the same address from anywhere else does not.
    await pane.navigate("/tmp/notes.txt", false, undefined, "any");
    expect(contents.loadURL).toHaveBeenLastCalledWith("file:///tmp/notes.txt");
    contents.loadURL.mockClear();
    await expect(pane.navigate("/tmp/notes.txt")).rejects.toBeInstanceOf(BrowserPreDispatchError);
    await expect(pane.navigate("about:blank")).resolves.toBeDefined();
    // A card from the transcript opens a local page, never another kind of local file.
    pane.newTab("/tmp/notes.txt", "html"); pane.newTab("/tmp/site/index.html", "html");
    await settle();
    const loaded = native.views.flatMap((view: any) => view.webContents.loadURL.mock.calls.map((call: string[]) => call[0]));
    expect(loaded).toContain("file:///tmp/site/index.html");
    expect(loaded).not.toContain("file:///tmp/notes.txt");
    // An untargeted agent call gets web pages only.
    await expect(pane.navigate("/tmp/site/index.html", true)).rejects.toBeInstanceOf(BrowserPreDispatchError);
    await expect(pane.navigate("data:text/html,x", true)).rejects.toBeInstanceOf(BrowserPreDispatchError);
    await expect(pane.navigate("https://site.test/", true)).resolves.toMatchObject({ url: "https://site.test/" });
  });

  it("keeps a local document from reading other local files", async () => {
    const pane = fixture(); const { contents } = await userTab(pane, "/tmp/site/index.html");
    pane.newTab();
    // One guard for the whole user partition, set once.
    expect(userPartition().webRequest.onBeforeRequest).toHaveBeenCalledOnce();
    const guard = userPartition().webRequest.onBeforeRequest.mock.calls[0]?.at(-1);
    const decide = (url: string, resourceType: string, frame: string | null = "file:///tmp/site/index.html") =>
      new Promise(resolve => guard({ url, resourceType, webContentsId: contents.id, frame: frame === null ? null : { url: frame } }, resolve));
    // What the user opened, once, and the page's own images, styles, scripts, fonts and media from its folder.
    expect(await decide("file:///tmp/site/index.html", "mainFrame", null)).toEqual({ cancel: false });
    expect(await decide("file:///tmp/site/index.html", "mainFrame", null)).toEqual({ cancel: true });
    expect(await decide("file:///Users/me/.ssh/id_rsa", "mainFrame", null)).toEqual({ cancel: true });
    for (const [url, type] of [["file:///tmp/site/logo.png", "image"], ["file:///tmp/site/assets/app.js", "script"], ["file:///tmp/site/style.css", "stylesheet"],
      ["file:///tmp/site/fonts/a.woff2", "font"], ["file:///tmp/site/clip.mp4", "media"]]) {
      expect(await decide(url!, type!), url).toEqual({ cancel: false });
    }
    // No reads through fetch, XHR, frames or objects, even inside its folder; nothing from outside it; and only script files as scripts.
    for (const [url, type] of [["file:///Users/me/.ssh/id_rsa", "xhr"], ["file:///tmp/site/data.json", "xhr"], ["file:///tmp/site/part.html", "subFrame"],
      ["file:///tmp/site/doc.pdf", "object"], ["file:///tmp/site/x", "other"], ["file:///Users/me/photo.png", "image"], ["file:///tmp/other/app.js", "script"],
      ["file:///tmp/site/.env", "script"]]) {
      expect(await decide(url!, type!), url).toEqual({ cancel: true });
    }
    // A link inside the folder that leads outside it is outside.
    files.links.set("/tmp/site/linked.png", "/Users/me/photo.png");
    expect(await decide("file:///tmp/site/linked.png", "image")).toEqual({ cancel: true });
    // Only a local document gets local files: not a web page, and not a requester Electron no longer has.
    expect(await decide("file:///tmp/site/logo.png", "image", "https://site.test/")).toEqual({ cancel: true });
    expect(await decide("file:///tmp/site/logo.png", "image", null)).toEqual({ cancel: true });
    // Web requests are left alone.
    expect(await decide("https://cdn.test/app.js", "script")).toEqual({ cancel: false });
    // And the page cannot follow a link to another local file.
    const event = { url: "file:///tmp/site/details.html", initiator: { url: "file:///tmp/site/index.html" }, preventDefault: vi.fn() };
    contents.emit("will-navigate", event, event.url);
    expect(event.preventDefault).toHaveBeenCalledOnce();
  });

  it("lets a top-level local file load through only when the user asked for it, once", async () => {
    const pane = fixture(); const { contents } = await userTab(pane, "/tmp/site/index.html");
    const guard = userPartition().webRequest.onBeforeRequest.mock.calls[0]?.at(-1);
    const top = (url: string, webContentsId = contents.id) =>
      new Promise(resolve => guard({ url, resourceType: "mainFrame", webContentsId, frame: null }, resolve));
    // Typed into the address bar: that file, in that tab, once.
    expect(await top("file:///tmp/site/index.html", contents.id + 1000)).toEqual({ cancel: true });
    expect(await new Promise(resolve => guard({ url: "file:///tmp/site/index.html", resourceType: "mainFrame", frame: null }, resolve)))
      .toEqual({ cancel: true });
    expect(await top("file:///tmp/site/other.html")).toEqual({ cancel: true });
    expect(await top("file:///tmp/site/index.html#part")).toEqual({ cancel: false });
    expect(await top("file:///tmp/site/index.html")).toEqual({ cancel: true });
    // Reload asks again for the page on screen; back and forward for the entry they go to.
    pane.reload();
    expect(await top("file:///tmp/site/index.html")).toEqual({ cancel: false });
    contents.entries = ["file:///tmp/site/a%20b.html#top", "https://site.test/", "file:///tmp/site/c.html"];
    contents.active = 1;
    await pane.goBack();
    expect(contents.navigationHistory.goBack).toHaveBeenCalledOnce();
    expect(await top("file:///tmp/site/a%20b.html")).toEqual({ cancel: false });
    await pane.goForward();
    expect(await top("file:///tmp/site/c.html")).toEqual({ cancel: false });
    expect(await top("file:///tmp/site/c.html")).toEqual({ cancel: true });
    // A load the user asked for expires if it never reaches the request layer.
    pane.reload();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 10_001);
      expect(await top("file:///tmp/site/index.html")).toEqual({ cancel: true });
    } finally { vi.useRealTimers(); }
    // The agent never opens a local file in a user tab, so it never lets one through.
    await expect(pane.navigate("/tmp/site/index.html", true)).rejects.toBeInstanceOf(BrowserPreDispatchError);
    expect(await top("file:///tmp/site/index.html")).toEqual({ cancel: true });
  });

  it("refuses downloads of local files in user tabs and keeps web downloads", async () => {
    const pane = fixture(); const { contents } = await userTab(pane, "/tmp/site/index.html");
    const partition = userPartition() as EventEmitter;
    const item = (chain: string[]) => ({ cancel: vi.fn(), getURLChain: () => chain, getFilename: vi.fn(() => "file"),
      setSavePath: vi.fn(), once: vi.fn() });
    const local = item(["file:///Users/me/.ssh/id_rsa"]);
    const redirected = item(["https://site.test/get", "file:///Users/me/.ssh/id_rsa"]);
    const web = item(["https://site.test/report.pdf"]);
    for (const download of [local, redirected, web]) partition.emit("will-download", {}, download, contents);
    await settle();
    for (const refused of [local, redirected]) {
      expect(refused.cancel).toHaveBeenCalledOnce();
      expect(refused.setSavePath).not.toHaveBeenCalled();
    }
    expect(web.cancel).not.toHaveBeenCalled();
    expect(web.setSavePath).toHaveBeenCalledOnce();
  });
});

describe("a card covering the browser panel", () => {
  it("shows a still of the page, hides the view without closing it, and brings it back as it was", async () => {
    const pane = fixture(); pane.setVisible(true); pane.setBounds({ x: 900, y: 80, width: 500, height: 700 });
    await pane.openTab(owner);
    const view = native.views.at(-1)!;
    const contents = view.webContents as any;
    contents.capturePage = vi.fn(async () => ({ isEmpty: () => false, toJPEG: () => Buffer.from("jpeg") }));
    const stills: (string | null)[] = []; pane.onCover(still => stills.push(still));
    pane.setSuspended(true);
    await vi.waitFor(() => expect(stills).toEqual([`data:image/jpeg;base64,${Buffer.from("jpeg").toString("base64")}`]));
    expect(view.bounds).toEqual({ x: 0, y: 0, width: 0, height: 0 });
    expect(contents.close).not.toHaveBeenCalled();
    pane.setSuspended(false);
    expect(stills.at(-1)).toBeNull();
    expect(view.bounds.width).toBeGreaterThan(0);
  });

  it("still hides the page when the still cannot be taken, and never re-hides after the card is gone", async () => {
    const pane = fixture(); pane.setVisible(true); pane.setBounds({ x: 900, y: 80, width: 500, height: 700 });
    await pane.openTab(owner);
    const view = native.views.at(-1)!;
    let finish!: (image: unknown) => void;
    (view.webContents as any).capturePage = vi.fn(() => new Promise(resolve => { finish = resolve; }));
    const stills: (string | null)[] = []; pane.onCover(still => stills.push(still));
    pane.setSuspended(true);
    pane.setSuspended(false);
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    finish({ isEmpty: () => false, toJPEG: () => Buffer.from("late") });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(stills).toEqual([null]);
    expect(view.bounds.width).toBeGreaterThan(0);
    (view.webContents as any).capturePage = vi.fn(async () => { throw new Error("no surface"); });
    pane.setSuspended(true);
    await vi.waitFor(() => expect(view.bounds).toEqual({ x: 0, y: 0, width: 0, height: 0 }));
    expect(stills).toEqual([null]);
  });
});

/**
 * On macOS a view put back on screen is captured once, hidden: with the window behind other
 * windows Chromium leaves the page's layer hidden after a zero-size round trip, solid black.
 */
describe("a page coming back on screen", () => {
  const wakes = (contents: { capturePage: { mock: { calls: unknown[][] } } }) =>
    contents.capturePage.mock.calls.filter(([, options]) => (options as { stayHidden?: boolean } | undefined)?.stayHidden === true).length;
  const zero = { x: 0, y: 0, width: 0, height: 0 };

  it("isolates remote content in both user and agent tabs without a preload bridge", async () => {
    const pane = fixture(vi.fn(), vi.fn(), "darwin");
    pane.newTab();
    await pane.openTab(owner);
    expect(native.views).toHaveLength(2);
    for (const view of native.views) {
      const { webPreferences } = view.options;
      expect(webPreferences).toMatchObject({
        sandbox: true, contextIsolation: true, webSecurity: true,
        nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
        webviewTag: false, allowRunningInsecureContent: false,
      });
      expect(webPreferences).not.toHaveProperty("preload");
    }
  });

  it("keeps background throttling enabled and releases hidden paint when a pane closes", async () => {
    vi.useFakeTimers();
    const preferences = () => native.views.map(view => (view.options as { webPreferences: Record<string, unknown> }).webPreferences);
    const mac = fixture(vi.fn(), vi.fn(), "darwin");
    mac.newTab(); await mac.openTab(owner);
    expect(preferences()).toEqual([expect.objectContaining({ backgroundThrottling: true }), expect.objectContaining({ backgroundThrottling: true })]);
    const [inactive, active] = native.views.map(view => view.webContents);
    const focus = (enabled: boolean) => ["Emulation.setFocusEmulationEnabled", { enabled }];
    mac.setWindowVisible(false);
    expect(inactive.debugger.sendCommand).not.toHaveBeenCalled();
    expect(active.debugger.sendCommand).toHaveBeenLastCalledWith(...focus(true));
    mac.setVisible(false);
    expect(active.debugger.sendCommand).toHaveBeenLastCalledWith(...focus(false));
    mac.setVisible(true);
    expect(active.debugger.sendCommand).toHaveBeenLastCalledWith(...focus(true));
    await vi.advanceTimersByTimeAsync(2000);
    expect(active.debugger.sendCommand).toHaveBeenLastCalledWith(...focus(false));
    expect(active.getBackgroundThrottling()).toBe(true);
  });

  it("shows the page again when a card goes, after the view is back at its size", async () => {
    const pane = fixture(vi.fn(), vi.fn(), "darwin"); pane.setVisible(true); pane.setBounds({ x: 900, y: 80, width: 500, height: 700 });
    await pane.openTab(owner);
    const view = native.views.at(-1)!;
    const contents = view.webContents as any;
    const widths: number[] = [];
    contents.capturePage = vi.fn(async (_rect?: unknown, options?: { stayHidden?: boolean }) => {
      if (options?.stayHidden === true) widths.push(view.bounds.width);
      return { isEmpty: () => false, toJPEG: () => Buffer.from("jpeg") };
    });
    const stills: (string | null)[] = []; pane.onCover(still => stills.push(still));
    pane.setSuspended(true);
    await vi.waitFor(() => expect(view.bounds).toEqual(zero));
    expect(wakes(contents)).toBe(0);
    pane.setSuspended(false);
    expect(view.bounds).toEqual({ x: 900, y: 80, width: 500, height: 700 });
    expect(contents.capturePage).toHaveBeenLastCalledWith(undefined, { stayHidden: true });
    expect(widths).toEqual([500]);
    expect(stills.at(-1)).toBeNull();
  });

  it("wakes a tab switched in and a reopened panel, never a view that stays on screen", () => {
    const pane = fixture(vi.fn(), vi.fn(), "darwin"); pane.setVisible(true); pane.setBounds({ x: 900, y: 80, width: 500, height: 700 });
    // Opening the panel made the first tab.
    const first = pane.state.activeTabId; const second = pane.newTab();
    const [a, b] = native.views.map(view => view.webContents as any);
    pane.selectTab(first);
    expect([wakes(a), wakes(b)]).toEqual([1, 0]);
    pane.setBounds({ x: 880, y: 80, width: 520, height: 700 });
    pane.setBounds({ x: 860, y: 80, width: 540, height: 700 });
    expect([wakes(a), wakes(b)]).toEqual([1, 0]);
    pane.selectTab(second);
    expect([wakes(a), wakes(b)]).toEqual([1, 1]);
    pane.setVisible(false);
    pane.setVisible(true);
    expect([wakes(a), wakes(b)]).toEqual([1, 2]);
  });

  it("wakes a view that moves back inside the window", () => {
    // The panel opening: the column's first frame lies just past the window's right edge (1280 wide).
    const pane = fixture(vi.fn(), vi.fn(), "darwin"); pane.setVisible(true);
    const contents = native.views[0].webContents as any;
    pane.setBounds({ x: 1280, y: 80, width: 1, height: 700 });
    expect(wakes(contents)).toBe(0);
    pane.setBounds({ x: 1220, y: 80, width: 59, height: 700 });
    expect(wakes(contents)).toBe(1);
  });

  it("never wakes a closed page, and leaves other systems alone", async () => {
    const mac = fixture(vi.fn(), vi.fn(), "darwin"); mac.setVisible(true); mac.setBounds({ x: 900, y: 80, width: 500, height: 700 });
    const active = native.views[0].webContents as any;
    mac.setVisible(false);
    active.isDestroyed = () => true;
    mac.setVisible(true);
    expect(wakes(active)).toBe(0);

    const linux = fixture(); linux.setVisible(true); linux.setBounds({ x: 900, y: 80, width: 500, height: 700 });
    await linux.openTab(owner);
    const contents = native.views.at(-1)!.webContents as any;
    linux.setSuspended(true);
    await vi.waitFor(() => expect(native.views.at(-1)!.bounds).toEqual(zero));
    linux.setSuspended(false);
    linux.setVisible(false); linux.setVisible(true);
    expect(wakes(contents)).toBe(0);
  });
});

describe("the user's last browser page", () => {
  it("only reloads a user address on the explicit first open, even after an agent took over", async () => {
    const addresses: string[] = [];
    const pane = fixture(vi.fn(), vi.fn(), "darwin", {
      read: () => addresses.at(-1), write: address => { if (address) addresses.push(address); },
    });
    expect(native.views).toHaveLength(0);
    pane.setVisible(true);
    await pane.navigate("https://person.test/docs");
    await pane.openTab(owner, "https://agent.test/private");
    native.views.at(-1).webContents.emit("did-navigate-in-page", {}, "https://agent.test/#more", true);
    expect(pane.state.agentDriving).toBe(false);
    expect(addresses).toEqual(["https://person.test/docs"]);
    pane.destroy();
    expect(pane.state.visible).toBe(false);
    pane.setVisible(true);
    expect(native.views.at(-1).webContents.loadURL.mock.calls).toEqual([["about:blank"]]);
    pane.destroy();
    pane.setVisible(true, true);
    const contents = native.views.at(-1).webContents;
    await vi.waitFor(() => expect(contents.loadURL).toHaveBeenLastCalledWith("https://person.test/docs"));
    pane.setVisible(false);
    pane.setVisible(true, true);
    expect(contents.loadURL).toHaveBeenCalledTimes(2);
  });

  it("remembers the remaining user tab and respects clearing and temporary browsing", async () => {
    let saved: string | undefined;
    const pane = fixture(vi.fn(), vi.fn(), "linux", { read: () => saved, write: address => { saved = address; } });
    pane.setVisible(true);
    await pane.navigate("https://first.test/");
    const second = pane.newTab();
    await pane.navigate("https://second.test/");
    expect(saved).toBe("https://second.test/");
    pane.closeTab(second);
    expect(saved).toBe("https://first.test/");
    await pane.clearBrowsingData();
    expect(saved).toBeUndefined();
    pane.setPersistSession(false);
    await pane.navigate("https://temporary.test/");
    expect(saved).toBeUndefined();
  });

  it("never saves an untargeted agent navigation, even after the call finishes", async () => {
    const write = vi.fn();
    const pane = fixture(vi.fn(), vi.fn(), "linux", { read: () => undefined, write });
    await pane.navigate("https://agent.test/", true);
    native.views[0].webContents.emit("did-navigate-in-page", {}, "https://agent.test/#more", true);
    expect(write).not.toHaveBeenCalled();
    pane.destroy();
    expect(pane.state.visible).toBe(false);
  });
});

it("keeps Windows drive paths out of web searches, including extended paths", async () => {
  const { resolveTarget } = await import("./browserPane.js");
  for (const file of ["C:/Jörg A/a#b.txt", "C:\\Jörg A\\a#b.txt", "\\\\?\\C:\\Jörg A\\a#b.txt"]) {
    expect(resolveTarget(file, "win32")).toBe("file:///C:/J%C3%B6rg%20A/a%23b.txt");
  }
  expect(resolveTarget("/home/a b", "linux")).toBe("file:///home/a%20b");
  expect(resolveTarget("localhost:5000", "win32")).toBe("http://localhost:5000");
  expect(() => resolveTarget("\\\\server\\share\\a", "win32")).toThrow();
});

it("uses the Windows project and reserves both spellings during downloads", async () => {
  const { BrowserDownloads } = await import("./browserDownloads.js");
  const downloads = new BrowserDownloads("win32");
  downloads.use("D:\\Jörg A");
  expect(downloads.project).toBe("D:\\Jörg A");
  const files = new BrowserDownloads("win32");
  const folder = files.folder();
  try {
    expect(files.pathFor("photo.png")).toBeTruthy();
    expect(files.pathFor("Photo.png")).toContain("Photo (1).png");
    for (const bad of ["NUL.txt", "doc:stream", "photo.png."]) expect(files.pathFor(bad)).toBeNull();
  } finally { (await import("node:fs")).rmSync(folder, { recursive: true, force: true }); }
});
