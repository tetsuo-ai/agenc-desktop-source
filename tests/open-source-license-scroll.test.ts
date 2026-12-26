import { readFileSync } from "node:fs";
import { act, createElement, Fragment } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import license from "../src/renderer/src/notices/lightweight-charts-LICENSE.txt?raw";
import { installMiniDom, MiniElement, MiniEvent, type MiniDom } from "./helpers/mini-dom.js";

let dom: MiniDom;
let root: Root;
const onClose = vi.fn();

const all = (selector: string) => dom.document.querySelectorAll(selector);
const one = (selector: string) => {
  const found = all(selector);
  expect(found).toHaveLength(1);
  return found[0]!;
};

async function show(dialogs = 1): Promise<void> {
  const { OpenSourceNoticesDialog } = await import("../src/renderer/src/components/InfoDialogs.js");
  await act(async () => root.render(createElement(Fragment, null,
    ...Array.from({ length: dialogs }, (_, key) => createElement(OpenSourceNoticesDialog, { key, onClose })))));
}

/** mini-dom has no Tab handling. This lists the stops in order, leaving out what a closed <details> hides. */
function tabStops(element: MiniElement): string[] {
  const name = element.localName;
  const stop = ["a", "button", "summary"].includes(name) || element.getAttribute("tabindex") === "0";
  const hides = name === "details" && !element.hasAttribute("open");
  return [
    ...(stop ? [name] : []),
    ...element.childNodes.flatMap(child =>
      child instanceof MiniElement && !(hides && child.localName !== "summary") ? tabStops(child) : []),
  ];
}

const pressEscape = () => act(async () => {
  (dom.document.activeElement as MiniElement).dispatchEvent(new MiniEvent("keydown", { key: "Escape" }));
});

beforeEach(async () => {
  onClose.mockReset();
  dom = installMiniDom();
  const { createRoot } = await import("react-dom/client");
  const host = dom.document.body.appendChild(dom.document.createElement("div"));
  root = createRoot(host as unknown as Element);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe("open source license scrolling region", () => {
  it("starts collapsed on Close, with the usual Tab order", async () => {
    await show();
    expect(one("details").hasAttribute("open")).toBe(false);
    expect((dom.document.activeElement as MiniElement).textContent).toBe("Close");
    expect(tabStops(one('[role="dialog"]'))).toEqual(["a", "summary", "button"]);
  });

  it("adds the license between its summary and Close when expanded", async () => {
    await show();
    one("details").setAttribute("open", "");
    expect(tabStops(one('[role="dialog"]'))).toEqual(["a", "summary", "pre", "button"]);
  });

  it("names the region by its summary", async () => {
    await show();
    const region = one('[role="region"]');
    expect(region.localName).toBe("pre");
    const summary = one("summary");
    expect(summary.textContent).toBe("Apache 2.0 license");
    expect(summary.getAttribute("id")).toBeTruthy();
    expect(region.getAttribute("aria-labelledby")).toBe(summary.getAttribute("id"));
  });

  it("gives each copy of the dialog its own summary id", async () => {
    await show(2);
    const ids = all("summary").map(summary => summary.getAttribute("id"));
    expect(ids.every(Boolean)).toBe(true);
    expect(new Set(ids).size).toBe(2);
    expect(all('[role="region"]').map(region => region.getAttribute("aria-labelledby"))).toEqual(ids);
  });

  it("closes once on Escape, from Close or from the expanded license", async () => {
    await show();
    await pressEscape();
    expect(onClose).toHaveBeenCalledTimes(1);

    onClose.mockReset();
    one("details").setAttribute("open", "");
    const region = one('[role="region"]');
    region.focus();
    await pressEscape();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps the license text, attribution and link", async () => {
    await show();
    expect(one("pre").textContent).toBe(license);
    const link = one("a");
    expect(link.getAttribute("href")).toBe("https://www.tradingview.com/");
    expect(link.textContent).toBe("TradingView");
    expect(one("section").textContent).toContain("TradingView Lightweight Charts™Copyright (с) 2025 TradingView, Inc. TradingView");
  });

  it("scrolls inside its box and shows a focus ring", () => {
    const css = readFileSync(new URL("../src/renderer/styles.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.open-source-notice pre \{[^}]*max-height:[^}]*overflow: auto;/);
    expect(css).toMatch(/\.open-source-notice pre:focus-visible \{[^}]*outline: 2px solid/);
  });
});
