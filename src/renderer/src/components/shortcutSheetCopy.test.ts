import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Chords } from "../keyboardShortcuts.js";
import {
  copyShortcutPlainText,
  formatShortcutPlainText,
  ShortcutCopyButton,
  ShortcutKeys,
} from "./ShortcutSheet.js";

// "Move between the sidebar, chat and message box": one action with two bindings.
const twoBindings: Chords = [["F6"], ["Shift", "F6"]];

describe("shortcut sheet copy as plain text", () => {
  it("keeps chord order and separates alternatives clearly", () => {
    expect(formatShortcutPlainText(twoBindings)).toBe("F6 or Shift+F6");
    expect(formatShortcutPlainText([["Ctrl", "K"]])).toBe("Ctrl+K");
    expect(formatShortcutPlainText([["PageUp"], ["↑"], ["Home"]])).toBe("PageUp or ↑ or Home");
    expect(formatShortcutPlainText([])).toBe("");
  });

  it("copies an action with two bindings when the clipboard succeeds", async () => {
    const write = vi.fn(async (_text: string) => {});
    await expect(copyShortcutPlainText(twoBindings, write)).resolves.toBe("copied");
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith("F6 or Shift+F6");
  });

  it("reports failure when the clipboard rejects or throws, without rejecting", async () => {
    const rejected = vi.fn(async () => { throw new Error("clipboard denied"); });
    await expect(copyShortcutPlainText(twoBindings, rejected)).resolves.toBe("failed");
    const thrown = vi.fn(() => { throw new Error("no clipboard"); }) as unknown as (t: string) => Promise<void>;
    await expect(copyShortcutPlainText(twoBindings, thrown)).resolves.toBe("failed");
    expect(rejected).toHaveBeenCalledWith("F6 or Shift+F6");
  });

  it("renders a copy control beside the displayed keys without changing them", () => {
    const keys = renderToStaticMarkup(createElement(ShortcutKeys, { chords: twoBindings }));
    expect(keys).toContain("<span>or</span>");
    const button = renderToStaticMarkup(
      createElement(ShortcutCopyButton, { name: "Move between the sidebar, chat and message box", chords: twoBindings }),
    );
    expect(button).toContain('type="button"');
    expect(button).toContain('aria-label="Copy shortcut for Move between the sidebar, chat and message box"');
    expect(button).toContain('title="Copy F6 or Shift+F6"');
    expect(button).toContain(">Copy</button>");
  });
});
