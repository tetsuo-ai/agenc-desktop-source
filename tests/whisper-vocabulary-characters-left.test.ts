/** Vocabulary hints stop at 500 characters. The field says how much room is left. */
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent, type MiniDom } from "./helpers/mini-dom.js";

const NOTE = "Up to 500 characters. Saved when you leave this field.";
let dom: MiniDom;
let unmount: (() => Promise<void>) | undefined;
let saved: ReturnType<typeof vi.fn<(key: string, value: string) => void>>;

beforeEach(() => {
  vi.resetModules();
  dom = installMiniDom();
  saved = vi.fn<(key: string, value: string) => void>();
});
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
  vi.unstubAllGlobals();
});

/** Local fixtures only: no microphone, no engine and no download. */
async function mount({ preview = true, optionsVersion = 1, prompt = "" } = {}) {
  Object.assign(dom.window, {
    location: { search: preview ? "?whisperPreview=1" : "" },
    localStorage: { getItem: () => prompt ? JSON.stringify({ prompt }) : null, setItem: saved },
  });
  if (!preview) dom.window.agenc = { platform: "darwin", whisper: {
    status: async () => ({ available: true, optionsVersion, models: [] }),
    onDownloadProgress: () => () => {},
  } };
  const { createRoot } = await import("react-dom/client");
  const { WhisperSettings } = await import("../src/renderer/src/components/WhisperSettings.js");
  const root = createRoot(dom.document.body as unknown as Element);
  await act(async () => root.render(createElement(WhisperSettings)));
  unmount = () => act(async () => root.unmount());
}
const field = () => dom.document.querySelector('[aria-label="Whisper vocabulary hints"]')!;
/** Typing and pasting both reach React as an input event. */
const enter = (value: string) => act(async () => { field().value = value; field().dispatchEvent(new MiniEvent("input")); });
const blur = () => act(async () => { field().dispatchEvent(new MiniEvent("focusout")); });
const described = () => (field().getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean)
  .map(id => dom.document.querySelector(`[id="${id}"]`)!);
/** The first description is the count. */
const left = () => described()[0]?.textContent;
const storedPrompt = () => (JSON.parse(saved.mock.calls.at(-1)![1]) as { prompt: string }).prompt;

describe.each([{ mode: "native", preview: false }, { mode: "preview", preview: true }])("$mode", ({ preview }) => {
  it("shows the full room for empty hints, linked to the field and not announced at every key", async () => {
    await mount({ preview });
    expect(field().getAttribute("maxlength")).toBe("500");
    expect(left()).toBe("500 characters left");
    const count = described()[0]!;
    expect(count.hasAttribute("hidden") || count.hasAttribute("aria-live") || count.hasAttribute("role")).toBe(false);
  });

  it("keeps the field's own note in its description", async () => {
    await mount({ preview });
    expect(field().getAttribute("title")).toBe(NOTE);
    expect(described().map(node => node.textContent)).toEqual(["500 characters left", NOTE]);
  });

  it("counts an emoji as maxLength does and reaches the exact limit", async () => {
    await mount({ preview });
    await enter("😀");
    expect(left()).toBe("498 characters left");
    await enter("a".repeat(499));
    expect(left()).toBe("1 character left");
    await enter("a".repeat(498) + "😀");
    expect(left()).toBe("0 characters left");
    await enter("");
    expect(left()).toBe("500 characters left");
    expect(saved).not.toHaveBeenCalled();
  });

  it("stops at zero while an input method runs past the limit", async () => {
    await mount({ preview });
    await enter("a".repeat(500) + "nihao");
    expect(left()).toBe("0 characters left");
    await enter("a".repeat(500));
    expect(left()).toBe("0 characters left");
  });

  it("sanitizes and saves on blur, then counts further edits", async () => {
    await mount({ preview });
    await enter("  Ada\tLovelace  ");
    expect(field().value).toBe("  Ada Lovelace  ");
    expect(left()).toBe("484 characters left");
    expect(saved).not.toHaveBeenCalled();
    await blur();
    expect(field().value).toBe("Ada Lovelace");
    expect(left()).toBe("488 characters left");
    expect(storedPrompt()).toBe("Ada Lovelace");
    await enter("Ada Lovelace, Hopper");
    expect(left()).toBe("480 characters left");
    expect(saved).toHaveBeenCalledTimes(1);
    await blur();
    expect(storedPrompt()).toBe("Ada Lovelace, Hopper");
    expect(left()).toBe("480 characters left");
  });
});

it("counts hints that were saved before", async () => {
  await mount({ prompt: "Ada" });
  expect(left()).toBe("497 characters left");
});

it("follows the field when an older engine's settings are cleared", async () => {
  await mount({ preview: false, optionsVersion: 0, prompt: "Ada" });
  expect(left()).toBe("497 characters left");
  const reset = dom.document.querySelectorAll("button").find(node => node.textContent === "Use compatible settings")!;
  await act(async () => { reset.dispatchEvent(new MiniEvent("click")); });
  expect(field().value).toBe("");
  expect(left()).toBe("500 characters left");
});
