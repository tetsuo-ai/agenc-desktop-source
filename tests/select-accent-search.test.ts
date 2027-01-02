import { afterEach, expect, it, vi } from "vitest";
import type { SelectOption } from "../src/renderer/src/components/Select.js";
import { installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

afterEach(() => { vi.unstubAllGlobals(); });

async function open(options: readonly SelectOption[], value: string) {
  const { document, window } = installMiniDom();
  const request = vi.fn(), submit = vi.fn(), onChange = vi.fn();
  vi.stubGlobal("fetch", request);
  window.fetch = request;
  vi.stubGlobal("getComputedStyle", (node: Element) => {
    Object.assign(node, { offsetLeft: 0 });
    return { width: "0px", height: "0px" };
  });
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { Select } = await import("../src/renderer/src/components/Select.js");
  const form = document.body.appendChild(document.createElement("form"));
  form.addEventListener("submit", submit);
  const root = createRoot(form as unknown as Element);
  await act(async () => root.render(createElement(Select, { options, value, ariaLabel: "Model", search: "Search models", onChange })));
  await act(async () => { form.querySelector(".select-trigger")!.dispatchEvent(new MiniEvent("click")); });
  const field = form.querySelector('input[aria-label="Search models"]')!;
  const type = (query: string) => act(async () => {
    field.value = query;
    field.dispatchEvent(new MiniEvent("input"));
  });
  const enter = new MiniEvent("keydown", { key: "Enter" });
  const pressEnter = () => act(async () => { field.dispatchEvent(enter); });
  const entries = () => form.querySelectorAll('[role="option"]');
  return { type, entries, field, onChange, request, submit, enter, pressEnter, close: () => act(async () => root.unmount()) };
}

it("finds both spellings of café, requires every word and picks the first enabled match unchanged", async () => {
  const menu = await open([
    { label: "Cafe\u0301 West", value: "west", disabled: true },
    { label: "Tea East", value: "tea" },
    { label: "Café East", value: "Demo/É-2" },
  ], "tea");
  try {
    for (const query of ["cafe", "café", "cafe\u0301"]) {
      await menu.type(query);
      expect(menu.field.value).toBe(query);
      const entries = menu.entries();
      expect(entries.map(entry => entry.querySelector(".select-option-label")!.textContent)).toEqual(["Cafe\u0301 West", "Café East"]);
      expect(entries.map(entry => entry.getAttribute("aria-label"))).toEqual(["Cafe\u0301 West", "Café East"]);
      expect(entries.map(entry => entry.hasAttribute("disabled"))).toEqual([true, false]);
    }
    await menu.type("  EAST   CaFe ");
    expect(menu.entries().map(entry => entry.getAttribute("aria-label"))).toEqual(["Café East"]);
    await menu.type("cafe");
    expect(menu.onChange).not.toHaveBeenCalled();
    await menu.pressEnter();
    expect(menu.enter.defaultPrevented).toBe(true);
    expect(menu.onChange.mock.calls).toEqual([["Demo/É-2"]]);
    expect(menu.request).not.toHaveBeenCalled();
    expect(menu.submit).not.toHaveBeenCalled();
  } finally { await menu.close(); }
});

it("keeps Japanese voicing and Korean syllables distinct", async () => {
  const menu = await open(["か", "が", "가", "각"].map((label, i) => ({ label, value: String(i) })), "0");
  try {
    for (const query of ["か", "가"]) {
      await menu.type(query);
      expect(menu.entries().map(entry => entry.getAttribute("aria-label"))).toEqual([query]);
    }
    expect(menu.onChange).not.toHaveBeenCalled();
  } finally { await menu.close(); }
});
