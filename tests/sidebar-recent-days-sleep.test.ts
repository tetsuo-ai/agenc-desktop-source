import { act, createElement } from "react";
import { expect, it, vi } from "vitest";

import { installMiniDom } from "./helpers/mini-dom.js";

it("moves the day headings along when the computer slept through midnight", async ({ onTestFinished }) => {
  vi.useFakeTimers({ now: new Date(2026, 2, 9, 20), toFake: ["Date", "setTimeout", "clearTimeout"] });
  const dom = installMiniDom();
  dom.window.agenc = new Proxy({ platform: "linux", timeline: true, openMessages: null } as Record<string, unknown>, {
    get: (target, key) => key in target ? target[key as string] : () => Promise.resolve(null),
  });
  dom.window.localStorage = {
    getItem: (key: string) => key === "agenc-desktop:sidebar-recents-open" ? "1" : null, setItem() {}, removeItem() {},
  };
  // The page here has no dataset; the sidebar reads a row's chat from it.
  const create = dom.document.createElement.bind(dom.document);
  dom.document.createElement = tag => {
    const el = create(tag);
    return Object.defineProperty(el, "dataset", { get: () => ({ sessionId: el.getAttribute("data-session-id") ?? undefined }) });
  };
  const { createRoot } = await import("react-dom/client");
  const { Sidebar } = await import("../src/renderer/src/components/Sidebar.js");
  const box = dom.document.body.appendChild(dom.document.createElement("div"));
  const root = createRoot(box as unknown as Element);
  onTestFinished(() => {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const noop = () => {};
  await act(async () => root.render(createElement(Sidebar, {
    status: "connected", activeSessionId: null, avatarImage: "data:image/svg+xml,%3Csvg%2F%3E", sessionMeta: {}, runningSessions: {},
    attentionSessions: {}, knownWorkspaces: [], onProjectFocused: noop, onSelectSession: noop,
    sessions: [{ sessionId: "a", createdAt: new Date(2026, 2, 9, 9).toISOString() }],
  } as never)));
  const headings = () => box.querySelectorAll(".recent-day-heading").map(heading => heading.textContent);
  expect(headings()).toEqual(["Today"]);

  // Asleep from 20:00 to 10:00: the clock goes on, timers do not.
  vi.setSystemTime(new Date(2026, 2, 10, 10));
  await act(async () => { vi.advanceTimersByTime(60_000); });
  expect(headings()).toEqual(["Yesterday"]);
});
