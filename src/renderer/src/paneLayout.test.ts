import { afterEach, expect, it, vi } from "vitest";
import { readPaneLayout, savePaneLayout } from "./paneLayout.js";
afterEach(() => vi.unstubAllGlobals());

it("keeps normal or wide and the split independently, with safe defaults for invalid values", () => {
  let raw = "";
  vi.stubGlobal("window", { localStorage: { setItem: (_: string, value: string) => { raw = value; }, getItem: () => raw } });
  for (const wide of [true, false]) {
    savePaneLayout(wide, 31.25);
    expect(readPaneLayout()).toEqual({ wide, split: 31.25 });
  }
  for (const invalid of ["{", "null", '{"wide":"yes","split":90}', '{"wide":1,"split":0}', '{"split":"52"}']) {
    raw = invalid;
    expect(readPaneLayout()).toEqual({ wide: false, split: 50 });
  }
});
