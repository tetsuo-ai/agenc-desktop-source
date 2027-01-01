import { act, createElement } from "react";
import { expect, it, vi } from "vitest";

import { installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

const mocks = vi.hoisted(() => ({
  api: null as unknown,
  listeners: new Map<string, Set<(event: unknown, ...args: unknown[]) => void>>(),
}));
vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: (_name: string, api: unknown) => { mocks.api = api; } },
  ipcRenderer: {
    on: (channel: string, listener: (event: unknown, ...args: unknown[]) => void) => {
      mocks.listeners.set(channel, (mocks.listeners.get(channel) ?? new Set()).add(listener));
    },
    removeListener: (channel: string, listener: (event: unknown, ...args: unknown[]) => void) => { mocks.listeners.get(channel)?.delete(listener); },
    invoke: async () => null,
  },
  webFrame: {}, webUtils: {},
}));

// Settings takes the whole sidebar off the page. The inbox says a count only when it changes.
it("still counts the unread messages when the sidebar comes back from Settings", async ({ onTestFinished }) => {
  vi.stubGlobal("__MESSAGES_PILOT__", true);
  const dom = installMiniDom();
  await import("../src/preload/index.js");
  const bridge = mocks.api as { onMessagesCount: unknown };
  dom.window.agenc = new Proxy({ platform: "linux", timeline: true, openMessages: () => Promise.resolve(true), onMessagesCount: bridge.onMessagesCount } as Record<string, unknown>, {
    get: (target, key) => key in target ? target[key as string] : () => Promise.resolve(null),
  });
  dom.window.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const { createRoot } = await import("react-dom/client");
  const { Sidebar } = await import("../src/renderer/src/components/Sidebar.js");
  const box = dom.document.body.appendChild(dom.document.createElement("div"));
  const root = createRoot(box as unknown as Element);
  onTestFinished(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });
  const noop = () => {};
  const show = (sidebar: boolean, messagesActive = false) => act(async () => root.render(sidebar ? createElement(Sidebar, { messagesActive,
    status: "connected", activeSessionId: null, avatarImage: "data:image/svg+xml,%3Csvg%2F%3E", sessionMeta: {}, runningSessions: {},
    attentionSessions: {}, knownWorkspaces: [], onProjectFocused: noop, onSelectSession: noop, sessions: [],
  } as never) : null));
  const count = (n: number) => act(async () => { for (const listener of [...mocks.listeners.get("agenc:messagesCount") ?? []]) listener({}, n); });
  const badge = () => box.querySelector(".side-primary-badge")?.textContent ?? null;

  await show(true);
  expect(badge()).toBeNull();
  await count(2);
  expect(badge()).toBe("2");
  await show(false);
  await show(true);
  expect(badge()).toBe("2");

  // A line that arrives, or one that is read, while Settings is open counts too.
  await show(false);
  await count(3);
  await show(true);
  expect(badge()).toBe("3");
  await show(false);
  await count(0);
  await show(true);
  expect(badge()).toBeNull();

  // In the open page lines are read as they come, also several in a row. Their number shows only when it stands for two seconds.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => { vi.useRealTimers(); });
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await show(true, true);
  for (const n of [1, 2, 3]) {
    await count(n);
    await wait(1999);
    expect(badge()).toBeNull();
  }
  await count(0);
  await wait(3000);
  expect(badge()).toBeNull();
  // Nobody reads it: it shows, stays while another one comes, and goes at once when both are read.
  await count(1);
  await wait(2000);
  expect(badge()).toBe("1");
  await count(2);
  expect(badge()).toBe("1");
  await wait(2000);
  expect(badge()).toBe("2");
  await count(0);
  expect(badge()).toBeNull();
  // On another page every line shows at once, and opening the page keeps the number until it is read.
  await wait(0);
  await show(true);
  await count(4);
  expect(badge()).toBe("4");
  await wait(0);
  await show(true, true);
  expect(badge()).toBe("4");
});

it("retains a single activation before the recreated shell subscribes", async () => {
  vi.stubGlobal("__MESSAGES_PILOT__", true);
  await import("../src/preload/index.js");
  vi.unstubAllGlobals();
  const api = mocks.api as { onMessagesActivate(fn:()=>void):()=>void };
  for (const listener of mocks.listeners.get("agenc:messagesActivate") ?? []) listener({});
  const receive = vi.fn();
  const remove = api.onMessagesActivate(receive);
  expect(receive.mock.calls).toEqual([[]]);
  remove();
  api.onMessagesActivate(receive)();
  expect(receive).toHaveBeenCalledOnce();
});

it("keeps the name and sound choices disabled with banners off while the badge stays available", async () => {
  const dom = installMiniDom();
  const values = { notifications:true, names:true, sound:false, badge:true };
  dom.window.agenc = { platform:"linux", messagesAlerts:async (v = values) => v };
  const { createRoot } = await import("react-dom/client");
  const { MessagesSettings, settingsSearchEntries } = await import("../src/renderer/src/components/SettingsView.js");
  const panel = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  const draw = () => act(async () => panel.render(createElement(MessagesSettings,{manage:vi.fn(),voice:vi.fn()})));
  const shown = () => dom.document.querySelectorAll("button").filter(b => b.getAttribute("role") === "switch" && b.getAttribute("aria-label") !== "Let agents use Messages" && b.getAttribute("aria-label") !== "Let others find me");
  const found = () => settingsSearchEntries([{ id:"messages", label:"Messages" }]).some(entry => JSON.stringify(entry).includes('"Sound"'));
  try {
    await draw();
    // Linux has no sound that the app could turn on or off, so it offers no switch for it, on the page and in the search.
    expect(shown().map(b => b.getAttribute("aria-label"))).toEqual(["Desktop notifications","Show who wrote","Unread badge"]);
    expect(found()).toBe(false);
    expect(dom.document.body.textContent).not.toContain("Dock icon");
    dom.window.agenc.platform = "darwin";
    await draw();
    const switches = shown();
    expect(switches.map(b => b.getAttribute("aria-label"))).toEqual(["Desktop notifications","Show who wrote","Sound","Unread badge"]);
    expect(found()).toBe(true);
    expect(switches.map(b => b.getAttribute("aria-checked"))).toEqual(["true","true","false","true"]);
    await act(async () => { switches[0].dispatchEvent(new MiniEvent("click")); });
    expect(switches.map(b => b.hasAttribute("disabled"))).toEqual([false,true,true,false]);
  } finally {
    await act(async () => panel.unmount());
    vi.unstubAllGlobals();
  }
});
