import { act, cloneElement, createElement, type ReactElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent } from "./helpers/mini-dom.js";
import { DiffReviewProvider, ReviewDraft, reviewMessage, useDiffReview } from "../src/renderer/src/components/DiffReview.js";
import type { ReviewComment } from "../src/renderer/src/components/DiffReview.js";
import { DiffView } from "../src/renderer/src/components/DiffView.js";

// A draft comment and its selected line range live in one row until the review is sent.
// Editing changes that row's words in place; it never drops or rebinds the range.
let review: ReturnType<typeof useDiffReview> = null;
function Capture() { review = useDiffReview(); return null; }

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.unstubAllGlobals();
});

const note = (text: string, reference = "src/a.ts:12", lines: readonly string[] = []): ReviewComment => ({
  reference, label: reference, lines, scope: "diff", excerpt: "+const value = 1", text,
});

async function mount(sessionId: string, view?: ReactElement) {
  const dom = installMiniDom();
  // Minimal DOM has no browser reflection of textarea.defaultValue.
  const create = dom.document.createElement.bind(dom.document);
  dom.document.createElement = tag => {
    const el = create(tag);
    if (tag === "textarea") Object.defineProperty(el, "defaultValue", { get: () => el.value, set: value => { el.value = value; } });
    return el;
  };
  const { createRoot } = await import("react-dom/client");
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  cleanup.push(async () => { await act(async () => root.unmount()); });
  const onSend = vi.fn((_message: string) => true);
  const onReview = vi.fn();
  const render = (id: string) => act(async () => {
    root.render(createElement(DiffReviewProvider, {
      sessionId: id, onSend, onReview,
      children: [createElement(Capture, { key: "capture" }), ...(view ? [cloneElement(view, { key: "view" })] : []), createElement(ReviewDraft, { key: "draft" })],
    }));
  });
  await render(sessionId);
  const add = (comment: ReviewComment) => act(async () => { review!.add(comment); });
  const click = (selector: string) => act(async () => {
    const node = container.querySelector(selector);
    if (node === null) throw new Error(`no element ${selector}`);
    node.dispatchEvent(new MiniEvent("click"));
  });
  const press = (label: string) => act(async () => {
    const node = buttonNamed({ window: dom.window as never, document: dom.document as never } as never, label);
    if (node === undefined) throw new Error(`no button ${label}`);
    node.dispatchEvent(new MiniEvent("click"));
  });
  const type = (selector: string, value: string) => act(async () => {
    const node = container.querySelector(selector);
    if (node === null) throw new Error(`no field ${selector}`);
    node.value = value;
    node.dispatchEvent(new MiniEvent("input"));
  });
  const submit = (selector = "form") => act(async () => {
    const node = container.querySelector(selector);
    if (node === null) throw new Error(`no form ${selector}`);
    node.dispatchEvent(new MiniEvent("submit"));
  });
  const escape = (selector: string) => act(async () => {
    const node = container.querySelector(selector);
    if (node === null) throw new Error(`no element ${selector}`);
    node.dispatchEvent(new MiniEvent("keydown", { key: "Escape" }));
  });
  return { dom, container, render, onSend, onReview, add, click, press, type, submit, escape };
}

it("saves an edit in place, keeping the comment's file, side, line range, order and neighbors", async () => {
  const app = await mount("edit-in-place");
  const range = [JSON.stringify(["src/a.ts", "new", 12, "const value = 1"]), JSON.stringify(["src/a.ts", "new", 13, "return value"])];
  const first = note("First note", "src/a.ts:12-13 [new]", range);
  const second = note("Second note", "src/b.ts:3 [old]", [JSON.stringify(["src/b.ts", "old", 3, "old line"])]);
  await app.add(first);
  await app.add(second);
  expect(review!.comments).toEqual([first, second]);

  await app.click('[aria-label="Edit comment 2"]');
  expect(app.container.querySelector<HTMLTextAreaElement>('[aria-label="Edit comment 2"]')!.value).toBe("Second note");
  await app.type('[aria-label="Edit comment 2"]', "Second note\nline two");
  await app.submit();

  expect(app.container.querySelector("textarea")).toBeNull();
  expect(review!.comments).toEqual([first, { ...second, text: "Second note\nline two" }]);
  expect(review!.comments.map(comment => comment.text)).toEqual(["First note", "Second note\nline two"]);
  expect(review!.comments[0]).toBe(first);
  expect(app.container.textContent).toContain("Second note\nline two");
  expect(app.onSend).not.toHaveBeenCalled();
  expect(app.onReview).toHaveBeenCalledTimes(2);
});

