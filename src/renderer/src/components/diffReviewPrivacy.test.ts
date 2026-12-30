import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent } from "../../../../tests/helpers/mini-dom.js";
import { DiffReviewProvider, ReviewDraft, reviewMessage, useDiffReview, type ReviewComment } from "./DiffReview.js";

const first = { reference: "invoice.ts:42", scope: "staged", excerpt: "+cost", text: "Check rounding." };
const second = { reference: "total.ts:8-9 [new]", label: "total.ts lines 8-9", scope: "diff", excerpt: "+sum", text: "Keep both\n  lines." };
const third = { reference: "index.ts:2", scope: "diff", excerpt: "-tax", text: "Added later." };

let unmount: () => void;
afterEach(async () => {
  await act(async () => unmount());
  vi.unstubAllGlobals();
});

async function mount(sessionId: string) {
  const dom = installMiniDom();
  const { document } = dom;
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
  unmount = () => root.unmount();
  const onSend = vi.fn(() => true);
  let review: NonNullable<ReturnType<typeof useDiffReview>>;
  function Draft() {
    review = useDiffReview()!;
    return createElement(ReviewDraft);
  }
  await act(async () => root.render(createElement(DiffReviewProvider, {
    sessionId, onSend, onReview: vi.fn(), children: createElement(Draft),
  })));
  const add = (comment: ReviewComment) => act(async () => review.add(comment));
  const press = (label: string) => act(async () => {
    const button = buttonNamed(dom, label) ?? document.querySelector(`button[aria-label="${label}"]`);
    if (!button) throw Error(`Missing button: ${label}`);
    button.focus();
    button.dispatchEvent(new MiniEvent("click"));
  });
  const type = (text: string) => act(async () => {
    const editor = document.querySelector("textarea")!;
    editor.value = text;
    editor.dispatchEvent(new MiniEvent("input"));
  });
  await add(first);
  return { document, press, type, add, onSend, comments: () => review.comments };
}

it("covers multiple files and new comments until reveal without changing their text", async () => {
  const { document, press, add, onSend } = await mount("cover-files");
  await add(second);
  await press("Hide comments");
  await add(third);
  const rows = document.querySelectorAll(".review-note");
  expect(rows).toHaveLength(3);
  for (const [index, note] of [first, second, third].entries()) {
    expect(rows[index]!.textContent).toContain(`Comment #${index + 1}`);
    expect(rows[index]!.textContent).toContain(index === 1 ? second.label : note.reference);
    expect(document.body.textContent).not.toContain(note.text);
    expect(document.body.textContent).not.toContain(note.excerpt);
  }
  expect(document.querySelector('[aria-pressed="true"]')?.textContent).toBe("Reveal comments");
  expect(document.querySelector('[aria-label="Edit comment 1"]')).toBeNull();
  expect(document.querySelector("textarea")).toBeNull();
  await press("Reveal comments");
  expect(document.querySelectorAll(".review-note").map(row => row.querySelector("p")!.textContent))
    .toEqual([first.text, second.text, third.text]);
  expect(onSend).not.toHaveBeenCalled();
  await press("Send comments");
  expect(onSend).toHaveBeenCalledExactlyOnceWith(reviewMessage([first, second, third]));
});

it("keeps an unsaved edit on its own row through hiding, removal and undo", async () => {
  const { document, press, type, add, onSend, comments } = await mount("cover-edit");
  await add(second);
  await press("Edit comment 2");
  const changed = "Unsaved words\n  with indentation";
  await type(changed);
  await press("Hide comments");
  expect(document.querySelector("textarea")).toBeNull();
  expect(document.body.textContent).not.toContain(changed);
  await press("Remove comment 1");
  await press("Undo");
  await press("Remove comment 2");
  await press("Undo");
  expect(document.body.textContent).not.toContain(first.text);
  expect(document.body.textContent).not.toContain(second.text);
  expect(document.querySelector("textarea")).toBeNull();
  expect(comments()).toEqual([first, second]);
  await press("Reveal comments");
  const editor = document.querySelector("textarea")!;
  expect(editor.getAttribute("aria-label")).toBe("Edit comment 2");
  expect(editor.value).toBe(changed);
  expect(document.activeElement).toBe(editor);
  await press("Cancel");
  expect(document.body.textContent).toContain(second.text);
  expect(onSend).not.toHaveBeenCalled();
});

it("undoes the last covered removal without revealing it or sending it", async () => {
  const { document, press, onSend } = await mount("cover-final");
  await press("Hide comments");
  await press("Remove comment 1");
  expect(document.querySelectorAll("button").map(node => node.textContent)).toEqual(["Undo"]);
  await press("Undo");
  expect(document.activeElement.textContent).toBe("Reveal comments");
  expect(document.body.textContent).toContain("Comment #1");
  expect(document.body.textContent).not.toContain(first.text);
  expect(onSend).not.toHaveBeenCalled();
  await press("Send comments");
  expect(onSend).toHaveBeenCalledExactlyOnceWith(reviewMessage([first]));
});

it("keeps blank edits unsendable and sends the current edit even when covered", async () => {
  const { document, press, type, onSend } = await mount("cover-send");
  await press("Edit comment 1");
  await type("   ");
  await press("Hide comments");
  const send = document.querySelectorAll("button").find(button => button.textContent === "Send comments")!;
  expect(send.hasAttribute("disabled")).toBe(true);
  await press("Reveal comments");
  await type("Updated note");
  await press("Hide comments");
  await press("Send comments");
  expect(onSend).toHaveBeenCalledExactlyOnceWith(reviewMessage([{ ...first, text: "Updated note" }]));
});
