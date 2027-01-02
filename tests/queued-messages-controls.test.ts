import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";
import type { QueuedMessage } from "../src/renderer/src/components/QueuedMessages.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const click = (element: MiniElement) =>
  act(async () => {
    element.dispatchEvent(new MiniEvent("click", { bubbles: true }));
  });

const buttonByAriaLabel = (root: MiniElement, label: string): MiniElement | undefined =>
  root.querySelectorAll("button").find((btn) => btn.getAttribute("aria-label") === label);

async function mountQueue(initialItems: readonly QueuedMessage[]) {
  const dom = installMiniDom();
  vi.stubGlobal("Node", Object.getPrototypeOf(dom.document.body).constructor);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
  const { createRoot } = await import("react-dom/client");
  const { QueuedMessages } = await import("../src/renderer/src/components/QueuedMessages.js");

  const host = dom.document.body.appendChild(dom.document.createElement("div"));
  const root = createRoot(host as unknown as Element);

  const onSteer = vi.fn();
  const onEdit = vi.fn();
  const onRemove = vi.fn();
  const onSideChat = vi.fn();
  const onDisableQueueing = vi.fn();
  const onReorder = vi.fn();

  const renderItems = async (items: readonly QueuedMessage[]) => {
    await act(async () => {
      root.render(
        createElement(QueuedMessages, {
          items,
          onSteer,
          onEdit,
          onRemove,
          onSideChat,
          onDisableQueueing,
          onReorder,
        }),
      );
    });
  };

  await renderItems(initialItems);
  return {
    dom,
    host,
    renderItems,
    onSteer,
    onEdit,
    onRemove,
    onSideChat,
    onDisableQueueing,
    onReorder,
    unmount: () => act(async () => root.unmount()),
  };
}

it("labels Remove and More buttons with one-based positions without message contents and renumbers after removal", async () => {
  const items: readonly QueuedMessage[] = [
    { id: "m1", text: "Secret alpha prompt" },
    { id: "m2", text: "Secret beta prompt" },
  ];
  const q = await mountQueue(items);
  try {
    const remove1 = buttonByAriaLabel(q.host, "Remove queued message 1");
    const more1 = buttonByAriaLabel(q.host, "More actions for queued message 1");
    const remove2 = buttonByAriaLabel(q.host, "Remove queued message 2");
    const more2 = buttonByAriaLabel(q.host, "More actions for queued message 2");

    expect(remove1).toBeTruthy();
    expect(more1).toBeTruthy();
    expect(remove2).toBeTruthy();
    expect(more2).toBeTruthy();

    for (const btn of [remove1, more1, remove2, more2]) {
      const label = btn?.getAttribute("aria-label") ?? "";
      expect(label).not.toContain("Secret alpha");
      expect(label).not.toContain("Secret beta");
    }

    // Existing Remove click works and re-rendering renumbers the remaining item to position 1
    await click(remove1!);
    expect(q.onRemove).toHaveBeenCalledWith("m1");

    await q.renderItems([items[1]!]);
    expect(buttonByAriaLabel(q.host, "Remove queued message 1")).toBeTruthy();
    expect(buttonByAriaLabel(q.host, "More actions for queued message 1")).toBeTruthy();
    expect(buttonByAriaLabel(q.host, "Remove queued message 2")).toBeUndefined();
    expect(buttonByAriaLabel(q.host, "More actions for queued message 2")).toBeUndefined();
  } finally {
    await q.unmount();
  }
});

it("preserves existing Steer and More menu clicks", async () => {
  const items: readonly QueuedMessage[] = [
    { id: "m1", text: "First queued prompt" },
    { id: "m2", text: "Second queued prompt" },
  ];
  const q = await mountQueue(items);
  try {
    const steerBtns = q.host.querySelectorAll(".queue-steer");
    expect(steerBtns.length).toBe(2);
    await click(steerBtns[1]!);
    expect(q.onSteer).toHaveBeenCalledWith("m2");

    const more2 = buttonByAriaLabel(q.host, "More actions for queued message 2");
    expect(more2?.getAttribute("aria-expanded")).toBe("false");
    await click(more2!);
    expect(more2?.getAttribute("aria-expanded")).toBe("true");

    const sideChatBtn = buttonNamed(q.dom, "Open in side chat");
    expect(sideChatBtn).toBeTruthy();
    await click(sideChatBtn!);
    expect(q.onSideChat).toHaveBeenCalledWith("m2");
  } finally {
    await q.unmount();
  }
});
