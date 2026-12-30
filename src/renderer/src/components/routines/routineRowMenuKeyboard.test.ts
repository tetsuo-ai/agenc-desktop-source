import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent, type MiniElement } from "../../../../../tests/helpers/mini-dom.js";
import type { Routine } from "../../../../shared/routines.js";

const idle: Routine = {
  id: "idle", name: "Weekly report", description: "", instructions: "Summarize changes.",
  cwd: "/project", schedule: { kind: "manual" }, provider: "test", model: "example",
  permissionMode: "default", enabled: true, notifyOnCompletion: false,
  createdAt: "2026-01-02T10:00:00Z", updatedAt: "2026-01-02T11:00:00Z", nextRunAt: null, lastRun: null,
};
const running: Routine = {
  ...idle, id: "running", name: "Daily review",
  lastRun: {
    id: "run", routineId: "running", status: "running", trigger: "manual", startedAt: idle.updatedAt,
    finishedAt: null, agentId: null, sessionId: null, coreRunId: null, error: null,
  },
};

let unmount: () => void;
afterEach(async () => {
  await act(async () => unmount());
  vi.unstubAllGlobals();
});

async function mount() {
  const { window, document } = installMiniDom();
  const actions = { routineRun: vi.fn(), routineUpdate: vi.fn(), routineDelete: vi.fn(), routineRuns: vi.fn() };
  window.agenc = {
    ...actions, platform: "linux", onEvent: () => () => {},
    routineCapabilities: async () => ({ available: true, version: 1, permissionModes: ["default"], maxRoutines: 8 }),
    routineList: async () => ({ routines: [running, idle] }),
  };
  const { createRoot } = await import("react-dom/client");
  const { RoutinesPane } = await import("./RoutinesPane.js");
  const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
  unmount = () => root.unmount();
  await act(async () => root.render(createElement(RoutinesPane, {
    cwd: "/project", notificationsEnabled: false, onOpenSession: vi.fn(),
  })));
  const openers = document.querySelectorAll(".routine-row-menu-btn");
  expect(openers).toHaveLength(2);
  const fire = (node: MiniElement, type: string, key?: string) => act(async () => {
    node.dispatchEvent(new MiniEvent(type, { key }));
  });
  const key = (name: string) => fire(document.activeElement, "keydown", name);
  const open = async (index: number, name: string) => {
    openers[index]!.focus();
    await key(name);
    expect(openers[index]!.getAttribute("aria-expanded")).toBe("true");
    return document.querySelector(".routine-row-menu")!;
  };
  return { document, actions, openers, open, fire, key };
}

it("skips disabled actions in both directions and wraps without acting", async () => {
  const { open, key, actions, document } = await mount();
  const menu = await open(0, "Enter");
  const items = menu.querySelectorAll('[role="menuitem"]');
  expect(items.filter(item => item.hasAttribute("disabled")).map(item => item.textContent)).toEqual(["Run now", "Delete"]);
  expect(document.activeElement.textContent).toBe("Edit");
  for (const [press, label] of [
    ["ArrowDown", "Pause"], ["ArrowDown", "History"], ["ArrowDown", "Edit"],
    ["ArrowUp", "History"], ["Home", "Edit"], ["End", "History"],
  ]) {
    await key(press);
    expect(document.activeElement.textContent).toBe(label);
  }
  await key("Escape");
  await open(1, " ");
  expect(document.activeElement.textContent).toBe("Run now");
  await key("End");
  expect(document.activeElement.textContent).toBe("Delete");
  await key("Home");
  expect(document.activeElement.textContent).toBe("Run now");
  for (const action of Object.values(actions)) expect(action).not.toHaveBeenCalled();
  expect(document.querySelector(".routine-editor")).toBeNull();
});

it("returns to the right opener after repeated keyboard openings", async () => {
  const { open, openers, key, document } = await mount();
  for (const index of [0, 1, 0, 1]) {
    const menu = await open(index, index ? "ArrowUp" : "ArrowDown");
    expect(menu.getAttribute("aria-label")).toBe(openers[index]!.getAttribute("aria-label"));
    await key("Escape");
    expect(document.querySelector(".routine-row-menu")).toBeNull();
    expect(document.activeElement).toBe(openers[index]);
    expect(openers[index]!.getAttribute("aria-expanded")).toBe("false");
  }
});

it("keeps pointer dismissal, activation and the delete confirmation", async () => {
  const { open, openers, key, document, fire, actions } = await mount();
  await fire(openers[0]!, "click");
  expect(document.activeElement.textContent).toBe("Edit");
  await fire(document.querySelector(".routine-row-menu-scrim")!, "pointerdown");
  expect(document.querySelector(".routine-row-menu")).toBeNull();
  await open(1, "Enter");
  await key("End");
  await fire(document.activeElement, "click");
  const dialog = document.querySelector("dialog")!;
  expect(dialog.open).toBe(true);
  expect(dialog.textContent).toContain("Delete routine?");
  expect(actions.routineDelete).not.toHaveBeenCalled();
  await fire(dialog.querySelector("button")!, "click");
  expect(dialog.open).toBe(false);
  await open(0, "Enter");
  await fire(document.activeElement, "click");
  expect(document.querySelector(".routine-editor")).not.toBeNull();
  expect(actions.routineRun).not.toHaveBeenCalled();
});