it("cannot save empty or blank text and stays in the editor", async () => {
  const app = await mount("empty-text");
  const only = note("Keep me");
  await app.add(only);
  await app.click('[aria-label="Edit comment 1"]');

  const saveButton = () => buttonNamed({ window: app.dom.window as never, document: app.dom.document as never } as never, "Save")!;
  await app.type('[aria-label="Edit comment 1"]', "   ");
  expect(saveButton().hasAttribute("disabled")).toBe(true);
  await app.submit();
  expect(review!.comments).toEqual([only]);
  expect(app.container.querySelector("textarea")).not.toBeNull();

  await app.type('[aria-label="Edit comment 1"]', "");
  expect(saveButton().hasAttribute("disabled")).toBe(true);
  await app.submit();
  expect(review!.comments).toEqual([only]);
  expect(app.container.querySelector("textarea")).not.toBeNull();
});

it("Cancel and Escape throw away the edit and restore the original text", async () => {
  const app = await mount("cancel-escape");
  const only = note("Original text");
  await app.add(only);

  await app.click('[aria-label="Edit comment 1"]');
  await app.type('[aria-label="Edit comment 1"]', "Changed text");
  await app.press("Cancel");
  expect(app.container.querySelector("textarea")).toBeNull();
  expect(review!.comments).toEqual([only]);
  expect(app.container.textContent).toContain("Original text");

  await app.click('[aria-label="Edit comment 1"]');
  expect(app.container.querySelector<HTMLTextAreaElement>('[aria-label="Edit comment 1"]')!.value).toBe("Original text");
  await app.type('[aria-label="Edit comment 1"]', "Another draft");
  await app.escape('[aria-label="Edit comment 1"]');
  expect(app.container.querySelector("textarea")).toBeNull();
  expect(review!.comments).toEqual([only]);

  await app.click('[aria-label="Edit comment 1"]');
  expect(app.container.querySelector<HTMLTextAreaElement>('[aria-label="Edit comment 1"]')!.value).toBe("Original text");
  expect(app.onSend).not.toHaveBeenCalled();
});

it("edits only the chosen one of two comments with the same body", async () => {
  const app = await mount("duplicate-bodies");
  const first = note("Looks the same", "src/a.ts:1 [new]", [JSON.stringify(["src/a.ts", "new", 1, "one"])]);
  const second = note("Looks the same", "src/b.ts:9 [old]", [JSON.stringify(["src/b.ts", "old", 9, "two"])]);
  await app.add(first);
  await app.add(second);

  await app.click('[aria-label="Edit comment 2"]');
  await app.type('[aria-label="Edit comment 2"]', "Changed the second");
  await app.submit();

  expect(review!.comments).toEqual([first, { ...second, text: "Changed the second" }]);
  expect(review!.comments[0]).toBe(first);
});

it("never applies an edit to another session after the session switches", async () => {
  const app = await mount("session-a");
  const first = note("Session A note");
  await app.add(first);

  await app.render("session-b");
  const other = note("Session B note");
  await app.add(other);

  await app.render("session-a");
  expect(review!.comments).toEqual([first]);
  await app.click('[aria-label="Edit comment 1"]');
  await app.type('[aria-label="Edit comment 1"]', "Draft for A");

  await app.render("session-b");
  expect(app.container.querySelector("textarea")).toBeNull();
  expect(review!.comments).toEqual([other]);
  expect(app.container.textContent).toContain("Session B note");

  await app.render("session-a");
  expect(app.container.querySelector("textarea")).toBeNull();
  expect(review!.comments).toEqual([first]);
  expect(app.container.textContent).toContain("Session A note");
  expect(app.onSend).not.toHaveBeenCalled();
});

