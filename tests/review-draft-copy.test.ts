import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";
import type { ReviewComment } from "../src/renderer/src/components/DiffReview.js";

const first: ReviewComment = {
  reference: "src/example.ts:13-14 [new]", label: "example.ts:13-14", scope: "commit abcd",
  excerpt: "+const a = 1;\n+\n+return a;", text: "Cover the empty input.",
};
const second: ReviewComment = {
  reference: "src/other.ts:2 [old]", scope: "working tree", excerpt: "-gone", text: "Keep this.\nIt is still used.",
};
const third: ReviewComment = { reference: "a:1 [patch]", scope: "call one", excerpt: " keep", text: "Third." };
const message = "Diff review\n\n"
  + "src/example.ts:13-14 [new] (commit abcd)\n> +const a = 1;\n> +\n> +return a;\nCover the empty input.\n\n"
  + "src/other.ts:2 [old] (working tree)\n> -gone\nKeep this.\nIt is still used.\n\n"
  + "a:1 [patch] (call one)\n>  keep\nThird.";

let dom: MiniDom;
let unmount: () => Promise<void>;
let sessions = 0;

beforeEach(() => { dom = installMiniDom(); });
afterEach(async () => {
  await unmount();
  vi.unstubAllGlobals();
});

async function mount(comments: readonly ReviewComment[], write: (text: string) => Promise<void>) {
  const clipboardWrite = vi.fn(write);
  const onSend = vi.fn((_message: string) => true);
  dom.window.agenc = { clipboardWrite };
  const { createRoot } = await import("react-dom/client");
  const { DiffReviewProvider, ReviewDraft, useDiffReview } = await import("../src/renderer/src/components/DiffReview.js");
  let review: ReturnType<typeof useDiffReview> = null;
  function Probe() { review = useDiffReview(); return null; }
  const host = dom.document.createElement("div");
  dom.document.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  unmount = () => act(async () => root.unmount());
  const show = (sessionId: string) => act(async () => root.render(createElement(DiffReviewProvider, {
    sessionId, onSend, onReview: () => {},
    children: [createElement(Probe, { key: "probe" }), createElement(ReviewDraft, { key: "draft" })],
  })));
  // Drafts are kept per chat at module level, so each mount takes a new chat.
  const sessionId = `copy-${++sessions}`;
  await show(sessionId);
  for (const comment of comments) await act(async () => review!.add(comment));
  return { clipboardWrite, onSend, host, show, sessionId, review: () => review! };
}

async function click(label: string) {
  const button = buttonNamed(dom, label);
  expect(button, label).toBeDefined();
  await act(async () => { button!.dispatchEvent(new MiniEvent("click")); });
}

const status = (host: MiniElement) => host.querySelector('[role="status"]')!.textContent;
const notes = (host: MiniElement) => host.querySelectorAll(".review-note").map(note => note.querySelector("p")!.textContent);

it("copies every reference, multiline excerpt and comment in order, without sending or removing", async () => {
  const view = await mount([first, second, third], async () => {});
  expect(buttonNamed(dom, "Copy review")!.getAttribute("type")).toBe("button");
  expect(status(view.host)).toBe("");

  await click("Copy review");

  expect(view.clipboardWrite.mock.calls).toEqual([[message]]);
  expect(status(view.host)).toBe("Review copied.");
  expect(view.onSend).not.toHaveBeenCalled();
  expect(notes(view.host)).toEqual([first.text, second.text, third.text]);
  expect(view.review().comments).toEqual([first, second, third]);

  // Send comments still sends that same message and empties the draft.
  await click("Send comments");
  expect(view.onSend.mock.calls).toEqual([[message]]);
  expect(view.host.textContent).toBe("");
});

it("says when the clipboard refuses, keeps the draft, and succeeds on a retry", async () => {
  let refuse = true;
  const view = await mount([first, second], async () => { if (refuse) throw new Error("denied"); });

  await click("Copy review");
  expect(status(view.host)).toBe("Could not copy the review.");
  expect(view.onSend).not.toHaveBeenCalled();
  expect(notes(view.host)).toEqual([first.text, second.text]);

  refuse = false;
  await click("Copy review");
  expect(status(view.host)).toBe("Review copied.");
});

it("offers no copy for an empty review, before the first comment or after the last is removed", async () => {
  const view = await mount([], async () => {});
  expect(view.host.textContent).toBe("");
  expect(buttonNamed(dom, "Copy review")).toBeUndefined();

  await act(async () => view.review().add(first));
  expect(buttonNamed(dom, "Copy review")).toBeDefined();
  await act(async () => view.review().remove(0));
  expect(buttonNamed(dom, "Copy review")).toBeUndefined();
  expect(view.clipboardWrite).not.toHaveBeenCalled();
});

it("drops the result once the comments or the chat change", async () => {
  let finish = () => {};
  let wait = false;
  const view = await mount([first, second], () => wait ? new Promise<void>(resolve => { finish = resolve; }) : Promise.resolve());

  await click("Copy review");
  expect(status(view.host)).toBe("Review copied.");
  await act(async () => view.review().add(third));
  expect(status(view.host)).toBe("");

  // A write that finishes after a comment went says nothing about what is left.
  wait = true;
  await click("Copy review");
  await act(async () => view.review().remove(0));
  await act(async () => finish());
  expect(status(view.host)).toBe("");

  wait = false;
  await click("Copy review");
  await view.show(`${view.sessionId}-other`);
  await act(async () => view.review().add(third));
  expect(status(view.host)).toBe("");
});

async function type(host: MiniElement, value: string) {
  const field = host.querySelector("textarea")!;
  await act(async () => {
    field.value = value;
    field.dispatchEvent(new MiniEvent("input"));
  });
}

async function openEdit(view: Awaited<ReturnType<typeof mount>>) {
  // Minimal DOM has no browser reflection of textarea.defaultValue.
  const create = dom.document.createElement.bind(dom.document);
  dom.document.createElement = tag => {
    const element = create(tag);
    if (tag === "textarea") Object.defineProperty(element, "defaultValue", { get: () => element.value, set: value => { element.value = value; } });
    return element;
  };
  await act(async () => {
    view.host.querySelector('[aria-label="Edit comment 1"]')!.dispatchEvent(new MiniEvent("click"));
  });
}

it("copies the words of an open edit, the same text Send comments sends, without saving it", async () => {
  const view = await mount([first, second], async () => {});
  await click("Copy review");
  await openEdit(view);
  await type(view.host, "  Cover the empty list too.  ");
  expect(status(view.host)).toBe("");

  await click("Copy review");
  const edited = view.clipboardWrite.mock.calls[1]![0];
  expect(edited).toContain("> +return a;\nCover the empty list too.\n\n");
  expect(view.review().comments).toEqual([first, second]);
  expect(view.host.querySelector("textarea")).not.toBeNull();

  await click("Send comments");
  expect(view.onSend.mock.calls).toEqual([[edited]]);
});

it("offers no copy while the open edit is blank", async () => {
  const view = await mount([first], async () => {});
  await openEdit(view);
  await type(view.host, "   ");
  expect(buttonNamed(dom, "Copy review")!.hasAttribute("disabled")).toBe(true);
  expect(view.clipboardWrite).not.toHaveBeenCalled();
});

it("does not bring the result back after leaving the chat and returning", async () => {
  const view = await mount([first], async () => {});
  await click("Copy review");
  await view.show(`${view.sessionId}-away`);
  await view.show(view.sessionId);
  expect(status(view.host)).toBe("");
});
