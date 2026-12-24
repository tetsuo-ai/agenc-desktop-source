/** Typing a letter in the open app menu moves focus among the labels that start with it. Nothing is picked. */
import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent } from "./helpers/mini-dom.js";
import { Select, type SelectOption } from "../src/renderer/src/components/Select.js";

const OPTIONS: readonly SelectOption[] = [
  { value: "1", label: "Alpha" }, { value: "2", label: "Bravo" }, { value: "3", label: "apricot", disabled: true },
  { value: "4", label: "avocado" }, { value: "5", label: "Cedar" }, { value: "6", label: "Äpple" }, { value: "7", label: "Almond" },
];

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => { await unmount?.(); unmount = undefined; vi.unstubAllGlobals(); });

async function mount(value = "2", timeline = false) {
  const { document, window } = installMiniDom();
  if (timeline) Object.assign(window, { agenc: { timeline: true } });
  vi.stubGlobal("getComputedStyle", () => ({ width: "0px", height: "0px" }));
  const { createRoot } = await import("react-dom/client");
  const onChange = vi.fn();
  const reachedWindow = vi.fn();
  const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
  unmount = () => act(async () => root.unmount());
  await act(async () => root.render(createElement(Select, { value, options: OPTIONS, ariaLabel: "Fruit", onChange })));
  window.addEventListener("keydown", reachedWindow);
  const press = async (key: string, init: Record<string, unknown> = {}) => {
    const event = Object.assign(new MiniEvent("keydown", { key }), init);
    await act(async () => { document.activeElement.dispatchEvent(event); });
    return event;
  };
  const trigger = document.querySelector(".select-trigger")!;
  return {
    onChange, reachedWindow, press, trigger, document,
    open: async () => { trigger.focus(); await press("ArrowDown"); reachedWindow.mockClear(); },
    at: () => document.activeElement.getAttribute("aria-label"),
    isOpen: () => document.querySelector('[role="listbox"]') !== null,
  };
}

describe("typeahead in an open Select", () => {
  it("cycles through repeated letters in either case, skips the disabled match and wraps", async () => {
    const menu = await mount("1");
    await menu.open();
    expect(menu.at()).toBe("Alpha");
    const seen: (string | null)[] = [];
    for (const key of ["a", "A", "a", "a"]) { await menu.press(key); seen.push(menu.at()); }
    expect(seen).toEqual(["avocado", "Almond", "Alpha", "avocado"]);
    await menu.press("c"); expect(menu.at()).toBe("Cedar");
    await menu.press("ä"); expect(menu.at()).toBe("Äpple");
    expect(menu.onChange).toHaveBeenCalledTimes(0);
    expect(menu.isOpen()).toBe(true);
  });

  it("starts after the focused entry and stays on the only match", async () => {
    const menu = await mount("5");
    await menu.open();
    await menu.press("a"); expect(menu.at()).toBe("Almond");
    await menu.press("b"); expect(menu.at()).toBe("Bravo");
    await menu.press("b"); expect(menu.at()).toBe("Bravo");
    expect(menu.onChange).toHaveBeenCalledTimes(0);
  });

  it("leaves focus alone when nothing matches, and keeps the letter in the list", async () => {
    const menu = await mount();
    await menu.open();
    const event = await menu.press("z");
    expect(menu.at()).toBe("Bravo");
    expect(event.defaultPrevented).toBe(true);
    expect(menu.reachedWindow).not.toHaveBeenCalled();
    expect(menu.onChange).toHaveBeenCalledTimes(0);
  });

  it.each([
    ["Control", "a", { ctrlKey: true }],
    ["Command", "a", { metaKey: true }],
    ["Alt", "a", { altKey: true }],
    ["composition", "a", { isComposing: true }],
    ["key code 229", "a", { keyCode: 229 }],
    ["a digit", "1", {}],
    ["a named key", "Process", {}],
  ])("ignores %s", async (_name, key, init) => {
    const menu = await mount();
    await menu.open();
    const event = await menu.press(key, init);
    expect(menu.at()).toBe("Bravo");
    expect(event.defaultPrevented).toBe(false);
    expect(menu.onChange).toHaveBeenCalledTimes(0);
  });

  it.each([
    ["composing", { isComposing: true }],
    ["key code 229", { keyCode: 229 }],
  ])("does not pick, move or close on keys that are %s", async (_name, init) => {
    const menu = await mount();
    await menu.open();
    for (const key of ["Enter", " "]) expect((await menu.press(key, init)).defaultPrevented).toBe(true);
    for (const key of ["ArrowDown", "ArrowUp", "Home", "End", "Escape"]) {
      expect((await menu.press(key, init)).defaultPrevented).toBe(false);
    }
    expect(menu.at()).toBe("Bravo");
    expect(menu.isOpen()).toBe(true);
    expect(menu.reachedWindow.mock.calls.map(([event]) => event.key)).toEqual(["ArrowDown", "ArrowUp", "Home", "End"]);
    expect(menu.onChange).toHaveBeenCalledTimes(0);
  });

  it("keeps a composing Escape from the timeline menu exit", async () => {
    const menu = await mount("2", true);
    await menu.open();
    await menu.press("Escape", { isComposing: true });
    expect(menu.isOpen()).toBe(true);
    expect(menu.reachedWindow).not.toHaveBeenCalled();
  });

  it("starts after the selected entry when the menu was opened by a click", async () => {
    const menu = await mount("5");
    menu.trigger.focus();
    await act(async () => { menu.trigger.dispatchEvent(new MiniEvent("click")); });
    expect(menu.isOpen()).toBe(true);
    expect(menu.at()).toBe("Cedar");
    await menu.press("a"); expect(menu.at()).toBe("Almond");
    await menu.press("a"); expect(menu.at()).toBe("Alpha");
    expect(menu.onChange).toHaveBeenCalledTimes(0);
  });

  it("does nothing while closed", async () => {
    const menu = await mount();
    menu.trigger.focus();
    const event = await menu.press("a");
    expect(menu.isOpen()).toBe(false);
    expect(menu.document.activeElement).toBe(menu.trigger);
    expect(event.defaultPrevented).toBe(false);
    expect(menu.reachedWindow).toHaveBeenCalledTimes(1);
    expect(menu.onChange).toHaveBeenCalledTimes(0);
  });

  it.each(["Enter", " "])("picks the typed entry only on an explicit %j", async (key) => {
    const menu = await mount();
    await menu.open();
    await menu.press("c");
    expect(menu.onChange).toHaveBeenCalledTimes(0);
    await menu.press(key);
    expect(menu.onChange.mock.calls).toEqual([["5"]]);
    expect(menu.isOpen()).toBe(false);
    expect(menu.document.activeElement).toBe(menu.trigger);
  });

  it("picks on a click, and Escape and the arrows still work after typing", async () => {
    const menu = await mount();
    await menu.open();
    await menu.press("c");
    await menu.press("ArrowDown"); expect(menu.at()).toBe("Äpple");
    await menu.press("ArrowUp"); expect(menu.at()).toBe("Cedar");
    await menu.press("Home"); expect(menu.at()).toBe("Alpha");
    await menu.press("End"); expect(menu.at()).toBe("Almond");
    await menu.press("Escape");
    expect(menu.isOpen()).toBe(false);
    expect(menu.document.activeElement).toBe(menu.trigger);
    expect(menu.onChange).toHaveBeenCalledTimes(0);
    await menu.open();
    await menu.press("a");
    await act(async () => { menu.document.activeElement.dispatchEvent(new MiniEvent("click")); });
    expect(menu.onChange.mock.calls).toEqual([["4"]]);
  });
});