it("keeps the edit on its own comment, never on the shifted row, when an earlier comment is removed", async () => {
  const app = await mount("remove-shift");
  const first = note("First note", "src/a.ts:1 [new]");
  const second = note("Second note", "src/b.ts:2 [old]");
  await app.add(first);
  await app.add(second);

  await app.click('[aria-label="Edit comment 2"]');
  await app.type('[aria-label="Edit comment 2"]', "Do not land on another row");
  await app.click('[aria-label="Remove comment 1"]');
  expect(review!.comments).toEqual([second]);
  expect(app.container.querySelector<HTMLTextAreaElement>('[aria-label="Edit comment 1"]')!.value).toBe("Do not land on another row");
  await app.submit();
  expect(review!.comments).toEqual([{ ...second, text: "Do not land on another row" }]);

  // Its own comment is gone: nothing is left to edit, and the neighbour keeps its words.
  await app.add(first);
  await app.click('[aria-label="Edit comment 1"]');
  await app.type('[aria-label="Edit comment 1"]', "Never saved");
  await act(async () => { review!.remove(0); });
  expect(app.container.querySelector("textarea")).toBeNull();
  expect(review!.comments).toEqual([first]);
});

it("sends an open edit as it stands on screen, and holds the review while that edit is blank", async () => {
  const app = await mount("send-open-edit");
  const first = note("First note", "src/a.ts:1 [new]");
  const second = note("Second note", "src/b.ts:2 [old]");
  await app.add(first);
  await app.add(second);

  await app.click('[aria-label="Edit comment 2"]');
  await app.type('[aria-label="Edit comment 2"]', " ");
  expect(buttonNamed(app.dom, "Send comments")!.hasAttribute("disabled")).toBe(true);
  await app.press("Send comments");
  expect(app.onSend).not.toHaveBeenCalled();
  expect(app.container.querySelector("textarea")).not.toBeNull();

  await app.type('[aria-label="Edit comment 2"]', "Second note, with the reason");
  await app.press("Send comments");
  expect(app.onSend).toHaveBeenCalledExactlyOnceWith(reviewMessage([first, { ...second, text: "Second note, with the reason" }]));
  expect(review!.comments).toEqual([]);
});

it("only the Send comments action sends the review, with the edited text", async () => {
  const app = await mount("send-only");
  const first = note("First note", "src/a.ts:12-13 [new]", [JSON.stringify(["src/a.ts", "new", 12, "x"])]);
  const second = note("Second note", "src/b.ts:3 [old]");
  await app.add(first);
  await app.add(second);

  await app.click('[aria-label="Edit comment 1"]');
  await app.type('[aria-label="Edit comment 1"]', "First note, revised");
  await app.submit();
  await app.click('[aria-label="Edit comment 2"]');
  await app.type('[aria-label="Edit comment 2"]', "Second note, abandoned");
  await app.press("Cancel");
  await app.click('[aria-label="Edit comment 2"]');
  await app.type('[aria-label="Edit comment 2"]', "Second note, abandoned again");
  await app.escape('[aria-label="Edit comment 2"]');
  expect(app.onSend).not.toHaveBeenCalled();

  await app.press("Send comments");
  expect(app.onSend).toHaveBeenCalledExactlyOnceWith(reviewMessage([{ ...first, text: "First note, revised" }, second]));
  expect(app.onSend.mock.calls[0]![0]).toBe("Diff review\n\nsrc/a.ts:12-13 [new] (diff)\n> +const value = 1\nFirst note, revised\n\nsrc/b.ts:3 [old] (diff)\n> +const value = 1\nSecond note");
  expect(review!.comments).toEqual([]);
  expect(app.container.querySelector(".review-draft")).toBeNull();
});

