/**
 * Arrow, Home and End navigation in the local model picker.
 */
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";
import type { LocalModelCandidate } from "../src/shared/localModels.js";

let cleanup: (() => Promise<void>) | undefined;

afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  vi.unstubAllGlobals();
});

function candidate(tag: string): LocalModelCandidate {
  return { tag, label: `Model ${tag}`, sizeGb: 1, tokensPerSecond: null, quantization: null, toolCapable: true };
}

async function mount(tags: readonly string[]) {
  const dom: MiniDom = installMiniDom();
  Object.assign(dom.window, { setInterval: () => 0, clearInterval: () => {} });
  const { createRoot } = await import("react-dom/client");
  const { act } = await import("react");
  const { LocalModelSheet } = await import("../src/renderer/src/components/LocalModelSheet.js");
  const onChoose = vi.fn();
  const host = dom.document.body.appendChild(dom.document.createElement("div"));
  const root = createRoot(host as unknown as Element);
  await act(async () => root.render(createElement(LocalModelSheet, { candidates: tags.map(candidate), onChoose })));
  cleanup = async () => act(async () => root.unmount());
  const buttons = dom.document.querySelectorAll("button");
  const focused = (): number => buttons.indexOf(dom.document.activeElement);
  /** Sends a key to the focused element and reports whether the sheet took it. */
  const press = async (key: string, modifiers: Record<string, boolean> = {}, target: MiniElement = dom.document.activeElement) => {
    const event = Object.assign(new MiniEvent("keydown", { key }), modifiers);
    await act(async () => { target.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  return { dom, buttons, focused, press, onChoose };
}

describe("arrow keys in the local model picker", () => {
  it("moves Up and Down through the models and None of these, stopping at the edges", async () => {
    const { buttons, focused, press, onChoose } = await mount(["a", "b", "c"]);
    expect(buttons).toHaveLength(4);
    expect(focused()).toBe(0);
    expect(await press("ArrowUp")).toBe(true);
    expect(focused()).toBe(0);
    for (const next of [1, 2, 3, 3]) {
      expect(await press("ArrowDown")).toBe(true);
      expect(focused()).toBe(next);
    }
    expect(buttons[3]?.textContent).toContain("None of these");
    await press("ArrowUp");
    expect(focused()).toBe(2);
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("jumps to the first and last choice with Home and End", async () => {
    const { focused, press, onChoose } = await mount(["a", "b", "c"]);
    expect(await press("End")).toBe(true);
    expect(focused()).toBe(3);
    expect(await press("Home")).toBe(true);
    expect(focused()).toBe(0);
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("handles a single model", async () => {
    const { focused, press, onChoose } = await mount(["only"]);
    await press("ArrowDown");
    expect(focused()).toBe(1);
    await press("ArrowDown");
    expect(focused()).toBe(1);
    await press("Home");
    expect(focused()).toBe(0);
    await press("End");
    expect(focused()).toBe(1);
    await press("ArrowUp");
    expect(focused()).toBe(0);
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("focuses the decline button and stays on it when there are no models", async () => {
    const { buttons, focused, press, onChoose } = await mount([]);
    expect(buttons).toHaveLength(1);
    expect(focused()).toBe(0);
    for (const key of ["ArrowUp", "ArrowDown", "Home", "End"]) {
      expect(await press(key)).toBe(true);
      expect(focused()).toBe(0);
    }
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("leaves modified keys, Tab and keys from outside the dialog alone", async () => {
    const { dom, focused, press, onChoose } = await mount(["a", "b"]);
    await press("ArrowDown");
    expect(focused()).toBe(1);
    for (const modifier of ["altKey", "ctrlKey", "metaKey", "shiftKey"]) {
      for (const key of ["ArrowUp", "ArrowDown", "Home", "End"]) {
        expect(await press(key, { [modifier]: true })).toBe(false);
        expect(focused()).toBe(1);
      }
    }
    // Tab moves on, Enter and Space stay with the focused button.
    for (const key of ["Tab", "Enter", " "]) expect(await press(key)).toBe(false);
    for (const key of ["ArrowDown", "Home", "End"]) {
      expect(await press(key, {}, dom.document.body)).toBe(false);
    }
    expect(focused()).toBe(1);
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("leaves keys that belong to an input method composition alone", async () => {
    const { focused, press, onChoose } = await mount(["a", "b", "c"]);
    await press("ArrowDown");
    for (const key of ["ArrowUp", "ArrowDown", "Home", "End"]) {
      expect(await press(key, { isComposing: true })).toBe(false);
      expect(focused()).toBe(1);
    }
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("still declines on Escape and chooses on an explicit click after moving", async () => {
    const { dom, press, onChoose } = await mount(["a", "b"]);
    await press("ArrowDown");
    const { act } = await import("react");
    await act(async () => { dom.document.activeElement.dispatchEvent(new MiniEvent("click")); });
    expect(onChoose.mock.calls).toEqual([[candidate("b")]]);
    await press("Escape");
    expect(onChoose.mock.calls).toEqual([[candidate("b")], [null]]);
  });
});
