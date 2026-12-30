import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { RoutinesPane } from "../src/renderer/src/components/routines/RoutinesPane.js";
import { buttonNamed, installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

afterEach(() => { vi.unstubAllGlobals(); });

it("takes the note about the history away once the history is open", async () => {
  const dom = installMiniDom();
  const create = dom.document.createElement.bind(dom.document);
  dom.document.createElement = tag => Object.assign(create(tag), tag === "dialog" && { close() {}, showModal() {} });
  const routine = { id: "routine-1", name: "Morning notes", enabled: true, schedule: { kind: "manual" }, permissionMode: "default",
    provider: "provider", model: "model", cwd: "/work/agenc", nextRunAt: null, lastRun: null, updatedAt: "2026-12-30T12:00:00.000Z" };
  const answers: Array<() => void> = [];
  dom.window.agenc = {
    routineCapabilities: async () => ({ version: 1, available: true, scheduleKinds: ["manual"], permissionModes: ["default"], maxRoutines: 100, maxRunsPerRoutine: 50 }),
    routineList: async () => ({ routines: [routine] }),
    routineRuns: async () => ({ runs: [] }),
    routineRun: () => new Promise<void>(resolve => answers.push(resolve)),
    onEvent: () => () => {},
  };
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body as unknown as Element);
  const press = async (name: string) => act(async () => { buttonNamed(dom, name)!.dispatchEvent(new MiniEvent("click")); });
  const run = async () => {
    await act(async () => { dom.document.querySelector('button[aria-haspopup="menu"]')!.dispatchEvent(new MiniEvent("click")); });
    await press("Run now");
  };
  const answer = () => act(async () => { answers.shift()!(); });
  const note = () => dom.document.querySelector(".routine-feedback")?.textContent;
  try {
    await act(async () => root.render(createElement(RoutinesPane, { cwd: "/work/agenc", notificationsEnabled: false, onOpenSession: async () => {} })));
    await run();
    await answer();
    expect(note()).toBe("Run started. Open History to follow its progress.");
    await press("Morning notes");
    expect(dom.document.body.textContent).toContain("Run history");
    expect(note()).toBeUndefined();
    await press("Routines");
    expect(note()).toBeUndefined();
    // The history is opened before Core says that the run has started.
    await run();
    await press("Morning notes");
    await answer();
    expect(note()).toBeUndefined();
    await press("Routines");
    expect(note()).toBeUndefined();
  } finally { await act(async () => root.unmount()); }
});
