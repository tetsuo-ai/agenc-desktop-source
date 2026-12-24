import { act, createElement, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

const stop: (() => void)[] = [];
afterEach(async () => {
  await act(async () => { stop.splice(0).forEach(unmount => unmount()); });
  vi.unstubAllGlobals();
});

const KEYS = ["ArrowLeft", "ArrowRight", "Home", "End"] as const;
const MODIFIERS = ["ctrlKey", "metaKey", "altKey", "shiftKey"] as const;
/** Disabled options at both ends and on both sides of "three". */
const OPTIONS = [
  { value: "zero", label: "zero", disabled: true },
  { value: "one", label: "one" },
  { value: "two", label: "two", disabled: true },
  { value: "three", label: "three" },
  { value: "four", label: "four", disabled: true },
  { value: "five", label: "five" },
  { value: "six", label: "six", disabled: true },
];

async function mount(mode: "tabs" | "filters") {
  const dom = installMiniDom();
  // No layout here: give the sliding indicator something to measure.
  const create = dom.document.createElement.bind(dom.document);
  dom.document.createElement = tag => Object.assign(create(tag), { dataset: {}, offsetLeft: 0, offsetWidth: 0 });
  const { PluginTabs } = await import("../src/renderer/src/components/plugins/PluginTabs.js");
  const { createRoot } = await import("react-dom/client");
  const onChange = vi.fn();
  function Harness() {
    const [value, setValue] = useState("three");
    return createElement(PluginTabs, {
      value, options: OPTIONS, ariaLabel: "Sections", mode,
      onChange: (next: string) => { onChange(next); setValue(next); },
    });
  }
  const root = createRoot(dom.document.body as unknown as Element);
  stop.push(() => root.unmount());
  await act(async () => root.render(createElement(Harness)));
  const buttons = () => dom.document.querySelectorAll("button");
  const button = (name: string) => buttons().find(node => node.textContent === name)!;
  const state = mode === "tabs" ? "aria-selected" : "aria-pressed";
  const selected = () => buttons().filter(node => node.getAttribute(state) === "true").map(node => node.textContent);
  const focused = () => dom.document.activeElement.textContent;
  /** Press a key on the focused option. `owner` hears it after the tabs do. */
  const press = async (key: string, init: Record<string, boolean> = {}) => {
    const event = Object.assign(new MiniEvent("keydown", { key }), init);
    const owner = vi.fn();
    dom.window.addEventListener("keydown", owner);
    await act(async () => { dom.document.activeElement.dispatchEvent(event); });
    dom.window.removeEventListener("keydown", owner);
    expect(owner).toHaveBeenCalledTimes(1);
    return event;
  };
  await act(async () => { button("three").focus(); });
  return { dom, onChange, press, selected, focused };
}

describe.each(["tabs", "filters"] as const)("PluginTabs keys in %s mode", mode => {
  it.each(MODIFIERS)("leaves arrows, Home and End with %s to their owner", async modifier => {
    const view = await mount(mode);
    for (const key of KEYS) {
      const event = await view.press(key, { [modifier]: true });
      expect([key, event.defaultPrevented]).toEqual([key, false]);
      expect([key, view.selected(), view.focused()]).toEqual([key, ["three"], "three"]);
    }
    expect(view.onChange).not.toHaveBeenCalled();
  });

  it("ignores keys that something else already prevented", async () => {
    const view = await mount(mode);
    view.dom.window.addEventListener("keydown", event => event.preventDefault(), true);
    for (const key of KEYS) {
      await view.press(key);
      expect([key, view.selected(), view.focused()]).toEqual([key, ["three"], "three"]);
    }
    expect(view.onChange).not.toHaveBeenCalled();
  });
});

describe("PluginTabs plain keys", () => {
  it("wraps with the arrows and skips disabled neighbors in tabs mode", async () => {
    const view = await mount("tabs");
    for (const [key, expected] of [
      ["ArrowRight", "five"], ["ArrowRight", "one"], ["ArrowLeft", "five"],
      ["ArrowLeft", "three"], ["Home", "one"], ["End", "five"],
    ] as const) {
      const event = await view.press(key);
      expect(event.defaultPrevented).toBe(true);
      expect([key, view.selected(), view.focused()]).toEqual([key, [expected], expected]);
    }
    expect(view.onChange.mock.calls.map(call => call[0])).toEqual(["five", "one", "five", "three", "one", "five"]);
  });

  it("still leaves them alone in filters mode", async () => {
    const view = await mount("filters");
    for (const key of KEYS) {
      expect((await view.press(key)).defaultPrevented).toBe(false);
      expect([key, view.selected(), view.focused()]).toEqual([key, ["three"], "three"]);
    }
    expect(view.onChange).not.toHaveBeenCalled();
  });
});
