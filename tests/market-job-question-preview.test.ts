import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { JobConversationProps } from "../src/renderer/src/components/market/JobConversation.js";
import { buttonNamed, installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";

type Entry = JobConversationProps["entries"][number];
const entry = (id: string, body: string, author = "buyer", kind = "question"): Entry =>
  ({ author, message: { id, kind, parent: null, body } }) as unknown as Entry;
const FIRST = entry("q1", "Which colour should the logo have?");
const SECOND = entry("q2", "Can you deliver it on Friday?");

let dom: MiniDom;
let stop = (): void => {};
let show: (entries: readonly Entry[], onEarlier?: () => Promise<void>) => Promise<void>;
const onSend = vi.fn(async () => {});

beforeEach(async () => {
  vi.resetModules();
  onSend.mockReset();
  onSend.mockResolvedValue(undefined);
  dom = installMiniDom();
  // The small DOM does not reflect a textarea's defaultValue.
  const create = dom.document.createElement.bind(dom.document);
  dom.document.createElement = tag => {
    const node = create(tag);
    if (tag === "textarea") Object.defineProperty(node, "defaultValue", { set: value => { node.value = value; } });
    return node;
  };
  const { JobConversation } = await import("../src/renderer/src/components/market/JobConversation.js");
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body as unknown as Element);
  stop = () => root.unmount();
  show = (entries, onEarlier) => act(async () => {
    root.render(createElement(JobConversation, { entries, me: "worker", deadline: 1, waiting: null, onSend, onEarlier }));
  });
});
afterEach(async () => {
  await act(async () => stop());
  vi.unstubAllGlobals();
});

const field = (): MiniElement => dom.document.querySelector("textarea")!;
/** What the reply field is described by, or null when there is no such text. */
const preview = (): string | null => {
  const id = field().getAttribute("aria-describedby");
  return id === null ? null : dom.document.querySelectorAll("p").find(node => node.getAttribute("id") === id)!.textContent;
};
const click = (node: MiniElement) => act(async () => { node.dispatchEvent(new MiniEvent("click")); });
const replyTo = (at: number) => click(dom.document.querySelectorAll("button").filter(node => node.textContent === "Reply")[at]!);
const type = (value: string) => act(async () => { field().value = value; field().dispatchEvent(new MiniEvent("input")); });

it("shows the question being answered, follows a switch, and keeps the draft and what is sent", async () => {
  await show([FIRST, SECOND]);
  expect(preview()).toBeNull();
  await replyTo(0);
  expect(preview()).toBe("Replying to: Which colour should the logo have?");
  await type("  Friday works\n");
  await replyTo(1);
  expect(preview()).toBe("Replying to: Can you deliver it on Friday?");
  expect(field().value).toBe("  Friday works\n");
  await click(buttonNamed(dom, "Send reply")!);
  expect(onSend.mock.calls).toEqual([["reply", "  Friday works\n", "q2"]]);
  expect(preview()).toBeNull();
  expect(field().value).toBe("");
});

it("keeps the same question when earlier messages are put before it", async () => {
  const onEarlier = vi.fn(async () => {});
  await show([FIRST, SECOND], onEarlier);
  await replyTo(1);
  await type("Yes");
  await click(buttonNamed(dom, "Earlier messages")!);
  await show([entry("q0", "An older question?"), entry("p0", "Older words", "worker", "progress"), FIRST, SECOND], onEarlier);
  expect(onEarlier).toHaveBeenCalledTimes(1);
  expect(preview()).toBe("Replying to: Can you deliver it on Friday?");
  expect(field().value).toBe("Yes");
});

it("shows no other question when the one being answered is gone, and still sends to it", async () => {
  await show([FIRST, SECOND]);
  await replyTo(1);
  await type("Yes");
  await show([FIRST]);
  expect(preview()).toBe("The question you are answering is not in the messages shown.");
  expect(field().value).toBe("Yes");
  await click(buttonNamed(dom, "Send reply")!);
  expect(onSend.mock.calls).toEqual([["reply", "Yes", "q2"]]);
});

it("cuts a long question at 120 code points, never inside a character", async () => {
  const text = (body: string) => body.slice("Replying to: ".length);
  await show([entry("whole", "語".repeat(119) + "🧭"), entry("long", "🧭".repeat(200)), entry("mixed", "Ж語🧭é".repeat(40))]);
  await replyTo(0);
  expect(text(preview()!)).toBe("語".repeat(119) + "🧭");
  await replyTo(1);
  expect(text(preview()!)).toBe("🧭".repeat(119) + "…");
  await replyTo(2);
  expect(Array.from(text(preview()!))).toHaveLength(120);
  expect(preview()).toMatch(/…$/u);
  expect(preview()!.isWellFormed()).toBe(true);
});

it("shows it as plain text in one line, with hidden characters named", async () => {
  const turn = String.fromCodePoint(0x202e);
  await show([entry("q1", `<b>Bold</b>\n\n  **second** line${turn} end`)]);
  await replyTo(0);
  expect(preview()).toBe("Replying to: <b>Bold</b> **second** line[1 hidden character] end");
  expect(dom.document.querySelectorAll("b")).toEqual([]);
});
