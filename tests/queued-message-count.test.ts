import { readFileSync } from "node:fs";
import { act, createElement, useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";
import type { QueuedMessage, QueueHold } from "../src/renderer/src/components/QueuedMessages.js";

const messages = (count: number): QueuedMessage[] =>
  Array.from({ length: count }, (_, index) => ({ id: `m${index + 1}`, text: `Example message ${index + 1}` }));

let dom: MiniDom;
let unmount: () => Promise<void>;

beforeEach(() => { dom = installMiniDom(); });
afterEach(async () => {
  await unmount();
  vi.unstubAllGlobals();
});

interface Queue {
  readonly items: readonly QueuedMessage[];
  readonly hold?: QueueHold;
  readonly unsaved?: boolean;
  readonly compact?: boolean;
}

/** The queue with the owner's part played here: rows leave on remove, the hold on resume. */
async function mount(initial: Queue) {
  const { createRoot } = await import("react-dom/client");
  const { QueuedMessages } = await import("../src/renderer/src/components/QueuedMessages.js");
  const resumed = vi.fn();
  let set: (queue: Queue) => void = () => {};
  const nothing = () => {};
  function Harness() {
    const [queue, setQueue] = useState(initial);
    set = setQueue;
    return createElement(QueuedMessages, {
      ...queue,
      onRemove: (id: string) => setQueue(current => ({ ...current, items: current.items.filter(item => item.id !== id) })),
      onResume: () => { resumed(); setQueue(({ hold: _hold, ...current }) => current); },
      onSteer: nothing, onEdit: nothing, onSideChat: nothing, onDisableQueueing: nothing, onReorder: nothing,
    });
  }
  const host = dom.document.createElement("div");
  dom.document.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  unmount = () => act(async () => root.unmount());
  await act(async () => root.render(createElement(Harness)));
  return { host, resumed, set: (queue: Queue) => act(async () => set(queue)) };
}

async function click(button: MiniElement | undefined) {
  expect(button).toBeDefined();
  await act(async () => { button!.dispatchEvent(new MiniEvent("click")); });
}

const textOf = (host: MiniElement, selector: string) => host.querySelector(selector)?.textContent ?? null;
const count = (host: MiniElement) => textOf(host, ".queue-paused-count");
const rows = (host: MiniElement) => host.querySelectorAll(".queue-row").length;

it("counts one held message in the singular and several in the plural, beside the hold reason", async () => {
  const view = await mount({ items: messages(1), hold: "stop" });
  expect(count(view.host)).toBe("1 message");
  expect(textOf(view.host, ".queue-paused-text")).toBe("Paused after stop.");
  expect(view.host.querySelector(".queue-paused")!.querySelector(".queue-paused-count")).not.toBeNull();
  expect(view.host.querySelector(".queue-paused")!.getAttribute("role")).toBe("status");

  await view.set({ items: messages(3), hold: "failed" });
  expect(count(view.host)).toBe("3 messages");
  expect(textOf(view.host, ".queue-paused-text")).toBe("Paused. The first message was not sent.");
  expect(view.host.querySelector(".queue-paused-text")!.getAttribute("title")).toBe("Paused. The first message was not sent.");
});

it("follows messages entering and leaving, and goes away with the last one", async () => {
  const view = await mount({ items: messages(2), hold: "unverified" });
  expect(count(view.host)).toBe("2 messages");
  await view.set({ items: messages(3), hold: "unverified" });
  expect(count(view.host)).toBe("3 messages");

  const remove = () => view.host.querySelectorAll('button[title="Remove from the queue"]')[0];
  await click(remove());
  expect(count(view.host)).toBe("2 messages");
  await click(remove());
  expect(count(view.host)).toBe("1 message");
  await click(remove());
  expect(rows(view.host)).toBe(0);
  expect(count(view.host)).toBeNull();
});

it("shows the unsaved warning without a count when no message is held", async () => {
  const view = await mount({ items: [], unsaved: true });
  expect(textOf(view.host, ".queue-unsaved")).toBe("These messages will not survive a reload.");
  expect(count(view.host)).toBeNull();
  expect(view.host.textContent).not.toContain("0 message");

  // A hold can outlast its rows while the only prompt is still on its way.
  await view.set({ items: [], unsaved: true, hold: "stop" });
  expect(textOf(view.host, ".queue-paused-text")).toBe("Paused after stop.");
  expect(textOf(view.host, ".queue-unsaved")).toBe("These messages will not survive a reload.");
  expect(count(view.host)).toBeNull();
});

it("keeps Resume, the warning and the compact queue, and drops the count once resumed", async () => {
  const view = await mount({ items: messages(2), hold: "stop", unsaved: true, compact: true });
  expect(view.host.querySelector(".queue.compact")).not.toBeNull();
  expect(count(view.host)).toBe("2 messages");
  expect(textOf(view.host, ".queue-unsaved")).toBe("These messages will not survive a reload.");

  await click(buttonNamed(dom, "Resume"));

  expect(view.resumed).toHaveBeenCalledTimes(1);
  expect(count(view.host)).toBeNull();
  expect(view.host.querySelector(".queue-paused")).toBeNull();
  expect(textOf(view.host, ".queue-unsaved")).toBe("These messages will not survive a reload.");
  expect(rows(view.host)).toBe(2);
  expect(view.host.querySelector(".queue.compact")).not.toBeNull();
});

it("gives a long reason two short lines in the compact queue instead of losing it to the count", () => {
  const styles = readFileSync(new URL("../src/renderer/styles.css", import.meta.url), "utf8");
  const rule = /\.queue\.compact \.queue-paused-text \{([^}]*)\}/.exec(styles)?.[1] ?? "";
  expect(rule).toContain("white-space: normal;");
  expect(rule).toContain("-webkit-line-clamp: 2;");
  // Two 15px lines fit the 30px header, so the compact queue keeps its height.
  expect(rule).toContain("line-height: 15px;");
});
