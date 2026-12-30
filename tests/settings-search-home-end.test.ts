import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SearchEntry } from "../src/renderer/src/settingsSearch.js";
import { installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";

const entry = (name: string): SearchEntry =>
  ({ key: `fixture.${name}`, name, isSection: false, section: "general", sectionLabel: "General" }) as unknown as SearchEntry;
const names = (...list: string[]): SearchEntry[] => list.map(entry);

let dom: MiniDom;
let stop = (): void => {};
let render: (results: readonly SearchEntry[]) => Promise<void>;
const onPick = vi.fn();
const onQueryChange = vi.fn();

beforeEach(async () => {
  vi.resetModules();
  onPick.mockClear();
  onQueryChange.mockClear();
  dom = installMiniDom();
  dom.window.agenc = { platform: "linux" };
  const { SettingsSearch } = await import("../src/renderer/src/components/SettingsSearch.js");
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body as unknown as Element);
  stop = () => root.unmount();
  render = (results) => act(async () => {
    root.render(createElement(SettingsSearch, { query: "fixture", results, picked: null, onQueryChange, onPick, icon: () => null }));
  });
});
afterEach(async () => {
  await act(async () => stop());
  vi.unstubAllGlobals();
});

const field = (): MiniElement => dom.document.querySelector("input")!;
const results = (): MiniElement[] => dom.document.querySelectorAll("button.settings-search-result");
const focused = (): string => dom.document.activeElement.getAttribute("aria-label") ?? dom.document.activeElement.localName;
/** Sends the key to what has focus and says whether its own work was prevented. */
const press = async (key: string, held: Partial<Record<"altKey" | "ctrlKey" | "metaKey" | "shiftKey", boolean>> = {}): Promise<boolean> => {
  const event = Object.assign(new MiniEvent("keydown", { key }), { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...held });
  await act(async () => { dom.document.activeElement.dispatchEvent(event); });
  return event.defaultPrevented;
};

it("goes from a middle result to the last and the first one without opening any", async () => {
  await render(names("One", "Two", "Three"));
  results()[1]!.focus();
  expect(await press("End")).toBe(true);
  expect(focused()).toBe("Three, General");
  expect(await press("Home")).toBe(true);
  expect(focused()).toBe("One, General");
  // Already there: it stays, and the page behind does not scroll.
  expect(await press("Home")).toBe(true);
  expect(focused()).toBe("One, General");
  expect(onPick).not.toHaveBeenCalled();
  expect(onQueryChange).not.toHaveBeenCalled();
});

it("stays on a single result", async () => {
  await render(names("Only"));
  results()[0]!.focus();
  for (const key of ["Home", "End"]) {
    expect(await press(key)).toBe(true);
    expect(focused()).toBe("Only, General");
  }
  expect(onPick).not.toHaveBeenCalled();
});

it("uses the results shown now after they change", async () => {
  await render(names("One", "Two", "Three"));
  results()[1]!.focus();
  await render(names("Zero", "Two", "Four", "Five"));
  expect(focused()).toBe("Two, General");
  await press("End");
  expect(focused()).toBe("Five, General");
  await press("Home");
  expect(focused()).toBe("Zero, General");
});

it("does nothing in an empty list", async () => {
  await render(names("One"));
  await render([]);
  const list = dom.document.querySelector(".settings-search-results")!;
  field().focus();
  for (const key of ["Home", "End"]) {
    const event = Object.assign(new MiniEvent("keydown", { key }), { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false });
    await act(async () => { list.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(false);
    expect(focused()).toBe("Search settings");
  }
});

it("leaves Home and End in the search box to the box", async () => {
  await render(names("One", "Two"));
  field().focus();
  for (const key of ["Home", "End"]) {
    expect(await press(key)).toBe(false);
    expect(await press(key, { shiftKey: true })).toBe(false);
    expect(focused()).toBe("Search settings");
  }
});

it("takes only the plain keys, and keeps the arrows and Escape", async () => {
  await render(names("One", "Two", "Three"));
  results()[1]!.focus();
  for (const held of ["altKey", "ctrlKey", "metaKey", "shiftKey"] as const) {
    for (const key of ["Home", "End"]) {
      expect(await press(key, { [held]: true })).toBe(false);
      expect(focused()).toBe("Two, General");
    }
  }
  await press("ArrowDown");
  expect(focused()).toBe("Three, General");
  await press("Home");
  await press("ArrowUp");
  expect(focused()).toBe("Search settings");
  results()[2]!.focus();
  await press("Escape");
  expect(onQueryChange).toHaveBeenCalledWith("");
  expect(focused()).toBe("Search settings");
});
