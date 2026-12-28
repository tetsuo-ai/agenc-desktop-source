import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { JobConversationProps } from "../src/renderer/src/components/market/JobConversation.js";
import { buttonNamed, installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";

const stop: (() => void)[] = [];
afterEach(async () => {
  await act(async () => { stop.splice(0).forEach(unmount => unmount()); });
  vi.unstubAllGlobals();
});

const click = (node: MiniElement) => act(async () => { node.dispatchEvent(new MiniEvent("click")); });
const enter = (node: MiniElement, value: string) => act(async () => {
  node.value = value;
  node.dispatchEvent(new MiniEvent("input"));
});

async function conversation(onSend: JobConversationProps["onSend"] = async () => {}) {
  const dom = installMiniDom();
  const { JobConversation } = await import("../src/renderer/src/components/market/JobConversation.js");
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body as unknown as Element);
  stop.push(() => root.unmount());
  const send = vi.fn(onSend);
  const question = { id: "message-1", kind: "question", body: "Which file?" };
  await act(async () => root.render(createElement(JobConversation, {
    entries: [{ author: "buyer.example.test", message: question }] as unknown as JobConversationProps["entries"],
    me: "seller.example.test", deadline: 0, waiting: null, onSend: send,
  })));
  const field = dom.document.querySelector("textarea")!;
  /** The element a screen reader reads as the field's description. */
  const hint = () => dom.document.querySelector(`[id="${field.getAttribute("aria-describedby")}"]`)!;
  return { dom, field, hint, send, left: () => hint().textContent };
}

it("links the room left to the private message and counts empty, typed, pasted and emoji text", async () => {
  const f = await conversation();
  expect(f.left()).toBe("8,000 characters left");
  expect(f.field.getAttribute("maxlength")).toBe("8000");
  // The label still names the field on its own, and the count is not announced at every keystroke.
  const label = f.dom.document.querySelector("label")!;
  expect(label.textContent).toBe("Your message");
  expect(label.contains(f.hint())).toBe(false);
  expect(f.hint().hasAttribute("role")).toBe(false);
  expect(f.hint().hasAttribute("aria-live")).toBe(false);

  await enter(f.field, "Hello");
  expect(f.left()).toBe("7,995 characters left");
  await act(async () => { f.field.dispatchEvent(new MiniEvent("paste")); });
  await enter(f.field, "Hello\nfrom a pasted line");
  expect(f.left()).toBe("7,976 characters left");
  // An emoji takes two UTF-16 units, as maxLength counts it.
  await enter(f.field, "😀");
  expect(f.left()).toBe("7,998 characters left");
  await enter(f.field, "");
  expect(f.left()).toBe("8,000 characters left");
});

it("lets the card grow so the added line cannot push the send buttons out of sight", async () => {
  const f = await conversation();
  const card = f.dom.document.querySelector('[aria-label="Private job conversation"]')!;
  expect(card.style.overflow).toBe("visible");
});

it("wraps a long link or address inside the card instead of spilling out of it", async () => {
  const f = await conversation();
  const card = f.dom.document.querySelector('[aria-label="Private job conversation"]')!;
  // The unclipped card would otherwise draw an unbroken word past its own edge.
  expect(card.style.overflowWrap).toBe("anywhere");
});

it("reaches zero at the exact limit, with one character before it", async () => {
  const f = await conversation();
  await enter(f.field, "a".repeat(7999));
  expect(f.left()).toBe("1 character left");
  await enter(f.field, "a".repeat(8000));
  expect(f.left()).toBe("0 characters left");
  await enter(f.field, "a".repeat(7998) + "😀");
  expect(f.left()).toBe("0 characters left");
  await click(buttonNamed(f.dom, "Ask a question")!);
  expect(f.send).toHaveBeenLastCalledWith("question", "a".repeat(7998) + "😀", null);
});

it("returns to the full limit after a successful send and reply", async () => {
  const f = await conversation();
  await enter(f.field, "On it");
  await click(buttonNamed(f.dom, "Share progress")!);
  expect(f.send).toHaveBeenLastCalledWith("progress", "On it", null);
  expect(f.field.value).toBe("");
  expect(f.left()).toBe("8,000 characters left");

  await click(buttonNamed(f.dom, "Reply")!);
  expect(f.dom.document.querySelector("label")!.textContent).toBe("Your reply");
  expect(f.left()).toBe("8,000 characters left");
  await enter(f.field, "The report");
  expect(f.left()).toBe("7,990 characters left");
  await click(buttonNamed(f.dom, "Send reply")!);
  expect(f.send).toHaveBeenLastCalledWith("reply", "The report", "message-1");
  expect(f.field.value).toBe("");
  expect(f.left()).toBe("8,000 characters left");
});

it("keeps the draft and its count when sending fails", async () => {
  const f = await conversation(async () => { throw new Error("offline"); });
  await click(buttonNamed(f.dom, "Reply")!);
  await enter(f.field, "Keep me 😀");
  await click(buttonNamed(f.dom, "Send reply")!);
  expect(f.dom.document.querySelector('[role="alert"]')!.textContent).toBe("The message could not be sent. Retry while the job is open.");
  expect(f.field.value).toBe("Keep me 😀");
  expect(f.dom.document.querySelector("label")!.textContent).toBe("Your reply");
  expect(f.left()).toBe("7,990 characters left");
});