it("counts the comments and their distinct references in the draft header", async () => {
  const app = await mount("draft-size");
  const size = () => app.container.querySelector(".gitp-count")?.textContent;
  const first = note("First note", "src/a.ts:1 [new]");
  const same = note("Same place", "src/a.ts:1 [new]");
  const other = note("Second place", "src/b.ts:2 [old]");
  await app.add(first);
  expect(size()).toBe("1 comment on 1 reference");
  await app.add(same);
  expect(size()).toBe("2 comments on 1 reference");
  await app.add(other);
  expect(size()).toBe("3 comments on 2 references");

  // An edit that is not saved changes neither number.
  await app.click('[aria-label="Edit comment 2"]');
  await app.type('[aria-label="Edit comment 2"]', "Not saved yet");
  expect(size()).toBe("3 comments on 2 references");
  await app.press("Cancel");

  // One of two comments on a reference goes: the reference stays. The last one takes it along.
  await app.click('[aria-label="Remove comment 1"]');
  expect(size()).toBe("2 comments on 2 references");
  await app.click('[aria-label="Remove comment 1"]');
  expect(size()).toBe("1 comment on 1 reference");

  await app.add(same);
  await app.press("Send comments");
  expect(app.onSend).toHaveBeenCalledExactlyOnceWith(reviewMessage([other, same]));
  expect(size()).toBeUndefined();
});

it("keeps the selected diff line range and its markers when the comment is edited", async () => {
  const patch = "*** Begin Patch\n*** Update File: src/math.ts\n@@ -10,2 +10,2 @@\n-const total = a - b;\n+const total = a + b;\n export { total };\n*** End Patch";
  const app = await mount("diff-range", createElement(DiffView, { patch }));

  const lines = app.container.querySelectorAll("button.review-line");
  expect(lines).toHaveLength(3);
  await act(async () => { lines[0]!.dispatchEvent(new MiniEvent("click")); });
  await act(async () => {
    const shift = new MiniEvent("click");
    Object.assign(shift, { shiftKey: true });
    lines[1]!.dispatchEvent(shift);
  });
  await app.type('[aria-label="Line comment"]', "Check the sign.");
  await app.submit(".review-form");

  expect(review!.comments).toHaveLength(1);
  const original = review!.comments[0]!;
  expect(original.lines).toHaveLength(2);
  expect(original.text).toBe("Check the sign.");
  expect(app.container.querySelectorAll("button.review-line.commented")).toHaveLength(2);

  await app.click('[aria-label="Edit comment 1"]');
  await app.type('[aria-label="Edit comment 1"]', "Check the sign.\nBoth lines changed.");
  await app.submit();

  expect(review!.comments).toEqual([{ ...original, text: "Check the sign.\nBoth lines changed." }]);
  expect(review!.comments[0]!.reference).toBe(original.reference);
  expect(review!.comments[0]!.lines).toEqual(original.lines);
  expect(app.container.querySelectorAll("button.review-line.commented")).toHaveLength(2);
  expect(app.container.textContent).toContain("Check the sign.\nBoth lines changed.");
});

it("puts the cursor into the field of a new comment, and behind the text of an edited one", async () => {
  const patch = "*** Begin Patch\n*** Update File: src/math.ts\n@@ -10,2 +10,2 @@\n-const total = a - b;\n+const total = a + b;\n*** End Patch";
  const app = await mount("cursor", createElement(DiffView, { patch }));
  // The page here does not report focus by itself.
  const carets: number[][] = [];
  const create = app.dom.document.createElement.bind(app.dom.document);
  app.dom.document.createElement = tag => {
    const el = create(tag);
    if (tag === "textarea") Object.assign(el, {
      focus() { app.dom.document.activeElement = el; el.dispatchEvent(new MiniEvent("focusin")); },
      setSelectionRange(from: number, to: number) { carets.push([from, to]); },
    });
    return el;
  };

  await app.click("button.review-line");
  expect(app.dom.document.activeElement.getAttribute("aria-label")).toBe("Line comment");
  await app.type('[aria-label="Line comment"]', "Check the sign.");
  await app.submit(".review-form");

  app.dom.document.activeElement = app.dom.document.body;
  await app.click('[aria-label="Edit comment 1"]');
  expect(app.dom.document.activeElement.localName).toBe("textarea");
  expect(app.dom.document.activeElement.getAttribute("aria-label")).toBe("Edit comment 1");
  expect(carets).toEqual([["Check the sign.".length, "Check the sign.".length]]);
});
