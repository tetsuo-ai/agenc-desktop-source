import { act, createElement } from "react";
import { expect, it, vi } from "vitest";
import { COMPOSER_MODES } from "../src/renderer/src/components/composerModes.js";
import { QueuedMessages } from "../src/renderer/src/components/QueuedMessages.js";
import { buttonNamed, installMiniDom, MiniEvent, MiniNode } from "./helpers/mini-dom.js";

it("moves a queued message by ID, follows it with focus and drops a stale menu", async ({ onTestFinished }) => {
  const dom = installMiniDom();
  vi.stubGlobal("Node", MiniNode);
  const { createRoot } = await import("react-dom/client");
  const box = dom.document.body.appendChild(dom.document.createElement("div"));
  const root = createRoot(box as unknown as Element);
  onTestFinished(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  const message = { id: "b", text: COMPOSER_MODES.find(mode => mode.key === "plan")!.prefix + "Second",
    imageAttachments: ["cover.png"], textAttachments: ["notes.txt"], clientMessageId: "retry" };
  const original = structuredClone(message);
  const items = [{ id: "a", text: "First" }, message, { id: "c", text: "Last" }];
  const other = vi.fn();
  const reorder = vi.fn((id: string, to: number) => {
    const [item] = items.splice(items.findIndex(entry => entry.id === id), 1);
    items.splice(to, 0, item!);
    render();
  });
  const render = () => root.render(createElement(QueuedMessages, {
    items: [...items], onReorder: reorder, onEdit: other, onRemove: other,
    onSteer: other, onSideChat: other, onDisableQueueing: other,
  }));
  const more = (index: number) => box.querySelectorAll('button[title="More"]')[index]!;
  const action = (name: string) => buttonNamed(dom, name)!;
  const click = (button: ReturnType<typeof more>) => act(() => {
    button.focus();
    button.dispatchEvent(new MiniEvent("click"));
  });

  await act(async () => render());
  click(more(0));
  expect(dom.document.activeElement).toBe(action("Edit message"));
  expect(action("Move earlier").hasAttribute("disabled")).toBe(true);
  click(more(2));
  expect(action("Move later").hasAttribute("disabled")).toBe(true);
  click(more(1));
  expect(action("Move earlier").hasAttribute("disabled")).toBe(false);
  expect(action("Move later").hasAttribute("disabled")).toBe(false);
  click(action("Move earlier"));
  expect(reorder.mock.calls).toEqual([["b", 0]]);
  expect(dom.document.activeElement).toBe(more(0));
  expect(box.querySelector('[role="status"]')!.textContent).toContain("position 1 of 3");
  click(more(0));
  click(action("Move later"));
  expect(reorder.mock.calls).toEqual([["b", 0], ["b", 1]]);
  expect(dom.document.activeElement).toBe(more(1));
  expect(box.querySelector('[role="status"]')!.textContent).toContain("position 2 of 3");
  expect(items[1]).toEqual(original);

  click(more(1));
  items.splice(1, 1);
  await act(async () => render());
  expect(dom.document.querySelector(".queue-menu")).toBeNull();
  items.push(message);
  await act(async () => render());
  expect(dom.document.querySelector(".queue-menu")).toBeNull();
  expect(reorder).toHaveBeenCalledTimes(2);
  expect(other).not.toHaveBeenCalled();
});
