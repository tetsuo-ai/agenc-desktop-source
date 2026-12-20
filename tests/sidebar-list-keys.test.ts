import { expect, it } from "vitest";
import { LOOK_THEMES, measureInLook } from "./helpers/look-page.js";

it("moves between visible sidebar rows and opens Rename on the focused chat", async () => {
  const result = await measureInLook(`
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import { Sidebar } from "./src/renderer/src/components/Sidebar.tsx";

    const noop = () => {};
    const sessions = ["pin", "project", "recent"].map(sessionId => ({
      sessionId, cwd: "/work/project", createdAt: "2026-01-01T12:00:00Z",
    }));
    const selected = [];
    flushSync(() => createRoot(document.getElementById("root")).render(
      <Sidebar status="connected" activeSessionId="pin" sessions={sessions}
        sessionMeta={{ pin: { pinned: true }, project: { title: "Sample" }, recent: { projectless: true } }}
        knownWorkspaces={["/work/project"]} runningSessions={{}} attentionSessions={{}}
        avatarImage="data:image/svg+xml,%3Csvg%2F%3E" onProjectFocused={noop} onSelectSession={s => selected.push(s.sessionId)} />
    ));
    window.measure = () => {
      const project = document.querySelector(".project-toggle");
      const pin = document.querySelector(".pinned-section .session-item-main");
      const chat = document.querySelector(".project-sessions .session-item-main");
      const press = (key, target = document.activeElement) => {
        const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
        flushSync(() => target.dispatchEvent(event));
        return event.defaultPrevented;
      };
      pin.focus();
      press("ArrowDown");
      const reachedProject = document.activeElement === project;
      press("ArrowLeft");
      press("ArrowLeft");
      press("End");
      const skippedClosed = document.activeElement === project && project.getAttribute("aria-expanded") === "false";
      press("ArrowRight");
      press("ArrowRight");
      press("End");
      const reachedChat = document.activeElement === chat;
      press("ArrowUp");
      const previous = document.activeElement === project;
      press("Home");
      const first = document.activeElement === pin;
      chat.focus();
      const tab = press("Tab");
      const enter = press("Enter");
      press("F2");
      const input = document.querySelector('input[aria-label="Rename session"]');
      const dialogArrowHandled = press("ArrowDown", chat);
      return { reachedProject, skippedClosed, reachedChat, previous, first, tab, enter, selected,
        rename: input?.value, inputFocused: input === document.activeElement, dialogArrowHandled };
    };
  `, { light: LOOK_THEMES.light });
  expect(result.light).toEqual({
    reachedProject: true, skippedClosed: true, reachedChat: true, previous: true, first: true,
    tab: false, enter: false, selected: [], rename: "Sample", inputFocused: true, dialogArrowHandled: false,
  });
}, 60_000);
