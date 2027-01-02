import { expect, it, onTestFinished, vi } from "vitest";
import type { RoutineEditorState } from "../src/renderer/src/components/routines/RoutinesPane.js";
import { buttonNamed, installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";

const saved = {
  id: "example", name: "Saved " + "a".repeat(72), instructions: "Check files  \rThen report.",
  schedule: { kind: "manual" }, permissionMode: "default", enabled: true,
};

async function mount() {
  const dom = installMiniDom();
  const create = dom.document.createElement.bind(dom.document);
  dom.document.createElement = tag => Object.assign(create(tag), tag === "dialog" && { showModal() {}, close() {} });
  const routineCapabilities = vi.fn(async () => ({ available: true, version: 1, maxRoutines: 10 }));
  const routineList = vi.fn(async () => ({ routines: [saved] }));
  const mutate = vi.fn();
  dom.window.agenc = {
    routineCapabilities, routineList, onEvent: () => () => {},
    routineCreate: mutate, routineUpdate: mutate, routineRun: mutate,
  };
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { RoutinesPane } = await import("../src/renderer/src/components/routines/RoutinesPane.js");
  const root = createRoot(dom.document.body as unknown as Element);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });
  const onEditorChange = vi.fn<(editor: RoutineEditorState | null) => void>();
  await act(async () => root.render(createElement(RoutinesPane, {
    cwd: "/project", defaultModel: { provider: "example", model: "example-model" },
    notificationsEnabled: false, onOpenSession: async () => {}, onEditorChange,
  })));
  const enter = (text: string) => act(async () => {
    const request = dom.document.querySelector('textarea[id="routine-request"]')!;
    request.value = text;
    request.dispatchEvent(new MiniEvent("input"));
  });
  const click = (node: MiniElement) => act(async () => { node.dispatchEvent(new MiniEvent("click")); });
  const draftButton = buttonNamed(dom, "Draft routine")!;
  const draft = () => onEditorChange.mock.lastCall?.[0]?.draft;
  const expectNoExtraCalls = () => {
    expect(routineCapabilities).toHaveBeenCalledTimes(1);
    expect(routineList).toHaveBeenCalledTimes(1);
    expect(mutate).not.toHaveBeenCalled();
  };
  return { dom, enter, click, draftButton, draft, expectNoExtraCalls };
}

it.each([
  ["LF after leading blank lines", "\n\n  Review  files   \nThen report.  ", "Review  files"],
  ["CRLF after a spaces-only line", "   \r\n  Check files  \r\nThen report.", "Check files"],
  ["lone CR", "Check files   \rThen report.", "Check files"],
  ["a long line with a space at character 72", "  " + "a".repeat(71) + " b  \nDetails", "a".repeat(71) + " "],
])("suggests the trimmed first line for %s and keeps the instructions", async (_label, text, name) => {
  const { dom, enter, click, draftButton, draft, expectNoExtraCalls } = await mount();
  await enter(text);
  expect(draftButton.hasAttribute("disabled")).toBe(false);
  await click(draftButton);
  expectNoExtraCalls();
  expect(draft()?.instructions).toBe(text.trim());
  expect(draft()?.name).toBe(name);
  expect(dom.document.querySelector('input[placeholder="daily-code-review"]')?.value).toBe(name);
});

it("keeps drafting disabled for whitespace alone", async () => {
  const { enter, draftButton, draft, expectNoExtraCalls } = await mount();
  await enter("  \r\n\t\r ");
  expect(draftButton.hasAttribute("disabled")).toBe(true);
  expect(draft()).toBeUndefined();
  expectNoExtraCalls();
});

it("opens a saved name longer than 72 characters unchanged", async () => {
  const { dom, click, draft, expectNoExtraCalls } = await mount();
  await click(dom.document.querySelector(`button[aria-label="Options for ${saved.name}"]`)!);
  await click(buttonNamed(dom, "Edit")!);
  expect(draft()).toMatchObject({ name: saved.name, instructions: saved.instructions });
  expectNoExtraCalls();
});
